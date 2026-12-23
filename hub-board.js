/* Games hub — yesterday's boards (ES module).
 *
 * Two views of the same data: the overall leaders tile above the cards (see
 * "Overall leaders" below) and, at the bottom, the per-game "top 3" strip.
 *
 * The strip is small and unobtrusive: one tab per subgame, each
 * showing the top three finishers from *yesterday*. It only reads Firestore
 * (reads are open on every collection), so no writes and no auth.
 *
 * Every game keeps its own Firestore collection:
 *   - Abodes      → `abodes_scores`, ranked by fastest time (seconds, lower
 *                    wins). Hard boards carry mode:"hard"; normal has no mode.
 *   - Combos      → `combos_scores`, ranked by points (score, higher wins).
 *   - Forks       → `forks_scores`, ranked by points (score, higher wins).
 *   - Staircases  → `staircases_scores`, ranked by points (score, higher wins).
 *   - Grader / Bridges → `grader_scores` / `bridges_scores`, fastest time,
 *                    split by mode ("easy" / "hard").
 *   - Square Up   → `squareup_scores`, ranked by fastest time (currently
 *                    unlinked from the hub; see index.html).
 * Each collection is fetched once for yesterday's date, then sorted per tab
 * in the client — a single date-equality query, no composite index.
 *
 * For speed this calls Firestore's REST API with plain fetch() rather than
 * loading the Firebase SDK, and keeps the last result in localStorage so a
 * repeat visit draws immediately and refreshes in the background. */

