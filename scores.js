/* Sends finished games to the leaderboards, surviving offline play.
 *
 * Every finish is saved to a small queue in localStorage and removed only once
 * Firestore confirms it. Opening the hub or any game, coming back to the page,
 * or regaining a connection resends whatever is left. Resending is harmless:
 * each row's id is fixed by date + player (+ mode), so it can't duplicate.
 *
 * Uses Firestore's REST API, so it doesn't depend on the Firebase SDK (which
 * can't load offline). The key is public by design; see firebase-config.js. */
(function () {
  var PROJECT = "word-split-e8586";
  var API_KEY = "AIzaSyCgToe9-LrOGDEidVBiYjm0OrgjJPmoyWk";
  var DOCS = "projects/" + PROJECT + "/databases/(default)/documents";
  var KEY = "games:unsent";
  var MAX_AGE = 7 * 86400000;   // stop retrying a row that never gets accepted

  var queue = [];               // used as-is only if localStorage is unavailable
  function load() {
    try { queue = JSON.parse(localStorage.getItem(KEY) || "[]"); } catch (e) { /* ignore */ }
    return queue;
  }
  function save(q) {
    queue = q;
    try { localStorage.setItem(KEY, JSON.stringify(q)); } catch (e) { /* ignore */ }
  }

  async function send(item) {
    var fields = {};
    Object.keys(item.row).forEach(function (k) {
      var v = item.row[k];
      fields[k] = typeof v !== "number" ? { stringValue: v }
        : Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    });
    try {
      var res = await fetch("https://firestore.googleapis.com/v1/" + DOCS + ":commit?key=" + API_KEY, {
        method: "POST",
        keepalive: true,        // still goes out if the player leaves right away
        signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
        body: JSON.stringify({ writes: [{
          update: { name: DOCS + "/" + item.id, fields: fields },
          updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }],
        }] }),
      });
      return res.ok;
    } catch (e) { return false; }
  }

  async function run() {
    var tried = {};
    save(load().filter(function (q) { return Date.now() - q.at < MAX_AGE; }));
    for (;;) {
      // Re-read each time: a finish may be added while another is being sent.
      var item = load().find(function (q) { return !tried[q.id]; });
      if (!item) return;
      tried[item.id] = true;
      if (await send(item)) save(load().filter(function (q) { return q.id !== item.id; }));
    }
  }

  var running = null;
  function flush() {
    if (!running) running = run().finally(function () { running = null; });
    return running;
  }

  // row: { userId, name, date, seconds | score, mode? }
  function submit(collection, row) {
    var id = collection + "/" + [row.date, row.userId, row.mode].filter(Boolean).join("_");
    save(load().filter(function (q) { return q.id !== id; }).concat({ id: id, row: row, at: Date.now() }));
    return flush();
  }

  window.GamesScores = { submit: submit, flush: flush };
  // Twice: a pass already under way may have failed some rows before reconnecting.
  window.addEventListener("online", function () { flush().then(flush); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) flush(); });
  flush();
})();
