/* Games hub — today's and yesterday's leaderboards (ES module).
 *
 * Two views of the same day: the overall leaders tile above the cards, and the
 * full board at the bottom ("You" grid + one tab per game board). A Today /
 * Yesterday switch on each picks the day; the two always move together.
 *
 * It only reads Firestore (reads are open on every collection). Every game has
 * its own collection, fetched once per day with a single date-equality query
 * (no composite index) and split into boards in the client. Square Up is
 * offline for now (see index.html), so it's left out here too.
 *
 * For speed this calls Firestore's REST API with plain fetch() rather than
 * loading the Firebase SDK, and keeps the last results in localStorage so a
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

/* --- Boards and scoring ------------------------------------------------------
 * Each game is worth up to 3 points, by how close a player came to the day's
 * best: times within 1.05x / 1.5x / 2x of the fastest earn 3 / 2 / 1, scores of
 * at least 95% / 75% / 50% of the highest earn 3 / 2 / 1. Easy and hard boards
 * count half each, so logic and word both max out at 9. The rules are also
 * spelled out for players in the #leaders-help dialog in index.html — keep the
 * two in step.
 *
 * Logic boards rank by time (`seconds`, lower wins), word boards by points
 * (`score`, higher wins). Abodes' normal rows carry no mode. */
const logic = (key, label, coll, mode) => ({ key, label, coll, mode, group: "logic", weight: 0.5 });
const word = (key, label, coll) => ({ key, label, coll, group: "word", weight: 1 });
const BOARDS = [
  logic("abodes-normal", "Abodes 8×8", "abodes_scores", "normal"),
  logic("abodes-hard", "Abodes 14×14", "abodes_scores", "hard"),
  logic("grader-easy", "Grader 5×5", "grader_scores", "easy"),
  logic("grader-hard", "Grader 7×7", "grader_scores", "hard"),
  logic("bridges-easy", "Bridges Easy", "bridges_scores", "easy"),
  logic("bridges-hard", "Bridges Hard", "bridges_scores", "hard"),
  word("combos", "Combos", "combos_scores"),
  word("forks", "Forks", "forks_scores"),
  word("staircases", "Staircases", "staircases_scores"),
];
const GROUPS = [["logic", "Logic", 9], ["word", "Word", 9]];
const COLLS = [...new Set(BOARDS.map((b) => b.coll))];

// A board's results, best first: [{ userId, name, rank, value, points, closeness }].
// `points` is already weighted. `closeness` is the (weighted) 0..1 ratio to the
// best result, used only to break ties in the overall standings.
function scoreBoard(board, rows) {
  const timed = board.group === "logic";
  const list = rows
    .filter((r) => !board.mode || (r.mode || "normal") === board.mode)
    .map((r) => ({ userId: r.userId, name: r.name || "—", v: Number(timed ? r.seconds : r.score) }))
    .filter((r) => r.userId && (timed ? r.v > 0 : r.v >= 0))
    .sort((a, b) => (timed ? a.v - b.v : b.v - a.v));
  const best = list.length ? list[0].v : 0;
  return list.map(({ userId, name, v }) => {
    const points = timed
      ? (v <= best * 1.05 ? 3 : v <= best * 1.5 ? 2 : v <= best * 2 ? 1 : 0)
      : !v ? 0
      : (v >= best * 0.95 ? 3 : v >= best * 0.75 ? 2 : v >= best * 0.5 ? 1 : 0);
    return {
      userId, name,
      rank: 1 + list.findIndex((r) => r.v === v),
      value: timed ? fmtTime(v) : String(v),
      points: points * board.weight,
      closeness: (!v ? 0 : timed ? best / v : v / best) * board.weight,
    };
  });
}

// Top three of each column, as { total, logic, word }.
function overallLeaders(scored) {
  const players = new Map();
  for (const board of BOARDS) {
    for (const r of scored[board.key]) {
      if (!players.has(r.userId)) {
        const zero = () => ({ points: 0, closeness: 0 });
        players.set(r.userId, { name: r.name, total: zero(), logic: zero(), word: zero() });
      }
      const p = players.get(r.userId);
      for (const col of ["total", board.group]) {
        p[col].points += r.points;
        p[col].closeness += r.closeness;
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

/* --- Data ------------------------------------------------------------------ */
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

// Saved results, as { [date]: { [collection]: rows } }.
const CACHE_KEY = "games:hub-days";
function loadCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {}; } catch { return {}; }
}
function saveCache(date, byColl) {
  const old = loadCache(), days = { [date]: byColl };
  for (const d of [dateKeyOffset(0), dateKeyOffset(1)]) if (d !== date && old[d]) days[d] = old[d];
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(days)); } catch { /* ignore */ }
}

/* --- Rendering ------------------------------------------------------------- */
const DAY_KEY = "games:hub-day";
let day = "yesterday";          // which day both boards show
try { if (sessionStorage.getItem(DAY_KEY) === "today") day = "today"; } catch { /* ignore */ }
let activeTab = "you";
const results = {};             // date -> { [collection]: rows, or null if it failed }
const shownDate = () => dateKeyOffset(day === "today" ? 0 : 1);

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

