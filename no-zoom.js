/* Stops iOS Safari's double-tap-to-zoom across a whole page (hub + every game).
 * Pinch-zoom still works.
 *
 * `touch-action: manipulation` is the official switch, but iOS doesn't always
 * honour it, so a rapid second tap also has its touchend default cancelled.
 * That would swallow the tap's click too (e.g. Undo tapped twice quickly), so
 * the click is dispatched by hand. Boards run on pointer events and cancel
 * their own touchends; those are left alone. */
(function () {
  var style = document.createElement("style");
  style.textContent = "html, body, button, a { touch-action: manipulation; }";
  document.head.appendChild(style);

  var GAP = 500;    // ms between two touchends that could count as a double tap
  var MOVE = 10;    // px of movement before a touch is a scroll, not a tap
  var lastTap = 0;
  var start = null; // {x, y} of the current one-finger touch, else null

  document.addEventListener("touchstart", function (e) {
    var t = e.touches[0];
    start = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  document.addEventListener("touchcancel", function () { start = null; }, { passive: true });

  document.addEventListener("touchend", function (e) {
    var t = e.changedTouches[0];
    var tap = start && e.touches.length === 0
      && Math.hypot(t.clientX - start.x, t.clientY - start.y) < MOVE;
    start = null;
    if (!tap) { lastTap = 0; return; }

    var now = Date.now();
    var rapid = now - lastTap <= GAP;
    lastTap = now;
    if (!rapid || e.defaultPrevented || !e.cancelable) return;
    // Text fields and checkboxes need their native tap behaviour.
    if (e.target.closest("input, textarea, select, label")) return;

    e.preventDefault();
    if (e.target.closest("button:disabled")) return;
    e.target.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, view: window, clientX: t.clientX, clientY: t.clientY,
    }));
  }, { passive: false });
})();
