// Anarchy Chess rules engine. Pure functions, no DOM.
//
// Board: 8x8 array, board[r][c], r = 0 is rank 8, c = 0 is file a.
// Pieces are two-letter strings: colour ('w'|'b') + type
//   P N B R Q K, and X for the Knook (knight + rook).
//
// En passant: every double push leaves a "passant" record { sq, owner, ttl }
// that lives for two plies: the opponent may capture en passant on their
// reply, and if they don't, the owner may Own Passant on their next turn.
// Each side has its own record, so an answering double push doesn't erase it.
//
// A move is { kind, from:[r,c], to:[r,c], piece, captures:[[r,c]], ... }.
// moveKey(move) gives a string that is unique among the legal moves of a
// position, so it can be sent over the network and found again with findMove.

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const PROMOTIONS = ['Q', 'R', 'B', 'N'];

const FILES = 'abcdefgh';
const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const ALL8 = DIAG.concat(ORTHO);

export const other = (color) => (color === 'w' ? 'b' : 'w');
export const sq = (r, c) => FILES[c] + (8 - r);
export const parseSq = (a) => [8 - Number(a[1]), FILES.indexOf(a[0])];
const inBoard = (r, c) => r >= 0 && r < 8 && c >= 0 && c < 8;
const same = (a, b) => a[0] === b[0] && a[1] === b[1];

/* ---------------- FEN ---------------- */

export function parseFEN(fen) {
  const [placement, turn = 'w', castling = '-', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
  const board = Array.from({ length: 8 }, () => Array(8).fill(null));
  placement.split('/').forEach((row, r) => {
    let c = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { c += Number(ch); continue; }
      board[r][c++] = (ch === ch.toUpperCase() ? 'w' : 'b') + ch.toUpperCase();
    }
  });
  const epSq = ep === '-' ? null : parseSq(ep);
  return {
    board,
    turn,
    castling: { K: castling.includes('K'), Q: castling.includes('Q'), k: castling.includes('k'), q: castling.includes('q') },
    passants: epSq ? [{ sq: epSq, owner: other(turn), ttl: 2 }] : [],
    half: Number(half),
    full: Number(full),
  };
}

export function toFEN(s) {
  const rows = s.board.map(row => {
    let out = '', empty = 0;
    for (const p of row) {
      if (!p) { empty++; continue; }
      if (empty) { out += empty; empty = 0; }
      out += p[0] === 'w' ? p[1] : p[1].toLowerCase();
    }
    return out + (empty || '');
  });
  const { K, Q, k, q } = s.castling;
  const cast = (K ? 'K' : '') + (Q ? 'Q' : '') + (k ? 'k' : '') + (q ? 'q' : '') || '-';
  const ep = s.passants.find(p => p.owner !== s.turn && p.ttl === 2);
  return `${rows.join('/')} ${s.turn} ${cast} ${ep ? sq(...ep.sq) : '-'} ${s.half} ${s.full}`;
}

const cloneState = (s) => ({
  ...s,
  board: s.board.map(row => row.slice()),
  castling: { ...s.castling },
  passants: s.passants.map(p => ({ ...p })),
});

/* ---------------- move generation ---------------- */

