'use strict';
const $ = s => document.querySelector(s);
const app = $('#app');
const modal = $('#modal');
const COLORS = ['red', 'yellow', 'green', 'blue'];
const AVATARS = ['🦊', '🐼', '🐸', '🐙', '🦁', '🐯', '🐨', '🦄', '🐲', '🦉', '🐧', '🤖'];
const SHAPE = { red: '●', yellow: '▲', green: '■', blue: '◆', wild: '★' };

// ---------- storage (safe when blocked) ----------
const load = (k, d) => { try { return JSON.parse(localStorage.getItem('cc_' + k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem('cc_' + k, JSON.stringify(v)); } catch { /* private mode */ } };
const prefs = load('prefs', { name: '', avatar: AVATARS[0], muted: false, calm: false, level: 'medium' });
let token = load('token', null);
if (!token) {
  token = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  save('token', token);
}
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

// ---------- sound (synthesised, no files) ----------
let audio;
function tone(freqs, step = 0.08, type = 'triangle') {
  if (prefs.muted) return;
  try {
    audio ||= new AudioContext();
    audio.resume();
    freqs.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * step;
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + 0.16);
    });
  } catch { /* no audio */ }
}
const SOUNDS = {
  play: [440, 660], draw: [260, 220], skip: [500, 300], reverse: [350, 520, 350], uno: [660, 880, 1100],
  catch: [800, 300, 200], swap: [400, 600, 400, 600], rotate: [300, 400, 500, 600], elim: [300, 220, 150],
  win: [523, 659, 784, 1047, 1319], roulette: [300, 500, 300, 500, 700], turn: [880, 1175],
};

// ---------- connection ----------
let sock, ready = false, state = null, retry = 500, pending = [], replaced = false;
function connect() {
  sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  sock.onopen = () => sock.send(JSON.stringify({ t: 'hello', token }));
  sock.onmessage = e => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    onMessage(msg);
  };
  sock.onclose = () => {
    ready = false;
    setConn(false, replaced ? 'Opened in another tab' : 'Reconnecting…');
    if (replaced) return;
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 8000);
  };
}
function setConn(on, text) {
  $('#conn').className = 'conn' + (on ? '' : ' off');
  $('#conn').textContent = text;
}
function send(msg) {
  if (ready && sock.readyState === 1) sock.send(JSON.stringify(msg));
  else { toast('Not connected yet. Retrying…'); }
}
const move = action => send({ t: 'move', action });
setInterval(() => { if (ready) send({ t: 'ping' }); }, 25000);

function onMessage(msg) {
  if (msg.t === 'welcome') {
    ready = true; retry = 500;
    setConn(true, 'Online');
    if (!msg.resumed && state) { state = null; toast('Your room is no longer available.'); render(); }
    pending.splice(0).forEach(send);
  } else if (msg.t === 'state') onState(msg);
  else if (msg.t === 'left') { state = null; modal.close(); toast(msg.reason); render(); }
  else if (msg.t === 'error') toast(msg.message);
  else if (msg.t === 'react') bubble(msg.id, msg.emoji, msg.say);
  else if (msg.t === 'replaced') replaced = true;
}

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

// ---------- state changes: sounds, effects, stats ----------
let deadline = 0;
setInterval(tick, 250);
function tick() {
  const box = $('.timer');
  if (!box) return;
  const left = Math.max(0, deadline - Date.now());
  box.style.visibility = deadline ? 'visible' : 'hidden';
  box.firstElementChild.style.width = `${100 * left / state.game.turnTime}%`;
  box.lastElementChild.textContent = `${Math.ceil(left / 1000)}s`;
  box.classList.toggle('low', left < 8000);
}
let lastSeq = 0, lastGame = null, wasTurn = false, selected = null, seen = new Set();
function onState(msg) {
  const g = msg.game;
  const before = state?.game;
  state = msg;
  deadline = g?.turnLeft != null ? Date.now() + g.turnLeft : 0;
  if (!g) { lastGame = null; if (before) modal.close(); return render(); }
  const fresh = g.id !== lastGame;
  if (fresh) { lastGame = g.id; lastSeq = before ? 0 : g.events.at(-1)?.seq ?? 0; seen = new Set(); wasTurn = false; modal.close(); }
  const events = g.events.filter(e => e.seq > lastSeq);
  lastSeq = g.events.at(-1)?.seq ?? lastSeq;
  for (const e of events) if (SOUNDS[e.type]) tone(SOUNDS[e.type]);

  // Where did the played card come from?
  const play = events.filter(e => e.type === 'play').at(-1);
  let from = null;
  if (play) {
    const src = play.player === msg.you ? $(`.hand [data-id="${play.card.id}"]`) : $(`[data-p="${play.player}"]`);
    from = src?.getBoundingClientRect();
  }
  if (selected && !g.playable.includes(selected)) selected = null;
  const mine = g.turn === msg.you && g.phase !== 'over';
  if (mine && !wasTurn) {
    tone(SOUNDS.turn, 0.12, 'sine');
    navigator.vibrate?.(60);
    // Wait for any action banner to clear first.
    if (!prefs.calm) setTimeout(() => { if (state?.game?.turn === state.you) splash('YOUR TURN!'); }, events.some(e => e.type === 'play') ? 700 : 100);
  }
  if (!mine) { if (modal.dataset.kind === 'pick') modal.close(); }
  wasTurn = mine;
  const old = positions();
  render();
  glide(old);
  if (from) fly(play.card, from);
  effects(events, msg.you);
  if (g.phase === 'over') gameOver();
  else if (mine && g.phase === 'roulette' && !modal.open) {
    pickColor('Color Roulette: pick a color. You draw until it appears.', color => move({ type: 'roulette', color }), false);
  }
}

