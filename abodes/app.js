"use strict";

/* ===========================================================================
 * Abodes — a daily Tents logic puzzle (vanilla JS).
 *
 * One 8x8 puzzle per day, the same for everyone (date-seeded pick from the
 * pre-verified pool in puzzles.js). Place a tent next to every tree so that:
 *   - tents pair one-to-one with orthogonally-adjacent trees,
 *   - no two tents touch (including diagonally),
 *   - each row/column has the clued number of tents.
 * Every shipped puzzle is solvable by pure logic — no guessing.
 *
 * It's a race against the clock: a count-up timer runs until you solve it, and
 * your time is the score (lower is better). Results persist per day and copy as
 * a spoiler-free summary (time only — never the layout).
 * ========================================================================= */

const EMPTY = 0, TENT = 1, GRASS = 2, QUESTION = 3;   // player cell states (trees are separate)

/* Abodes ships two daily modes that share all the game logic and differ only in
 * which puzzle pool they draw from (and how big the board is). Each mode has its
 * own daily pick, its own saved result/progress, and its own leaderboard. */
const MODES = {
  normal: { key: "normal", title: "Today's Camp", boardLabel: "Normal", seed: "abodes" },
  hard:   { key: "hard",   title: "Hard Camp",    boardLabel: "Hard",   seed: "abodes-hard" },
};
const MODE_ORDER = ["normal", "hard"];
function poolFor(mode) { return mode === "hard" ? ABODES_PUZZLES_HARD : ABODES_PUZZLES; }

