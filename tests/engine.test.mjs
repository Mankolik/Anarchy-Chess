import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  START_FEN, parseFEN, toFEN, legalMoves, applyMove, inCheck, moveKey,
  findMove, sq, parseSq, san, status, Game,
} from '../js/engine.js';

const at = (s, a) => { const [r, c] = parseSq(a); return s.board[r][c]; };
const movesFrom = (s, a) => legalMoves(s).filter(m => sq(...m.from) === a);
const movesTo = (s, from, to) => movesFrom(s, from).filter(m => sq(...m.to) === to);
const playSeq = (s, ...keysOrSans) => keysOrSans.reduce((st, k) => {
  const m = legalMoves(st).find(x => moveKey(x) === k || san(st, x) === k);
  assert.ok(m, `move ${k} not legal in ${toFEN(st)}`);
  return applyMove(st, m);
}, s);

function perft(s, d) {
  if (d === 0) return 1;
  let n = 0;
  for (const m of legalMoves(s)) n += perft(applyMove(s, m), d - 1);
  return n;
}

function assertKeysRoundTrip(s) {
  const ms = legalMoves(s);
  const keys = ms.map(moveKey);
  assert.equal(new Set(keys).size, keys.length, `duplicate keys: ${keys.join(' ')}`);
  for (const m of ms) {
    const f = findMove(s, moveKey(m));
    assert.ok(f, `findMove failed for ${moveKey(m)}`);
    assert.equal(toFEN(applyMove(s, f)), toFEN(applyMove(s, m)));
  }
}

/* ---------- core ---------- */

test('FEN round-trips', () => {
  assert.equal(toFEN(parseFEN(START_FEN)), START_FEN);
  const f = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 3 17';
  assert.equal(toFEN(parseFEN(f)), f);
});

test('start position has 20 moves and perft matches standard chess', () => {
  const s = parseFEN(START_FEN);
  assert.equal(legalMoves(s).length, 20);
  assert.equal(perft(s, 2), 400);
  assert.equal(perft(s, 3), 8902);
});

test('applyMove does not mutate its input', () => {
  const s = parseFEN(START_FEN);
  const before = toFEN(s);
  applyMove(s, legalMoves(s)[0]);
  assert.equal(toFEN(s), before);
});

