import { Game, other } from './engine.js';
import { BoardView, pieceSrc } from './board.js';
import { Match, cleanName } from './online.js';
import { Lobby } from './lobby.js';
import { parseRoomCode, randomId } from './net.js';

const $ = (id) => document.getElementById(id);
const COLOR = { w: 'White', b: 'Black' };
const SPECIAL = new Set(['ownpassant', 'fuse', 'caballo', 'bastarda', 'vaticano', 'vaticannon']);

/* ---------------- small UI helpers ---------------- */

let toastTimer;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function choose(title, options) {
  const dlg = $('chooser');
  $('chooserTitle').textContent = title;
  const box = $('chooserOptions');
  box.innerHTML = '';
  options.forEach((o, i) => {
    const b = document.createElement('button');
    b.value = String(i);
    if (o.img) { const img = document.createElement('img'); img.src = o.img; img.alt = ''; b.appendChild(img); }
    b.append(o.label);
    box.appendChild(b);
  });
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => {
    resolve(dlg.returnValue === '' ? null : options[Number(dlg.returnValue)].value);
  }, { once: true }));
}

function confirmBox(text) {
  const dlg = $('confirmDlg');
  $('confirmText').textContent = text;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise(resolve => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'yes'), { once: true }));
}

/* ---------------- player name ---------------- */

const nameInput = $('nameInput');
nameInput.value = localStorage.getItem('ac-name') || `Player ${Math.floor(100 + Math.random() * 900)}`;
const myName = () => cleanName(nameInput.value) || 'Anonymous';
nameInput.addEventListener('change', () => {
  localStorage.setItem('ac-name', myName());
  nameInput.value = myName();
  announceRoom();
});
localStorage.setItem('ac-name', myName());

// One id per browser tab, so a guest who reloads gets their seat back.
let guestId = sessionStorage.getItem('ac-guest-id');
if (!guestId) { guestId = randomId(); sessionStorage.setItem('ac-guest-id', guestId); }

/* ---------------- app state ---------------- */

let mode = 'home';          // home | local | online
let localGame = null;
let match = null;
let flipped = false;
let roomMeta = null;        // { name, public, created } for a room we host
// Bumped whenever the user starts or abandons something, so a slow create/join
// that finishes after the user moved on is thrown away instead of taking over.
let generation = 0;
let joiningCode = null;

const board = new BoardView($('board'), { onMove, choose });

function onMove(move) {
  if (mode === 'local') localGame.play(move);
  else if (mode === 'online') match.play(move);
  render();
}

function showScreen(name) {
  $('home').hidden = name !== 'home';
  $('gameScreen').hidden = name === 'home';
}

function goHome() {
  generation++;
  joiningCode = null;
  mode = 'home';
  localGame = null;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  showScreen('home');
  document.title = 'Anarchy Chess';
  renderRooms();
}

/* ---------------- local play ---------------- */

function startLocal() {
  generation++;
  joiningCode = null;
  leaveMatch();
  mode = 'local';
  localGame = new Game();
  flipped = false;
  showScreen('game');
  render();
}

/* ---------------- online play ---------------- */

function bindMatch(m) {
  match = m;
  flipped = false;
  m.on('change', () => { saveHosting(); announceRoom(); render(); });
  m.on('move', () => { saveHosting(); render(); });
  m.on('notice', (text) => toast(text));
}

async function createRoom({ restore = null } = {}) {
  const my = ++generation;
  joiningCode = null;
  leaveMatch();
  mode = 'online';
  showScreen('game');
  setStatus('Creating room…');
  try {
    const m = await Match.host({ name: myName(), color: $('colorSelect').value, restore });
    if (my !== generation) { m.close(); return; }
    roomMeta = restore?.meta || {
      name: cleanName($('roomNameInput').value).slice(0, 40) || `${myName()}'s room`,
      public: $('publicCheck').checked,
      created: Date.now(),
    };
    bindMatch(m);
    saveHosting();
    announceRoom();
    render();
  } catch (err) {
    if (my !== generation) return;
    sessionStorage.removeItem('ac-hosting');
    toast(`Couldn't create the room (${err.type || err.message}). Check your connection and try again.`);
    goHome();
  }
}