function fly(card, from) {
  const pile = $('.table .pile');
  if (!pile || prefs.calm) return;
  const to = pile.getBoundingClientRect();
  const el = document.createElement('div');
  el.innerHTML = cardHTML(card);
  const c = el.firstElementChild;
  c.classList.add('fly');
  c.style.left = '0';
  c.style.setProperty('--w', to.width + 'px');
  c.style.transform = `translate(${from.left}px, ${from.top}px) rotate(-20deg)`;
  $('#fx').append(c);
  c.getBoundingClientRect();
  c.style.transform = `translate(${to.left}px, ${to.top}px)`;
  setTimeout(() => c.remove(), 380);
}

const positions = () => new Map([...app.querySelectorAll('.hand .card')].map(c => [c.dataset.id, c.getBoundingClientRect().left]));
function glide(old) {
  if (prefs.calm) return;
  let fresh = 0;
  const deck = $('.deck')?.getBoundingClientRect();
  app.querySelectorAll('.hand .card').forEach(c => {
    const now = c.getBoundingClientRect();
    const was = old.get(c.dataset.id);
    if (was !== undefined) {
      if (Math.abs(was - now.left) > 1) c.animate([{ translate: `${was - now.left}px 0` }, { translate: '0 0' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
    } else if (deck) {
      c.animate([{ translate: `${deck.left - now.left}px ${deck.top - now.top}px`, scale: .6, opacity: 0 }, { translate: '0 0', scale: 1, opacity: 1 }],
        { duration: 420, delay: Math.min(fresh++, 10) * 70, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'backwards' });
    }
  });
}

function splash(text, color) {
  const el = document.createElement('div');
  el.className = 'splash';
  el.textContent = text;
  el.style.color = `var(--${color || 'yellow'})`;
  $('#fx').append(el);
  setTimeout(() => el.remove(), 900);
}
function effects(events, you) {
  if (prefs.calm) return;
  const BIG = { draw2: '+2', draw4: '+4', wild4: '+4', rev4: '+4', draw6: '+6', draw10: '+10', skip: 'SKIP!', skipAll: 'SKIP ALL!', reverse: 'REVERSE!', discardAll: 'DUMP!', roulette: 'ROULETTE!' };
  for (const e of events) {
    if (e.type === 'play' && BIG[e.card.value]) splash(BIG[e.card.value], state.game.color);
    if (e.type === 'uno') splash('LAST CARD!');
    if (e.type === 'catch') splash('CAUGHT!', 'red');
    if (e.type === 'swap') splash('SWAP!', 'green');
    if (e.type === 'rotate') splash('PASS IT ON!', 'blue');
    if (e.type === 'elim') splash('OUT!', 'red');
    if (e.type === 'draw' && e.count >= 4) {
      app.animate([0, -9, 8, -6, 4, 0].map(x => ({ transform: `translateX(${x}px)` })), 380);
      if (e.player === you) navigator.vibrate?.([80, 40, 80]);
    }
  }
}
const PHRASES = ['HI 👋', 'GG', 'Nice!', 'Oops!', 'Hurry up!', 'No mercy!', 'Sorry!', 'Bye!'];
let chatOpen = false;
const chatPanel = () => `<div class="chat ${chatOpen ? '' : 'shut'}">${PHRASES.map(t => `<button data-act="react" data-val="${t}">${t}</button>`).join('')}<button class="primary" data-act="typeMsg">✏️ Type message</button></div>`;
function bubble(id, emoji, typed) {
  const say = typed || PHRASES.includes(emoji);
  const at = (id === state?.you && $('.hand')) || $(`[data-p="${CSS.escape(id)}"]`);
  if (!at) return;
  const box = at.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = say ? 'bubble say' : 'bubble';
  el.textContent = emoji;
  el.style.left = `${Math.min(innerWidth - 60, Math.max(60, box.left + box.width / 2))}px`;
  el.style.top = `${box.top + (id === state.you && state.game ? 0 : box.height / 2)}px`;
  $('#fx').append(el);
  tone([700, 900]);
  setTimeout(() => el.remove(), say ? 2600 : 1600);
}

function record(g, you) {
  const history = load('history', []);
  if (history.some(h => h.id === g.id)) return;
  history.unshift({
    id: g.id, date: new Date().toISOString(), mode: g.mode, won: g.winner === you,
    winner: g.players.find(p => p.id === g.winner)?.name ?? '?', players: g.players.length,
  });
  save('history', history.slice(0, 50));
  const s = load('stats', { played: 0, won: 0, streak: 0, best: 0, classic: 0, nomercy: 0 });
  s.played++; s[g.mode]++;
  if (g.winner === you) { s.won++; s.streak++; s.best = Math.max(s.best, s.streak); } else s.streak = 0;
  save('stats', s);
}

let overShown = null;
function gameOver() {
  const g = state.game;
  record(g, state.you);
  if (overShown === g.id) return;
  overShown = g.id;
  const won = g.winner === state.you;
  if (won && !prefs.calm) confetti();
  setTimeout(showResult, 500);
}
function showResult() {
  if (!state?.game || state.game.phase !== 'over') return;
  const g = state.game, host = state.room.hostId === state.you;
  const name = g.players.find(p => p.id === g.winner)?.name;
  open(`<h2>${g.winner === state.you ? '🏆 You win!' : `${esc(name)} wins`}</h2>
    <table>${g.players.map(p => `<tr><td>${esc(p.name)}</td><td>${p.id === g.winner ? '🏆' : p.out ? 'out' : p.count + ' cards'}</td></tr>`).join('')}</table>
    ${host ? '<button class="primary" data-act="restart">Play again</button><button data-act="toLobby">Back to lobby</button>'
      : '<p class="dim">Waiting for the host to start another match.</p>'}
    <button class="danger" data-act="leave">Leave room</button>`, 'result');
}
function confetti() {
  for (let i = 0; i < 90; i++) {
    const s = document.createElement('span');
    s.style.cssText = `left:${Math.random() * 100}%;background:var(--${COLORS[i % 4]});animation-delay:${Math.random()}s`;
    $('#fx').append(s);
    setTimeout(() => s.remove(), 3800);
  }
}

// ---------- rendering ----------
const FACE = { skip: '⊘', reverse: '⇄', draw2: '+2', draw4: '+4', wild4: '+4', rev4: '⇄+4', draw6: '+6', draw10: '+10', wild: 'WILD', discardAll: 'DUMP ALL', skipAll: 'SKIP ALL', roulette: 'ROU LETTE' };
function cardHTML(c, extra = '', tag = 'div') {
  const face = FACE[c.value] || c.value;
  const small = face.length > 3 ? 'small' : '';
  const corner = SHAPE[c.color];
  return `<${tag} class="card ${c.color} ${extra}" data-id="${c.id}" aria-label="${c.color} ${c.value}"><i>${corner}</i><b class="${small}">${face}</b><i>${corner}</i></${tag}>`;
}

function render() {
  if (!state) return renderMenu();
  if (!state.game) return renderLobby();
  renderGame();
}

function renderMenu() {
  lastGame = null;
  document.body.dataset.color = '';
  const demo = [['red', '7'], ['yellow', 'reverse'], ['wild', 'wild'], ['green', 'draw2'], ['blue', 'skip']];
  app.innerHTML = `<section class="hero"><h1>CHROMA <em>CLASH</em></h1>
    <p class="dim">The color-matching card battle for 2–10 players</p>
    <div class="fan">${demo.map((d, i) => cardHTML({ id: 'd' + i, color: d[0], value: d[1] }).replace('class="', `style="rotate:${(i - 2) * 9}deg;animation-delay:${i * .2}s" class="`)).join('')}</div></section>
    <nav class="menu">
      <button class="primary big" data-act="setup" data-mode="classic">Play Classic</button>
      <button class="alt big" data-act="setup" data-mode="nomercy">Play No Mercy</button>
      <button data-act="setup" data-kind="create">Create Room</button>
      <button data-act="joinForm">Join Room</button>
      <button data-act="setup" data-kind="solo">Play Against Bots</button>
      <button data-act="rules">Rules</button>
      <button data-act="stats">Stats &amp; History</button>
      <button data-act="settings">Settings</button>
    </nav>`;
}

function renderLobby() {
  const { room, you } = state;
  const host = room.hostId === you;
  const hostName = room.members.find(m => m.host)?.name ?? '';
  const seats = room.members.map(m => `<div class="seat" data-p="${m.id}"><span class="avatar">${m.avatar}</span>
    <span class="name">${esc(m.name)}${m.id === you ? ' (you)' : ''}${m.host ? ' 👑' : ''}</span>
    <span class="dim">${m.connected ? '' : 'offline'}</span>
    ${host && m.id !== you ? `<button class="icon danger" data-act="kick" data-id="${m.id}" aria-label="Kick ${esc(m.name)}">✕</button>` : ''}</div>`).join('')
    + Array.from({ length: room.limit - room.members.length }, () => '<div class="seat empty">Waiting for a player…</div>').join('');
  const fill = $('#fill')?.checked;
  document.body.dataset.color = '';
  const entering = !app.querySelector('.lobby');
  app.innerHTML = `<div class="lobby ${entering ? 'enter' : ''}">
    <section class="panel stack" style="text-align:center">
      <span class="dim">Room code</span><div class="code">${room.code}</div>
      <div class="row"><button class="grow" data-act="copy">Copy code</button><button class="grow alt" data-act="share">Share invite</button></div>
      <p class="dim">Host: 👑 ${esc(hostName)}</p>
      <label>Game mode${chips('mode', [['classic', 'Classic'], ['nomercy', 'No Mercy']], room.mode, host, 'set')}</label>
      <label>Player limit${chips('limit', range(), room.limit, host, 'set')}</label>
      <label>Bot difficulty${chips('level', [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']], room.level, host, 'set')}</label>
    </section>
    <section class="panel stack">
      <div class="row"><h2 class="grow">Players</h2><span class="pill">${room.members.length}/${room.limit}</span></div>
      ${seats}
      <button data-act="chat">💬 Chat</button>${chatPanel()}
      ${host ? `<button data-act="addBot" ${room.members.length >= room.limit ? 'disabled' : ''}>+ Add bot</button>
        <label class="check"><input type="checkbox" id="fill" ${fill ? 'checked' : ''}> Fill empty seats with bots at start</label>
        <button class="primary" data-act="start">Start game</button>
        <button class="danger" data-act="close">Close room</button>`
      : '<p class="dim">Waiting for the host to start…</p><button class="danger" data-act="leave">Leave lobby</button>'}
    </section></div>`;
}

const range = () => [2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => [n, n]);
function chips(key, options, value, enabled, act) {
  return `<div class="chips">${options.map(([v, l]) => `<button type="button" class="${v === value ? 'on' : ''}" data-act="${act}" data-key="${key}" data-val="${v}" ${enabled ? '' : 'disabled'}>${l}</button>`).join('')}</div>`;
}

function renderGame() {
  endDrag();
  const { game: g, room, you } = state;
  const n = g.players.length;
  const at = Math.max(0, g.players.findIndex(p => p.id === you));
  const others = Array.from({ length: n - 1 }, (_, i) => g.players[(at + i + 1) % n]);
  const me = g.players[at];
  const turnName = g.players.find(p => p.id === g.turn)?.name;
  const mine = g.turn === you && g.phase !== 'over';
  const member = id => room.members.find(m => m.id === id);
  const status = g.phase === 'over' ? 'Match over' : me.out ? `You're eliminated. ${turnName} is playing.`
    : !mine ? `${turnName}'s turn` : g.phase === 'roulette' ? 'Your turn: pick a roulette color'
    : g.stack ? `Stack a draw card or take ${g.stack}` : g.phase === 'drawn' ? 'Play the card you drew' + (g.mode === 'classic' ? ' or pass' : '')
    : g.playable.length ? 'Your turn!' : 'No match. Draw a card.';
  let after = g.players.findIndex(p => p.id === g.turn);
  do after = (after + g.dir + n) % n; while (g.players[after].out);
  const next = g.phase === 'over' ? null : g.players[after];
  const scroll = $('.hand')?.scrollLeft ?? 0;
  const oppScroll = $('.opponents')?.scrollLeft ?? 0;
  const canUno = !me.out && !g.saidUno && g.phase !== 'over' && (g.hand.length === 1 || (g.hand.length === 2 && mine));
  const changedTop = app.dataset.top !== String(g.top.id);
  app.dataset.top = g.top.id;

  document.body.dataset.color = g.color ?? '';
  app.innerHTML = `<div class="game"><div class="opponents">${others.map(p => {
    const m = member(p.id);
    return `<div class="opp ${p.id === g.turn ? 'turn' : ''} ${p.out ? 'out' : ''}" data-p="${p.id}">
      <span class="avatar">${m?.avatar ?? '👋'}</span><div class="name">${esc(p.name)}</div>
      ${p.id === next?.id ? '<span class="next">NEXT</span>' : ''}
      <div class="count">${p.out ? 'OUT' : `🂠 ${p.count}`}${p.saidUno && p.count === 1 ? ' · last!' : ''}</div>
      ${m && !m.connected ? '<div class="dim">offline</div>' : ''}
      ${room.hostId === you && m && !m.bot && g.phase !== 'over' ? `<button class="icon danger" data-act="kick" data-id="${p.id}" aria-label="Kick">✕</button>` : ''}</div>`;
  }).join('')}</div>
  <div class="status ${mine ? 'mine' : ''}" aria-live="polite">${esc(status)}</div>
  <div class="timer"><span></span><small></small></div>
  <div class="upnext">${next ? `Next: ${next.id === you ? 'you' : esc(next.name)}` : ''}</div>
  <div class="mid"><div class="table">
    <button class="card back deck" data-act="draw" aria-label="Draw pile" ${mine && g.phase === 'play' ? '' : 'disabled'}><b class="small">DRAW</b></button>
    ${cardHTML(g.top, 'pile' + (changedTop ? ' pop' : ''))}
  </div>
  <div class="meta">
    <span class="pill ${g.color ?? ''}">${g.color ? `${SHAPE[g.color]} ${g.color}` : 'choosing color'}</span>
    <span class="pill">${g.dir === 1 ? '↻ clockwise' : '↺ counter'}</span>
    <span class="pill">${g.mode === 'nomercy' ? 'No Mercy' : 'Classic'}</span>
    <span class="pill">Room ${room.code}</span>
    ${g.stack ? `<span class="pill warn">+${g.stack} stacked</span>` : ''}
  </div>
  <div class="feed">${g.events.slice(-3).map(e => `<div>${esc(e.text)}</div>`).join('')}</div>
  </div>
  ${chatPanel()}
  <div class="reacts"><button class="chatbtn" data-act="chat">💬 Chat</button>${['😂', '😱', '😈', '👏', '😭', '🔥'].map(e => `<button data-act="react" data-val="${e}" aria-label="React ${e}">${e}</button>`).join('')}</div>
  <div class="actions">
    ${g.phase === 'drawn' && mine && g.mode === 'classic' ? '<button data-act="pass">Pass</button>' : ''}
    <button class="uno ${canUno ? 'ready' : ''}" data-act="uno" ${canUno ? '' : 'disabled'}>LAST CARD!</button>
    ${g.catchable && g.catchable !== you && !me.out ? '<button class="primary" data-act="catch">Catch!</button>' : ''}
    ${g.phase === 'over' ? '<button data-act="result">Results</button>' : ''}
    ${room.hostId === you ? '<button data-act="askRestart">Restart</button>' : ''}
    <button class="danger" data-act="askLeave">Leave</button>
  </div>
  <div class="hand">${g.hand.slice().sort(sortCards).map(c => {
    const can = g.playable.includes(c.id);
    const cls = [can ? 'can' : mine ? 'no' : '', selected === c.id ? 'sel' : '', ''].join(' ');
    return cardHTML(c, cls, 'button').replace('<button', `<button data-act="card"`);
  }).join('')}</div>
  <p class="dim" style="text-align:center">${g.hand.length} card${g.hand.length === 1 ? '' : 's'} in your hand${g.mode === 'nomercy' ? ' · out at 25' : ''}</p></div>`;
  g.hand.forEach(c => seen.add(c.id));
  tick();
  $('.hand').scrollLeft = scroll;
  $('.opponents').scrollLeft = oppScroll;
  const active = $('.opp.turn');
  if (active) {
    const box = $('.opponents');
    box.scrollTo({ left: active.offsetLeft - box.offsetLeft - box.clientWidth / 2 + active.clientWidth / 2 });
  }
}
const order = ['red', 'yellow', 'green', 'blue', 'wild'];
const sortCards = (a, b) => order.indexOf(a.color) - order.indexOf(b.color) || a.value.localeCompare(b.value, undefined, { numeric: true });

// ---------- dialogs ----------
function open(html, kind = '', closable = true) {
  modal.dataset.kind = kind;
  modal.dataset.locked = closable ? '' : '1';
  modal.innerHTML = `<div class="stack">${html}${closable ? '<button data-act="closeModal">Close</button>' : ''}</div>`;
  if (!modal.open) modal.showModal();
}
modal.addEventListener('cancel', e => { if (modal.dataset.locked) e.preventDefault(); });

let picked = null;
function pickColor(title, done, closable = true) {
  picked = done;
  open(`<h2>${title}</h2><div class="swatches">${COLORS.map(c => `<button class="${c}" data-act="color" data-val="${c}">${SHAPE[c]} ${c}</button>`).join('')}</div>`, 'pick', closable);
}
function pickTarget(done) {
  picked = done;
  const g = state.game;
  open(`<h2>Swap hands with…</h2>${g.players.filter(p => p.id !== state.you && !p.out)
    .map(p => `<button data-act="target" data-val="${p.id}">${esc(p.name)} · ${p.count} cards</button>`).join('')}`, 'pick');
}

const identity = () => `<label>Your name<input id="name" maxlength="16" value="${esc(prefs.name)}" placeholder="Player" autocomplete="nickname"></label>
  <label>Avatar${chips('avatar', AVATARS.map(a => [a, a]), prefs.avatar, true, 'pref')}</label>`;
function readName() { const el = $('#name'); if (el) { prefs.name = el.value.trim(); save('prefs', prefs); } }
const who = () => ({ name: prefs.name, avatar: prefs.avatar });

let setup = { mode: 'classic', limit: 4, kind: '' };
function showSetup() {
  const title = setup.kind === 'create' ? 'Create a room' : setup.kind === 'solo' ? 'Play against bots' : `Play ${setup.mode === 'classic' ? 'Classic' : 'No Mercy'}`;
  open(`<h2>${title}</h2>${identity()}
    <label>Game mode${chips('mode', [['classic', 'Classic'], ['nomercy', 'No Mercy']], setup.mode, true, 'opt')}</label>
    <label>Players${chips('limit', range(), setup.limit, true, 'opt')}</label>
    <label>Bot difficulty${chips('level', [['easy', 'Easy'], ['medium', 'Medium'], ['hard', 'Hard']], prefs.level, true, 'pref')}</label>
    ${setup.kind !== 'solo' ? '<button class="primary" data-act="create">Create room &amp; invite friends</button>' : ''}
    ${setup.kind !== 'create' ? '<button class="alt" data-act="solo">Play bots now</button>' : ''}`, 'setup');
}
function showJoin(code = '') {
  open(`<h2>Join a room</h2>${identity()}
    <label>6-digit room code<input id="code" inputmode="numeric" maxlength="6" value="${esc(code)}" placeholder="123456" autocomplete="off"></label>
    <button class="primary" data-act="join">Join</button>`, 'join');
}

const RULES = `<h2>Rules</h2>
<p><b>To play:</b> drag a card up from your hand and let go.</p>
<p><b>Turns:</b> you have 30 seconds. If time runs out, the game draws or passes for you.</p>
<p><b>Goal:</b> empty your hand first. Match the top card by color, number or symbol, or play a wild. Press LAST CARD! when you play down to one card; if someone presses Catch before the next player moves, you draw 2.</p>
<h3>Classic (108 cards)</h3><ul>
<li>Skip, Reverse (acts as Skip with 2 players), +2, Wild, Wild +4.</li>
<li>Wild +4 is only allowed when you hold no card of the current color.</li>
<li>No stacking. If you can't play, draw one; you may play it or pass.</li></ul>
<h3>No Mercy (168 cards)</h3><ul>
<li>Draw cards stack: answer with an equal or higher draw card of any color, or take the whole total and lose your turn.</li>
<li>Can't play? Draw until you can, then play that card.</li>
<li>7: swap hands with a player. 0: everyone passes their hand on.</li>
<li>Discard All dumps every card of that color. Skip Everyone gives you another turn.</li>
<li>Wild Reverse +4, +6, +10. Color Roulette: the next player picks a color and draws until it shows.</li>
<li>Mercy rule: reach 25 cards and you're out. Last player standing also wins.</li></ul>`;

function showStats() {
  const s = load('stats', { played: 0, won: 0, streak: 0, best: 0, classic: 0, nomercy: 0 });
  const h = load('history', []);
  open(`<h2>Statistics</h2><table>
    <tr><td>Matches</td><td>${s.played}</td></tr><tr><td>Wins</td><td>${s.won} (${s.played ? Math.round(100 * s.won / s.played) : 0}%)</td></tr>
    <tr><td>Current / best streak</td><td>${s.streak} / ${s.best}</td></tr><tr><td>Classic / No Mercy</td><td>${s.classic} / ${s.nomercy}</td></tr></table>
    <h2>Match history</h2>${h.length ? `<table>${h.map(m => `<tr><td>${esc(new Date(m.date).toLocaleDateString())}</td><td>${m.mode === 'nomercy' ? 'No Mercy' : 'Classic'} · ${Number(m.players)}p</td><td>${m.won ? '🏆 Won' : esc(m.winner) + ' won'}</td></tr>`).join('')}</table>` : '<p class="dim">No matches yet.</p>'}
    <p class="dim">Saved on this device only.</p>`);
}
function showSettings() {
  open(`<h2>Settings</h2>${identity()}
    <label class="check"><input type="checkbox" data-set="muted" ${prefs.muted ? 'checked' : ''}> Mute sounds</label>
    <label class="check"><input type="checkbox" data-set="calm" ${prefs.calm ? 'checked' : ''}> Reduce animations</label>`, 'settings');
}
function applyPrefs() {
  $('#mute').textContent = prefs.muted ? '🔇' : '🔊';
  document.body.classList.toggle('calm', prefs.calm);
}

// ---------- playing: drag a card up and let go ----------
function playCard(id) {
  const g = state.game;
  if (!g?.playable.includes(id)) return toast(g?.turn !== state.you ? "It's not your turn." : "That card doesn't match.");
  const card = g.hand.find(c => c.id === id);
  const action = { type: 'play', cardId: id };
  if (card.color === 'wild' && card.value !== 'roulette') pickColor('Choose a color', color => move({ ...action, color }));
  else if (g.mode === 'nomercy' && card.value === '7' && g.hand.length > 1) pickTarget(target => move({ ...action, target }));
  else move(action);
}

const PULL = 70; // how far up, in pixels, counts as playing the card
let drag = null;
function endDrag() {
  if (!drag) return;
  drag.ghost?.remove();
  drag.el.style.opacity = '';
  drag = null;
}
app.addEventListener('pointerdown', e => {
  const el = e.target.closest('.hand .card');
  if (!el || e.button !== 0) return;
  endDrag();
  drag = { el, id: Number(el.dataset.id), pointer: e.pointerId, x: e.clientX, y: e.clientY, ghost: null };
});
window.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pointer) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.ghost) {
    if (-dy < 10 || -dy < Math.abs(dx) * 0.6) return; // sideways is scrolling
    const box = drag.el.getBoundingClientRect();
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('ghost');
    ghost.removeAttribute('data-act');
    ghost.style.left = `${box.left}px`;
    ghost.style.top = `${box.top}px`;
    $('#fx').append(ghost);
    drag.ghost = ghost;
    drag.el.style.opacity = '.25';
  }
  drag.ghost.style.translate = `${dx}px ${dy}px`;
  drag.ghost.classList.toggle('armed', -dy >= PULL);
});
window.addEventListener('pointerup', e => {
  if (!drag || e.pointerId !== drag.pointer) return;
  const { id, ghost, y } = drag;
  const pulled = ghost && y - e.clientY >= PULL;
  endDrag();
  if (pulled) playCard(id);
});
window.addEventListener('pointercancel', endDrag);
app.addEventListener('dragstart', e => e.preventDefault());

// ---------- events ----------
const confirmBox = (text, act) => open(`<h2>${text}</h2><button class="primary" data-act="${act}">Yes</button>`);
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied!'); }
  catch { toast(`Copy manually: ${text}`); }
}

const ACTIONS = {
  setup: d => { setup = { ...setup, mode: d.mode || setup.mode, kind: d.kind || '' }; showSetup(); },
  opt: d => { readName(); setup[d.key] = d.key === 'limit' ? Number(d.val) : d.val; showSetup(); },
  pref: (d, el) => {
    readName(); prefs[d.key] = d.val; save('prefs', prefs);
    el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el));
  },
  create: () => { readName(); modal.close(); send({ t: 'create', mode: setup.mode, limit: setup.limit, level: prefs.level, ...who() }); },
  solo: () => { readName(); modal.close(); send({ t: 'solo', mode: setup.mode, limit: setup.limit, level: prefs.level, ...who() }); },
  joinForm: () => showJoin(),
  join: () => {
    readName();
    const code = $('#code').value.trim();
    if (!/^\d{6}$/.test(code)) return toast('Enter the 6-digit code.');
    send({ t: 'join', code, ...who() });
  },
  rules: () => open(RULES),
  stats: showStats,
  settings: showSettings,
  closeModal: () => { readName(); modal.close(); },
  set: d => send({ t: 'settings', [d.key]: d.key === 'limit' ? Number(d.val) : d.val }),
  copy: () => copy(state.room.code),
  share: async () => {
    const url = `${location.origin}/?room=${state.room.code}`;
    if (navigator.share) { try { await navigator.share({ title: 'Chroma Clash', text: `Join my room: ${state.room.code}`, url }); } catch { /* cancelled */ } }
    else copy(url);
  },
  addBot: () => send({ t: 'addBot' }),
  kick: d => {
    if (!state.game) return send({ t: 'kick', id: d.id });
    open(`<h2>Remove this player from the match?</h2><button class="primary" data-act="doKick" data-id="${esc(d.id)}">Remove</button>`);
  },
  doKick: d => { modal.close(); send({ t: 'kick', id: d.id }); },
  start: () => send({ t: 'start', fillBots: $('#fill').checked }),
  close: () => confirmBox('Close this room for everyone?', 'doClose'),
  doClose: () => { modal.close(); send({ t: 'close' }); },
  askLeave: () => confirmBox('Leave this match?', 'leave'),
  leave: () => { modal.close(); send({ t: 'leave' }); },
  askRestart: () => confirmBox('Deal a new match for everyone?', 'restart'),
  restart: () => { modal.close(); send({ t: 'restart' }); },
  toLobby: () => { modal.close(); send({ t: 'toLobby' }); },
  result: showResult,
  draw: () => move({ type: 'draw' }),
  chat: () => {
    chatOpen = !chatOpen;
    $('.chat')?.classList.toggle('shut', !chatOpen);
  },
  typeMsg: () => {
    chatOpen = false;
    $('.chat')?.classList.add('shut');
    open(`<h2>Send a message</h2><input id="msg" maxlength="40" placeholder="Type here…" autocomplete="off" enterkeyhint="send">
      <button class="primary" data-act="sendMsg">Send</button>`, 'chat');
    $('#msg').focus();
  },
  sendMsg: () => {
    const text = $('#msg').value.trim();
    if (!text) return;
    send({ t: 'say', text });
    modal.close();
  },
  react: d => {
    send({ t: 'react', emoji: d.val });
    chatOpen = false;
    $('.chat')?.classList.add('shut');
  },
  pass: () => move({ type: 'pass' }),
  uno: () => move({ type: 'uno' }),
  catch: () => move({ type: 'catch' }),
  // Pointers drag (see below). A keyboard "click" has detail 0 and plays directly.
  card: (d, el, e) => {
    const id = Number(d.id);
    if (e.detail === 0) return playCard(id);
    if (state.game.playable.includes(id)) toast('Drag the card up to play it');
  },
  color: d => { modal.close(); picked?.(d.val); },
  target: d => { modal.close(); picked?.(d.val); },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) ACTIONS[el.dataset.act]?.(el.dataset, el, e);
});
document.addEventListener('change', e => {
  const key = e.target.dataset.set;
  if (key) { prefs[key] = e.target.checked; save('prefs', prefs); applyPrefs(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'code') ACTIONS.join();
  if (e.key === 'Enter' && e.target.id === 'msg') { e.preventDefault(); ACTIONS.sendMsg(); }
});
$('#mute').onclick = () => { prefs.muted = !prefs.muted; save('prefs', prefs); applyPrefs(); };

applyPrefs();
render();
connect();
const invite = new URLSearchParams(location.search).get('room');
if (/^\d{6}$/.test(invite ?? '')) {
  history.replaceState(null, '', '/');
  setTimeout(() => { if (!state) showJoin(invite); }, 700);
}
