// End-to-end browser tests. Starts a static file server and a local PeerJS
// signalling server, then drives several browser contexts with Playwright.
//   cd tests/e2e && npm install && npm test
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { PeerServer } from 'peer';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const SIGNAL_PORT = 9311;

const files = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  try {
    const body = await readFile(join(ROOT, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end();
  }
});
await new Promise(r => files.listen(0, '127.0.0.1', r));
const signal = PeerServer({ port: SIGNAL_PORT, host: '127.0.0.1', path: '/' });
const BASE = `http://127.0.0.1:${files.address().port}/?signal=127.0.0.1:${SIGNAL_PORT}`;

const browser = await chromium.launch({ args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
const pages = [];
async function openPage(url = BASE) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { console.error('PAGE ERROR', e.message); failures.push(e.message); });
  await page.goto(url);
  pages.push(page);
  return page;
}

const failures = [];
// Set SCREENSHOTS=/some/dir to save screenshots for a visual check.
const shot = (page, name) => process.env.SCREENSHOTS && page.screenshot({ path: join(process.env.SCREENSHOTS, name + '.png') });
let passed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`ok   ${name} (${Date.now() - t0} ms)`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${err.message.split('\n').join('\n     ')}`);
  }
}

const click = (page, sq) => page.click(`#board .sq[data-sq="${sq}"]`);
const move = async (page, from, to) => { await click(page, from); await click(page, to); };
const moves = (page) => page.$$eval('#moveList .mv', els => els.map(e => e.textContent));
const status = (page) => page.textContent('#statusBox');
const until = async (page, fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 100 });
const waitMoves = (page, n) => until(page, (n) => document.querySelectorAll('#moveList .mv').length === n, n);
const waitStatus = (page, text, timeout) => until(page, (t) => document.getElementById('statusBox').textContent.includes(t), text, timeout);

async function createRoom(page, { name = 'Test room', color = 'w', listed = true } = {}) {
  await page.fill('#roomNameInput', name);
  await page.selectOption('#colorSelect', color);
  if (!listed) await page.uncheck('#publicCheck');
  await page.click('#createForm button[type=submit]');
  await until(page, () => !!document.getElementById('inviteCode').textContent);
  return page.textContent('#inviteCode');
}

/* ---------------- tests ---------------- */

await test('local game: moves and undo', async () => {
  const p = await openPage();
  await p.click('#localBtn');
  await move(p, 'e2', 'e4');
  await move(p, 'e7', 'e5');
  const ms = await moves(p);
  if (ms.join(' ') !== 'e4 e5') throw new Error(`moves: ${ms}`);
  await p.click('#undoBtn');
  if ((await moves(p)).length !== 1) throw new Error('undo failed');
  await shot(p, 'local');
  await p.click('#leaveBtn');
});

let host, guest, code; // eslint-disable-line prefer-const