async function joinRoom(code) {
  if (joiningCode === code || (match && match.code === code && match.phase !== 'closed')) return;
  const my = ++generation;
  joiningCode = code;
  leaveMatch();
  mode = 'online';
  if (location.hash !== '#' + code) history.replaceState(null, '', '#' + code);
  showScreen('game');
  setStatus('Connecting to room ' + code + '…');
  $('moveList').innerHTML = '';
  board.set({ game: new Game(), orientation: 'w', canMove: () => false });
  try {
    const m = await Match.join(code, { name: myName(), guestId });
    if (my !== generation) { m.leave(); return; }
    joiningCode = null;
    bindMatch(m);
    render();
  } catch (err) {
    if (my !== generation) return;
    toast(err.message || 'Could not join that room.');
    goHome();
  }
}

function leaveMatch() {
  sessionStorage.removeItem('ac-hosting');
  if (!match) return;
  match.leave();
  match = null;
  roomMeta = null;
  announceRoom();
}

function saveHosting() {
  if (match?.role === 'host' && match.phase !== 'closed') {
    sessionStorage.setItem('ac-hosting', JSON.stringify({ ...match.snapshot(), meta: roomMeta }));
  }
}

/* ---------------- lobby ---------------- */

const lobby = new Lobby();

function announceRoom() {
  if (match?.role === 'host' && roomMeta?.public && match.phase !== 'closed') {
    lobby.announce({
      code: match.code,
      name: roomMeta.name,
      host: myName(),
      hostColor: match.myColor,
      status: match.seatOpen ? 'open' : 'playing',
      created: roomMeta.created,
    });
  } else {
    lobby.announce(null);
  }
}

lobby.on('state', (state) => {
  const el = $('lobbyState');
  el.classList.toggle('ok', state === 'member' || state === 'keeper');
  if (state === 'connecting') el.textContent = 'Connecting…';
  if (state === 'offline') el.textContent = 'Offline – retrying';
  renderRooms();
});
lobby.on('rooms', renderRooms);

function renderRooms() {
  const list = $('roomList');
  const connected = lobby.state === 'member' || lobby.state === 'keeper';
  if (connected) $('lobbyState').textContent = `${lobby.online} online`;
  const rooms = connected ? lobby.rooms : [];
  list.innerHTML = '';
  for (const r of rooms) {
    const li = document.createElement('li');
    const mine = match?.code === r.code && match.role === 'host';
    li.className = r.status;
    const youPlay = other(r.hostColor);
    li.innerHTML = `<span class="colour-chip ${youPlay}" title="You play ${COLOR[youPlay]}"></span>
      <div class="info"><div class="title"></div><div class="sub"></div></div>`;
    li.querySelector('.title').textContent = r.name || `${r.host}'s room`;
    li.querySelector('.sub').textContent = mine ? 'Your room'
      : r.status === 'playing' ? `${r.host} · game in progress`
      : `${r.host} · you play ${COLOR[youPlay]}`;
    const btn = document.createElement('button');
    btn.textContent = 'Join';
    btn.className = 'primary';
    btn.disabled = mine || r.status !== 'open';
    btn.addEventListener('click', () => joinRoom(r.code));
    li.appendChild(btn);
    list.appendChild(li);
  }
  $('roomEmpty').hidden = !connected || rooms.length > 0;
}

/* ---------------- rendering the game screen ---------------- */

function setStatus(main, sub = '', over = false) {
  const el = $('statusBox');
  el.textContent = main;
  if (sub) { const s = document.createElement('span'); s.className = 'sub'; s.textContent = sub; el.appendChild(s); }
  el.classList.toggle('over', over);
}

function resultText(game, perspective, resigned, opp) {
  const st = game.status();
  if (resigned) {
    if (!perspective) return `${COLOR[resigned]} resigned – ${COLOR[other(resigned)]} wins`;
    return resigned === perspective ? 'You resigned' : `${opp} resigned – you win!`;
  }
  if (st.result === 'stalemate') return 'Stalemate – draw';
  if (st.result === 'checkmate') {
    if (!perspective) return `Checkmate – ${COLOR[st.winner]} wins`;
    return st.winner === perspective ? 'Checkmate – you win!' : 'Checkmate – you lost';
  }
  return null;
}

