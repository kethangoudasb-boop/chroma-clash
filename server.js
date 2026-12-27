'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { randomInt, randomBytes } = require('crypto');
const E = require('./lib/engine');
const bots = require('./lib/bots');
const ws = require('./lib/ws');

const env = (name, fallback) => Number(process.env[name] ?? fallback);
const PORT = env('PORT', 3000);
const BOT_DELAY = env('BOT_DELAY', 1300);
const HOST_GRACE = env('HOST_GRACE', 10000);   // before host moves on
const AWAY_GRACE = env('AWAY_GRACE', 30000);   // before a bot covers a missing player's turn
const LOBBY_GRACE = env('LOBBY_GRACE', 60000); // before a missing player loses their lobby seat
const EMPTY_TTL = env('EMPTY_TTL', 180000);    // before a match with no humans is deleted
const TURN_TIME = env('TURN_TIME', 30000);    // then the server moves for you
const MAX_ROOMS = 2000;

const AVATARS = ['🦊', '🐼', '🐸', '🐙', '🦁', '🐯', '🐨', '🦄', '🐲', '🦉', '🐧', '🤖'];
const BOT_NAMES = ['Ada', 'Bolt', 'Cleo', 'Dash', 'Echo', 'Fizz', 'Gizmo', 'Hex', 'Iris', 'Juno'];
const LEVELS = ['easy', 'medium', 'hard'];
const REACTIONS = ['😂', '😱', '😈', '👏', '😭', '🔥',
  'HI 👋', 'GG', 'Nice!', 'Oops!', 'Hurry up!', 'No mercy!', 'Sorry!', 'Bye!'];

const rooms = new Map();    // code -> room
const sessions = new Map(); // secret token -> { code, id }

// ---------- static files (fixed list: no path traversal) ----------
const FILES = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
};
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') return res.end('ok');
  const file = FILES[url];
  if (!file) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(__dirname, 'public', file[0]), (err, data) => {
    if (err) { res.writeHead(500); return res.end('Server error'); }
    res.writeHead(200, {
      'Content-Type': `${file[1]}; charset=utf-8`,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
});

// ---------- helpers ----------
class UserError extends Error {}
const fail = m => { throw new UserError(m); };
const cleanName = n => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16) || 'Player';
const cleanAvatar = a => (AVATARS.includes(a) ? a : AVATARS[0]);
const cleanMode = m => (m === 'nomercy' ? 'nomercy' : 'classic');
const cleanLimit = n => (Number.isInteger(n) && n >= 2 && n <= 10 ? n : fail('Player limit must be 2 to 10.'));
const cleanLevel = l => (LEVELS.includes(l) ? l : 'medium');
const newId = () => randomBytes(6).toString('hex');
const humans = r => r.members.filter(m => !m.bot);

function newCode() {
  let code;
  do code = String(randomInt(100000, 1000000)); while (rooms.has(code));
  return code;
}