// All moves for `side` ignoring whether they leave the own king capturable.
// `withCastling` is false when we only want to know what the side attacks.
function pseudoMoves(s, side, withCastling) {
  const b = s.board;
  const opp = other(side);
  const out = [];
  const at = (r, c) => (inBoard(r, c) ? b[r][c] : undefined);
  const isOpp = (p) => p && p[0] === opp;
  const isOwn = (p) => p && p[0] === side;

  const step = (from, piece, to, extra = {}) => {
    const t = at(...to);
    if (t === undefined || isOwn(t)) return;
    out.push({ kind: 'move', from, to, piece, captures: t ? [to] : [], ...extra });
  };
  const slide = (from, piece, dirs) => {
    for (const [dr, dc] of dirs) {
      let r = from[0] + dr, c = from[1] + dc;
      while (inBoard(r, c)) {
        step(from, piece, [r, c]);
        if (b[r][c]) break;
        r += dr; c += dc;
      }
    }
  };

  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    const p = b[r][c];
    if (!isOwn(p)) continue;
    const from = [r, c];
    switch (p[1]) {
      case 'P': pawnMoves(s, side, from, p, out); break;
      case 'N':
        for (const [dr, dc] of KNIGHT) {
          const to = [r + dr, c + dc];
          const t = at(...to);
          if (t === undefined) continue;
          if (t === side + 'R') out.push({ kind: 'fuse', from, to, piece: p, captures: [] });
          else step(from, p, to);
        }
        // El Caballo: hop onto a friendly knight a knight-move away, then hop again.
        for (const [dr1, dc1] of KNIGHT) {
          const mount = [r + dr1, c + dc1];
          if (at(...mount) !== side + 'N') continue;
          for (const [dr2, dc2] of KNIGHT) {
            const to = [mount[0] + dr2, mount[1] + dc2];
            const t = at(...to);
            if (t === undefined || isOwn(t)) continue;
            out.push({ kind: 'caballo', from, to, piece: p, mount, captures: t ? [to] : [] });
          }
        }
        break;
      case 'B': slide(from, p, DIAG); break;
      case 'R': slide(from, p, ORTHO); break;
      case 'Q': slide(from, p, ALL8); break;
      case 'X':
        for (const [dr, dc] of KNIGHT) step(from, p, [r + dr, c + dc]);
        slide(from, p, ORTHO);
        break;
      case 'K':
        for (const [dr, dc] of ALL8) step(from, p, [r + dr, c + dc]);
        // La Bastarda: next to an enemy queen (and off the back ranks),
        // the king may step directly away; its square becomes an enemy pawn.
        if (r > 0 && r < 7) {
          for (const [dr, dc] of ALL8) {
            if (at(r + dr, c + dc) !== opp + 'Q') continue;
            const to = [r - dr, c - dc];
            const t = at(...to);
            if (t === undefined || isOwn(t)) continue;
            out.push({ kind: 'bastarda', from, to, piece: p, queen: [r + dr, c + dc], captures: t ? [to] : [] });
          }
        }
        if (withCastling) castleMoves(s, side, from, p, out);
        break;
    }
  }
  bishopSpecials(s, side, out);
  return out;
}

function pawnMoves(s, side, from, p, out) {
  const b = s.board;
  const [r, c] = from;
  const dir = side === 'w' ? -1 : 1;
  const startRow = side === 'w' ? 6 : 1;
  const lastRow = side === 'w' ? 0 : 7;
  const push = (move) => {
    if (move.to[0] === lastRow) for (const promo of PROMOTIONS) out.push({ ...move, promo });
    else out.push(move);
  };
  const r1 = r + dir;
  if (!inBoard(r1, c)) return;
  if (!b[r1][c]) {
    push({ kind: 'move', from, to: [r1, c], piece: p, captures: [] });
    const r2 = r + 2 * dir;
    if (r === startRow && !b[r2][c]) out.push({ kind: 'double', from, to: [r2, c], piece: p, captures: [] });
  }
  for (const dc of [-1, 1]) {
    const cc = c + dc;
    if (!inBoard(r1, cc)) continue;
    const t = b[r1][cc];
    if (t && t[0] !== side) push({ kind: 'move', from, to: [r1, cc], piece: p, captures: [[r1, cc]] });
  }
  for (const { sq: [er, ec], owner } of s.passants) {
    if (Math.abs(ec - c) !== 1 || b[er][ec]) continue;
    // Normal en passant against the opponent's double push.
    if (owner !== side && r1 === er) {
      const victim = [er - dir, ec];
      if (b[victim[0]][victim[1]] === other(side) + 'P') {
        out.push({ kind: 'ep', from, to: [er, ec], piece: p, captures: [victim] });
      }
    }
    // Own Passant: capture your own double-pushed pawn, moving diagonally backwards.
    if (owner === side && r - dir === er) {
      const victim = [er + dir, ec];
      if (b[victim[0]][victim[1]] === side + 'P') {
        out.push({ kind: 'ownpassant', from, to: [er, ec], piece: p, captures: [victim] });
      }
    }
  }
}