// Puzzle-day key, offset in days. Same rule as dateKey() in every game's app.js:
// the day turns over at 5am Eastern, so before then it's still the previous day.
function dateKeyOffset(days) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).reduce((out, part) => ({ ...out, [part.type]: part.value }), {});
  const back = days + (+parts.hour < 5 ? 1 : 0);
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day - back)).toISOString().slice(0, 10);
}
function fmtTime(sec) {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function escapeHtml(s) {
  return String(s).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
}

// Each tab: which collection, which rows belong to it, and how it ranks.
const TABS = [
  { key: "abodes-normal", label: "Abodes 8×8", coll: "abodes_scores",
    match: (r) => (r.mode || "normal") === "normal",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  { key: "abodes-hard", label: "Abodes 14×14", coll: "abodes_scores",
    match: (r) => r.mode === "hard",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  { key: "combos", label: "Combos", coll: "combos_scores",
    match: () => true,
    rank: (a, b) => b.score - a.score, value: (r) => String(r.score) },
  { key: "forks", label: "Forks", coll: "forks_scores",
    match: () => true,
    rank: (a, b) => b.score - a.score, value: (r) => String(r.score) },
  { key: "staircases", label: "Staircases", coll: "staircases_scores",
    match: () => true,
    rank: (a, b) => b.score - a.score, value: (r) => String(r.score) },
  { key: "grader-easy", label: "Grader 5×5", coll: "grader_scores",
    match: (r) => r.mode === "easy",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  { key: "grader-hard", label: "Grader 7×7", coll: "grader_scores",
    match: (r) => r.mode === "hard",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  { key: "bridges-easy", label: "Bridges Easy", coll: "bridges_scores",
    match: (r) => r.mode === "easy",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  { key: "bridges-hard", label: "Bridges Hard", coll: "bridges_scores",
    match: (r) => r.mode === "hard",
    rank: (a, b) => a.seconds - b.seconds, value: (r) => fmtTime(r.seconds) },
  // Square Up is offline for now (see index.html) — its tab is pulled too so
  // the board doesn't show a leaderboard for a game you can't reach.
];
const MEDALS = ["①", "②", "③"];

// One collection failing (e.g. a brand-new game whose Firestore rule hasn't
// been added yet) must not blank every OTHER game's tab — so each fetch is
// caught independently and degrades to null, not a shared throw.
const FIELDS = ["userId", "name", "mode", "seconds", "score"];

async function fetchCollection(cfg, coll, date) {
  try {
    // A string body keeps this a "simple" request: no CORS preflight round trip.
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${cfg.projectId}/databases/(default)/documents:runQuery?key=${cfg.apiKey}`,
      { method: "POST", body: JSON.stringify({ structuredQuery: {
        select: { fields: FIELDS.map((fieldPath) => ({ fieldPath })) },
        from: [{ collectionId: coll }],
        where: { fieldFilter: { field: { fieldPath: "date" }, op: "EQUAL", value: { stringValue: date } } },
      } }) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // An empty result still holds one entry, without a `document`.
    return (await res.json()).filter((d) => d.document).map((d) => fromFields(d.document.fields));
  } catch (e) {
    console.warn(`Games hub: fetching ${coll} failed`, e);
    return null;
  }
}

// REST wraps every value in its type, with integers as strings:
// { seconds: { integerValue: "23" } } -> { seconds: 23 }
function fromFields(fields = {}) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k,
    "integerValue" in v ? Number(v.integerValue) : v.doubleValue ?? v.stringValue]));
}

const CACHE_KEY = "games:hub-board";
function loadCached(date) {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    return c && c.date === date ? c.byColl : null;
  } catch { return null; }
}
function saveCached(date, byColl) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ date, byColl })); } catch { /* ignore */ }
}

function podiumHtml(rows, tab) {
  if (!rows.length) return `<div class="mini-empty">No times yet.</div>`;
  const top = [...rows].sort(tab.rank).slice(0, 3);
  return `<ol class="mini-list">` + top.map((r, i) =>
    `<li class="mini-row">` +
      `<span class="mini-rank">${MEDALS[i]}</span>` +
      `<span class="mini-name">${escapeHtml(r.name || "—")}</span>` +
      `<span class="mini-score">${tab.value(r)}</span>` +
    `</li>`).join("") + `</ol>`;
}

/* --- Overall leaders ---------------------------------------------------------
 * Each game is worth up to 3 points, by how close a player came to the day's
 * best: times within 1.05x / 1.5x / 2x of the fastest earn 3 / 2 / 1, scores of
 * at least 95% / 75% / 50% of the highest earn 3 / 2 / 1. Easy and hard boards count half each,
 * so logic and word both max out at 9. The rules are also spelled out for
 * players in the #leaders-help dialog in index.html — keep the two in step. */
const TOTALS = {
  logic: [
    ["abodes-normal", 0.5], ["abodes-hard", 0.5],
    ["grader-easy", 0.5], ["grader-hard", 0.5],
    ["bridges-easy", 0.5], ["bridges-hard", 0.5],
  ],
  word: [["combos", 1], ["forks", 1], ["staircases", 1]],
};

// One board's rows -> [{ row, points, closeness }]. `closeness` is the
// 0..1 ratio to the best result, used only to break ties.
function scoreBoard(rows, timed) {
  const val = (r) => Number(timed ? r.seconds : r.score);
  const valid = rows.filter((r) => r.userId && val(r) > 0);
  if (!valid.length) return [];
  const vals = valid.map(val);
  const best = timed ? Math.min(...vals) : Math.max(...vals);
  return valid.map((row) => {
    const v = val(row);
    const points = timed
      ? (v <= best * 1.05 ? 3 : v <= best * 1.5 ? 2 : v <= best * 2 ? 1 : 0)
      : (v >= best * 0.95 ? 3 : v >= best * 0.75 ? 2 : v >= best * 0.5 ? 1 : 0);
    return { row, points, closeness: timed ? best / v : v / best };
  });
}

// `rowsByTab` maps a TABS key to that board's rows. Returns the top three
// players of each column as { total, logic, word }.
function overallLeaders(rowsByTab) {
  const players = new Map();
  for (const [group, boards] of Object.entries(TOTALS)) {
    for (const [key, weight] of boards) {
      for (const { row, points, closeness } of scoreBoard(rowsByTab[key], group === "logic")) {
        if (!players.has(row.userId)) {
          players.set(row.userId, {
            name: row.name || "—",
            total: { points: 0, closeness: 0 },
            logic: { points: 0, closeness: 0 },
            word: { points: 0, closeness: 0 },
          });
        }
        const p = players.get(row.userId);
        for (const col of ["total", group]) {
          p[col].points += points * weight;
          p[col].closeness += closeness * weight;
        }
      }
    }
  }
  const top = (col) => [...players.values()]
    .filter((p) => p[col].points > 0)
    .sort((a, b) => b[col].points - a[col].points || b[col].closeness - a[col].closeness)
    .slice(0, 3)
    .map((p) => ({ name: p.name, points: p[col].points }));
  return { total: top("total"), logic: top("logic"), word: top("word") };
}

function renderLeaders(leaders) {
  for (const [col, top] of Object.entries(leaders)) {
    document.getElementById(`leaders-${col}`).innerHTML = [0, 1, 2].map((i) => {
      const p = top[i];
      if (!p) return `<li>–</li>`;
      // Let CamelCase bird names wrap between words in the narrow columns.
      const name = escapeHtml(p.name.replace(/([a-z])([A-Z])/g, "$1\u200b$2"));
      return `<li><span class="leaders-name">${name}</span><span class="leaders-pts">${p.points}</span></li>`;
    }).join("");
  }
}

const COLLS = [...new Set(TABS.map((t) => t.coll))];
let activeTab = 0;

function showTab(i) {
  activeTab = i;
  document.querySelectorAll(".mini-tab").forEach((b, n) => b.classList.toggle("active", n === i));
  document.querySelectorAll(".mini-panel").forEach((p, n) => p.classList.toggle("active", n === i));
}

function render(byColl) {
  const rowsByTab = Object.fromEntries(
    TABS.map((t) => [t.key, (byColl[t.coll] || []).filter(t.match)]));
  // With a game missing the totals would be wrong, so show placeholders.
  renderLeaders(COLLS.every((c) => byColl[c]) ? overallLeaders(rowsByTab)
    : { total: [], logic: [], word: [] });

  document.getElementById("mini-tabs").innerHTML = TABS.map((t, i) =>
    `<button class="mini-tab" data-i="${i}" role="tab">${t.label}</button>`).join("");
  document.getElementById("mini-panels").innerHTML = TABS.map((t) =>
    `<div class="mini-panel">${podiumHtml(rowsByTab[t.key], t)}</div>`).join("");
  showTab(activeTab);
  document.getElementById("mini-board").hidden = false;
}

let shownDate = null;

async function load(cfg) {
  const date = dateKeyOffset(1);
  if (date === shownDate) return;
  shownDate = date;
  document.getElementById("mini-board-date").textContent = date;

  const cached = loadCached(date);
  if (cached) render(cached);

  // Always refresh: a result can still land after the saved copy was made.
  const results = await Promise.all(COLLS.map((c) => fetchCollection(cfg, c, date)));
  if (date !== shownDate) return;   // the day turned over while fetching
  const byColl = Object.fromEntries(COLLS.map((c, i) => [c, results[i]]));
  const complete = results.every(Boolean);
  if (complete) saveCached(date, byColl);
  else shownDate = null;            // let the next return to the page retry
  if (!cached || complete) render(byColl);
}

function init() {
  const cfg = window.GamesFirebaseConfig;
  if (!cfg || !cfg.apiKey) return;   // silently stay hidden
  document.getElementById("mini-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".mini-tab");
    if (btn) showTab(Number(btn.dataset.i));
  });
  load(cfg);
  // A page left open overnight picks up the new day: when it's looked at again,
  // or within a minute of the turnover if it's on screen.
  const check = () => { if (!document.hidden) load(cfg); };
  document.addEventListener("visibilitychange", check);
  setInterval(check, 60000);
}

init();
