/* tv-bridge: lets the Tizen dashboard host (this repo's TV app) react to the
 * remote while the dashboard has focus.
 *
 * The host shows the dashboard in an iframe. Once the iframe has focus, every
 * remote key goes to the dashboard page only, and that page has no Tizen APIs,
 * so it can't exit the app itself. This module forwards intents (never raw
 * keys) to the host page:
 *   hello     once when the module starts (shows "bridge connected" in settings)
 *   back      BACK key
 *   settings  RED key
 *   activity  any other key or pointer input, at most once every 10 seconds
 *
 * It does nothing unless the page is framed by a packaged (file://) app, so it
 * is inert in normal browser tabs. It never blocks or changes key handling.
 *
 * Install: add as a Lovelace dashboard resource of type "module".
 */
(() => {
  if (window.__tvBridge) return;
  const anc = location.ancestorOrigins;
  if (window.top === window || !anc || anc[0] !== 'file://') return;
  window.__tvBridge = true;

  // The host is a file:// page with an opaque origin, so '*' is the only
  // usable target; only the intents above are ever sent.
  const send = (action) => window.parent.postMessage({ type: 'tv-bridge', action }, '*');

  let lastActivity = 0;
  const activity = () => {
    const now = Date.now();
    if (now - lastActivity >= 10000) { lastActivity = now; send('activity'); }
  };

  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return;   // scripts can't fake activity and keep an OLED awake
    if (e.keyCode === 10009) send('back');
    else if (e.keyCode === 403) send('settings');
    else activity();
  }, true);
  for (const t of ['pointerdown', 'wheel', 'touchstart']) {
    window.addEventListener(t, (e) => { if (e.isTrusted) activity(); }, { capture: true, passive: true });
  }
  send('hello');
})();
