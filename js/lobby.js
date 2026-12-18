// Browsable rooms without a server of our own.
//
// One visitor's tab acts as the "keeper" of the room list: it holds the
// well-known PeerJS id anarchy-chess-v2-lobby, and every other visitor
// connects to it. The PeerJS server lets only one tab hold an id at a time,
// so when the keeper closes, the remaining visitors race to claim the id,
// exactly one wins, and everyone reconnects and re-announces their rooms.
//
//   member -> keeper   hello{name}  announce{room}  withdraw
//   keeper -> member   rooms{rooms, online}
import {
  Emitter, LOBBY_ID, CODE_RE, openPeer, connectTo, onIncoming, localPair,
} from './net.js';

const BROADCAST_EVERY = 10000;

export class Lobby extends Emitter {
  constructor() {
    super();
    this.running = false;
    this.peer = null;        // our ordinary member peer
    this.keeper = null;      // Keeper instance when this tab keeps the list
    this.link = null;        // our channel to the keeper
    this.room = null;        // the room we announce, if any
    this.state = 'idle';     // connecting | member | keeper | offline
    this.rooms = [];
    this.online = 0;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    this.link?.close();
    this.keeper?.stop();
    this.peer?.destroy();
    this.link = this.keeper = this.peer = null;
  }

  announce(room) {
    this.room = room;
    if (!this.link) return;
    this.link.send(room ? { t: 'announce', room } : { t: 'withdraw' });
  }

  setState(state) {
    this.state = state;
    this.emit('state', state);
  }

  async loop() {
    this.setState('connecting');
    let failures = 0;
    while (this.running && !this.link) {
      try {
        if (!this.peer || this.peer.destroyed) this.peer = await openPeer();
        // The signalling server reports an unknown id only after ~5 s, so wait longer than that.
        const ch = await connectTo(this.peer, LOBBY_ID, { timeout: 9000 });
        this.attach(ch, 'member');
        return;
      } catch (err) {
        if (!this.running) return;
        if (err.type === 'peer-unavailable' || err.type === 'timeout') {
          // Nobody (reachable) keeps the list: try to become the keeper. The
          // server refuses if someone still holds the id, so this is safe.
          if (await this.tryKeep()) return;
        } else if (['network', 'server-error', 'socket-error', 'socket-closed', 'disconnected'].includes(err.type)) {
          this.peer?.destroy();
          this.peer = null;
        }
        failures++;
        if (failures >= 3) this.setState('offline');
        await sleep(Math.min(8000, 600 + failures * 1000) * (0.5 + Math.random()));
      }
    }
  }

  async tryKeep() {
    let peer;
    try {
      peer = await openPeer(LOBBY_ID);
    } catch {
      return false; // someone else just claimed it (or the old keeper is still registered)
    }
    if (!this.running) { peer.destroy(); return true; }
    this.keeper = new Keeper(peer);
    this.keeper.on('dead', () => {
      this.keeper = null;
      this.link?.close();
    });
    const [mine, theirs] = localPair();
    this.keeper.addMember(theirs);
    this.attach(mine, 'keeper');
    return true;
  }

  attach(ch, role) {
    this.link = ch;
    this.setState(role);
    ch.on('message', (msg) => {
      if (msg.t !== 'rooms' || !Array.isArray(msg.rooms)) return;
      this.rooms = msg.rooms;
      this.online = msg.online || 0;
      this.emit('rooms', this.rooms, this.online);
    });
    ch.on('close', () => {
      if (this.link !== ch) return;
      this.link = null;
      if (!this.running) return;
      // Spread out the scramble for the keeper id a little.
      setTimeout(() => this.loop(), Math.random() * 800);
    });
    ch.send({ t: 'hello' });
    if (this.room) ch.send({ t: 'announce', room: this.room });
  }
}

class Keeper extends Emitter {
  constructor(peer) {
    super();
    this.peer = peer;
    this.members = new Map(); // channel -> room|null
    this.timer = setInterval(() => this.broadcast(), BROADCAST_EVERY);
    this.queued = false;
    onIncoming(peer, (ch) => this.addMember(ch));
    peer.on('error', (err) => {
      if (['unavailable-id', 'server-error', 'socket-error', 'socket-closed', 'invalid-id'].includes(err.type)) this.stop();
    });
    peer.on('close', () => this.stop());
  }

  addMember(ch) {
    this.members.set(ch, null);
    ch.on('message', (msg) => {
      if (msg.t === 'announce') this.members.set(ch, cleanRoom(msg.room));
      else if (msg.t === 'withdraw') this.members.set(ch, null);
      this.queueBroadcast();
    });
    ch.on('close', () => {
      this.members.delete(ch);
      this.queueBroadcast();
    });
    this.queueBroadcast();
  }

  queueBroadcast() {
    if (this.queued) return;
    this.queued = true;
    setTimeout(() => { this.queued = false; this.broadcast(); }, 100);
  }

  broadcast() {
    const rooms = [...this.members.values()].filter(Boolean)
      .sort((a, b) => (a.status === b.status ? a.created - b.created : a.status === 'open' ? -1 : 1));
    const msg = { t: 'rooms', rooms, online: this.members.size };
    for (const ch of this.members.keys()) ch.send(msg);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    for (const ch of [...this.members.keys()]) ch.close();
    this.peer.destroy();
    this.emit('dead');
  }
}

function cleanRoom(r) {
  if (!r || typeof r !== 'object' || !CODE_RE.test(r.code)) return null;
  const text = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  return {
    code: r.code,
    name: text(r.name, 40),
    host: text(r.host, 24),
    hostColor: ['w', 'b', 'random'].includes(r.hostColor) ? r.hostColor : 'w',
    status: r.status === 'playing' ? 'playing' : 'open',
    created: Number(r.created) || Date.now(),
  };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