// --- Seeded RNG (mulberry32) ------------------------------------------------
function hashString(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Deterministic index into a mode's pool for a given date, so the order is a
// stable shuffle (every puzzle is used once before any repeats). Each mode
// seeds its own shuffle so the two boards are unrelated day to day.
function dailyPuzzle(mode) {
  const pool = poolFor(mode);
  const rng = mulberry32(hashString(MODES[mode].seed));
  const idx = pool.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  // Day number since an epoch picks how far into the shuffled order we are, so
  // consecutive days step through distinct puzzles.
  const day = gameDayNumber();
  const pos = ((day % idx.length) + idx.length) % idx.length;
  return pool[idx[pos]];
}

function dateKey(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(d).reduce((out, part) => ({ ...out, [part.type]: part.value }), {});
  const logicalDay = Date.UTC(+parts.year, +parts.month - 1, +parts.day) - (+parts.hour < 5 ? 86400000 : 0);
  return new Date(logicalDay).toISOString().slice(0, 10);
}
function dateKeyOffset(days) {
  return dateKey(new Date(Date.now() - days * 86400000));
}
function gameDayNumber() { return Math.floor((Date.parse(`${dateKey()}T00:00:00Z`) - Date.UTC(2026, 0, 1)) / 86400000); }
function fmtElapsed(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// --- DOM + views ------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);
const views = {
  menu: $("#view-menu"), game: $("#view-game"),
  results: $("#view-results"), board: $("#view-board"),
};
function showView(name) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  $("#home-btn").hidden = name === "menu";
  $("#hub-btn").hidden = name !== "menu";   // "All games" only on the menu
}

// --- SVG art ----------------------------------------------------------------
// Simple but readable: a tree is a leafy green canopy on a brown trunk; a tent
// is an A-frame of canvas with a pole. Both scale to fill their cell.
function treeSVG() {
  return `<svg class="glyph tree" viewBox="0 0 100 100" aria-label="tree">
    <rect x="44" y="62" width="12" height="28" rx="3" fill="#7a4a22"/>
    <path d="M50 8 L78 52 H22 Z" fill="#3c6b49"/>
    <path d="M50 26 L84 74 H16 Z" fill="#4a8159"/>
    <path d="M50 44 L90 92 H10 Z" fill="#5b9669"/>
  </svg>`;
}
function tentSVG() {
  return `<svg class="glyph tent" viewBox="0 0 100 100" aria-label="tent">
    <path d="M50 16 L88 84 H12 Z" fill="#d98a3c"/>
    <path d="M50 16 L50 84 L88 84 Z" fill="#c47a2f"/>
    <path d="M50 16 L66 84 H50 Z" fill="#8a5320"/>
    <line x1="50" y1="6" x2="50" y2="20" stroke="#6b4118" stroke-width="4" stroke-linecap="round"/>
  </svg>`;
}
function grassSVG() {
  // A light "X" marking a square known to hold no tent.
  return `<svg class="glyph grass" viewBox="0 0 100 100" aria-hidden="true">
    <path d="M34 34 L66 66 M66 34 L34 66" stroke="currentColor" stroke-width="11"
          stroke-linecap="round" fill="none"/>
  </svg>`;
}

// --- Storage ----------------------------------------------------------------
// Keys are namespaced per mode. Normal mode keeps its original un-suffixed keys
// so a game already in progress survives this update; hard mode gets its own.
const modeTag = (mode) => (mode === "normal" ? "" : `${mode}:`);
const resultKey = (mode) => `abodes:${modeTag(mode)}${dateKey()}`;
const progressKey = (mode) => `abodes:progress:${modeTag(mode)}${dateKey()}`;

function loadResult(mode) {
  try { return JSON.parse(localStorage.getItem(resultKey(mode)) || "null"); }
  catch { return null; }
}
function saveResult(mode, result) {
  try { localStorage.setItem(resultKey(mode), JSON.stringify(result)); }
  catch { /* storage unavailable — game still works */ }
}
// Persist an in-progress board AND the elapsed time, so leaving and coming back
// resumes both the layout and the clock (not a reset to 0:00). Older saves were
// a bare cells array; loadProgress callers handle both shapes.
function saveProgress(mode, cells, elapsed) {
  try { localStorage.setItem(progressKey(mode), JSON.stringify({ cells, elapsed: elapsed || 0, startedAt: game?.mode === mode ? game.startedAt : Date.now() - (elapsed || 0) * 1000 })); } catch {}
}
function loadProgress(mode) {
  try { return JSON.parse(localStorage.getItem(progressKey(mode)) || "null"); }
  catch { return null; }
}
// Normalise either progress shape to { cells, elapsed }.
function readProgress(mode) {
  const saved = loadProgress(mode);
  if (Array.isArray(saved)) return { cells: saved, elapsed: 0 };          // legacy
  if (saved && typeof saved === "object") return { cells: saved.cells, elapsed: saved.elapsed || 0, startedAt: saved.startedAt };
  return null;
}
function clearProgress(mode) {
  try { localStorage.removeItem(progressKey(mode)); } catch {}
}

// --- Streak -----------------------------------------------------------------
const STREAK_KEY = "abodes:streak";
function loadStreakRaw() {
  try { return JSON.parse(localStorage.getItem(STREAK_KEY) || "null"); }
  catch { return null; }
}
function currentStreak() {
  const s = loadStreakRaw();
  if (!s || !s.lastDate) return 0;
  if (s.lastDate === dateKey() || s.lastDate === dateKeyOffset(1)) return s.count;
  return 0;
}
function bumpStreak() {
  const today = dateKey();
  const yest = dateKeyOffset(1);
  const s = loadStreakRaw() || { count: 0, longest: 0, lastDate: null };
  if (s.lastDate === today) return;
  s.count = s.lastDate === yest ? s.count + 1 : 1;
  s.longest = Math.max(s.longest || 0, s.count);
  s.lastDate = today;
  try { localStorage.setItem(STREAK_KEY, JSON.stringify(s)); } catch {}
}

/* ===========================================================================
 * Game state + board
 * ========================================================================= */
let game = null;

function treeSet(puzzle) {
  return new Set(puzzle.trees.map(([r, c]) => r * puzzle.size + c));
}

function startGame(mode) {
  const existing = loadResult(mode);
  if (existing) { renderResults(mode, existing, /*replay*/ true); return; }

  const puzzle = dailyPuzzle(mode);
  const n = puzzle.size;
  const cells = new Array(n * n).fill(EMPTY);
  const saved = readProgress(mode);
  let startedAt = Date.now();
  if (saved) {
    if (Array.isArray(saved.cells) && saved.cells.length === n * n) {
      for (let i = 0; i < cells.length; i++) cells[i] = saved.cells[i] || EMPTY;
    }
    // Pause semantics: resume from the frozen elapsed time, not wall-clock
    // since the last save — a reload (or a background+close) shouldn't count
    // time away against you, unlike the word games' live countdown.
    startedAt = Date.now() - (saved.elapsed || 0) * 1000;
  }
  game = {
    mode, puzzle, n,
    trees: treeSet(puzzle),
    solution: new Set(puzzle.tents.map(([r, c]) => r * n + c)),
    cells,
    selected: null,   // idx of the currently-selected plot cell, or null
    history: [],   // stack of batches of {idx, prev} — one batch per user action
    startedAt,
    tickId: null,
    lastPersist: 0,
  };
  showView("game");
  $("#game-mode-label").textContent = MODES[mode].title;
  renderBoard();
  updateUndoButton();
  updateActionButtons();
  game.tickId = setInterval(updateTimer, 250);
  updateTimer();
}

function elapsedSec() {
  return game.paused ? game.frozenElapsed : (Date.now() - game.startedAt) / 1000;
}
function updateTimer() {
  $("#timer").textContent = fmtElapsed(elapsedSec());
  // Persist the running clock every few seconds so an abrupt close (no move,
  // no pagehide) still resumes near where it left off.
  if (performance.now() - game.lastPersist > 5000) {
    game.lastPersist = performance.now();
    saveProgress(game.mode, game.cells, elapsedSec());
  }
}

// Save the board + clock right now (used when leaving the game or backgrounding
// the tab, so returning resumes instead of resetting to 0:00).
function persistProgress() {
  if (game && game.tickId) saveProgress(game.mode, game.cells, elapsedSec());
}

// Backgrounding the tab actually stops the clock (unlike the word games' timed
// rounds) — freeze elapsed time, resuming only once the tab is visible again.
function pauseClock() {
  if (!game || !game.tickId || game.paused) return;
  game.frozenElapsed = elapsedSec();
  game.paused = true;
  clearInterval(game.tickId);
  game.tickId = null;
  saveProgress(game.mode, game.cells, game.frozenElapsed);
}
function resumeClock() {
  if (!game || !game.paused) return;
  game.paused = false;
  game.startedAt = Date.now() - game.frozenElapsed * 1000;
  game.tickId = setInterval(updateTimer, 250);
  updateTimer();
}

// Render the playable board into #board: an (n+1)x(n+1) grid where the last
// column/row holds the clue numbers.
function renderBoard() {
  const root = $("#board");
  buildGrid(root, game.puzzle, game.cells, /*interactive*/ true);
  refreshState();
}

// Shared grid builder, also used for the read-only solved board on the results
// screen. `cells` is the player-state array; pass `interactive` false to render
// a static snapshot.
function buildGrid(root, puzzle, cells, interactive) {
  const n = puzzle.size;
  const trees = treeSet(puzzle);
  root.style.setProperty("--n", n);
  root.classList.toggle("big", n > 10);
  root.innerHTML = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const idx = r * n + c;
      const cell = document.createElement("div");
      cell.className = "cell";
      cell.dataset.idx = idx;
      if (trees.has(idx)) {
        cell.classList.add("tree");
        cell.innerHTML = treeSVG();
      } else {
        cell.classList.add("plot");
        paintCell(cell, cells[idx]);
      }
      root.appendChild(cell);
    }
    // Row clue at the end of the row.
    const rc = document.createElement("div");
    rc.className = "clue clue-row";
    rc.dataset.row = r;
    rc.textContent = puzzle.rowClues[r];
    root.appendChild(rc);
  }
  // Bottom row: column clues, then an empty corner.
  for (let c = 0; c < n; c++) {
    const cc = document.createElement("div");
    cc.className = "clue clue-col";
    cc.dataset.col = c;
    cc.textContent = puzzle.colClues[c];
    root.appendChild(cc);
  }
  const corner = document.createElement("div");
  corner.className = "clue corner";
  root.appendChild(corner);

  if (interactive) wireBoardInput(root);
}

