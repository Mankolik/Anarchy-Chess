# Anarchy Chess rewrite + lobby Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-file game with a tested rules engine, one-click invite links and a serverless room list, still served as static files from GitHub Pages.

**Architecture:** Pure rules engine (`js/engine.js`) used by a DOM board (`js/board.js`), a thin PeerJS layer (`js/net.js`), an online-match controller (`js/online.js`), a lobby with keeper election (`js/lobby.js`) and an app shell (`js/main.js`). No build step; ES modules.

**Tech Stack:** Vanilla JS modules, PeerJS 1.5.5 (vendored UMD), `node --test` for engine tests, Playwright + `peer` 1.0.2 (local signalling server) for e2e.

**Spec:** `docs/superpowers/specs/2026-12-18-rewrite-and-lobby-design.md`

## Global Constraints
- No server of our own, no build step; everything loads from the repo on Pages.
- Special moves keep today's behaviour: Il Vaticano (orthogonal B‥B with two enemy pawns between, swap + capture), Il Vaticannon (adjacent friendly bishop launched diagonally, piercing enemies, stopped by friends), Knook fusion (knight onto friendly rook by knight move → knook = knight+rook), El Caballo (knight jumps via a friendly knight a knight-move away), La Bastarda (king adjacent to enemy queen, not on back rank, steps directly away; origin becomes enemy pawn), Own Passant (2-ply EP lifetime; owner may capture own double-pushed pawn diagonally backwards).
- Promotion choices Q, R, B, N.
- Peer ids: `anarchy-chess-v2-room-<CODE>`, `anarchy-chess-v2-lobby`. Room code: 5 chars from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`.
- Invite link: `<page url>#<CODE>`.

## Review Focus
1. Two different moves with the same from/to (King step vs La Bastarda; Vaticannon vs plain bishop move) — must be distinguishable in the UI and on the wire. Test: keys unique; `findMove` round-trip for every legal move in fixture positions.
2. Kings capturable by special moves (Caballo, Vaticannon pierce) — "check" must mean "opponent has any move that removes the king". Test: Caballo threat counts as check; a move leaving king en prise to Vaticannon is illegal.
3. Castling after the rook became a knook or the king moved via La Bastarda — must be impossible. Test in engine.
4. Guest refreshes / phone drops mid-game — rejoining the same link resumes the game. e2e test.
5. Lobby keeper tab closes — remaining visitors still see rooms within a few seconds. e2e test.

---

### Task 1: Rules engine core
**Files:** Create `js/engine.js`, `tests/engine.test.mjs`
**Interfaces (Produces):**
- `START_FEN`, `parseFEN(fen) -> State`, `toFEN(state) -> string`
- State: `{board: (string|null)[8][8] /* 'wP', r=0 is rank 8 */, turn:'w'|'b', castling:{K,Q,k,q}, ep:[r,c]|null, epTTL:number, epOwner:'w'|'b'|null, half, full}`
- Move: `{kind, from:[r,c], to:[r,c], piece, captures:[[r,c]], promo?, ...}`; kinds `move|double|castle|ep|ownpassant|fuse|caballo|bastarda|vaticano|vaticannon`
- `legalMoves(state) -> Move[]`, `applyMove(state, move) -> State` (pure), `inCheck(state, color) -> boolean`, `moveKey(move) -> string`, `findMove(state, key) -> Move|null`, `sq(r,c) -> 'e4'`, `parseSq('e4') -> [r,c]`
- [ ] Tests: start position has 20 moves; perft(2)=400 and perft(3)=8902 from start (no anarchy moves possible that early); castling blocked through attacked square; EP capture removes pawn; own passant available only to owner on its next turn; promotion yields 4 moves per square.
- [ ] Implement; check = any opponent pseudo-move whose `captures` contains the king square; castling also requires king on e-file home and actual rook in corner; castling rights recomputed from board after every move.
- [ ] Run `node --test tests/` → pass. Commit.

### Task 2: Anarchy moves, dedupe, keys
**Files:** Modify `js/engine.js`, `tests/engine.test.mjs`
- [ ] Tests (one fixture FEN each): fusion makes `wX`; knook moves like N+R and gives check; Caballo reaches two-hop squares and threatens king; Bastarda leaves black pawn on origin and is distinct from the plain king step; Vaticano from either bishop swaps and removes both pawns; Vaticannon pierces two enemies, is stopped by a friend; keys unique and `findMove(s, moveKey(m))` returns an equivalent move for all legal moves in every fixture.
- [ ] Implement; drop a special move when another move with the same from/to yields an identical board (plain moves generated first so they win).
- [ ] Run tests → pass. Commit.

### Task 3: SAN, status, Game wrapper
**Files:** Modify `js/engine.js`, tests
**Produces:** `san(before, move) -> string`, `status(state) -> {over, result:'checkmate'|'stalemate'|null, winner, check}`, `class Game { constructor(fen?); state; history:[{key,san,move}]; moves; play(moveOrKey)->entry|null; undo(n=1); reset(); keys() }`
- [ ] Tests: fool's mate → `Qh4#`, status checkmate winner b; disambiguation `Nbd2`; `Game.play` by key then `undo` restores FEN.
- [ ] Implement, run, commit.

### Task 4: Static shell, board, local play
**Files:** Create `index.html`, `css/style.css`, `js/board.js`, `js/main.js`, `pieces/*.svg` (cburnett, from lichess), `vendor/peerjs.min.js`, `.nojekyll`; delete old `index2.html`.
**Produces:** `class BoardView { constructor(el, {onMove}); render(game, {orientation, interactive, myColor}) }` — click and drag, legal-target dots, last move + check highlight, coordinates, chooser dialog when several legal moves share from/to (promotion shows piece images).
- [ ] Playwright smoke script (`tests/e2e/local.mjs`): load page via static server, play local e4 e5, see moves list `1. e4 e5`; screenshot for review.
- [ ] Commit.

### Task 5: Online rooms
**Files:** Create `js/net.js`, `js/online.js`, `tests/e2e/online.mjs`; modify `js/main.js`
**Produces (net.js):** `peerOptions()` (honours `?signal=host:port` for tests), `openPeer(id?) -> Promise<Peer>`, `connectTo(peer, id, timeoutMs) -> Promise<Channel>`, `class Channel { send(obj); on('message'|'close', fn); close() }` with ping every 4 s, dead after 12 s, `newRoomCode()`.
**Protocol:** `hello{name}`, `start{color, moves, names}`, `move{key, n}`, `resync`, `state{moves}`, `resign`, `undo-req{to}`, `undo-ok{to}`, `undo-no`, `rematch-req`, `rematch-ok`, `full`, `bye`.
- [ ] e2e against local `peer` server: host creates room (white), guest opens `#CODE`, moves sync both ways incl. La Bastarda in a set-up line; guest reload resumes same moves; resign shows result on both.
- [ ] Commit.

### Task 6: Lobby
**Files:** Create `js/lobby.js`, `tests/e2e/lobby.mjs`; modify `js/main.js`
**Produces:** `class Lobby { start(); announce(room|null); on('rooms', fn(rooms, online)); stop() }`; keeper broadcast `rooms{rooms, online}` on change and every 10 s; member messages `announce{room}`, `withdraw`.
- [ ] e2e: A opens home (becomes keeper), B creates public room, C sees it and joins via list; close A → C/B reconnect, list reappears within 10 s.
- [ ] Commit.

### Task 7: Docs
- [ ] README: how to play, rules of each special move, online play, how the lobby works, local dev (`python3 -m http.server`), tests, credits/licences. Commit and push.
