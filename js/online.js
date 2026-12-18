// One online game between a host and a guest.
//
// The host owns the room peer id (anarchy-chess-v2-room-CODE) and is the
// authority on the game: if anything ever disagrees, the guest is resent the
// host's move list. Moves travel as engine move keys, so the two sides can
// never apply different moves.
//
// Messages:
//   guest -> host   hello{name, id}
//   host  -> guest  start{color, moves, names, resigned}   (new game / resume)
//                   full                                     (seat taken)
//                   replaced                                 (same guest opened another tab)
//   both            move{key, n}  resync  state{moves, resigned}
//                   resign  undo-req{to, n}  undo-ok{to}  undo-no
//                   rematch-req  rematch-ok  rematch-no  bye
//
// Takebacks and resignations are settled by the host, which follows each one
// with a `state` message, so crossing requests can't leave the sides apart.
import { Game, other } from './engine.js';
import {
  Emitter, NetError, openPeer, connectTo, onIncoming, roomPeerId, newRoomCode, randomId,
} from './net.js';

const RECONNECT_TRIES = 25;
const RECONNECT_DELAY = 2500;

export class Match extends Emitter {
  constructor() {
    super();
    this.game = new Game();
    this.myColor = 'w';
    this.myName = '';
    this.opponentName = '';
    this.resigned = null;      // colour that resigned
    this.leftBy = null;        // 'opponent' when they pressed Leave
    this.connected = false;
    this.phase = 'idle';       // waiting | connecting | playing | away | reconnecting | closed
    this.pending = null;       // { type:'undo'|'rematch', from:'me'|'them', to? }
    this.peer = null;
    this.channel = null;
    this.code = null;
    this.role = null;
  }

  get inviteLink() { return `${location.origin}${location.pathname}#${this.code}`; }

  get over() { return !!this.resigned || this.game.status().over; }

  get myTurn() { return this.connected && !this.over && this.game.state.turn === this.myColor; }

  // ---------- host ----------

  // restore: { code, color, moves, guestId, resigned } from a previous page load.
  static async host({ name, color = 'w', restore = null }) {
    const m = new Match();
    m.role = 'host';
    m.myName = name;
    m.myColor = color === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : color;
    m.guestId = null;
    if (restore) {
      m.myColor = restore.color;
      m.game = Game.fromKeys(restore.moves || []);
      m.guestId = restore.guestId || null;
      m.resigned = restore.resigned || null;
      m.opponentName = restore.opponentName || '';
    }
    for (let attempt = 0; ; attempt++) {
      const code = restore?.code || newRoomCode();
      try {
        m.peer = await openPeer(roomPeerId(code));
        m.code = code;
        break;
      } catch (err) {
        // A restored code can still be held for a moment by our previous page load.
        if (err.type !== 'unavailable-id' || attempt >= (restore ? 6 : 4)) throw err;
        await sleep(restore ? 1500 : 0);
      }
    }
    onIncoming(m.peer, (ch) => m.onGuestChannel(ch));
    m.setPhase(m.guestId && !m.over && m.game.history.length ? 'away' : 'waiting');
    return m;
  }

  onGuestChannel(ch) {
    const timer = setTimeout(() => ch.close(), 8000);
    const onHello = (msg) => {
      if (msg.t !== 'hello') return;
      clearTimeout(timer);
      ch.off('message', onHello);
      this.admitGuest(ch, msg);
    };
    ch.on('message', onHello);
  }

  admitGuest(ch, { name, id }) {
    if (this.phase === 'closed') { ch.close(); return; }
    const seatTaken = this.channel && !this.channel.closed;
    const reserved = this.guestId && id !== this.guestId && this.game.history.length && !this.over;
    if ((seatTaken && id !== this.guestId) || reserved) {
      ch.send({ t: 'full' });
      setTimeout(() => ch.close(), 500);
      return;
    }
    if (seatTaken) {
      // Same guest again: a reload whose old link we haven't noticed dying, or a
      // duplicated tab. The newest one wins; tell the old one so it stops retrying.
      const old = this.channel;
      old.send({ t: 'replaced' });
      setTimeout(() => old.close(), 300);
    }
    if (id !== this.guestId) {
      // A new opponent gets a fresh game.
      this.guestId = id;
      this.game.reset();
      this.resigned = null;
    }
    this.opponentName = cleanName(name) || 'Opponent';
    this.leftBy = null;
    this.pending = null;
    this.attach(ch);
    this.sendStart();
  }

  sendStart() {
    this.send({
      t: 'start',
      color: other(this.myColor),
      moves: this.game.keys(),
      names: { host: this.myName },
      resigned: this.resigned,
    });
  }

  // ---------- guest ----------