function paintCell(cell, state) {
  cell.classList.toggle("is-tent", state === TENT);
  cell.classList.toggle("is-grass", state === GRASS);
  cell.classList.toggle("is-question", state === QUESTION);
  if (state === TENT) cell.innerHTML = tentSVG();
  else if (state === GRASS) cell.innerHTML = grassSVG();
  else if (state === QUESTION) {
    cell.innerHTML = `<span class="question-mark" aria-label="uncertain">?</span>`;
  } else cell.innerHTML = "";
}

// Update one cell's state and its DOM. `repaint` false defers the visual update
// to the caller (used during a drag where we batch a state refresh after).
function setCell(idx, state) {
  if (game.cells[idx] === state) return;
  if (pendingBatch) pendingBatch.push({ idx, prev: game.cells[idx] });
  game.cells[idx] = state;
  const cell = document.querySelector(`#board .cell[data-idx="${idx}"]`);
  if (cell) paintCell(cell, state);
}

// Undo support: every user action (a tap, a drag, a hold, a clue-line fill/clear,
// even "Clear board") is one entry on game.history, recorded as the list of
// per-cell {idx, prev} changes it made. beginBatch()/commitBatch() bracket each
// action so its setCell() calls land in one entry instead of being undone one
// cell at a time.
let pendingBatch = null;
function beginBatch() { pendingBatch = []; }
function commitBatch() {
  if (pendingBatch && pendingBatch.length) game.history.push(pendingBatch);
  pendingBatch = null;
}
function updateUndoButton() {
  const btn = $("#undo-btn");
  if (btn) btn.disabled = !game || !game.history.length;
}
function undoLastAction() {
  if (!game || !game.history.length) return;
  const batch = game.history.pop();
  for (let i = batch.length - 1; i >= 0; i--) {
    const { idx, prev } = batch[i];
    game.cells[idx] = prev;
    const cell = document.querySelector(`#board .cell[data-idx="${idx}"]`);
    if (cell) paintCell(cell, prev);
  }
  saveProgress(game.mode, game.cells, elapsedSec());
  refreshState();
  updateUndoButton();
}