const MEDALS = ["①", "②", "③"];
function boardHtml(board, byColl, scored, me) {
  if (!byColl[board.coll]) return `<div class="mini-empty">Couldn't load this one. Try again in a bit.</div>`;
  const rows = scored[board.key];
  if (!rows.length) return `<div class="mini-empty">No one's finished this one${day === "today" ? " yet" : ""}.</div>`;
  return `<table class="mini-table"><thead><tr><th></th><th>Player</th>` +
    `<th>${board.group === "logic" ? "Time" : "Score"}</th><th>Points</th></tr></thead><tbody>` +
    rows.map((r) =>
      `<tr${r.userId === me.id ? ` class="is-me"` : ""}><td class="mini-rank">${MEDALS[r.rank - 1] || r.rank}</td>` +
      `<td class="mini-name">${escapeHtml(r.name)}</td><td class="mini-score">${r.value}</td><td>${r.points}</td></tr>`
    ).join("") + `</tbody></table>`;
}

function youHtml(byColl, scored, me) {
  if (!COLLS.every((c) => byColl[c])) {
    return `<div class="mini-empty">Couldn't load every game. Try again in a bit.</div>`;
  }
  const mine = Object.fromEntries(BOARDS.map((b) => [b.key, scored[b.key].find((r) => r.userId === me.id)]));
  if (me.anonymous && !Object.values(mine).some(Boolean)) {
    return `<div class="mini-empty">You're playing anonymously, so your results don't count here.</div>`;
  }
  let total = 0;
  const body = GROUPS.map(([group, label, max]) => {
    let sum = 0;
    const rows = BOARDS.filter((b) => b.group === group).map((b) => {
      const r = mine[b.key];
      if (r) sum += r.points;
      return `<tr${r ? "" : ` class="not-played"`}><td>${b.label}</td>` +
        `<td class="mini-score">${r ? r.value : "–"}</td><td>${r ? r.points : "–"}</td></tr>`;
    }).join("");
    total += sum;
    return rows + `<tr class="sum"><td colspan="2">${label}</td><td>${sum}<small> / ${max}</small></td></tr>`;
  }).join("");
  return `<table class="mini-table you-table"><thead><tr><th>Game</th><th>Time / score</th><th>Points</th></tr></thead>` +
    `<tbody>${body}<tr class="sum total"><td colspan="2">Total</td><td>${total}<small> / 18</small></td></tr></tbody></table>`;
}

const NO_LEADERS = { total: [], logic: [], word: [] };
function render() {
  document.querySelectorAll(".day-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.day === day)));
  // Today's standings can still change, so both boards are marked as tentative.
  document.querySelectorAll(".leaders, .mini-board").forEach((el) => el.classList.toggle("tentative", day === "today"));
  document.getElementById("mini-tabs").innerHTML = [{ key: "you", label: "You" }, ...BOARDS].map((b) =>
    `<button class="mini-tab${b.key === activeTab ? " active" : ""}" data-key="${b.key}" role="tab" ` +
    `aria-selected="${b.key === activeTab}">${b.label}</button>`).join("");

  const panel = document.getElementById("mini-panel");
  const byColl = results[shownDate()];
  if (!byColl) {
    renderLeaders(NO_LEADERS);
    panel.innerHTML = `<div class="mini-empty">Loading…</div>`;
    return;
  }
  const scored = Object.fromEntries(BOARDS.map((b) => [b.key, scoreBoard(b, byColl[b.coll] || [])]));
  // With a game missing the totals would be wrong, so show placeholders.
  renderLeaders(COLLS.every((c) => byColl[c]) ? overallLeaders(scored) : NO_LEADERS);
  const me = window.GamesUser.getOrCreateUser();
  const board = BOARDS.find((b) => b.key === activeTab);
  panel.innerHTML = (board ? boardHtml(board, byColl, scored, me) : youHtml(byColl, scored, me)) +
    (day === "today" ? `<p class="mini-note">Points can change as more people finish. Final at 5am Eastern.</p>` : "");
}

/* --- Loading --------------------------------------------------------------- */
const FRESH_MS = 15000;         // don't refetch a day more often than this
const fetchedAt = {};           // date -> when its last fetch started

async function load(cfg, date) {
  if (Date.now() - (fetchedAt[date] || 0) < FRESH_MS) return;
  fetchedAt[date] = Date.now();
  if (!results[date]) results[date] = loadCache()[date];
  await window.GamesScores.flush();   // include a finish that's still being sent
  const got = await Promise.all(COLLS.map((c) => fetchCollection(cfg, c, date)));
  const complete = got.every(Boolean);
  // A failed refresh never replaces results we already have.
  if (complete || !results[date]) results[date] = Object.fromEntries(COLLS.map((c, i) => [c, got[i]]));
  if (complete) saveCache(date, results[date]);
  if (date === shownDate()) render();
}

function init() {
  const cfg = window.GamesFirebaseConfig;
  if (!cfg || !cfg.apiKey) return;
  const refresh = () => {
    if (document.hidden) return;
    load(cfg, dateKeyOffset(0));
    load(cfg, dateKeyOffset(1));
    render();
  };

  document.querySelectorAll(".day-btn").forEach((b) => b.addEventListener("click", () => {
    day = b.dataset.day;
    try { sessionStorage.setItem(DAY_KEY, day); } catch { /* ignore */ }
    refresh();
  }));
  document.getElementById("mini-tabs").addEventListener("click", (e) => {
    const btn = e.target.closest(".mini-tab");
    if (btn) { activeTab = btn.dataset.key; render(); }
  });

  // Refresh when the page is looked at again (e.g. back from a game), and when
  // the day turns over while it's on screen. No polling beyond that: each
  // refresh reads every score of both days.
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pageshow", (e) => { if (e.persisted) refresh(); });
  let today = dateKeyOffset(0);
  setInterval(() => {
    if (document.hidden || dateKeyOffset(0) === today) return;
    today = dateKeyOffset(0);
    refresh();
  }, 60000);
  refresh();
}

init();