function castleMoves(s, side, from, p, out) {
  const row = side === 'w' ? 7 : 0;
  if (from[0] !== row || from[1] !== 4) return;
  const b = s.board;
  const rights = side === 'w' ? { K: s.castling.K, Q: s.castling.Q } : { K: s.castling.k, Q: s.castling.q };
  if (!rights.K && !rights.Q) return;
  // The king may not castle out of, or through, any square an enemy move could take it on.
  const safe = (col) => {
    const t = cloneState(s);
    t.board[row][4] = null;
    t.board[row][col] = side + 'K';
    return !inCheck(t, side);
  };
  if (inCheck(s, side)) return;
  if (rights.K && b[row][7] === side + 'R' && !b[row][5] && !b[row][6] && safe(5)) {
    out.push({ kind: 'castle', side: 'K', from, to: [row, 6], piece: p, captures: [] });
  }
  if (rights.Q && b[row][0] === side + 'R' && !b[row][1] && !b[row][2] && !b[row][3] && safe(3)) {
    out.push({ kind: 'castle', side: 'Q', from, to: [row, 2], piece: p, captures: [] });
  }
}

function bishopSpecials(s, side, out) {
  const b = s.board;
  const opp = other(side);
  const B = side + 'B';
  const oppP = opp + 'P';
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    if (b[r][c] !== B) continue;
    // Il Vaticano: B, two enemy pawns, B in a straight orthogonal line; the bishops swap.
    for (const [dr, dc] of ORTHO) {
      const r3 = r + 3 * dr, c3 = c + 3 * dc;
      if (!inBoard(r3, c3) || b[r3][c3] !== B) continue;
      const m1 = [r + dr, c + dc], m2 = [r + 2 * dr, c + 2 * dc];
      if (b[m1[0]][m1[1]] === oppP && b[m2[0]][m2[1]] === oppP) {
        out.push({ kind: 'vaticano', from: [r, c], to: [r3, c3], piece: B, captures: [m1, m2] });
      }
    }
    // Il Vaticannon: this bishop throws an adjacent friendly bishop along a
    // diagonal. It flies through and captures every enemy piece on the way and
    // is stopped by friendly pieces. Every square on the flight is a landing spot.
    for (const [ar, ac] of ALL8) {
      const lr = r + ar, lc = c + ac;
      if (!inBoard(lr, lc) || b[lr][lc] !== B) continue;
      for (const [dr, dc] of DIAG) {
        const caps = [];
        let rr = lr + dr, cc = lc + dc;
        while (inBoard(rr, cc)) {
          const t = b[rr][cc];
          if (t && t[0] === side) break;
          if (t) caps.push([rr, cc]);
          out.push({ kind: 'vaticannon', from: [lr, lc], to: [rr, cc], piece: B, thrower: [r, c], captures: caps.slice() });
          rr += dr; cc += dc;
        }
      }
    }
  }
}

function findKing(s, color) {
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (s.board[r][c] === color + 'K') return [r, c];
  return null;
}

// Classic attack test: a fast first check before the full one in inCheck.
function isAttacked(s, target, by) {
  const b = s.board;
  const [r, c] = target;
  const has = (rr, cc, types) => inBoard(rr, cc) && b[rr][cc] && b[rr][cc][0] === by && types.includes(b[rr][cc][1]);
  for (const [dr, dc] of KNIGHT) if (has(r + dr, c + dc, 'NX')) return true;
  for (const [dr, dc] of ALL8) if (has(r + dr, c + dc, 'K')) return true;
  const pr = by === 'w' ? r + 1 : r - 1;
  if (has(pr, c - 1, 'P') || has(pr, c + 1, 'P')) return true;
  const ray = (dirs, types) => dirs.some(([dr, dc]) => {
    let rr = r + dr, cc = c + dc;
    while (inBoard(rr, cc)) {
      if (b[rr][cc]) return b[rr][cc][0] === by && types.includes(b[rr][cc][1]);
      rr += dr; cc += dc;
    }
    return false;
  });
  return ray(DIAG, 'BQ') || ray(ORTHO, 'RQX');
}