/* --- Input: pointer (mouse + touch) ----------------------------------------
 * Tap a cell        -> just select it (a ring, no state change).
 * Tap "✗" / "Tent" / "?" -> set the selected cell to that state (the buttons
 *                      below the board). Pressing the button matching the
 *                      cell's current state clears it back to empty instead —
 *                      a deterministic toggle, not a cycle.
 * Press and drag    -> paint grass across every plot cell you pass over,
 *                      regardless of selection.
 * Tapping a tree    -> nothing.
 * Tapping a clue    -> fill the rest of that row/column with grass. */
const DRAG_THRESHOLD = 8;   // px of movement before a press becomes a drag

function plotCellAt(x, y) {
  const el = document.elementFromPoint(x, y);
  return el && el.closest ? el.closest("#board .cell.plot") : null;
}

function wireBoardInput(root) {
  // buildGrid() reuses the same #board DOM node across every render (it only
  // clears innerHTML), and used to call wireBoardInput() again each time — e.g.
  // "Clear board" — stacking a fresh, independent set of pointer listeners on
  // top of the old ones every time. With N stacked listener-sets, a single tap
  // fired the tap-cycle N times (scrambling grass/tent/empty order or, with an
  // even N, cancelling itself out to look like "nothing happened"), and a
  // single clue-number click ran onClueClick() N times in a row (fill-then-
  // immediately-unfill on even N). Guard so wiring only ever happens once per
  // node, no matter how many times the board is rebuilt.
  if (root.dataset.wired === "1") return;
  root.dataset.wired = "1";

  let p = null;                 // active pointer gesture
  let lastTouchTime = 0;        // guards against ghost mouse events after a touch

  root.addEventListener("contextmenu", (e) => e.preventDefault());
  root.addEventListener("dblclick", (e) => e.preventDefault());

  // iOS Safari's double-tap-to-zoom is a separate gesture that `touch-action`
  // does NOT reliably suppress. Placing a tent is two quick taps on one cell —
  // exactly what triggers it — so cancel the default on a rapid second touchend.
  // The tap itself is already handled via pointer events, so nothing is lost.
  let lastTouchEnd = 0;
  root.addEventListener("touchend", (e) => {
    const now = Date.now();
    if (now - lastTouchEnd <= 350) e.preventDefault();
    lastTouchEnd = now;
  }, { passive: false });

  root.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") {
      if (e.button != null && e.button !== 0) return;   // non-left mouse: ignore
      // A touch fires compatibility mouse events right after; ignore those so a
      // single tap never advances the cell twice.
      if (Date.now() - lastTouchTime < 700) return;
    } else {
      lastTouchTime = Date.now();
    }
    const clue = e.target.closest(".clue-row, .clue-col");
    if (clue) { beginBatch(); onClueClick(clue); return; }
    const cell = e.target.closest(".cell.plot");
    if (!cell) return;          // trees and gaps do nothing
    e.preventDefault();
    try { root.setPointerCapture(e.pointerId); } catch {}
    beginBatch();
    p = { id: e.pointerId, startIdx: +cell.dataset.idx, x: e.clientX, y: e.clientY,
          dragged: false, painted: new Set() };
  });

  root.addEventListener("pointermove", (e) => {
    if (!p || e.pointerId !== p.id) return;
    if (!p.dragged && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD) return;
    if (!p.dragged) {           // entering drag: also mark the start cell
      p.dragged = true;
      setCell(p.startIdx, GRASS);
      p.painted.add(p.startIdx);
    }
    const cell = plotCellAt(e.clientX, e.clientY);
    if (!cell) return;
    const idx = +cell.dataset.idx;
    if (!p.painted.has(idx)) { setCell(idx, GRASS); p.painted.add(idx); }
  });

  // `tap` is true only for a real finish (pointerup). A pointercancel — which
  // fires when the browser hijacks the gesture (e.g. an attempted zoom) — must
  // NOT register as a tap, or taps get an extra, order-scrambling step.
  const endGesture = (e, tap) => {
    if (!p || e.pointerId !== p.id) return;
    if (e.pointerType !== "mouse") lastTouchTime = Date.now();
    try { root.releasePointerCapture(e.pointerId); } catch {}
    if (tap) selectCell(p.startIdx);   // plain tap or drag-end: select the cell
    p = null;
    afterChange();
  };
  root.addEventListener("pointerup", (e) => endGesture(e, true));
  root.addEventListener("pointercancel", (e) => endGesture(e, false));
}

