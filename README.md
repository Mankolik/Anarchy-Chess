# Anarchy Chess

Chess with the rules r/AnarchyChess deserves — Il Vaticano, Il Vaticannon, the
Knook, El Caballo, La Bastarda and Own Passant — playable on one device or
online, peer to peer. It's a static site: no server of our own, no build step.

## Play

- **Play on this device** — two players, one screen.
- **Create room** — you get a 5-character code and an invite link
  (`…/Anarchy-Chess/#KQ7XD`). Whoever opens the link joins straight away.
- **Open rooms** — public rooms show up here for everyone who has the page open.
  Click **Join** to play.
- **Join** — paste a code or link.

Online you can resign, ask for a takeback (your opponent has to accept), and
offer a rematch (colours swap). If either player reloads the page or their
connection drops, they reconnect to the same game automatically.

## Special moves

| Move | What it does |
|---|---|
| **Il Vaticano** | Two of your bishops with exactly two enemy pawns between them on a rank or file swap places, capturing both pawns. |
| **Il Vaticannon** | A bishop launches an adjacent friendly bishop along a diagonal. It flies through enemy pieces, capturing all of them, and can land on any square of its flight. Your own pieces stop it. |
| **The Knook** | A knight moving onto your own rook (by a knight move) fuses into a Knook, which moves like a knight and a rook. |
| **El Caballo** | A knight may jump onto a friendly knight a knight-move away and immediately jump again. |
| **La Bastarda** | A king standing next to the enemy queen (not on its first or last rank) can step directly away from her; the square it leaves becomes an enemy pawn. |
| **Own Passant** | If your opponent doesn't take your double-pushed pawn en passant, your own adjacent pawn may, moving diagonally backwards. |

Purple dots on the board mark squares reachable with a special move. When two
different moves land on the same square (or you promote), you're asked which one
you mean. A king is in check whenever any enemy move — special ones included —
could take it.

## How online play works without a server

- [PeerJS](https://peerjs.com)'s free public server only introduces two browsers
  to each other; the game itself flows directly between them over WebRTC
  (with PeerJS's public relay as a fallback for strict networks).
- A room is just a PeerJS id, `anarchy-chess-v2-room-<CODE>`, held by the host's
  tab. The host is the authority on the game; moves are sent as exact move ids,
  so both sides always agree on which special move was played.
- **Open rooms:** one visitor's tab quietly keeps the room list under the id
  `anarchy-chess-v2-lobby`, and everyone else connects to it. The PeerJS server
  only lets one tab hold an id, so when the keeper closes its tab the others race
  to take over, exactly one wins, and hosts re-announce their rooms. That
  usually takes 15–25 seconds; if the keeper's computer drops off the network
  without closing the tab, it can take a minute or so.

## Hosting on GitHub Pages

Settings → Pages → *Deploy from a branch* → `main`, folder `/ (root)`. That's
it; the site is plain files.

Because the page uses JavaScript modules, opening `index.html` straight from disk
(`file://`) won't work. To run it locally, serve the folder:

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

## Project layout

```
index.html          page markup
css/style.css       styles
js/engine.js        rules engine (pure, no DOM)
js/board.js         interactive board (click or drag)
js/net.js           PeerJS helpers: room codes, connections, heartbeats
js/online.js        an online match: host/guest protocol, resume, takeback, rematch
js/lobby.js         the open-rooms list and its keeper hand-over
js/main.js          screens and wiring
pieces/             piece images
vendor/peerjs.min.js
tests/              engine tests and browser tests
```

## Tests

```bash
node --test tests/*.test.mjs                 # rules engine
cd tests/e2e && npm install && npm test      # browser tests (needs Playwright + Chromium)
```

The browser tests run a local PeerJS server and point the page at it with
`?signal=127.0.0.1:9311`; you can use the same parameter to try online play
against your own [PeerJS server](https://github.com/peers/peerjs-server).

## Credits

- Piece set "cburnett" by Colin M.L. Burnett (via [lichess](https://github.com/lichess-org/lila)), GPLv2+.
- [PeerJS](https://github.com/peers/peerjs) 1.5.5, MIT (`vendor/peerjs.LICENSE`).

## License

[MIT](LICENSE)