test('castling both sides, blocked through attacked square', () => {
  const s = parseFEN('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
  const castles = movesFrom(s, 'e1').filter(m => m.kind === 'castle').map(m => sq(...m.to)).sort();
  assert.deepEqual(castles, ['c1', 'g1']);
  const after = applyMove(s, movesTo(s, 'e1', 'g1')[0]);
  assert.equal(at(after, 'f1'), 'wR');
  assert.equal(at(after, 'g1'), 'wK');
  assert.equal(after.castling.K, false);
  assert.equal(after.castling.Q, false);

  const attacked = parseFEN('r3k2r/8/8/8/8/8/5r2/R3K2R w KQkq - 0 1'); // f2 rook hits f1
  assert.ok(!movesFrom(attacked, 'e1').some(m => m.kind === 'castle' && sq(...m.to) === 'g1'));
});

test('check is detected and moves leaving king in check are illegal', () => {
  const s = parseFEN('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1');
  assert.ok(inCheck(s, 'w'));
  for (const m of legalMoves(s)) assert.ok(!inCheck(applyMove(s, m), 'w'));
});

test('en passant capture removes the double-pushed pawn', () => {
  let s = parseFEN('4k3/4p3/8/3P4/8/8/8/4K3 b - - 0 1');
  s = playSeq(s, 'e5');
  const ep = movesTo(s, 'd5', 'e6');
  assert.equal(ep.length, 1);
  assert.equal(ep[0].kind, 'ep');
  const after = applyMove(s, ep[0]);
  assert.equal(at(after, 'e5'), null);
  assert.equal(at(after, 'e6'), 'wP');
});

test('own passant: only the owner, only on their next turn', () => {
  // White d4 pawn; white plays e2-e4, black waits, white d4 pawn captures e4 own pawn landing on e3.
  let s = parseFEN('4k3/p7/8/8/3P4/8/4P3/4K3 w - - 0 1');
  s = playSeq(s, 'e4');
  // Black cannot own-passant (not owner) and has no pawn to EP with.
  assert.ok(!legalMoves(s).some(m => m.kind === 'ownpassant'));
  s = playSeq(s, 'a6');
  const op = movesTo(s, 'd4', 'e3');
  assert.equal(op.length, 1);
  assert.equal(op[0].kind, 'ownpassant');
  const after = applyMove(s, op[0]);
  assert.equal(at(after, 'e4'), null);
  assert.equal(at(after, 'e3'), 'wP');
  assert.equal(at(after, 'd4'), null);
  // If white does something else instead, the chance is gone.
  const later = playSeq(playSeq(s, 'Kd1'), 'a5');
  assert.ok(!legalMoves(later).some(m => m.kind === 'ownpassant'));
});

test('promotion yields Q, R, B, N options', () => {
  const s = parseFEN('8/4P3/8/8/8/8/8/k6K w - - 0 1');
  const promos = movesTo(s, 'e7', 'e8').map(m => m.promo).sort();
  assert.deepEqual(promos, ['B', 'N', 'Q', 'R']);
  const after = applyMove(s, movesTo(s, 'e7', 'e8').find(m => m.promo === 'N'));
  assert.equal(at(after, 'e8'), 'wN');
});

/* ---------- anarchy moves ---------- */

test('knook fusion: knight onto own rook by knight move', () => {
  const s = parseFEN('4k3/8/8/8/8/8/5N2/4K2R w - - 0 1'); // Nf2, Rh1 (f2->h1 is a knight move)
  const fuse = movesTo(s, 'f2', 'h1');
  assert.equal(fuse.length, 1);
  assert.equal(fuse[0].kind, 'fuse');
  const after = applyMove(s, fuse[0]);
  assert.equal(at(after, 'h1'), 'wX');
  assert.equal(at(after, 'f2'), null);
  assertKeysRoundTrip(s);
});

test('knook moves like knight + rook and gives check both ways', () => {
  const s = parseFEN('7k/8/8/8/8/8/8/K3X3 w - - 0 1');
  const targets = new Set(movesFrom(s, 'e1').map(m => sq(...m.to)));
  for (const t of ['e7', 'e8', 'h1', 'b1', 'd3', 'f3', 'c2', 'g2']) assert.ok(targets.has(t), t);
  assert.ok(inCheck(parseFEN('4k3/8/8/8/8/8/8/K3X3 b - - 0 1'), 'b')); // rook line
  assert.ok(inCheck(parseFEN('4k3/8/3X4/8/8/8/8/K7 b - - 0 1'), 'b')); // knight jump d6->e8
});

test('castling impossible once the rook became a knook', () => {
  let s = parseFEN('4k3/8/8/8/8/8/5N2/4K2R w K - 0 1');
  s = playSeq(s, 'fuse:f2h1', 'Kd8');
  assert.ok(!legalMoves(s).some(m => m.kind === 'castle'));
});

test('El Caballo: knight jumps via a friendly knight', () => {
  const s = parseFEN('4k3/8/8/8/8/5N2/8/3N3K w - - 0 1'); // no mount: no caballo
  assert.ok(!legalMoves(s).some(m => m.kind === 'caballo'));
  const s2 = parseFEN('4k3/8/8/8/8/4N3/8/3N3K w - - 0 1'); // Nd1, Ne3 (d1->e3 knight move)
  const cab = movesFrom(s2, 'd1').filter(m => m.kind === 'caballo').map(m => sq(...m.to));
  // From e3 the second hop: c2,c4,d5,f5,g4,g2,f1 (d1 is origin - excluded)
  for (const t of ['c2', 'c4', 'd5', 'f5', 'g4', 'g2', 'f1']) assert.ok(cab.includes(t), t);
  assert.ok(!cab.includes('d1'));
  assertKeysRoundTrip(s);
  assertKeysRoundTrip(s2);
});

test('El Caballo can capture an enemy piece two hops away', () => {
  const s = parseFEN('4k3/8/8/3r4/8/4N3/8/3N3K w - - 0 1'); // Nd1 via Ne3 -> d5 rook
  const cap = movesTo(s, 'd1', 'd5');
  assert.equal(cap.length, 1);
  assert.equal(cap[0].kind, 'caballo');
  const after = applyMove(s, cap[0]);
  assert.equal(at(after, 'd5'), 'wN');
  assert.equal(at(after, 'd1'), null);
  assert.equal(at(after, 'e3'), 'wN');
});

test('La Bastarda: king steps away from adjacent enemy queen, leaving enemy pawn', () => {
  const s = parseFEN('4k3/8/8/8/3Kq3/8/8/8 w - - 0 1'); // wK d4, bQ e4 adjacent; c4 is away
  const both = movesTo(s, 'd4', 'c4');
  // c4 is attacked by the queen along the rank? e4 -> d4 is the king, so queen ray to c4 is blocked
  // by the king now, but after the king moves the queen would hit c4 -> plain move illegal.
  // La Bastarda leaves a black pawn on d4 which blocks the ray, so it is legal.
  assert.equal(both.length, 1);
  assert.equal(both[0].kind, 'bastarda');
  const after = applyMove(s, both[0]);
  assert.equal(at(after, 'd4'), 'bP');
  assert.equal(at(after, 'c4'), 'wK');
});

test('La Bastarda works diagonally and its key round-trips', () => {
  const s = parseFEN('4k3/8/8/8/3K4/4q3/8/8 w - - 0 1'); // bQ e3 diagonal-adjacent to wK d4; away = c5
  // A plain step to c5 is illegal (the queen x-rays through d4), so only La Bastarda goes there.
  const opts = movesTo(s, 'd4', 'c5');
  assert.deepEqual(opts.map(m => m.kind), ['bastarda']);
  assertKeysRoundTrip(s);
  const viaKey = findMove(s, moveKey(opts[0]));
  assert.equal(at(applyMove(s, viaKey), 'd4'), 'bP');
});

test('La Bastarda not available on the back rank', () => {
  const s = parseFEN('4k3/8/8/8/8/8/8/3Kq3 w - - 0 1');
  assert.ok(!legalMoves(s).some(m => m.kind === 'bastarda'));
});

test('Il Vaticano: bishops swap capturing two enemy pawns, from either bishop', () => {
  const s = parseFEN('4k3/8/8/8/2BppB2/8/8/4K3 w - - 0 1'); // Bc4 p d4 p e4 Bf4
  const fromLeft = movesTo(s, 'c4', 'f4').filter(m => m.kind === 'vaticano');
  const fromRight = movesTo(s, 'f4', 'c4').filter(m => m.kind === 'vaticano');
  assert.equal(fromLeft.length, 1);
  assert.equal(fromRight.length, 1);
  for (const m of [fromLeft[0], fromRight[0]]) {
    const after = applyMove(s, m);
    assert.equal(at(after, 'd4'), null);
    assert.equal(at(after, 'e4'), null);
    assert.equal(at(after, 'c4'), 'wB');
    assert.equal(at(after, 'f4'), 'wB');
  }
  const vert = parseFEN('4k3/8/2B5/2p5/2p5/2B5/8/4K3 w - - 0 1');
  assert.equal(movesTo(vert, 'c6', 'c3').filter(m => m.kind === 'vaticano').length, 1);
  assertKeysRoundTrip(s);
});

test('Il Vaticano needs exactly two enemy pawns', () => {
  const s = parseFEN('4k3/8/8/8/2BpnB2/8/8/4K3 w - - 0 1');
  assert.ok(!legalMoves(s).some(m => m.kind === 'vaticano'));
});

test('Il Vaticannon: launched bishop pierces enemies, stops at friends', () => {
  // Bishops c1 (thrower) and d2 (launched). d2 ray to h6: e3 p, f4 n, g5 ., h6 .
  const s = parseFEN('4k3/8/8/8/5n2/4p3/3B4/2B1K3 w - - 0 1');
  const vc = movesTo(s, 'd2', 'g5').filter(m => m.kind === 'vaticannon');
  assert.equal(vc.length, 1);
  const after = applyMove(s, vc[0]);
  assert.equal(at(after, 'e3'), null);
  assert.equal(at(after, 'f4'), null);
  assert.equal(at(after, 'g5'), 'wB');
  assert.equal(at(after, 'c1'), 'wB');
  // Plain bishop capture on e3 is not duplicated by an identical Vaticannon.
  assert.equal(movesTo(s, 'd2', 'e3').length, 1);
  // Blocked by own piece
  const blocked = parseFEN('4k3/8/8/8/5N2/4p3/3B4/2B1K3 w - - 0 1');
  assert.ok(!movesTo(blocked, 'd2', 'g5').length);
  assertKeysRoundTrip(s);
});

test('Il Vaticannon can capture through to the king, so it gives check', () => {
  // White bishops c1,d2; black pawn e3, black king h6 on the diagonal.
  const s = parseFEN('8/8/7k/8/8/4p3/3B4/2B1K3 b - - 0 1');
  assert.ok(inCheck(s, 'b'));
  // Black may not ignore it: every legal move resolves the threat.
  for (const m of legalMoves(s)) assert.ok(!inCheck(applyMove(s, m), 'b'));
});

/* ---------- SAN, status, Game ---------- */

test("fool's mate SAN and status", () => {
  const g = new Game();
  for (const k of ['f3', 'e5', 'g4', 'Qh4#']) assert.ok(g.play(k), k);
  assert.deepEqual(g.history.map(h => h.san), ['f3', 'e5', 'g4', 'Qh4#']);
  const st = status(g.state);
  assert.equal(st.over, true);
  assert.equal(st.result, 'checkmate');
  assert.equal(st.winner, 'b');
});

test('SAN disambiguation and specials', () => {
  const s = parseFEN('4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1');
  const m = movesTo(s, 'b1', 'd2')[0];
  assert.equal(san(s, m), 'Nbd2');
  const b = parseFEN('4k3/8/8/8/2BppB2/8/8/4K3 w - - 0 1');
  assert.match(san(b, movesTo(b, 'c4', 'f4')[0]), /Vaticano/);
});

test('stalemate is detected', () => {
  const st = status(parseFEN('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'));
  assert.equal(st.result, 'stalemate');
  assert.equal(st.over, true);
});

test('Game.play by key, undo restores, fromKeys replays', () => {
  const g = new Game();
  const e4 = g.moves.find(m => san(g.state, m) === 'e4');
  g.play(moveKey(e4));
  g.play('e5');
  assert.equal(g.history.length, 2);
  const keys = g.keys();
  const h = Game.fromKeys(keys);
  assert.equal(toFEN(h.state), toFEN(g.state));
  g.undo(2);
  assert.equal(toFEN(g.state), START_FEN);
  assert.equal(g.play('nonsense'), null);
});

test('random games: keys unique, replay identical, no king ever captured', () => {
  let seed = 12345;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const kinds = new Set();
  for (let g = 0; g < 25; g++) {
    const game = new Game();
    for (let ply = 0; ply < 120 && !game.status().over; ply++) {
      const ms = game.moves;
      const keys = ms.map(moveKey);
      assert.equal(new Set(keys).size, keys.length);
      // Prefer anarchy moves when available so they get exercised.
      const special = ms.filter(m => !['move', 'double'].includes(m.kind));
      const m = special.length && rand(2) ? special[rand(special.length)] : ms[rand(ms.length)];
      kinds.add(m.kind);
      game.play(m);
      const flat = game.state.board.flat();
      assert.equal(flat.filter(p => p === 'wK').length, 1);
      assert.equal(flat.filter(p => p === 'bK').length, 1);
    }
    assert.equal(toFEN(Game.fromKeys(game.keys()).state), toFEN(game.state));
  }
  for (const k of ['castle', 'fuse', 'caballo', 'vaticannon']) assert.ok(kinds.has(k), `never saw ${k}`);
});

test('cannot castle out of or through a Vaticannon-only check', () => {
  // Out of: Ba4 throws Ba5, which flies b4, through the c3 pawn, d2 and onto e1.
  const s = parseFEN('4k3/8/8/b7/b7/2P5/8/4K2R w K - 0 1');
  assert.ok(status(s).check);
  assert.ok(!legalMoves(s).some(m => m.kind === 'castle'));
  // Through: Bg4 throws Bh3, which flies through the g2 pawn to f1. Nothing else attacks f1.
  const t = parseFEN('4k3/8/8/8/6b1/7b/6P1/4K2R w K - 0 1');
  assert.ok(!status(t).check);
  assert.ok(!legalMoves(t).some(m => m.kind === 'castle'));
  // Without the throwing bishop, castling is fine.
  const u = parseFEN('4k3/8/8/8/8/7b/6P1/4K2R w K - 0 1');
  assert.ok(legalMoves(u).some(m => m.kind === 'castle'));
});

test('own passant survives the opponent answering with their own double push', () => {
  let s = parseFEN('4k3/2p5/8/8/4P3/8/3P4/4K3 w - - 0 1');
  s = playSeq(s, 'd4', 'c5');
  const op = legalMoves(s).filter(m => m.kind === 'ownpassant');
  assert.equal(op.length, 1);
  assert.equal(sq(...op[0].to), 'd3');
});
