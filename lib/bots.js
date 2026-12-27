'use strict';
// Bots see only what a human in their seat would: their own hand and public card counts.
const { randomInt } = require('crypto');
const E = require('./engine');

const chance = pct => randomInt(100) < pct;
const pick = a => a[randomInt(a.length)];

function bestColor(hand, exclude) {
  const n = Object.fromEntries(E.COLORS.map(c => [c, 0]));
  for (const c of hand) if (c !== exclude && c.color in n) n[c.color]++;
  return E.COLORS.reduce((a, b) => (n[b] > n[a] ? b : a));
}

function chooseAction(s, id, level = 'medium') {
  const me = E.byId(s, id);
  if (s.phase === 'roulette') {
    return { type: 'roulette', color: level === 'easy' ? pick(E.COLORS) : bestColor(me.hand) };
  }
  const ids = E.playableIds(s, me);
  if (!ids.length) return { type: s.phase === 'drawn' ? 'pass' : 'draw' };

  const cards = me.hand.filter(c => ids.includes(c.id));
  const others = s.players.filter(p => p !== me && !p.out);
  const smallest = others.reduce((a, b) => (b.hand.length < a.hand.length ? b : a));
  const next = s.players[E.nextIndex(s)];

  const score = c => {
    let v = 10;
    const sameColor = me.hand.filter(h => h.color === c.color).length;
    if (level === 'medium') {
      if (c.color === 'wild') v -= 5;
      else if (!/^\d$/.test(c.value)) v += 4;
    } else {
      v += sameColor;
      const threat = next.hand.length <= 3;
      if (c.color === 'wild') v += threat ? 8 : -8;
      if (E.DRAW_VALUE[c.value]) v += threat ? 10 : 1;
      if (['skip', 'skipAll', 'reverse'].includes(c.value)) v += threat ? 6 : 3;
      if (c.value === 'discardAll') v += sameColor * 4;
      if (s.mode === 'nomercy' && c.value === '7') v += (me.hand.length - 1 - smallest.hand.length) * 3;
      if (s.mode === 'nomercy' && c.value === '0') {
        let i = s.turn;
        const n = s.players.length;
        do { i = (i - s.dir + n) % n; } while (s.players[i].out);
        v += (me.hand.length - 1 - s.players[i].hand.length) * 2;
      }
    }
    return v;
  };

  const card = level === 'easy' ? pick(cards) : cards.reduce((a, b) => (score(b) > score(a) ? b : a));
  const action = { type: 'play', cardId: card.id };
  if (card.color === 'wild') action.color = level === 'easy' ? pick(E.COLORS) : bestColor(me.hand, card);
  if (s.mode === 'nomercy' && card.value === '7') {
    action.target = (level === 'easy' ? pick(others) : smallest).id;
  }
  return action;
}

const callsUno = level => chance({ easy: 45, medium: 80, hard: 100 }[level]);
const catchesUno = level => chance({ easy: 10, medium: 50, hard: 90 }[level]);

module.exports = { chooseAction, callsUno, catchesUno };
