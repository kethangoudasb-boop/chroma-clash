'use strict';
// Real server, real WebSocket clients: create, join, host controls, play, reconnect.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const path = require('path');
const { randomBytes } = require('crypto');

const PORT = 3457;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function client(token = randomBytes(16).toString('hex')) {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const c = { ws, token, state: null, errors: [], left: null };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') c.state = m;
    if (m.t === 'error') c.errors.push(m.message);
    if (m.t === 'left') { c.left = m.reason; c.state = null; }
  };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  c.send = async m => { ws.send(JSON.stringify(m)); await sleep(60); };
  await c.send({ t: 'hello', token });
  return c;
}

test('rooms end to end', { skip: typeof WebSocket === 'undefined' && 'needs Node 22+' }, async t => {
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, HOST_GRACE: 200, AWAY_GRACE: 300, BOT_DELAY: 50 },
  });
  t.after(() => proc.kill());
  await new Promise(r => proc.stdout.once('data', r));

  const a = await client();
  await a.send({ t: 'create', mode: 'classic', limit: 3, name: 'Asha' });
  const code = a.state.room.code;
  assert.match(code, /^\d{6}$/);

  const b = await client();
  await b.send({ t: 'join', code: '000000', name: 'Ben' });
  assert.match(b.errors.at(-1), /No room/);
  await b.send({ t: 'join', code, name: 'Asha' });
  assert.strictEqual(b.state.room.members[1].name, 'Asha 2');
  await b.send({ t: 'start' });
  assert.match(b.errors.at(-1), /Only the host/);

  const c = await client();
  await c.send({ t: 'join', code, name: 'Cy' });
  const d = await client();
  await d.send({ t: 'join', code, name: 'Dee' });
  assert.match(d.errors.at(-1), /full/);
  await a.send({ t: 'kick', id: c.state.you });
  assert.match(c.left, /removed/);

  await a.send({ t: 'start' });
  assert.strictEqual(a.state.game.hand.length, 7);
  assert.strictEqual(b.state.game.hand.length, 7);
  await d.send({ t: 'join', code, name: 'Dee' });
  assert.match(d.errors.at(-1), /already started/);

  const all = [a, b];
  const waiting = all.find(x => x.state.game.turn !== x.state.you);
  await waiting.send({ t: 'move', action: { type: 'draw' } });
  assert.match(waiting.errors.at(-1), /not your turn/);
  const active = all.find(x => x !== waiting);
  await active.send({ t: 'move', action: { type: 'draw' } });
  assert.strictEqual(active.state.game.hand.length, 8);
  assert.strictEqual(waiting.state.game.players.find(p => p.id === active.state.you).count, 8);

  // Host drops: ownership moves, then the same token gets the same seat and hand back.
  const hand = a.state.game.hand.map(x => x.id);
  const seat = a.state.you;
  a.ws.close();
  await sleep(500);
  assert.strictEqual(b.state.room.hostId, b.state.you);
  const again = await client(a.token);
  assert.strictEqual(again.state.you, seat);
  if (again.state.game.turn === seat) assert.ok(again.state.game.hand.length >= 1);
  else assert.ok(again.state.game.hand.length >= hand.length - 1);

  await b.send({ t: 'close' });
  assert.match(again.left, /closed/);
  await d.send({ t: 'join', code, name: 'Dee' });
  assert.match(d.errors.at(-1), /No room/);

  await d.send({ t: 'solo', mode: 'nomercy', limit: 10, name: 'Dee', level: 'hard' });
  assert.strictEqual(d.state.game.players.length, 10);
  [b, c, d, again].forEach(x => x.ws.close());
});