function renderMoves(game) {
  const list = $('moveList');
  list.innerHTML = '';
  game.history.forEach((h, i) => {
    if (i % 2 === 0) list.appendChild(document.createElement('li'));
    const span = document.createElement('span');
    span.className = 'mv' + (SPECIAL.has(h.move.kind) ? ' special' : '');
    span.textContent = h.san;
    list.lastChild.appendChild(span);
  });
  list.scrollTop = list.scrollHeight;
}

function renderPlayers(top, bottom) {
  for (const [id, p] of [['topPlayer', top], ['bottomPlayer', bottom]]) {
    const el = $(id);
    el.querySelector('.dot').className = 'dot ' + p.color;
    el.querySelector('.pname').textContent = p.name;
    el.querySelector('.pnote').textContent = p.note || '';
    el.classList.toggle('to-move', !!p.toMove);
  }
}

function show(id, visible) { $(id).hidden = !visible; }

function render() {
  if (mode === 'local') renderLocal();
  else if (mode === 'online' && match) renderOnline();
}

function renderLocal() {
  const g = localGame;
  const orientation = flipped ? 'b' : 'w';
  board.set({ game: g, orientation, canMove: () => true });
  const st = g.status();
  const res = resultText(g, null, null);
  if (res) setStatus(res, '', true);
  else setStatus(`${COLOR[g.state.turn]} to move`, st.check ? 'Check!' : 'Playing on this device');
  const turn = g.state.turn;
  const low = other(orientation);
  renderPlayers(
    { color: low, name: COLOR[low], toMove: !st.over && turn === low },
    { color: orientation, name: COLOR[orientation], toMove: !st.over && turn === orientation },
  );
  renderMoves(g);
  show('inviteBox', false);
  show('requestBox', false);
  show('newBtn', true); show('undoBtn', true); show('resignBtn', false); show('rematchBtn', false);
  $('undoBtn').textContent = 'Undo';
  $('undoBtn').disabled = !g.history.length;
  $('leaveBtn').textContent = 'Home';
  document.title = 'Anarchy Chess';
}

function renderOnline() {
  const m = match;
  const g = m.game;
  const me = m.myColor;
  const opp = m.opponentName || 'Opponent';
  const orientation = flipped ? other(me) : me;
  board.set({ game: g, orientation, canMove: (color) => color === me && m.myTurn });

  const res = resultText(g, me, m.resigned, opp);
  const st = g.status();
  const waitingForGuest = m.role === 'host' && m.phase === 'waiting';
  if (m.phase === 'connecting') setStatus('Connecting…');
  else if (waitingForGuest) setStatus('Waiting for an opponent…', `You play ${COLOR[me]}. Share the link below${roomMeta?.public ? ' – the room is also listed under Open rooms' : ''}.`);
  else if (m.phase === 'away') setStatus(`${opp} disconnected`, 'Waiting for them to come back…');
  else if (m.phase === 'reconnecting') setStatus('Connection lost', 'Reconnecting…');
  else if (m.phase === 'closed') setStatus(res || 'Room closed', m.leftBy ? `${opp} left.` : 'Go back home to start or join another game.', true);
  else if (res) setStatus(res, 'Offer a rematch?', true);
  else if (m.myTurn) setStatus('Your move', st.check ? 'Check!' : `You play ${COLOR[me]}`);
  else setStatus(`${opp} is thinking…`, st.check ? 'Check!' : `You play ${COLOR[me]}`);

  const turn = g.state.turn;
  const live = !m.over;
  const oppNote = m.connected ? '' : (m.phase === 'waiting' ? 'not here yet' : 'offline');
  const top = orientation === me ? other(me) : me;
  const players = {
    [me]: { color: me, name: `${myName()} (you)`, toMove: live && turn === me },
    [other(me)]: { color: other(me), name: m.connected || m.opponentName ? opp : '…', note: oppNote, toMove: live && m.connected && turn !== me },
  };
  renderPlayers(players[top], players[other(top)]);
  renderMoves(g);

  show('inviteBox', waitingForGuest);
  if (waitingForGuest) {
    $('inviteCode').textContent = m.code;
    $('inviteLink').value = m.inviteLink;
    show('shareBtn', !!navigator.share);
  }

  const p = m.pending;
  show('requestBox', !!p && m.connected);
  if (p) {
    const what = p.type === 'undo' ? 'take back a move' : 'play a rematch';
    $('requestText').textContent = p.from === 'them' ? `${opp} wants to ${what}.` : `Asked ${opp} to ${what}…`;
    show('acceptBtn', p.from === 'them');
    show('declineBtn', p.from === 'them');
  }

  const len = g.history.length;
  const undoTarget = g.state.turn === me ? len - 2 : len - 1;
  show('newBtn', false);
  show('undoBtn', live);
  $('undoBtn').textContent = 'Takeback';
  $('undoBtn').disabled = !m.connected || !!p || undoTarget < 0;
  show('resignBtn', live);
  $('resignBtn').disabled = !m.connected && m.phase !== 'away';
  show('rematchBtn', m.over);
  $('rematchBtn').disabled = !m.connected || !!p;
  $('leaveBtn').textContent = 'Leave';
  document.title = m.myTurn ? '● Your move – Anarchy Chess' : 'Anarchy Chess';
}