function uniqueName(room, name) {
  const taken = new Set(room.members.map(m => m.name.toLowerCase()));
  let out = name;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${name.slice(0, 13)} ${i}`;
  return out;
}

function addBot(room) {
  if (room.members.length >= room.limit) fail('The room is full.');
  const used = new Set(room.members.map(m => m.name));
  const base = BOT_NAMES.find(n => !used.has(`${n} (bot)`));
  room.members.push({ id: newId(), name: `${base} (bot)`, avatar: '🤖', bot: true });
}

function send(member, msg) { member.socket?.send(msg); }

// One countdown per human turn (and per step of it), kept across reconnects.
function arm(room) {
  const s = room.game;
  const m = s && s.phase !== 'over' && room.members.find(x => x.id === E.current(s).id);
  const key = m && !m.bot ? `${room.gameId}:${s.turnNo || 0}:${s.phase}` : null;
  if (key === room.turnKey) return;
  clearTimeout(room.turnTimer);
  room.turnKey = key;
  if (!key) return;
  room.deadline = Date.now() + TURN_TIME;
  room.turnTimer = setTimeout(() => timeUp(room, m.id), TURN_TIME);
}

function timeUp(room, id) {
  if (rooms.get(room.code) !== room || !room.game) return;
  // Nobody watching: start a fresh countdown when someone returns.
  if (!humans(room).some(m => m.socket)) { room.turnKey = null; return; }
  const s = room.game;
  let action = { type: 'draw' };
  if (s.phase === 'drawn' && s.mode === 'classic') action = { type: 'pass' };
  else if (s.phase !== 'play') action = bots.chooseAction(s, id, 'medium');
  act(room, id, action);
}

// Bots chime in, but not so often that it gets annoying.
function chatter(room) {
  const s = room.game;
  if (!s) return;
  if (room.talkGame !== room.gameId) { room.talkGame = room.gameId; room.talkSeq = 0; room.talkAt = 0; }
  const events = s.events.filter(e => e.seq > room.talkSeq);
  if (!events.length) return;
  room.talkSeq = events.at(-1).seq;
  if (Date.now() - room.talkAt < 5000 && s.phase !== 'over') return;
  const line = bots.banter(events, room.members.filter(m => m.bot).map(m => m.id));
  if (!line) return;
  room.talkAt = Date.now();
  setTimeout(() => {
    if (rooms.get(room.code) !== room) return;
    for (const m of humans(room)) send(m, { t: 'react', id: line[0], emoji: line[1], say: true });
  }, 700);
}

function broadcast(room) {
  arm(room);
  const members = room.members.map(m => ({
    id: m.id, name: m.name, avatar: m.avatar, bot: m.bot,
    connected: m.bot || !!m.socket, host: m.id === room.hostId,
  }));
  for (const m of humans(room)) {
    send(m, {
      t: 'state', you: m.id,
      room: {
        code: room.code, mode: room.mode, limit: room.limit, level: room.level,
        hostId: room.hostId, started: !!room.game, members,
      },
      game: room.game ? {
        id: room.gameId, ...E.viewFor(room.game, m.id),
        turnLeft: room.turnKey ? Math.max(0, room.deadline - Date.now()) : null, turnTime: TURN_TIME,
      } : null,
    });
  }
  chatter(room);
}

function closeRoom(room, reason) {
  clearTimeout(room.turnTimer);
  clearTimeout(room.botTimer);
  clearTimeout(room.catchTimer);
  clearTimeout(room.emptyTimer);
  clearTimeout(room.hostTimer);
  for (const m of humans(room)) {
    clearTimeout(m.awayTimer);
    sessions.delete(m.token);
    send(m, { t: 'left', reason });
    if (m.socket) m.socket.token = null;
  }
  rooms.delete(room.code);
}

function transferHost(room) {
  const next = humans(room).find(m => m.socket && m.id !== room.hostId);
  if (next) room.hostId = next.id;
}

function removeMember(room, member, reason) {
  clearTimeout(member.awayTimer);
  room.members.splice(room.members.indexOf(member), 1);
  if (!member.bot) {
    sessions.delete(member.token);
    send(member, { t: 'left', reason });
  }
  if (room.game) E.removePlayer(room.game, member.id);
  if (!humans(room).length) return closeRoom(room, 'Room closed.');
  if (room.hostId === member.id) {
    transferHost(room);
    if (room.hostId === member.id) room.hostId = humans(room)[0].id;
  }
  broadcast(room);
  schedule(room);
}

// ---------- bot and absent-player turns ----------
function schedule(room) {
  clearTimeout(room.botTimer);
  clearTimeout(room.catchTimer);
  const s = room.game;
  if (!s || s.phase === 'over') return;
  // Freeze while nobody is watching; resumes on reconnect.
  if (!humans(room).some(m => m.socket)) return;

  if (s.catchable) {
    const hunters = room.members.filter(m =>
      m.bot && m.id !== s.catchable && !E.byId(s, m.id)?.out);
    if (hunters.length && bots.catchesUno(room.level)) {
      room.catchTimer = setTimeout(() => act(room, hunters[0].id, { type: 'catch' }), BOT_DELAY * 1.6);
    }
  }

  const m = room.members.find(x => x.id === E.current(s).id);
  if (!m || !(m.bot || m.away)) return;
  const wait = BOT_DELAY * (s.catchable ? 2.2 : 1);
  room.botTimer = setTimeout(() => {
    const level = m.bot ? room.level : 'medium';
    const me = E.byId(s, m.id);
    const action = bots.chooseAction(s, m.id, level);
    if (action.type === 'play' && me.hand.length === 2 && !me.saidUno && bots.callsUno(level)) {
      act(room, m.id, { type: 'uno' }, true);
    }
    act(room, m.id, action);
  }, wait);
}

function act(room, id, action, quiet) {
  if (rooms.get(room.code) !== room || !room.game) return;
  try {
    E.applyAction(room.game, id, action);
  } catch (e) {
    if (!(e instanceof E.RuleError)) console.error(e);
    return;
  }
  if (quiet) return;
  broadcast(room);
  schedule(room);
}

function startGame(room, fillBots) {
  if (fillBots) while (room.members.length < room.limit) addBot(room);
  if (room.members.length < 2) fail('At least 2 players are needed to start.');
  if (humans(room).some(m => !m.socket)) fail('Wait for everyone to reconnect, or kick them.');
  room.game = E.createGame(room.mode, room.members);
  room.gameId = newId();
}

// ---------- message handling ----------
function join(socket, room, msg) {
  if (room.members.length >= room.limit) fail('That room is full.');
  const member = {
    id: newId(), token: socket.token, bot: false, socket, away: false,
    name: uniqueName(room, cleanName(msg.name)), avatar: cleanAvatar(msg.avatar),
  };
  room.members.push(member);
  sessions.set(socket.token, { code: room.code, id: member.id });
  return member;
}

function find(socket) {
  const ses = sessions.get(socket.token);
  const room = ses && rooms.get(ses.code);
  const me = room?.members.find(m => m.id === ses.id);
  return me ? { room, me } : {};
}

function handle(socket, msg) {
  if (msg.t === 'hello') {
    if (socket.token) return;
    if (typeof msg.token !== 'string' || !/^[a-f0-9]{32}$/.test(msg.token)) fail('Bad session. Reload the page.');
    socket.token = msg.token;
    const { room, me } = find(socket);
    if (!me) return socket.send({ t: 'welcome', resumed: false });
    // Same account in a second tab: the newest one takes over the seat.
    if (me.socket && me.socket !== socket) {
      me.socket.send({ t: 'replaced' });
      me.socket.token = null;
      me.socket.terminate();
    }
    me.socket = socket;
    me.away = false;
    clearTimeout(me.awayTimer);
    clearTimeout(room.emptyTimer);
    if (me.id === room.hostId) clearTimeout(room.hostTimer);
    socket.send({ t: 'welcome', resumed: true });
    broadcast(room);
    return schedule(room);
  }
  if (!socket.token) fail('Not connected yet.');
  let { room, me } = find(socket);

  if (msg.t === 'create' || msg.t === 'solo') {
    if (me) fail('Leave your current room first.');
    if (rooms.size >= MAX_ROOMS) fail('The server is busy. Try again shortly.');
    const limit = cleanLimit(msg.limit);
    room = {
      code: newCode(), mode: cleanMode(msg.mode), limit, level: cleanLevel(msg.level),
      members: [], hostId: null, game: null,
    };
    room.hostId = join(socket, room, msg).id;
    rooms.set(room.code, room);
    if (msg.t === 'solo') startGame(room, true);
    broadcast(room);
    return schedule(room);
  }
  if (msg.t === 'join') {
    if (me) fail('You are already in a room. Leave it first.');
    const code = String(msg.code ?? '');
    if (!/^\d{6}$/.test(code)) fail('Room codes are 6 digits.');
    const target = rooms.get(code);
    if (!target) fail('No room with that code.');
    if (target.game) fail('That match has already started.');
    join(socket, target, msg);
    clearTimeout(target.emptyTimer);
    return broadcast(target);
  }

  if (!me) return socket.send({ t: 'left', reason: 'That room no longer exists.' });
  const host = () => { if (me.id !== room.hostId) fail('Only the host can do that.'); };
  const lobby = () => { if (room.game) fail('The match has already started.'); };

  if (msg.t === 'say') {
    const text = String(msg.text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40);
    if (!text) return;
    if (Date.now() - (me.lastReact || 0) < 1200) fail('Slow down a little.');
    me.lastReact = Date.now();
    return humans(room).forEach(m => send(m, { t: 'react', id: me.id, emoji: text, say: true }));
  }
  if (msg.t === 'react') {
    if (!REACTIONS.includes(msg.emoji) || Date.now() - (me.lastReact || 0) < 1200) return;
    me.lastReact = Date.now();
    return humans(room).forEach(m => send(m, { t: 'react', id: me.id, emoji: msg.emoji }));
  }

  switch (msg.t) {
    case 'settings':
      host(); lobby();
      if (msg.limit !== undefined) {
        const limit = cleanLimit(msg.limit);
        if (limit < room.members.length) fail('Remove some players before lowering the limit.');
        room.limit = limit;
      }
      if (msg.mode !== undefined) room.mode = cleanMode(msg.mode);
      if (msg.level !== undefined) room.level = cleanLevel(msg.level);
      break;
    case 'addBot': host(); lobby(); addBot(room); break;
    case 'kick': {
      host();
      const target = room.members.find(m => m.id === msg.id);
      if (!target || target === me) fail('Player not found.');
      return removeMember(room, target, 'The host removed you.');
    }
    case 'start': host(); lobby(); startGame(room, !!msg.fillBots); break;
    case 'restart':
      host();
      if (!room.game) fail('There is no match to restart.');
      if (room.members.length < 2) fail('Not enough players. Return to the lobby.');
      startGame(room, false);
      break;
    case 'toLobby': host(); room.game = null; break;
    case 'close': host(); return closeRoom(room, 'The host closed the room.');
    case 'leave': return removeMember(room, me, 'You left the room.');
    case 'move':
      if (!room.game) fail('No match in progress.');
      E.applyAction(room.game, me.id, msg.action);
      break;
    default: fail('Unknown request.');
  }
  broadcast(room);
  schedule(room);
}

function disconnected(socket) {
  const { room, me } = find(socket);
  if (!me || me.socket !== socket) return;
  me.socket = null;
  if (me.id === room.hostId) {
    clearTimeout(room.hostTimer);
    room.hostTimer = setTimeout(() => { transferHost(room); broadcast(room); }, HOST_GRACE);
  }
  me.awayTimer = setTimeout(() => {
    if (!room.game) return removeMember(room, me, 'Disconnected for too long.');
    me.away = true;
    if (me.id === room.hostId) transferHost(room);
    broadcast(room);
    schedule(room);
  }, room.game ? AWAY_GRACE : LOBBY_GRACE);
  if (!humans(room).some(m => m.socket)) {
    clearTimeout(room.emptyTimer);
    room.emptyTimer = setTimeout(() => closeRoom(room, 'Room expired.'), room.game ? EMPTY_TTL : LOBBY_GRACE);
  }
  broadcast(room);
  schedule(room);
}

const sockets = new Set();
server.on('upgrade', (req, raw) => {
  if (req.url !== '/ws') return raw.destroy();
  const socket = ws.accept(req, raw);
  if (!socket) return;
  sockets.add(socket);
  let count = 0;
  const reset = setInterval(() => { count = 0; }, 1000);
  socket.on('message', text => {
    if (++count > 20) return socket.terminate();
    try {
      const msg = JSON.parse(text);
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') return socket.send({ t: 'pong' });
      handle(socket, msg);
    } catch (e) {
      const expected = e instanceof UserError || e instanceof E.RuleError;
      if (!expected) console.error(e);
      socket.send({ t: 'error', message: expected ? e.message : 'Something went wrong.' });
    }
  });
  socket.on('close', () => {
    clearInterval(reset);
    sockets.delete(socket);
    disconnected(socket);
  });
});

setInterval(() => {
  for (const s of sockets) {
    if (!s.alive) { s.terminate(); continue; }
    s.alive = false;
    s.ping();
  }
}, 15000).unref();

server.listen(PORT, () => console.log(`Chroma Clash running on http://localhost:${PORT}`));