await test('host creates a room and a guest joins by link', async () => {
  host = await openPage();
  await host.fill('#nameInput', 'Alice'); await host.press('#nameInput', 'Tab');
  code = await createRoom(host);
  if (!/^[A-Z2-9]{5}$/.test(code)) throw new Error(`bad code ${code}`);
  const link = await host.inputValue('#inviteLink');
  guest = await openPage(link.replace(/^http:\/\/[^/]+\/[^#]*/, BASE));
  await waitStatus(guest, 'Alice is thinking');
  await waitStatus(host, 'Your move');
});

await test('moves sync both ways', async () => {
  await move(host, 'e2', 'e4');
  await waitMoves(guest, 1);
  await move(guest, 'e7', 'e5');
  await waitMoves(host, 2);
  // Guest can't move on the host's turn.
  await move(guest, 'd7', 'd5');
  await host.waitForTimeout(300);
  if ((await moves(host)).length !== 2) throw new Error('guest moved out of turn');
});

await test('guest reload resumes the same game', async () => {
  await guest.reload();
  await waitMoves(guest, 2);
  await waitStatus(guest, 'Alice is thinking');
  await move(host, 'g1', 'f3');
  await waitMoves(guest, 3);
  await shot(guest, 'online-guest');
});

await test('takeback needs the opponent to accept', async () => {
  await guest.click('#undoBtn'); // guest has no move to take back yet? it has e5 + host replied -> undo to 1
  await until(host, () => !document.getElementById('requestBox').hidden);
  await host.click('#acceptBtn');
  await waitMoves(guest, 1);
  await waitMoves(host, 1);
  await waitStatus(guest, 'Your move');
});

await test('takebacks asked by both at once are both declined, boards stay equal', async () => {
  await move(guest, 'e7', 'e5');
  await waitMoves(host, 2);
  await move(host, 'g1', 'f3');
  await waitMoves(guest, 3);
  await Promise.all([host.click('#undoBtn'), guest.click('#undoBtn')]);
  await until(host, () => document.getElementById('requestBox').hidden);
  await until(guest, () => document.getElementById('requestBox').hidden);
  await host.waitForTimeout(300);
  if ((await moves(host)).join() !== (await moves(guest)).join()) throw new Error('boards differ');
  if ((await moves(host)).length !== 3) throw new Error('a takeback was applied');
  await move(guest, 'b8', 'c6');
  await waitMoves(host, 4);
});

await test('resign ends the game on both sides, rematch swaps colours', async () => {
  await guest.click('#resignBtn');
  await guest.click('#confirmDlg button[value=yes]');
  await waitStatus(host, 'resigned');
  await waitStatus(guest, 'You resigned');
  await host.click('#rematchBtn');
  await until(guest, () => !document.getElementById('requestBox').hidden);
  await guest.click('#acceptBtn');
  await waitStatus(guest, 'Your move'); // guest is White now
  await waitMoves(host, 0);
});

let lobbyViewer, host2;

await test('public rooms are listed and joinable from the list', async () => {
  lobbyViewer = await openPage();
  host2 = await openPage();
  await host2.fill('#nameInput', 'Bob'); await host2.press('#nameInput', 'Tab');
  await createRoom(host2, { name: 'Bob room', color: 'b' });
  await until(lobbyViewer, () => [...document.querySelectorAll('#roomList li')].some(li => li.textContent.includes('Bob room') && li.textContent.includes('you play White')));
  // Alice's room is in progress.
  await until(lobbyViewer, () => [...document.querySelectorAll('#roomList li.playing')].some(li => li.textContent.includes('Test room')));
  await shot(lobbyViewer, 'home');
  await shot(host2, 'waiting');
  const btn = lobbyViewer.locator('#roomList li', { hasText: 'Bob room' }).locator('button');
  await btn.click();
  await waitStatus(lobbyViewer, 'Your move');
  await waitStatus(host2, 'is thinking');
});

await test('private rooms are not listed', async () => {
  const p = await openPage();
  await createRoom(p, { name: 'Secret room', listed: false });
  await lobbyViewer.waitForTimeout(1500);
  const listed = await host2.evaluate(() => document.body.textContent.includes('Secret room'));
  const other = await openPage();
  await other.waitForTimeout(2500);
  if (listed || await other.evaluate(() => document.getElementById('roomList').textContent.includes('Secret room'))) throw new Error('private room was listed');
  await other.context().close();
  await p.context().close();
});

await test('host reload resumes the room and the guest reconnects', async () => {
  await move(guest, 'e2', 'e4'); // guest is White after the rematch
  await waitMoves(host, 1);
  await host.reload();
  await waitMoves(host, 1);
  if ((await host.textContent('#statusBox')).includes('Waiting for an opponent')) throw new Error('host lost its guest');
  await waitStatus(host, 'Your move', 40000);
  await move(host, 'e7', 'e5');
  await waitMoves(guest, 2);
});

await test('a duplicated guest tab takes the seat once, without a tug of war', async () => {
  const id = await guest.evaluate(() => sessionStorage.getItem('ac-guest-id'));
  const dup = await guest.context().newPage();
  dup.on('pageerror', (e) => failures.push(e.message));
  await dup.addInitScript((v) => sessionStorage.setItem('ac-guest-id', v), id);
  await dup.goto(guest.url());
  await waitMoves(dup, 2);
  await waitStatus(guest, 'Room closed');
  const before = await host.evaluate(() => window.anarchy.match.channel?.peerId);
  await host.waitForTimeout(4000);
  if (await host.evaluate(() => window.anarchy.match.channel?.peerId) !== before) throw new Error('seat changed hands again');
  if (!(await status(guest)).includes('Room closed')) throw new Error('old tab came back');
});

await test('room list survives the keeper closing its tab', async () => {
  const lobbyStates = () => Promise.all(pages.map(p => p.isClosed() ? 'closed' : p.evaluate(() => window.anarchy.lobby.state)));
  // The host's reload above may have taken the keeper away; wait for the tabs to settle.
  let states;
  for (let i = 0; i < 60; i++) {
    states = await lobbyStates();
    const open = states.filter(s => s !== 'closed');
    if (open.filter(s => s === 'keeper').length === 1 && open.every(s => s === 'keeper' || s === 'member')) break;
    await pages[1].waitForTimeout(500);
  }
  const keeperIdx = states.indexOf('keeper');
  if (keeperIdx < 0) throw new Error(`no keeper among ${states}`);
  if (states.filter(s => s === 'keeper').length !== 1) throw new Error(`several keepers: ${states}`);
  if (!states.every(s => ['keeper', 'member', 'closed'].includes(s))) throw new Error(`not settled: ${states}`);
  // Look for a room whose host survives: whichever tab kept the list is closed.
  const survivor = pages[keeperIdx] === host2 ? 'Test room' : 'Bob room';
  const closingHost = pages[keeperIdx] === host;
  await pages[keeperIdx].context().close();
  const late = await openPage();
  await until(late, (name) => document.getElementById('roomList').textContent.includes(name), survivor, 45000);
  const after = await lobbyStates();
  if (after.filter(s => s === 'keeper').length !== 1) throw new Error(`keepers after failover: ${after}`);
  console.log('     keeper moved from tab', keeperIdx, 'to tab', after.indexOf('keeper'));
  if (closingHost) host = null;
});

await test('joining a code that does not exist shows an error', async () => {
  const p = await openPage(BASE + '#ZZZZZ');
  await until(p, () => !document.getElementById('home').hidden, undefined, 30000);
  const t = await p.textContent('#toast');
  if (!/No room/i.test(t)) throw new Error(`toast: ${t}`);
});

await browser.close();
files.close();
signal.close?.();
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