/* ---------------- buttons ---------------- */

$('localBtn').addEventListener('click', startLocal);
$('createForm').addEventListener('submit', (e) => { e.preventDefault(); createRoom(); });
$('joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = parseRoomCode($('joinInput').value);
  if (!code) { toast('That doesn\'t look like a room code (5 letters/numbers).'); return; }
  $('joinInput').value = '';
  joinRoom(code);
});

$('newBtn').addEventListener('click', async () => {
  if (localGame.history.length && !localGame.status().over && !(await confirmBox('Start a new game?'))) return;
  localGame.reset();
  render();
});
$('undoBtn').addEventListener('click', () => {
  if (mode === 'local') { localGame.undo(); render(); }
  else if (match?.requestUndo()) toast('Takeback requested.');
});
$('resignBtn').addEventListener('click', async () => {
  if (await confirmBox('Resign this game?')) match?.resign();
});
$('rematchBtn').addEventListener('click', () => match?.requestRematch());
$('acceptBtn').addEventListener('click', () => match?.answer(true));
$('declineBtn').addEventListener('click', () => match?.answer(false));
$('flipBtn').addEventListener('click', () => { flipped = !flipped; render(); });
$('leaveBtn').addEventListener('click', async () => {
  if (mode === 'online' && match && !match.over && match.game.history.length && match.phase !== 'closed' &&
      !(await confirmBox('Leave this game? Your opponent will be told you left.'))) return;
  leaveMatch();
  goHome();
});
$('homeLink').addEventListener('click', (e) => { e.preventDefault(); $('leaveBtn').click(); });

$('copyLinkBtn').addEventListener('click', async () => {
  const link = $('inviteLink').value;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied.'); }
  catch { $('inviteLink').select(); toast('Press Ctrl+C / ⌘C to copy.'); }
});
$('shareBtn').addEventListener('click', () => {
  navigator.share?.({ title: 'Anarchy Chess', text: 'Play Anarchy Chess with me', url: $('inviteLink').value }).catch(() => {});
});
$('inviteLink').addEventListener('focus', (e) => e.target.select());

window.addEventListener('hashchange', () => {
  const code = parseRoomCode(location.hash);
  if (code) joinRoom(code);
});
window.addEventListener('pagehide', () => { lobby.stop(); match?.peer?.destroy(); });
// Coming back from the back/forward cache: connections were torn down on pagehide, so start fresh.
window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

/* ---------------- start ---------------- */

// Preload piece images so the first board draw doesn't flicker.
for (const p of ['wP', 'wN', 'wB', 'wR', 'wQ', 'wK', 'wX', 'bP', 'bN', 'bB', 'bR', 'bQ', 'bK', 'bX']) new Image().src = pieceSrc(p);

lobby.start();
const startCode = parseRoomCode(location.hash);
const hosting = JSON.parse(sessionStorage.getItem('ac-hosting') || 'null');
if (startCode && startCode !== hosting?.code) joinRoom(startCode);
else if (hosting) createRoom({ restore: hosting });
else goHome();

// Handy for debugging in the console (and used by the browser tests).
window.anarchy = { lobby, get match() { return match; } };