  static async join(code, { name, guestId }) {
    const m = new Match();
    m.role = 'guest';
    m.code = code;
    m.myName = name;
    m.guestId = guestId;
    m.setPhase('connecting');
    m.peer = await openPeer();
    await m.connectGuest(true);
    return m;
  }

  // Only one connect loop may run at a time.
  async connectGuest(first) {
    if (this.connecting) return;
    this.connecting = true;
    try {
      await this.connectLoop(first);
    } finally {
      this.connecting = false;
    }
  }

  async connectLoop(first) {
    for (let i = 0; i < (first ? 2 : RECONNECT_TRIES); i++) {
      if (this.phase === 'closed') return;
      let ch = null;
      try {
        ch = await connectTo(this.peer, roomPeerId(this.code), { timeout: 9000 });
        const started = new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new NetError('timeout')), 8000);
          ch.on('message', (msg) => {
            if (msg.t === 'start') { clearTimeout(t); resolve(); }
            if (msg.t === 'full') { clearTimeout(t); reject(new NetError('full', 'That room already has two players.')); }
          });
          ch.on('close', () => { clearTimeout(t); reject(new NetError('closed')); });
        });
        this.attach(ch);
        ch.send({ t: 'hello', name: this.myName, id: this.guestId });
        await started;
        return;
      } catch (err) {
        if (ch && this.channel === ch) { this.channel = null; ch.close(); }
        if (err.type === 'full') { this.close(); throw err; }
        if (first && err.type === 'peer-unavailable') {
          this.close();
          throw new NetError('not-found', 'No room with that code. It may have closed.');
        }
        if (i === (first ? 1 : RECONNECT_TRIES - 1)) {
          if (first) { this.close(); throw new NetError('unreachable', 'Could not reach that room.'); }
          break;
        }
        await sleep(RECONNECT_DELAY);
      }
    }
    if (!first && this.phase !== 'closed') { this.emit('notice', 'Lost the connection to the room.'); this.close(); }
  }

  // ---------- shared ----------

  attach(ch) {
    this.channel = ch;
    ch.on('message', (msg) => this.onMessage(msg, ch));
    ch.on('close', () => this.onChannelClose(ch));
    if (this.role === 'host') { this.connected = true; this.setPhase('playing'); }
  }

  onChannelClose(ch) {
    if (ch !== this.channel) return;
    this.connected = false;
    this.pending = null;
    if (this.phase === 'closed') return;
    if (this.leftBy) {
      if (this.role === 'host') this.setPhase('waiting');
      else this.close();
      return;
    }
    if (this.role === 'host') {
      this.setPhase('away');
    } else if (!this.connecting) {
      this.setPhase('reconnecting');
      this.connectGuest(false).catch((err) => {
        this.emit('notice', err.message || 'Lost the connection to the room.');
        this.close();
      });
    }
  }

  send(msg) { return this.channel ? this.channel.send(msg) : false; }

  onMessage(msg, ch) {
    if (ch !== this.channel) return;
    switch (msg.t) {
      case 'start':
        if (this.role !== 'guest') return;
        this.myColor = msg.color;
        this.opponentName = cleanName(msg.names?.host) || 'Host';
        this.loadMoves(msg.moves, msg.resigned);
        this.pending = null;
        this.leftBy = null;
        this.connected = true;
        this.setPhase('playing');
        break;
      case 'move': {
        const theirs = other(this.myColor);
        if (msg.n !== this.game.history.length || this.game.state.turn !== theirs || this.over || !this.game.play(msg.key)) {
          this.requestResync();
          return;
        }
        if (this.pending?.type === 'undo') this.pending = null;
        this.emit('move');
        break;
      }
      case 'resync':
        if (this.role === 'host') this.sendState();
        break;
      case 'state':
        if (this.role === 'guest') this.loadMoves(msg.moves, msg.resigned);
        break;
      case 'resign':
        if (!this.over) this.resigned = other(this.myColor);
        this.pending = null;
        if (this.role === 'host') this.sendState(); // settles two resignations crossing
        this.emit('change');
        break;
      case 'replaced':
        this.emit('notice', 'This game is now open in another tab.');
        this.close();
        break;
      case 'undo-req': {
        const len = this.game.history.length;
        // Refuse if anything is already pending (e.g. both asked at once) or the game moved on.
        if (this.pending || this.over || msg.n !== len || typeof msg.to !== 'number' || msg.to < 0 || msg.to >= len) {
          this.send({ t: 'undo-no' });
          return;
        }
        this.pending = { type: 'undo', from: 'them', to: msg.to, n: len };
        this.emit('change');
        break;
      }
      case 'undo-ok': {
        const mine = this.pending?.type === 'undo' && this.pending.from === 'me' && msg.to === this.pending.to;
        if (mine) this.emit('notice', 'Takeback accepted.');
        // The host applies the takeback and tells the guest the result.
        if (this.role === 'host' && mine && this.pending.n === this.game.history.length) {
          this.game.truncate(msg.to);
          this.sendState();
        }
        this.pending = null;
        this.emit('change');
        break;
      }
      case 'undo-no':
      case 'rematch-no':
        if (this.pending?.from === 'me') this.emit('notice', msg.t === 'undo-no' ? 'Takeback declined.' : 'Rematch declined.');
        this.pending = null;
        this.emit('change');
        break;
      case 'rematch-req':
        if (!this.over) return;
        if (this.pending?.type === 'rematch' && this.pending.from === 'me') {
          // We both asked: that's a yes from each side.
          if (this.role === 'host') this.startRematch();
          else { this.pending = null; this.send({ t: 'rematch-ok' }); }
          return;
        }
        this.pending = { type: 'rematch', from: 'them' };
        this.emit('change');
        break;
      case 'rematch-ok':
        if (this.role === 'host' && this.pending?.type === 'rematch' && this.pending.from === 'me') this.startRematch();
        break;
      case 'bye':
        this.leftBy = 'opponent';
        this.emit('notice', `${this.opponentName || 'Your opponent'} left the room.`);
        if (this.role === 'host') { this.guestId = null; }
        this.channel.close();
        break;
    }
  }

  loadMoves(keys, resigned) {
    try {
      this.game = Game.fromKeys(keys || []);
    } catch {
      this.game = new Game();
    }
    this.resigned = resigned || null;
    this.emit('change');
  }

  requestResync() {
    if (this.role === 'guest') this.send({ t: 'resync' });
    else this.sendState();
  }

  sendState() {
    this.send({ t: 'state', moves: this.game.keys(), resigned: this.resigned });
  }

  // ---------- actions from the UI ----------

  play(move) {
    if (!this.myTurn) return null;
    const n = this.game.history.length;
    const entry = this.game.play(move);
    if (!entry) return null;
    if (this.pending?.type === 'undo') this.pending = null;
    this.send({ t: 'move', key: entry.key, n });
    return entry;
  }

  resign() {
    if (this.over) return;
    this.resigned = this.myColor;
    this.pending = null;
    this.send({ t: 'resign' });
    this.emit('change');
  }

  // Take back my last move (and their reply, if they've already answered).
  requestUndo() {
    const len = this.game.history.length;
    const to = this.game.state.turn === this.myColor ? len - 2 : len - 1;
    if (to < 0 || this.over || this.pending) return false;
    this.pending = { type: 'undo', from: 'me', to, n: len };
    this.send({ t: 'undo-req', to, n: len });
    this.emit('change');
    return true;
  }

  requestRematch() {
    if (this.pending || !this.over) return;
    this.pending = { type: 'rematch', from: 'me' };
    this.send({ t: 'rematch-req' });
    this.emit('change');
  }

  answer(accept) {
    const p = this.pending;
    if (!p || p.from !== 'them') return;
    this.pending = null;
    if (p.type === 'undo') {
      if (!accept || p.n !== this.game.history.length) this.send({ t: 'undo-no' });
      else {
        this.send({ t: 'undo-ok', to: p.to });
        if (this.role === 'host') { this.game.truncate(p.to); this.sendState(); }
        // A guest waits for the host's `state` to apply it.
      }
    } else if (p.type === 'rematch') {
      if (!accept) this.send({ t: 'rematch-no' });
      else if (this.role === 'host') this.startRematch();
      else this.send({ t: 'rematch-ok' });
    }
    this.emit('change');
  }

  startRematch() {
    this.myColor = other(this.myColor);
    this.game.reset();
    this.resigned = null;
    this.pending = null;
    this.sendStart();
    this.emit('change');
  }

  leave() {
    if (this.channel && !this.channel.closed) {
      this.send({ t: 'bye' });
    }
    this.close();
  }

  close() {
    this.setPhase('closed');
    const ch = this.channel;
    this.channel = null;
    this.connected = false;
    setTimeout(() => { ch?.close(); this.peer?.destroy(); }, 150);
  }

  setPhase(phase) {
    this.phase = phase;
    this.emit('change');
  }

  // Everything needed to resume hosting after a page reload.
  snapshot() {
    return {
      code: this.code, color: this.myColor, moves: this.game.keys(),
      guestId: this.guestId, resigned: this.resigned, opponentName: this.opponentName,
    };
  }

  // Seat free for a newcomer (used for the lobby listing).
  get seatOpen() {
    if (this.role !== 'host' || this.connected) return false;
    return !this.guestId || this.over || !this.game.history.length;
  }
}

export const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24);
export { randomId };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
