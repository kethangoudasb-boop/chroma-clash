'use strict';
const test = require('node:test');
const assert = require('node:assert');
const E = require('../lib/engine');
const bots = require('../lib/bots');

const players = n => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i }));
let id = 1000;
const C = (color, value) => ({ id: ++id, color, value });
function rig(mode, hands, top = C('red', '5')) {
  const s = E.createGame(mode, players(hands.length));
  hands.forEach((h, i) => { s.players[i].hand = h; });
  s.turn = 0; s.dir = 1; s.discard = [top]; s.color = top.color;
  return s;
}
const play = (s, p, card, extra) => E.applyAction(s, p, { type: 'play', cardId: card.id, ...extra });

test('deck sizes', () => {
  assert.strictEqual(E.buildDeck('classic', { n: 0 }).length, 108);
  assert.strictEqual(E.buildDeck('nomercy', { n: 0 }).length, 168);
});

test('rejects out-of-turn and mismatched cards', () => {
  const bad = C('blue', '9');
  const s = rig('classic', [[bad, C('red', '1')], [C('red', '2')]]);
  assert.throws(() => play(s, 'p1', s.players[1].hand[0]), /not your turn/);
  assert.throws(() => play(s, 'p0', bad), /cannot be played/);
  assert.throws(() => play(s, 'p0', C('red', '3')), /do not hold/);
});

test('classic +2 hits and skips; +4 needs no matching color', () => {
  const d = C('red', 'draw2');
  const s = rig('classic', [[d, C('red', '1')], [C('red', 'draw2')], [C('red', '2')]]);
  play(s, 'p0', d);
  assert.strictEqual(s.players[1].hand.length, 3);
  assert.strictEqual(E.current(s).id, 'p2');
  const w = C('wild', 'wild4');
  const t = rig('classic', [[w, C('red', '1')], [C('red', '2')]]);
  assert.throws(() => play(t, 'p0', w, { color: 'blue' }), /cannot be played/);
});

test('no mercy stacking only goes up', () => {
  const a = C('red', 'draw4'), low = C('red', 'draw2'), high = C('wild', 'draw6');
  const s = rig('nomercy', [[a, C('red', '1')], [low, high, C('red', '1')], [C('red', '2')]]);
  play(s, 'p0', a);
  assert.throws(() => play(s, 'p1', low), /cannot be played/);
  play(s, 'p1', high, { color: 'blue' });
  assert.strictEqual(s.stack, 10);
  E.applyAction(s, 'p2', { type: 'draw' });
  assert.strictEqual(s.players[2].hand.length, 11);
  assert.strictEqual(E.current(s).id, 'p0');
});

test('mercy rule eliminates at 25 and last player wins', () => {
  const s = rig('nomercy', [[C('wild', 'draw10'), C('red', '1')], Array.from({ length: 20 }, () => C('blue', '1'))]);
  play(s, 'p0', s.players[0].hand[0], { color: 'red' });
  E.applyAction(s, 'p1', { type: 'draw' });
  assert.ok(s.players[1].out);
  assert.strictEqual(s.winner, 'p0');
});

test('7 swaps, 0 rotates, discard all, skip everyone', () => {
  let seven = C('red', '7');
  let s = rig('nomercy', [[seven, C('red', '1'), C('red', '2')], [C('blue', '1')], [C('green', '1')]]);
  play(s, 'p0', seven, { target: 'p2' });
  assert.strictEqual(s.players[0].hand[0].color, 'green');
  const zero = C('red', '0');
  s = rig('nomercy', [[zero, C('red', '1')], [C('blue', '1')], [C('green', '1')]]);
  play(s, 'p0', zero);
  assert.strictEqual(s.players[1].hand[0].color, 'red');
  assert.strictEqual(s.players[0].hand[0].color, 'green');
  const dump = C('red', 'discardAll');
  s = rig('nomercy', [[dump, C('red', '1'), C('red', '2'), C('blue', '3')], [C('blue', '1')]]);
  play(s, 'p0', dump);
  assert.strictEqual(s.players[0].hand.length, 1);
  const all = C('red', 'skipAll');
  s = rig('nomercy', [[all, C('red', '1')], [C('blue', '1')], [C('green', '1')]]);
  play(s, 'p0', all);
  assert.strictEqual(E.current(s).id, 'p0');
});

test('color roulette draws until the color', () => {
  const r = C('wild', 'roulette');
  const s = rig('nomercy', [[r, C('red', '1')], [C('blue', '1')]]);
  play(s, 'p0', r);
  E.applyAction(s, 'p1', { type: 'roulette', color: 'green' });
  assert.strictEqual(s.players[1].hand.at(-1).color, 'green');
  assert.strictEqual(E.current(s).id, 'p0');
});

test('forgetting UNO can be caught', () => {
  const a = C('red', '1');
  const s = rig('classic', [[a, C('red', '2')], [C('blue', '1'), C('blue', '2')]]);
  play(s, 'p0', a);
  E.applyAction(s, 'p1', { type: 'catch' });
  assert.strictEqual(s.players[0].hand.length, 3);
});

test('views never leak other hands or the deck', () => {
  const s = E.createGame('classic', players(3));
  const v = E.viewFor(s, 'p0');
  assert.strictEqual(v.deck, undefined);
  assert.ok(v.players.every(p => p.hand === undefined));
});

test('thousands of bot matches finish', () => {
  for (const mode of ['classic', 'nomercy']) {
    for (let n = 2; n <= 10; n++) {
      for (let g = 0; g < 150; g++) {
        const s = E.createGame(mode, players(n));
        const level = ['easy', 'medium', 'hard'][g % 3];
        let moves = 0;
        while (s.phase !== 'over') {
          E.applyAction(s, E.current(s).id, bots.chooseAction(s, E.current(s).id, level));
          assert.ok(++moves < 20000, `stuck: ${mode} ${n}p`);
          if (mode === 'nomercy') assert.ok(s.players.every(p => p.hand.length < 25));
        }
      }
    }
  }
});