// A king is in check when the opponent has any move that would remove it,
// including the anarchy moves (a Vaticannon can fly through to the king).
export function inCheck(s, color) {
  const k = findKing(s, color);
  if (!k) return false;
  if (isAttacked(s, k, other(color))) return true;
  return pseudoMoves(s, other(color), false).some(m => m.captures.some(x => same(x, k)));
}

const boardKey = (s) => s.board.map(r => r.map(p => p || '.').join('')).join('/');

export function legalMoves(s) {
  const side = s.turn;
  const legal = [];
  const seen = new Set();
  // Plain moves first, so an anarchy move with exactly the same result is dropped.
  const order = { move: 0, double: 0, castle: 0, ep: 0, ownpassant: 1, fuse: 1, caballo: 2, bastarda: 2, vaticano: 2, vaticannon: 3 };
  const all = pseudoMoves(s, side, true).sort((a, b) => order[a.kind] - order[b.kind]);
  for (const m of all) {
    const after = applyMove(s, m);
    if (inCheck(after, side)) continue;
    const id = `${sq(...m.from)}${sq(...m.to)}${m.promo || ''}|${boardKey(after)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    legal.push(m);
  }
  return legal;
}

/* ---------------- making moves ---------------- */

export function applyMove(s0, m) {
  const s = cloneState(s0);
  const b = s.board;
  const side = s.turn;
  const opp = other(side);
  const [fr, fc] = m.from;
  const [tr, tc] = m.to;
  const moving = b[fr][fc];

  for (const p of s.passants) p.ttl -= 1;
  s.passants = s.passants.filter(p => p.ttl > 0 && !(
    (m.kind === 'ep' || m.kind === 'ownpassant') && same(p.sq, m.to)));

  for (const [cr, cc] of m.captures) b[cr][cc] = null;

  switch (m.kind) {
    case 'vaticano': {
      const other = b[tr][tc];
      b[tr][tc] = moving;
      b[fr][fc] = other;
      break;
    }
    case 'fuse':
      b[fr][fc] = null;
      b[tr][tc] = side + 'X';
      break;
    case 'bastarda':
      b[fr][fc] = opp + 'P';
      b[tr][tc] = moving;
      break;
    case 'castle': {
      const row = fr;
      if (m.side === 'K') { b[row][5] = b[row][7]; b[row][7] = null; }
      else { b[row][3] = b[row][0]; b[row][0] = null; }
      b[fr][fc] = null;
      b[tr][tc] = moving;
      break;
    }
    default:
      b[fr][fc] = null;
      b[tr][tc] = m.promo ? side + m.promo : moving;
  }

  if (m.kind === 'double') s.passants.push({ sq: [(fr + tr) / 2, fc], owner: side, ttl: 2 });

  // Castling rights follow the board: a right survives only while the king
  // and that rook have never left their home squares.
  const c = s.castling;
  if (b[7][4] !== 'wK') { c.K = false; c.Q = false; }
  if (b[7][7] !== 'wR') c.K = false;
  if (b[7][0] !== 'wR') c.Q = false;
  if (b[0][4] !== 'bK') { c.k = false; c.q = false; }
  if (b[0][7] !== 'bR') c.k = false;
  if (b[0][0] !== 'bR') c.q = false;

  const pawnMove = moving && moving[1] === 'P';
  s.half = pawnMove || m.captures.length || m.kind === 'fuse' || m.kind === 'bastarda' ? 0 : s.half + 1;
  if (side === 'b') s.full += 1;
  s.turn = opp;
  return s;
}

/* ---------------- keys, SAN, status ---------------- */

export const moveKey = (m) => `${m.kind}:${sq(...m.from)}${sq(...m.to)}${m.promo || ''}`;

export function findMove(s, key, moves = legalMoves(s)) {
  return moves.find(m => moveKey(m) === key) || null;
}

const LETTER = { N: 'N', B: 'B', R: 'R', Q: 'Q', K: 'K', X: 'Kn', P: '' };

export function status(s, moves = legalMoves(s)) {
  const check = inCheck(s, s.turn);
  if (moves.length) return { over: false, result: null, winner: null, check };
  return check
    ? { over: true, result: 'checkmate', winner: other(s.turn), check }
    : { over: true, result: 'stalemate', winner: null, check };
}

export function san(before, m, moves = legalMoves(before)) {
  const after = applyMove(before, m);
  const st = status(after);
  const suffix = st.result === 'checkmate' ? '#' : st.check ? '+' : '';
  const to = sq(...m.to);
  const from = sq(...m.from);
  const x = m.captures.length ? 'x' : '';
  let text;
  switch (m.kind) {
    case 'castle': text = m.side === 'K' ? 'O-O' : 'O-O-O'; break;
    case 'vaticano': text = 'Il Vaticano!!'; break;
    case 'vaticannon': text = `B${from}${x}${to} Il Vaticannon!!`; break;
    case 'fuse': text = `N${from}=Kn${to}`; break;
    case 'caballo': text = `N${from}${x}${to} El Caballo`; break;
    case 'bastarda': text = `K${x}${to} La Bastarda`; break;
    case 'ep': text = `${from[0]}x${to} e.p.`; break;
    case 'ownpassant': text = `${from[0]}x${to} Own Passant`; break;
    default: {
      const L = LETTER[m.piece[1]];
      if (!L) {
        text = (x ? from[0] + 'x' : '') + to + (m.promo ? '=' + m.promo : '');
        break;
      }
      const rivals = moves.filter(o => o.kind === 'move' && o.piece === m.piece && same(o.to, m.to) && !same(o.from, m.from));
      let dis = '';
      if (rivals.length) {
        const sameFile = rivals.some(o => o.from[1] === m.from[1]);
        const sameRank = rivals.some(o => o.from[0] === m.from[0]);
        dis = !sameFile ? from[0] : !sameRank ? from[1] : from;
      }
      text = L + dis + x + to;
    }
  }
  return text + suffix;
}

/* ---------------- Game: a position plus its history ---------------- */

export class Game {
  constructor(fen = START_FEN) {
    this.startFEN = fen;
    this.reset();
  }

  reset() {
    this.state = parseFEN(this.startFEN);
    this.history = []; // { key, san, move, before }
    this._moves = null;
  }

  get moves() {
    if (!this._moves) this._moves = legalMoves(this.state);
    return this._moves;
  }

  status() { return status(this.state, this.moves); }

  // Accepts a move object, a move key, or a SAN string. Returns the history entry or null.
  play(moveOrKey) {
    const moves = this.moves;
    let m;
    if (typeof moveOrKey === 'string') {
      m = findMove(this.state, moveOrKey, moves) ||
          moves.find(x => san(this.state, x, moves) === moveOrKey) || null;
    } else {
      const key = moveOrKey && moveKey(moveOrKey);
      m = key ? findMove(this.state, key, moves) : null;
    }
    if (!m || this.status().over) return null;
    const entry = { key: moveKey(m), san: san(this.state, m, moves), move: m, before: this.state };
    this.state = applyMove(this.state, m);
    this.history.push(entry);
    this._moves = null;
    return entry;
  }

  undo(n = 1) {
    let done = 0;
    while (done < n && this.history.length) {
      this.state = this.history.pop().before;
      done++;
    }
    this._moves = null;
    return done;
  }

  // Undo back to a given history length.
  truncate(length) { return this.undo(this.history.length - length); }

  keys() { return this.history.map(h => h.key); }

  static fromKeys(keys, fen = START_FEN) {
    const g = new Game(fen);
    for (const k of keys) if (!g.play(k)) throw new Error(`illegal move in replay: ${k}`);
    return g;
  }
}
