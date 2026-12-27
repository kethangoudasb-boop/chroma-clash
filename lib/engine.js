'use strict';
// Authoritative rules engine. Clients only send intents; every one is validated here.
const { randomInt } = require('crypto');

const COLORS = ['red', 'yellow', 'green', 'blue'];
const DRAW_VALUE = { draw2: 2, draw4: 4, wild4: 4, rev4: 4, draw6: 6, draw10: 10 };
const HAND_SIZE = 7;
const MERCY_LIMIT = 25;

class RuleError extends Error {}

function buildDeck(mode, ids) {
  const deck = [];
  const add = (color, value, n = 1) => {
    for (let i = 0; i < n; i++) deck.push({ id: ++ids.n, color, value });
  };
  for (const c of COLORS) {
    if (mode === 'classic') {
      add(c, '0');
      for (let v = 1; v <= 9; v++) add(c, String(v), 2);
      add(c, 'skip', 2); add(c, 'reverse', 2); add(c, 'draw2', 2);
    } else {
      for (let v = 0; v <= 9; v++) add(c, String(v), 2);
      add(c, 'skip', 3); add(c, 'reverse', 3); add(c, 'draw2', 3);
      add(c, 'draw4', 2); add(c, 'discardAll', 3); add(c, 'skipAll', 2);
    }
  }
  if (mode === 'classic') {
    add('wild', 'wild', 4); add('wild', 'wild4', 4);
  } else {
    add('wild', 'rev4', 8); add('wild', 'draw6', 4); add('wild', 'draw10', 4); add('wild', 'roulette', 8);
  }
  return deck;
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createGame(mode, players) {
  if (mode !== 'classic' && mode !== 'nomercy') throw new RuleError('Unknown game mode.');
  if (players.length < 2 || players.length > 10) throw new RuleError('A match needs 2 to 10 players.');
  const ids = { n: 0 };
  const s = {
    mode, ids, deck: shuffle(buildDeck(mode, ids)), discard: [],
    players: players.map(p => ({ id: p.id, name: p.name, hand: [], saidUno: false, out: false })),
    turn: randomInt(players.length), dir: 1, color: null, stack: 0, stackMin: 0,
    phase: 'play', drawnId: null, catchable: null, winner: null, events: [], seq: 0,
  };
  for (let i = 0; i < HAND_SIZE; i++) for (const p of s.players) p.hand.push(takeCard(s));
  // Open on a number card so nobody is hit before the first turn.
  const at = s.deck.findIndex(c => /^\d$/.test(c.value));
  const first = s.deck.splice(at, 1)[0];
  s.discard.push(first);
  s.color = first.color;
  emit(s, 'start', 'The match has started.');
  return s;
}

function emit(s, type, text, extra = {}) {
  s.events.push({ seq: ++s.seq, type, text, ...extra });
  if (s.events.length > 30) s.events.shift();
}

function takeCard(s) {
  if (!s.deck.length) {
    const top = s.discard.pop();
    s.deck = shuffle(s.discard);
    s.discard = top ? [top] : [];
    // Everything is in people's hands: open a fresh deck so play can't stall.
    if (!s.deck.length) s.deck = shuffle(buildDeck(s.mode, s.ids));
  }
  return s.deck.pop();
}

const byId = (s, id) => s.players.find(p => p.id === id);
const current = s => s.players[s.turn];
const alive = s => s.players.filter(p => !p.out);
const top = s => s.discard[s.discard.length - 1];

function nextIndex(s, from = s.turn, steps = 1) {
  let i = from;
  const n = s.players.length;
  while (steps > 0) {
    i = (i + s.dir + n) % n;
    if (!s.players[i].out) steps--;
  }
  return i;
}

function setTurn(s, i) {
  s.turn = i;
  s.turnNo = (s.turnNo || 0) + 1;
  s.phase = 'play';
  s.drawnId = null;
}

function canPlay(s, p, card) {
  if (s.stack > 0) return (DRAW_VALUE[card.value] || 0) >= s.stackMin;
  if (card.color === 'wild') {
    // Classic Wild Draw Four: only when you hold nothing of the active color.
    if (card.value === 'wild4') return !p.hand.some(c => c.color === s.color);
    return true;
  }
  return card.color === s.color || card.value === top(s).value;
}

function playableIds(s, p) {
  if (s.phase === 'over' || s.phase === 'roulette' || current(s) !== p) return [];
  return p.hand
    .filter(c => (s.phase !== 'drawn' || c.id === s.drawnId) && canPlay(s, p, c))
    .map(c => c.id);
}

function checkMercy(s) {
  if (s.mode !== 'nomercy') return;
  for (const p of s.players) {
    if (p.out || p.hand.length < MERCY_LIMIT) continue;
    p.out = true;
    s.deck = shuffle(s.deck.concat(p.hand));
    p.hand = [];
    if (s.catchable === p.id) s.catchable = null;
    emit(s, 'elim', `${p.name} hit ${MERCY_LIMIT} cards and is eliminated.`, { player: p.id });
  }
}

function finish(s, p) {
  s.phase = 'over';
  s.winner = p.id;
  s.stack = 0;
  s.catchable = null;
  emit(s, 'win', `${p.name} wins the match!`, { player: p.id });
}

function checkLastStanding(s) {
  const left = alive(s);
  if (s.phase !== 'over' && left.length === 1) finish(s, left[0]);
  return s.phase === 'over';
}

function giveCards(s, p, n) {
  let got = 0;
  while (got < n && !p.out) {
    p.hand.push(takeCard(s));
    got++;
    checkMercy(s);
  }
  if (p.hand.length !== 1) p.saidUno = false;
  if (got) emit(s, 'draw', `${p.name} drew ${got} card${got > 1 ? 's' : ''}.`, { player: p.id, count: got });
}

function label(card) {
  const names = {
    skip: 'Skip', reverse: 'Reverse', draw2: '+2', draw4: '+4', discardAll: 'Discard All',
    skipAll: 'Skip Everyone', wild: 'Wild', wild4: 'Wild +4', rev4: 'Wild Reverse +4',
    draw6: 'Wild +6', draw10: 'Wild +10', roulette: 'Color Roulette',
  };
  const name = names[card.value] || card.value;
  return card.color === 'wild' ? name : `${card.color} ${name}`;
}

function play(s, p, { cardId, color, target }) {
  const card = p.hand.find(c => c.id === cardId);
  if (!card) throw new RuleError('You do not hold that card.');
  if (!playableIds(s, p).includes(card.id)) throw new RuleError('That card cannot be played right now.');
  const isWild = card.color === 'wild';
  if (isWild && card.value !== 'roulette' && !COLORS.includes(color)) throw new RuleError('Choose a color.');

  const swap7 = s.mode === 'nomercy' && card.value === '7' && p.hand.length > 1;
  let other = null;
  if (swap7) {
    other = byId(s, target);
    if (!other || other === p || other.out) throw new RuleError('Choose a player to swap hands with.');
  }

  p.hand.splice(p.hand.indexOf(card), 1);
  s.discard.push(card);
  s.color = isWild ? (card.value === 'roulette' ? null : color) : card.color;
  s.catchable = null;
  emit(s, 'play', `${p.name} played ${label(card)}${isWild && s.color ? `, chose ${s.color}` : ''}.`,
    { player: p.id, card });

  if (card.value === 'discardAll') {
    const same = p.hand.filter(c => c.color === card.color);
    p.hand = p.hand.filter(c => c.color !== card.color);
    s.discard.splice(s.discard.length - 1, 0, ...same);
    if (same.length) emit(s, 'discard', `${p.name} dumped ${same.length} more ${card.color} card(s).`);
  }

  if (!p.hand.length) {
    // A draw card used to go out still lands on the next player.
    if (DRAW_VALUE[card.value]) {
      if (card.value === 'rev4') s.dir *= -1;
      giveCards(s, s.players[nextIndex(s)], s.stack + DRAW_VALUE[card.value]);
    }
    finish(s, p);
    return;
  }

  if (swap7) {
    [p.hand, other.hand] = [other.hand, p.hand];
    p.saidUno = other.saidUno = false;
    emit(s, 'swap', `${p.name} swapped hands with ${other.name}.`, { player: p.id, target: other.id });
  } else if (s.mode === 'nomercy' && card.value === '0') {
    const order = [];
    let i = s.turn;
    do { order.push(s.players[i]); i = nextIndex(s, i); } while (i !== s.turn);
    const hands = order.map(q => q.hand);
    order.forEach((q, k) => { q.hand = hands[(k - 1 + order.length) % order.length]; q.saidUno = false; });
    emit(s, 'rotate', 'All hands were passed along.');
  } else if (p.hand.length === 1 && !p.saidUno) {
    s.catchable = p.id;
  }
  if (p.hand.length !== 1) p.saidUno = false;

  const two = alive(s).length === 2;
  const v = card.value;
  if (v === 'reverse' || v === 'rev4') {
    s.dir *= -1;
    emit(s, 'reverse', 'Direction reversed.');
  }

  if (DRAW_VALUE[v]) {
    if (s.mode === 'classic') {
      const victim = nextIndex(s);
      giveCards(s, s.players[victim], DRAW_VALUE[v]);
      setTurn(s, nextIndex(s, victim));
    } else {
      s.stack += DRAW_VALUE[v];
      s.stackMin = DRAW_VALUE[v];
      setTurn(s, nextIndex(s));
    }
  } else if (v === 'skip') {
    emit(s, 'skip', `${s.players[nextIndex(s)].name} was skipped.`);
    setTurn(s, nextIndex(s, s.turn, 2));
  } else if (v === 'skipAll' || (v === 'reverse' && two)) {
    emit(s, 'skip', `${p.name} goes again.`);
    setTurn(s, s.turn);
  } else if (v === 'roulette') {
    setTurn(s, nextIndex(s));
    s.phase = 'roulette';
  } else {
    setTurn(s, nextIndex(s));
  }
}

function draw(s, p) {
  if (s.phase !== 'play') throw new RuleError('You cannot draw right now.');
  s.catchable = null;
  if (s.stack > 0) {
    const n = s.stack;
    s.stack = 0;
    s.stackMin = 0;
    giveCards(s, p, n);
    if (!checkLastStanding(s)) setTurn(s, nextIndex(s));
    return;
  }
  if (s.mode === 'classic') {
    giveCards(s, p, 1);
    const card = p.hand[p.hand.length - 1];
    if (canPlay(s, p, card)) { s.phase = 'drawn'; s.drawnId = card.id; }
    else setTurn(s, nextIndex(s));
    return;
  }
  // No Mercy: keep drawing until something is playable; that card must then be played.
  let count = 0;
  let card = null;
  while (!p.out) {
    card = takeCard(s);
    p.hand.push(card);
    count++;
    checkMercy(s);
    if (!p.out && canPlay(s, p, card)) break;
  }
  p.saidUno = false;
  emit(s, 'draw', `${p.name} drew ${count} card${count > 1 ? 's' : ''}.`, { player: p.id, count });
  if (p.out) {
    if (!checkLastStanding(s)) setTurn(s, nextIndex(s));
  } else {
    s.phase = 'drawn';
    s.drawnId = card.id;
  }
}

function roulette(s, p, color) {
  if (s.phase !== 'roulette') throw new RuleError('There is no roulette to resolve.');
  if (!COLORS.includes(color)) throw new RuleError('Choose a color.');
  s.color = color;
  s.catchable = null;
  let count = 0;
  while (!p.out) {
    const card = takeCard(s);
    p.hand.push(card);
    count++;
    checkMercy(s);
    if (card.color === color) break;
  }
  p.saidUno = false;
  emit(s, 'roulette', `${p.name} spun for ${color} and took ${count} card(s).`, { player: p.id, count });
  if (!checkLastStanding(s)) setTurn(s, nextIndex(s));
}

function applyAction(s, playerId, action) {
  if (s.phase === 'over') throw new RuleError('The match is over.');
  const p = byId(s, playerId);
  if (!p) throw new RuleError('You are not in this match.');
  if (p.out) throw new RuleError('You have been eliminated.');
  const type = action && action.type;

  // UNO and catch are the only moves allowed out of turn.
  if (type === 'uno') {
    const ok = p.hand.length === 1 || (p.hand.length === 2 && current(s) === p);
    if (!ok || p.saidUno) throw new RuleError('You cannot call last card right now.');
    p.saidUno = true;
    if (s.catchable === p.id) s.catchable = null;
    emit(s, 'uno', `${p.name} called last card!`, { player: p.id });
    return;
  }
  if (type === 'catch') {
    const t = s.catchable && byId(s, s.catchable);
    if (!t || t === p) throw new RuleError('Nobody can be caught right now.');
    s.catchable = null;
    emit(s, 'catch', `${p.name} caught ${t.name} for not calling last card!`, { player: t.id });
    giveCards(s, t, 2);
    checkLastStanding(s);
    return;
  }

  if (current(s) !== p) throw new RuleError('It is not your turn.');
  if (type === 'play') play(s, p, action);
  else if (type === 'draw') draw(s, p);
  else if (type === 'roulette') roulette(s, p, action.color);
  else if (type === 'pass') {
    if (s.phase !== 'drawn' || s.mode !== 'classic') throw new RuleError('You cannot pass.');
    setTurn(s, nextIndex(s));
  } else throw new RuleError('Unknown move.');
}

// Removes a leaver mid-match without stalling the turn order.
function removePlayer(s, id) {
  const p = byId(s, id);
  if (!p || p.out || s.phase === 'over') return;
  const wasTurn = current(s) === p;
  p.out = true;
  s.deck = shuffle(s.deck.concat(p.hand));
  p.hand = [];
  if (s.catchable === id) s.catchable = null;
  emit(s, 'elim', `${p.name} left the match.`, { player: id });
  if (checkLastStanding(s)) return;
  if (wasTurn) {
    if (s.phase === 'roulette') s.color = COLORS[randomInt(4)];
    s.stack = s.stackMin = 0;
    setTurn(s, nextIndex(s));
  }
}

// What one player is allowed to see: never the deck or other hands.
function viewFor(s, id) {
  const me = byId(s, id);
  return {
    mode: s.mode, top: top(s), color: s.color, dir: s.dir, stack: s.stack, phase: s.phase,
    turn: current(s).id, deckCount: s.deck.length, winner: s.winner, catchable: s.catchable,
    hand: me ? me.hand : [], playable: me ? playableIds(s, me) : [], saidUno: !!(me && me.saidUno),
    players: s.players.map(p => ({ id: p.id, name: p.name, count: p.hand.length, out: p.out, saidUno: p.saidUno })),
    events: s.events,
  };
}

module.exports = {
  COLORS, DRAW_VALUE, MERCY_LIMIT, RuleError, buildDeck, createGame, applyAction,
  removePlayer, viewFor, playableIds, byId, current, nextIndex,
};
