# Anarchy Chess rewrite + easy P2P + browsable rooms — design

## Intent
The game works but the code is one tangled file, online play can desync, and
joining a friend means copy-pasting a long random PeerJS id. Make it decent:
clean code, one-click invites, and a list of open rooms — while staying a
static site on GitHub Pages with no server of our own.

## Goals
- Rules engine separated from UI and networking, covered by tests
  (`node --test`, no dependencies), all current special moves kept as they
  behave today (bugs aside): Il Vaticano (orthogonal), Il Vaticannon, Knook
  fusion, El Caballo, La Bastarda, Own Passant.
- Online moves sent unambiguously (full move identity, not from→to), so the
  peers can never apply different moves.
- Create room → short code (e.g. `KQ7XD`) + invite link `…/#KQ7XD`; opening the
  link auto-joins.
- Browse rooms: live list (room name, host name, open / in progress) with Join.
- Heartbeat-based disconnect detection; resign; rematch offer; undo only with
  opponent's consent online; New game no longer wipes an online match.
- Pieces and PeerJS vendored into the repo (no runtime CDN dependency).

## Non-goals
- Spectating, chat, clocks, accounts, ratings, TURN relay.

## Anti-goals
- Anything requiring a server we run, or a build step before Pages publishes.

## Approaches (for the room list)
1. **PeerJS lobby keeper (picked).** First visitor to Browse claims a well-known
   PeerJS id and keeps the room list; others connect to it. If the keeper
   leaves, the others race to claim the id (the PeerJS server guarantees only
   one wins) and hosts re-register. Same dependency as games, testable locally
   against a `peer` server.
2. Trystero over public Nostr relays: full mesh between lobby visitors, no
   single keeper, but a new dependency on public relays that rate-limit.
3. PeerJS `listAllPeers`: disabled on the public PeerJS cloud — not possible.

## Decided how
- Plain ES modules, no build step: `index.html`, `css/`, `js/engine.js`,
  `js/net.js`, `js/lobby.js`, `js/ui.js`, `js/main.js`, `vendor/peerjs.min.js`,
  `pieces/*.svg`. Opening via `file://` no longer works; README says to use a
  local server.
- Peer ids namespaced: `anarchy-chess-v2-room-<CODE>`, lobby
  `anarchy-chess-v2-lobby`.
- Host plays White (choice of colour on create is a nice-to-have).
- `index2.html` (old copy) removed.

## Left to the builder
Visual polish details, exact message protocol, timing constants.