// Clicking a clue toggles its line's grass: if any cell is still empty, fill the
// empties with grass; otherwise (everything already grassed) lift the grass back
// to empty. Trees, tents, and question marks are always left untouched. A line
// with question marks cannot be considered fully grassed, so clicking its clue
// again does not clear its existing grass.
function onClueClick(clueEl) {
  const n = game.n;
  const indices = [];
  if (clueEl.classList.contains("clue-row")) {
    const r = +clueEl.dataset.row;
    for (let c = 0; c < n; c++) indices.push(r * n + c);
  } else {
    const c = +clueEl.dataset.col;
    for (let r = 0; r < n; r++) indices.push(r * n + c);
  }
  const open = indices.filter((idx) => !game.trees.has(idx) && game.cells[idx] === EMPTY);
  if (open.length) {
    for (const idx of open) setCell(idx, GRASS);          // fill empties with ✗
  } else if (!indices.some((idx) => game.cells[idx] === QUESTION)) {
    for (const idx of indices) {
      if (game.cells[idx] === GRASS) setCell(idx, EMPTY); // clear ✗, keep tents
    }
  }
  afterChange();
}

function afterChange() {
  commitBatch();
  updateUndoButton();
  saveProgress(game.mode, game.cells, elapsedSec());
  refreshState();
  checkWin();
}

/* --- Selection + bottom action bar ------------------------------------------
 * The bottom bar's ✗, Tent, and ? buttons act on whichever plot cell was last
 * tapped or dragged into. A tap only selects — it never changes state. */
function selectCell(idx) {
  if (game.selected === idx) { updateActionButtons(); return; }
  const prev = game.selected;
  game.selected = idx;
  if (prev != null) {
    const prevCell = document.querySelector(`#board .cell[data-idx="${prev}"]`);
    if (prevCell) prevCell.classList.remove("selected");
  }
  const cell = document.querySelector(`#board .cell[data-idx="${idx}"]`);
  if (cell) cell.classList.add("selected");
  updateActionButtons();
}
function updateActionButtons() {
  const has = !!game && game.selected != null;
  const grassBtn = $("#grass-btn"), tentBtn = $("#tent-btn"), qBtn = $("#question-btn");
  if (grassBtn) grassBtn.disabled = !has;
  if (tentBtn) tentBtn.disabled = !has;
  if (qBtn) qBtn.disabled = !has;
}
// Set the selected cell to `state` (used by the ✗, Tent, and ? buttons).
// Pressing the button matching the cell's current state clears it back to
// empty instead — a deterministic toggle, not a cycle.
function setSelectedState(state) {
  if (!game || game.selected == null) return;
  beginBatch();
  const cur = game.cells[game.selected];
  setCell(game.selected, cur === state ? EMPTY : state);
  commitBatch();
  afterChange();
}

// Recolour clues and flag rule-breaking tents.
//   * clue ok (green) when its tent count equals the clue;
//   * clue over (red) when it exceeds it;
//   * clue done (greyed) when the line is fully settled — count met and no
//     empty cells left, so there's nothing more to decide there;
//   * a tent touching another tent (any of 8 neighbours) is flagged red.
// Which trees are *definitely* matched to a tent given the current placement?
//
// Placed tents and their orthogonally-adjacent trees form a bipartite graph;
// the real solution pairs each tent with a distinct tree. A tree is "for sure
// done" only when it is matched in EVERY maximum matching of that graph — i.e.
// no valid pairing of the current tents could leave it unserved. A tent shared
// between two trees (including two trees set diagonally, both touching the one
// tent) leaves both uncertain, so neither lights until it's forced.
//
// Standard result: a tree can be left unmatched by some maximum matching iff it
// is reachable from an unmatched tree along an alternating path. So we take one
// maximum matching, mark everything reachable that way as "still uncertain",
// and the matched-and-unreachable trees are the certain ones.
function doneTrees() {
  const n = game.n;
  const near = (i) => {
    const r = (i / n) | 0, c = i % n, out = [];
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const rr = r + dr, cc = c + dc;
      if (rr >= 0 && rr < n && cc >= 0 && cc < n) out.push(rr * n + cc);
    }
    return out;
  };

  const tents = [];
  for (let i = 0; i < game.cells.length; i++) if (game.cells[i] === TENT) tents.push(i);

  const treesOfTent = new Map();   // tent -> adjacent trees
  const tentsOfTree = new Map();   // tree -> adjacent tents
  for (const p of tents) {
    const adj = near(p).filter((t) => game.trees.has(t));
    treesOfTent.set(p, adj);
    for (const t of adj) {
      if (!tentsOfTree.has(t)) tentsOfTree.set(t, []);
      tentsOfTree.get(t).push(p);
    }
  }

  const matchTree = new Map();     // tree -> tent
  const matchTent = new Map();     // tent -> tree
  const augment = (p, seen) => {
    for (const t of treesOfTent.get(p)) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (!matchTree.has(t) || augment(matchTree.get(t), seen)) {
        matchTree.set(t, p); matchTent.set(p, t); return true;
      }
    }
    return false;
  };
  for (const p of tents) augment(p, new Set());

  // Trees reachable from an unmatched tree via alternating paths are avoidable.
  const uncertain = new Set();
  const queue = [];
  for (const t of tentsOfTree.keys()) if (!matchTree.has(t)) { uncertain.add(t); queue.push(t); }
  while (queue.length) {
    const t = queue.shift();
    for (const p of tentsOfTree.get(t)) {
      if (matchTent.get(p) === t) continue;         // walk only non-matching edges out
      const t2 = matchTent.get(p);                  // then the matching edge back to a tree
      if (t2 != null && !uncertain.has(t2)) { uncertain.add(t2); queue.push(t2); }
    }
  }

  const done = new Set();
  for (const t of tentsOfTree.keys()) if (matchTree.has(t) && !uncertain.has(t)) done.add(t);
  return done;
}

