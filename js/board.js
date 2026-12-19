// Interactive board view. Knows nothing about networking: it shows a Game and
// calls onMove(move) when the user picks a legal move.
import { sq, inCheck } from './engine.js';

export const pieceSrc = (p) => `pieces/${p}.${p[1] === 'X' ? 'png' : 'svg'}`;

const SPECIAL_LABEL = {
  move: 'Normal move',
  double: 'Normal move',
  castle: 'Castle',
  ep: 'En passant',
  ownpassant: 'Own Passant',
  fuse: 'Knook fusion',
  caballo: 'El Caballo',
  bastarda: 'La Bastarda',
  vaticano: 'Il Vaticano',
  vaticannon: 'Il Vaticannon',
};
const isSpecial = (m) => !['move', 'double', 'castle', 'ep'].includes(m.kind);
const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];

export class BoardView {
  constructor(el, { onMove, choose }) {
    this.el = el;
    this.onMove = onMove;
    this.choose = choose; // async (title, options:[{label, img?, value}]) => value|null
    this.game = null;
    this.orientation = 'w';
    this.canMove = () => false; // (color) => boolean
    this.selected = null;
    this.drag = null;
    this.squares = [];
    this.build();
  }

  build() {
    this.el.innerHTML = '';
    for (let i = 0; i < 64; i++) {
      const d = document.createElement('div');
      d.className = 'sq';
      this.el.appendChild(d);
      this.squares.push(d);
    }
    this.el.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onDragMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    window.addEventListener('pointercancel', () => this.cancelDrag());
  }

  // Display index (0 = top-left as seen) <-> board coordinates.
  coordsOf(i) {
    const row = Math.floor(i / 8), col = i % 8;
    return this.orientation === 'w' ? [row, col] : [7 - row, 7 - col];
  }
  indexOf([r, c]) {
    return this.orientation === 'w' ? r * 8 + c : (7 - r) * 8 + (7 - c);
  }

  set({ game, orientation, canMove }) {
    if (game !== undefined && game !== this.game) { this.game = game; this.selected = null; }
    if (orientation) this.orientation = orientation;
    if (canMove) this.canMove = canMove;
    this.render();
  }

  movesFrom(from) {
    return this.game.moves.filter(m => same(m.from, from));
  }

  render() {
    const g = this.game;
    if (!g) return;
    const st = g.state;
    const last = g.history.length ? g.history[g.history.length - 1].move : null;
    const checkSq = inCheck(st, st.turn) ? findKing(st.board, st.turn) : null;
    const targets = new Map(); // index -> special?
    if (this.selected) {
      for (const m of this.movesFrom(this.selected)) {
        const idx = this.indexOf(m.to);
        targets.set(idx, (targets.get(idx) || false) || isSpecial(m));
      }
    }
    const myTurn = this.canMove(st.turn) && !g.status().over;

    this.squares.forEach((d, i) => {
      const [r, c] = this.coordsOf(i);
      const p = st.board[r][c];
      const cls = ['sq', (r + c) % 2 ? 'dark' : 'light'];
      if (last && (same(last.from, [r, c]) || same(last.to, [r, c]))) cls.push('last');
      if (same(this.selected, [r, c])) cls.push('selected');
      if (same(checkSq, [r, c])) cls.push('check');
      if (targets.has(i)) cls.push('target', ...(p ? ['occupied'] : []), ...(targets.get(i) ? ['special'] : []));
      if (myTurn && p && p[0] === st.turn) cls.push('interactive');
      if (targets.has(i)) cls.push('interactive');
      if (this.drag && same(this.drag.from, [r, c]) && this.drag.moved) cls.push('dragging');
      d.className = cls.join(' ');
      d.dataset.sq = sq(r, c);

      let html = '';
      if (p) html += `<img class="piece" src="${pieceSrc(p)}" alt="${p}" draggable="false">`;
      const row = Math.floor(i / 8), col = i % 8;
      if (row === 7) html += `<span class="coord file">${sq(r, c)[0]}</span>`;
      if (col === 0) html += `<span class="coord rank">${sq(r, c)[1]}</span>`;
      if (d._html !== html) { d.innerHTML = html; d._html = html; }
    });
  }

  squareAt(x, y) {
    const rect = this.el.getBoundingClientRect();
    if (x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom) return null;
    const col = Math.floor((x - rect.left) / (rect.width / 8));
    const row = Math.floor((y - rect.top) / (rect.height / 8));
    return this.coordsOf(row * 8 + col);
  }

  ownPiece([r, c]) {
    const st = this.game.state;
    const p = st.board[r][c];
    return p && p[0] === st.turn && this.canMove(st.turn) && !this.game.status().over;
  }

  onDown(e) {
    if (!this.game || e.button > 0) return;
    const at = this.squareAt(e.clientX, e.clientY);
    if (!at) return;
    e.preventDefault();
    if (this.selected && !same(this.selected, at) && this.movesFrom(this.selected).some(m => same(m.to, at))) {
      this.tryMove(this.selected, at);
      return;
    }
    if (this.ownPiece(at)) {
      const reclick = same(this.selected, at);
      this.selected = at;
      const [r, c] = at;
      this.drag = { from: at, x: e.clientX, y: e.clientY, moved: false, reclick, piece: this.game.state.board[r][c] };
      this.render();
      return;
    }
    this.selected = null;
    this.render();
  }

  onDragMove(e) {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
    if (!d.moved) {
      d.moved = true;
      d.ghost = document.createElement('img');
      d.ghost.className = 'drag-ghost';
      d.ghost.src = pieceSrc(d.piece);
      document.body.appendChild(d.ghost);
      this.render();
    }
    d.ghost.style.left = e.clientX + 'px';
    d.ghost.style.top = e.clientY + 'px';
    const at = this.squareAt(e.clientX, e.clientY);
    this.squares.forEach(s => s.classList.remove('hover'));
    if (at) this.squares[this.indexOf(at)].classList.add('hover');
  }

  onUp(e) {
    const d = this.drag;
    if (!d) return;
    this.cancelDrag();
    const at = this.squareAt(e.clientX, e.clientY);
    if (d.moved) {
      if (at && !same(at, d.from) && this.movesFrom(d.from).some(m => same(m.to, at))) this.tryMove(d.from, at);
      else this.render();
    } else if (d.reclick && same(at, d.from)) {
      this.selected = null; // clicking the selected piece again deselects it
      this.render();
    }
  }

  cancelDrag() {
    if (!this.drag) return;
    this.drag.ghost?.remove();
    this.squares.forEach(s => s.classList.remove('hover'));
    this.drag = null;
  }

  async tryMove(from, to) {
    const options = this.movesFrom(from).filter(m => same(m.to, to));
    const game = this.game;
    let move = options[0];
    if (options.length > 1) {
      const color = game.state.turn;
      const choices = options.map(m => m.promo
        ? { value: m, label: { Q: 'Queen', R: 'Rook', B: 'Bishop', N: 'Knight' }[m.promo], img: pieceSrc(color + m.promo) }
        : { value: m, label: SPECIAL_LABEL[m.kind] });
      const promo = options.every(m => m.promo);
      move = await this.choose(promo ? 'Promote to' : 'Which move?', choices);
    }
    this.selected = null;
    if (move && game === this.game) this.onMove(move);
    else this.render();
  }
}

function findKing(board, color) {
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) if (board[r][c] === color + 'K') return [r, c];
  return null;
}
