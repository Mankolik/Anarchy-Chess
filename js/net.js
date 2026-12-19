// Thin layer over PeerJS (loaded globally from vendor/peerjs.min.js).
// PeerJS's free cloud server only introduces browsers to each other; all game
// traffic then flows directly between the two browsers over WebRTC.

export const PREFIX = 'anarchy-chess-v2-';
export const LOBBY_ID = PREFIX + 'lobby';
export const roomPeerId = (code) => PREFIX + 'room-' + code;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;

export function newRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');

// Accepts "kq7xd", "KQ7XD", or a full invite link ".../#KQ7XD".
export function parseRoomCode(text) {
  const t = String(text || '').trim();
  const m = t.match(/#([A-Za-z0-9]{5})\s*$/) || t.match(/^([A-Za-z0-9]{5})$/);
  if (!m) return null;
  const code = m[1].toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

// ?signal=localhost:9000 points at a self-hosted PeerJS server (used by tests).
export function peerOptions() {
  const opts = { debug: 0 };
  const signal = new URLSearchParams(location.search).get('signal');
  if (signal) {
    const [host, port] = signal.split(':');
    Object.assign(opts, { host, port: Number(port) || 9000, path: '/', secure: false });
  }
  return opts;
}

export class NetError extends Error {
  constructor(type, message) { super(message || type); this.type = type; }
}

export class Emitter {
  constructor() { this._handlers = {}; }
  on(ev, fn) { (this._handlers[ev] ||= []).push(fn); return this; }
  off(ev, fn) { this._handlers[ev] = (this._handlers[ev] || []).filter(f => f !== fn); }
  emit(ev, ...args) { for (const fn of (this._handlers[ev] || []).slice()) fn(...args); }
}

// Opens a Peer with the given id (or a random one). Rejects with err.type
// 'unavailable-id' when someone else holds that id. Once open, the peer
// reconnects to the signalling server by itself if the socket drops.
export function openPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = id ? new window.Peer(id, peerOptions()) : new window.Peer(peerOptions());
    let opened = false;
    const timer = setTimeout(() => {
      if (!opened) { opened = true; peer.destroy(); reject(new NetError('timeout', 'The connection service did not answer.')); }
    }, 15000);
    peer.on('open', () => {
      if (opened) return;
      opened = true;
      clearTimeout(timer);
      resolve(peer);
    });
    peer.on('error', (err) => {
      if (!opened) { opened = true; clearTimeout(timer); peer.destroy(); reject(new NetError(err.type, err.message)); }
    });
    peer.on('disconnected', () => {
      if (!opened || peer.destroyed) return;
      setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500);
    });
  });
}

// Connects to another peer. Resolves with a Channel once the data channel is open.
export function connectTo(peer, id, { timeout = 8000 } = {}) {
  if (peer.destroyed || peer.disconnected) {
    // PeerJS can't place calls until it is back on the signalling server.
    return Promise.reject(new NetError('disconnected'));
  }
  return new Promise((resolve, reject) => {
    let done = false;
    // 'binary' (PeerJS's default) splits large messages into chunks; 'json' can't send over 16 KB.
    const conn = peer.connect(id, { reliable: true, serialization: 'binary' });
    if (!conn) { reject(new NetError('disconnected')); return; }
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      peer.off('error', onPeerError);
      if (err) { try { conn.close(); } catch { /* ignore */ } reject(err); }
      else resolve(new Channel(conn));
    };
    const onPeerError = (err) => {
      if (err.type === 'peer-unavailable' && String(err.message).includes(id)) finish(new NetError('peer-unavailable'));
      else if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(err.type)) finish(new NetError(err.type));
    };
    const timer = setTimeout(() => finish(new NetError('timeout')), timeout);
    peer.on('error', onPeerError);
    conn.on('open', () => finish());
    conn.on('error', (err) => finish(new NetError(err?.type || 'connection', err?.message)));
    conn.on('close', () => finish(new NetError('closed')));
  });
}

// Accepts incoming connections on a peer, yielding open Channels.
export function onIncoming(peer, handler) {
  peer.on('connection', (conn) => {
    // Offers queued while we were away can arrive from peers that already gave up.
    const timer = setTimeout(() => conn.close(), 15000);
    conn.on('open', () => { clearTimeout(timer); handler(new Channel(conn)); });
    conn.on('close', () => clearTimeout(timer));
  });
}

const PING_EVERY = 4000;
const DEAD_AFTER = 13000;

// A JSON message pipe with heartbeats, so a vanished peer is noticed even
// when the browser never fires 'close'.
export class Channel extends Emitter {
  constructor(conn) {
    super();
    this.conn = conn;
    this.peerId = conn.peer;
    this.closed = false;
    this.lastSeen = Date.now();
    conn.on('data', (msg) => {
      this.lastSeen = Date.now();
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') return;
      this.emit('message', msg);
    });
    conn.on('close', () => this.close());
    conn.on('error', () => this.close());
    this.timer = setInterval(() => {
      if (Date.now() - this.lastSeen > DEAD_AFTER) { this.close(); return; }
      this.send({ t: 'ping' });
    }, PING_EVERY);
  }

  send(msg) {
    if (this.closed) return false;
    try { this.conn.send(msg); return true; } catch { return false; }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    try { this.conn.close(); } catch { /* ignore */ }
    this.emit('close');
  }
}

// An in-page pair of linked channels, used when the lobby keeper is also a member.
export function localPair() {
  const make = () => {
    const ch = new Emitter();
    ch.closed = false;
    ch.peerId = 'local';
    ch.send = (msg) => { if (ch.closed) return false; queueMicrotask(() => !ch.other.closed && ch.other.emit('message', structuredClone(msg))); return true; };
    ch.close = () => { if (ch.closed) return; ch.closed = true; ch.emit('close'); ch.other.close(); };
    return ch;
  };
  const a = make(), b = make();
  a.other = b; b.other = a;
  return [a, b];
}