function refreshState() {
  const n = game.n;
  const rowTents = new Array(n).fill(0), colTents = new Array(n).fill(0);
  const rowEmpty = new Array(n).fill(0), colEmpty = new Array(n).fill(0);
  for (let i = 0; i < game.cells.length; i++) {
    const r = (i / n) | 0, c = i % n;
    if (game.cells[i] === TENT) { rowTents[r]++; colTents[c]++; }
    else if ((game.cells[i] === EMPTY || game.cells[i] === QUESTION) && !game.trees.has(i)) {
      rowEmpty[r]++;
      colEmpty[c]++;
    }
  }
  document.querySelectorAll("#board .clue-row").forEach((el) => {
    const r = +el.dataset.row, clue = game.puzzle.rowClues[r];
    el.classList.toggle("over", rowTents[r] > clue);
    el.classList.toggle("ok", rowTents[r] === clue && rowEmpty[r] > 0);
    el.classList.toggle("done", rowTents[r] === clue && rowEmpty[r] === 0);
  });
  document.querySelectorAll("#board .clue-col").forEach((el) => {
    const c = +el.dataset.col, clue = game.puzzle.colClues[c];
    el.classList.toggle("over", colTents[c] > clue);
    el.classList.toggle("ok", colTents[c] === clue && colEmpty[c] > 0);
    el.classList.toggle("done", colTents[c] === clue && colEmpty[c] === 0);
  });

  // Flag tents that illegally touch another tent.
  for (let i = 0; i < game.cells.length; i++) {
    if (game.cells[i] !== TENT) continue;
    const r = (i / n) | 0, c = i % n;
    let bad = false;
    for (let dr = -1; dr <= 1 && !bad; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const rr = r + dr, cc = c + dc;
        if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
        if (game.cells[rr * n + cc] === TENT) { bad = true; break; }
      }
    }
    const cell = document.querySelector(`#board .cell[data-idx="${i}"]`);
    if (cell) cell.classList.toggle("conflict", bad);
  }

  // Light up every tree that is *certainly* matched to a tent — see doneTrees().
  const done = doneTrees();
  for (const t of game.trees) {
    const cell = document.querySelector(`#board .cell[data-idx="${t}"]`);
    if (cell) cell.classList.toggle("done", done.has(t));
  }

  // Tent counter in the game bar.
  const placed = rowTents.reduce((a, b) => a + b, 0);
  const pill = document.querySelector("#progress-pill");
  if (pill) pill.textContent = `⛺ ${placed} / ${game.solution.size}`;
}

// A win is exactly the unique solution: the set of tent cells equals it. (Since
// every puzzle has a single solution, set equality is the correct check.)
function checkWin() {
  const placed = [];
  for (let i = 0; i < game.cells.length; i++) if (game.cells[i] === TENT) placed.push(i);
  if (placed.length !== game.solution.size) return;
  if (!placed.every((i) => game.solution.has(i))) return;
  finishGame();
}

function finishGame() {
  if (game.tickId) { clearInterval(game.tickId); game.tickId = null; }
  const mode = game.mode;
  const sec = elapsedSec();
  const result = { date: dateKey(), seconds: Math.round(sec), mode };
  saveResult(mode, result);
  clearProgress(mode);
  bumpStreak();
  // Best-effort leaderboard submission (a quiet no-op if not configured).
  const user = window.AbodesUser.getOrCreateUser();
  if (!user.anonymous) window.GamesScores.submit("abodes_scores", {
    userId: user.id, name: user.name, date: result.date, seconds: result.seconds,
    ...(mode === "normal" ? {} : { mode }),   // normal rows carry no mode field
  });
  renderResults(mode, result, false);
}

function stopGame() {
  persistProgress();   // save the clock before pausing (e.g. back to menu)
  if (game && game.tickId) { clearInterval(game.tickId); game.tickId = null; }
}

/* ===========================================================================
 * Results + share
 * ========================================================================= */
