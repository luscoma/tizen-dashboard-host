/* Tizen dashboard host.
 *
 * Shows a dashboard (e.g. Home Assistant) full screen in an iframe and owns
 * everything TV-specific: settings (RED), exiting (BACK / app hidden) and an
 * optional keep-awake that stops the TV screensaver for N minutes after the
 * last remote activity.
 *
 * Once the iframe has focus every remote key goes to the dashboard, not to
 * this page, so the dashboard needs ha/tv-bridge.js, which posts
 * {type: 'tv-bridge', action: 'hello' | 'back' | 'settings' | 'activity'}
 * up to this page.
 */
(function () {
  'use strict';

  var STORE = 'hostSettings';
  var DEFAULTS = { url: '', backAction: 'exit', exitOnHide: true, keepAwake: true, awakeMinutes: 8 };
  var MINUTE_CHOICES = [2, 5, 8, 10, 15, 20, 30];
  var KEY = { ENTER: 13, UP: 38, DOWN: 40, BACK: 10009, RED: 403 };
  var SPLASH_MS = 3000;
  var BRIDGE_WAIT_MS = 20000;      // after the dashboard loads, how long to wait for the bridge's hello

  var $ = function (id) { return document.getElementById(id); };

  function load() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { s = {}; }
    var cfg = {};
    Object.keys(DEFAULTS).forEach(function (k) { cfg[k] = (k in s) ? s[k] : DEFAULTS[k]; });
    if (MINUTE_CHOICES.indexOf(cfg.awakeMinutes) < 0) cfg.awakeMinutes = DEFAULTS.awakeMinutes;
    return cfg;
  }
  function save(cfg) { localStorage.setItem(STORE, JSON.stringify(cfg)); }
  function originOf(u) { try { return new URL(u).origin; } catch (e) { return null; } }
  function validUrl(u) { return /^https?:\/\//i.test(u || '') && !!originOf(u); }

  var cfg = load();
  var state = 'splash';            // splash | dashboard | settings
  var splashTimer = null;
  var now = function () { return performance.now(); };   // monotonic: a TV clock sync can't stretch the idle time
  var lastActivity = now();        // launching the app counts as activity
  var bridgeSeenAt = 0;
  var bridgeTimer = null;
  var loadMark = 0;                // when the current dashboard load started
  var notice = '';                 // message shown above the settings status line

  function exitApp() {
    try { tizen.application.getCurrentApplication().exit(); } catch (e) { window.close(); }
  }

  // RED to open settings; the number keys so dashboard shortcuts (e.g. keynav) receive them.
  (function registerKeys() {
    var keys = ['ColorF0Red', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
    try { tizen.tvinputdevice.registerKeyBatch(keys, function () {}, function () {}); }
    catch (e) { keys.forEach(function (k) { try { tizen.tvinputdevice.registerKey(k); } catch (x) {} }); }
  })();

  // ---------- keep-awake ----------
  // The S95D keeps its screensaver off while a muted <video> playing a real
  // (packaged) file is running, even when it's invisible. Blob URLs don't work.
  var video = $('keepawake');
  var awake = false;

  function setAwake(on) {
    if (on === awake) return;
    awake = on;
    if (on) {
      video.src = 'keepawake.mp4';
      var p = video.play();
      if (p && p.catch) p.catch(function () { awake = false; });   // retried on the next check
    } else {
      video.pause();
      video.removeAttribute('src');
      video.load();                 // release the decoder so the TV sees no playback
    }
  }
  function updateAwake() {
    var idleMs = now() - lastActivity;
    setAwake(cfg.keepAwake && state !== 'splash' && !document.hidden && idleMs < cfg.awakeMinutes * 60000);
  }
  function activity() { lastActivity = now(); updateAwake(); }
  setInterval(updateAwake, 15000);

  // ---------- dashboard ----------
  function focusDashboard() {
    var f = $('dash');
    try { f.focus(); f.contentWindow.focus(); } catch (e) {}
  }
  // Without the bridge, BACK and RED never reach this page once the iframe has
  // focus (bridge not installed, HA down, framing refused). If no hello arrives
  // after a load, open settings so the remote isn't stuck.
  function dashboardLoaded() {
    var since = loadMark;           // a hello can arrive before onload fires
    loadMark = now();               // a later reload by the page itself starts here
    clearTimeout(bridgeTimer);
    bridgeTimer = setTimeout(function () {
      if (state === 'dashboard' && bridgeSeenAt < since) {
        openSettings();
        notice = 'The dashboard did not answer: ha/tv-bridge.js is not installed or the page failed to load. ' +
          'Until it answers, BACK and RED only work on this screen. Save reloads it.';
        renderStatus();
      }
    }, BRIDGE_WAIT_MS);
    if (state === 'dashboard') focusDashboard();
  }
  function showDashboard(reload) {
    clearTimeout(splashTimer);
    $('splash').style.display = 'none';
    $('settings').style.display = 'none';
    var f = $('dash');
    if (reload || f.getAttribute('src') !== cfg.url) {
      f.onload = dashboardLoaded;
      loadMark = now();
      f.src = cfg.url;
    }
    f.style.display = 'block';
    state = 'dashboard';
    focusDashboard();
    updateAwake();
  }

  // ---------- settings ----------
  var draft = null;
  var ITEMS = [
    { k: 'backAction', label: function (d) { return 'BACK button: ' + (d.backAction === 'exit' ? 'exit app' : 'ignore'); },
      next: function (d) { d.backAction = d.backAction === 'exit' ? 'ignore' : 'exit'; } },
    { k: 'exitOnHide', label: function (d) { return 'Exit when the TV hides the app: ' + (d.exitOnHide ? 'on' : 'off'); },
      next: function (d) { d.exitOnHide = !d.exitOnHide; } },
    { k: 'keepAwake', label: function (d) { return 'Keep screen awake: ' + (d.keepAwake ? 'on' : 'off'); },
      next: function (d) { d.keepAwake = !d.keepAwake; } },
    { k: 'awakeMinutes', label: function (d) { return 'Stay awake after last activity: ' + d.awakeMinutes + ' min'; },
      next: function (d) { d.awakeMinutes = MINUTE_CHOICES[(MINUTE_CHOICES.indexOf(d.awakeMinutes) + 1) % MINUTE_CHOICES.length]; } }
  ];

  function renderSettings() {
    var list = $('list');
    list.innerHTML = '';
    ITEMS.forEach(function (it) {
      var b = document.createElement('button');
      b.textContent = it.label(draft);
      b.onclick = function () { it.next(draft); b.textContent = it.label(draft); };
      list.appendChild(b);
    });
    var go = document.createElement('button');
    go.className = 'go';
    go.textContent = 'Save & load dashboard';
    go.onclick = commitSettings;
    list.appendChild(go);
    $('url').value = draft.url;
    renderStatus();
  }
  function renderStatus() {
    if (state !== 'settings') return;
    var mins = Math.floor((now() - lastActivity) / 60000);
    var bridge = bridgeSeenAt ? 'connected' : 'not seen: BACK/RED inside the dashboard need ha/tv-bridge.js';
    $('status').textContent = (notice ? notice + ' · ' : '') +
      'Keep-awake: ' + (!cfg.keepAwake ? 'off' : awake ? 'playing' : 'paused (idle)') +
      ' · last activity ' + mins + ' min ago · bridge ' + bridge;
  }
  setInterval(renderStatus, 5000);

  function openSettings() {
    if (state === 'settings') return;   // keep the draft
    clearTimeout(splashTimer);
    draft = JSON.parse(JSON.stringify(cfg));
    notice = '';
    state = 'settings';
    $('splash').style.display = 'none';
    $('settings').style.display = 'flex';
    updateAwake();
    renderSettings();
    var first = validUrl(cfg.url) ? $('list').firstChild : $('url');
    setTimeout(function () { first.focus(); }, 50);
  }
  function closeSettings() {
    if (!validUrl(cfg.url)) { exitApp(); return; }   // nothing to go back to yet
    showDashboard();
  }
  function commitSettings() {
    draft.url = $('url').value.trim();
    if (!validUrl(draft.url)) {
      notice = 'Enter a dashboard URL starting with http:// or https://';
      renderStatus();
      $('url').focus();
      return;
    }
    if (draft.url !== cfg.url) bridgeSeenAt = 0;
    cfg = draft;
    save(cfg);
    showDashboard(true);   // Save always reloads (recovers a dashboard that failed to load)
  }
  $('url').addEventListener('change', function () { $('list').lastChild.focus(); });

  // ---------- keys that reach this page (splash, settings, or before the iframe takes focus) ----------
  function back() {
    if (state === 'settings') { closeSettings(); return; }
    if (state === 'splash' || cfg.backAction === 'exit') exitApp();
  }
  document.addEventListener('keydown', function (e) {
    activity();
    if (e.keyCode === KEY.BACK) { e.preventDefault(); back(); return; }
    if (e.keyCode === KEY.RED) { e.preventDefault(); if (state === 'settings') closeSettings(); else openSettings(); return; }
    if (state === 'settings' && (e.keyCode === KEY.UP || e.keyCode === KEY.DOWN)) {
      var o = [].slice.call($('settings').querySelectorAll('button,input'));
      var i = o.indexOf(document.activeElement);
      i = i < 0 ? 0 : Math.max(0, Math.min(o.length - 1, i + (e.keyCode === KEY.UP ? -1 : 1)));
      o[i].focus();
      e.preventDefault();
    }
  });

  // ---------- messages from the dashboard (ha/tv-bridge.js) ----------
  window.addEventListener('message', function (e) {
    if (!e.data || e.data.type !== 'tv-bridge') return;
    if (e.source !== $('dash').contentWindow || e.origin !== originOf(cfg.url)) return;
    bridgeSeenAt = now();
    var a = e.data.action;
    if (a === 'hello') return;          // a page load is not remote activity
    activity();
    if (a === 'back') back();
    else if (a === 'settings') openSettings();
  });

  // ---------- Home key, input change, standby ----------
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && cfg.exitOnHide && state !== 'splash') { exitApp(); return; }
    if (!document.hidden) activity();
    updateAwake();
  });

  // ---------- start ----------
  if (!validUrl(cfg.url)) {
    openSettings();
  } else {
    $('target').textContent = originOf(cfg.url);   // not the full URL: it may carry a token
    splashTimer = setTimeout(showDashboard, SPLASH_MS);
  }
})();