function renderResults(mode, result, replay) {
  $("#results-title").textContent =
    (replay ? "Already solved" : "Solved") + ` — ${MODES[mode].title}`;
  $("#final-time").textContent = fmtElapsed(result.seconds);

  // Show the finished board (trees + solution tents) as a static snapshot.
  const puzzle = dailyPuzzle(mode);
  const n = puzzle.size;
  const solvedCells = new Array(n * n).fill(EMPTY);
  for (const [r, c] of puzzle.tents) solvedCells[r * n + c] = TENT;
  const board = $("#solved-board");
  buildGrid(board, puzzle, solvedCells, /*interactive*/ false);

  showView("results");
}

// Spoiler-free share text: date + each solved mode's time + streak. Never the
// layout. Both modes are listed if both were solved today.
function buildShareText() {
  const lines = [`Abodes — ${dateKey()}`];
  for (const mode of MODE_ORDER) {
    const res = loadResult(mode);
    if (res) lines.push(`${MODES[mode].boardLabel}: ⛺ ${fmtElapsed(res.seconds)}`);
  }
  const streak = currentStreak();
  if (streak >= 2) lines.push(`🔥 ${streak}`);
  return lines.join("\n");
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta);
    ta.select(); document.execCommand("copy"); document.body.removeChild(ta);
  }
}
function flashToast(id) {
  const t = $(id);
  t.hidden = false;
  setTimeout(() => (t.hidden = true), 2000);
}

/* ===========================================================================
 * Menu + wiring
 * ========================================================================= */
function refreshMenu() {
  $("#date-label").textContent = dateKey();
  const user = window.AbodesUser.getOrCreateUser();
  $("#player-name").textContent = user.name;
  $("#anonymous-toggle").checked = !!user.anonymous;
  const streak = currentStreak();
  const streakEl = $("#streak");
  streakEl.textContent = streak >= 1 ? `🔥 ${streak} day${streak === 1 ? "" : "s"}` : "";
  streakEl.hidden = streak < 1;

  let anySolved = false;
  for (const mode of MODE_ORDER) {
    const res = loadResult(mode);
    if (res) anySolved = true;
    const statusEl = $(`#status-${mode}`);
    if (statusEl) {
      statusEl.textContent = res
        ? `Solved today · ${fmtElapsed(res.seconds)}`
        : (loadProgress(mode) ? "In progress…" : "Not solved today");
    }
  }
  $("#menu-share-btn").hidden = !anySolved;

  // Mini preview art on each menu card.
  const normalArt = document.querySelector('[data-art="normal"]');
  const hardArt = document.querySelector('[data-art="hard"]');
  if (normalArt) normalArt.innerHTML = `${treeSVG()}${tentSVG()}${treeSVG()}`;
  if (hardArt) hardArt.innerHTML = `${tentSVG()}${treeSVG()}${tentSVG()}${treeSVG()}`;
}

function promptForName() {
  const cur = window.AbodesUser.getOrCreateUser().name;
  const next = window.prompt("Pick a username (or leave blank to randomize):", cur);
  if (next === null) return;
  const name = next.trim() ? next : window.AbodesUser.randomBirdName();
  window.AbodesUser.setUserName(name);
  refreshMenu();
}

function escapeHtml(s) {
  return String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
}

// One leaderboard panel: players ranked by fastest time (lowest seconds first).
function renderBoardPanel(title, rows, myId) {
  if (!rows) {
    return `<div class="board-panel"><h3>${title}</h3><div class="board-empty">—</div></div>`;
  }
  if (!rows.length) {
    return `<div class="board-panel"><h3>${title}</h3><div class="board-empty">No times yet.</div></div>`;
  }
  const sorted = [...rows].sort((a, b) => a.seconds - b.seconds);
  const lis = sorted.map((r, i) => {
    const me = r.userId === myId ? " me" : "";
    const name = escapeHtml(r.name || "—");
    return `<li class="board-row${me}">` +
           `<span class="board-rank">${i + 1}</span>` +
           `<span class="board-name">${name}</span>` +
           `<span class="board-score">${fmtElapsed(r.seconds)}</span>` +
           `</li>`;
  }).join("");
  return `<div class="board-panel"><h3>${title}</h3><ol class="board-list">${lis}</ol></div>`;
}

async function showLeaderboard() {
  showView("board");
  const root = $("#board-content");
  if (!window.Leaderboard || !window.Leaderboard.configured) {
    root.innerHTML = `
      <div class="board-empty board-empty-big">
        Leaderboard not configured.<br>
        <small>Add your Firebase config in firebase-config.js — see README.</small>
      </div>`;
    return;
  }
  root.innerHTML = `<div class="board-empty board-empty-big">Loading…</div>`;
  const myId = window.AbodesUser.getOrCreateUser().id;
  // fetchBoard returns { normal: [...], hard: [...] } for a date, or null.
  const [today, yest] = await Promise.all([
    window.Leaderboard.fetchBoard(dateKeyOffset(0)),
    window.Leaderboard.fetchBoard(dateKeyOffset(1)),
  ]);
  // Both Todays first, then both Yesterdays — mirrors Word Split's board order.
  root.innerHTML =
    renderBoardPanel("Today · Normal",     today && today.normal, myId) +
    renderBoardPanel("Today · Hard",       today && today.hard,   myId) +
    renderBoardPanel("Yesterday · Normal", yest && yest.normal,   myId) +
    renderBoardPanel("Yesterday · Hard",   yest && yest.hard,     myId);
}

// Small illustrative boards in the How-to-play dropdown. Each spec is a grid of
// chars: 'O' tree, 'A' tent, 'x' grass, '.' empty; a '!' suffix on a tent marks
// it as the rule-breaker (drawn red).
function miniBoard(rows) {
  const cells = rows.flatMap((row) => row.split(" ")).map((tok) => {
    if (tok === "O") return `<div class="mini-cell tree">${treeSVG()}</div>`;
    if (tok === "A") return `<div class="mini-cell">${tentSVG()}</div>`;
    if (tok === "A!") return `<div class="mini-cell conflict">${tentSVG()}</div>`;
    if (tok === "x") return `<div class="mini-cell grass">${grassSVG()}</div>`;
    if (tok[0] === "#") return `<div class="mini-cell clue">${tok.slice(1)}</div>`;  // edge clue
    return `<div class="mini-cell"></div>`;
  }).join("");
  return `<div class="mini-board" style="--m:${rows[0].split(" ").length}">${cells}</div>`;
}

function buildRulesDiagrams() {
  const box = $("#rules-diagrams");
  if (!box) return;
  const ex = (cls, board, label) =>
    `<figure class="dia ${cls}">${board}<figcaption>${label}</figcaption></figure>`;
  box.innerHTML =
    ex("good", miniBoard(["O A .", ". . .", ". . ."]), "✓ One tent beside its tree") +
    ex("info", miniBoard(["O A x A O #2"]), "The edge number = tents in that line") +
    ex("bad", miniBoard([". O .", ". A! .", "O A! ."]), "✗ Tents can't touch each other") +
    ex("bad", miniBoard(["O . .", ". A! .", ". . ."]), "✗ A tent must be directly beside a tree");
}

function init() {
  window.AbodesUser.getOrCreateUser();
  refreshMenu();

  // Pause the running clock when the tab is hidden (mobile app switch, lock
  // screen, switching tabs) and resume it when it's visible again, so time
  // away doesn't count against you.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseClock(); else resumeClock();
  });
  window.addEventListener("pagehide", pauseClock);

  document.querySelectorAll(".mode-card[data-mode]").forEach((card) => {
    card.addEventListener("click", () => startGame(card.dataset.mode));
  });
  $("#home-btn").addEventListener("click", () => { stopGame(); refreshMenu(); showView("menu"); });
  $("#results-menu-btn").addEventListener("click", () => { refreshMenu(); showView("menu"); });
  $("#board-menu-btn").addEventListener("click", () => { refreshMenu(); showView("menu"); });
  $("#name-btn").addEventListener("click", promptForName);
  $("#anonymous-toggle").addEventListener("change", (e) => { window.AbodesUser.setAnonymous(e.target.checked); refreshMenu(); });
  $("#menu-board-btn").addEventListener("click", showLeaderboard);
  buildRulesDiagrams();
  $("#menu-rules-btn").addEventListener("click", () => {
    const box = $("#rules-box");
    const open = box.hidden;
    box.hidden = !open;
    $("#menu-rules-btn").setAttribute("aria-expanded", String(open));
    $("#menu-rules-btn").classList.toggle("open", open);
  });
  $("#undo-btn").addEventListener("click", undoLastAction);
  $("#clear-btn").addEventListener("click", () => {
    if (!game) return;
    beginBatch();
    for (let i = 0; i < game.cells.length; i++) setCell(i, EMPTY);
    commitBatch();
    updateUndoButton();
    clearProgress(game.mode);
    game.selected = null;
    renderBoard();
    updateActionButtons();
  });
  $("#grass-btn").addEventListener("click", () => setSelectedState(GRASS));
  $("#tent-btn").addEventListener("click", () => setSelectedState(TENT));
  $("#question-btn").addEventListener("click", () => setSelectedState(QUESTION));
  $("#menu-share-btn").addEventListener("click", async () => {
    await copyToClipboard(buildShareText());
    flashToast("#menu-copied-toast");
  });
  $("#results-share-btn").addEventListener("click", async () => {
    await copyToClipboard(buildShareText());
    flashToast("#results-copied-toast");
  });

  showView("menu");
}

document.addEventListener("DOMContentLoaded", init);
