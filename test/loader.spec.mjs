// Headless tests for the loader (tizen/) and the HA bridge (ha/tv-bridge.js).
//
// The loader runs as a file:// page, as on the TV, with the Tizen APIs, video
// playback and page visibility stubbed. Dashboard pages come from a local HTTP
// server; a second server on another origin plays a page the iframe must not
// trust. Remote keys are sent through CDP so they are trusted events, like the
// TV's. A fake clock fast-forwards the splash, the bridge watchdog and the
// keep-awake idle cutoff.
import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOADER = pathToFileURL(path.join(ROOT, 'tizen', 'index.html')).href;
const BRIDGE = fs.readFileSync(path.join(ROOT, 'ha', 'tv-bridge.js'), 'utf8');
const KEY = { BACK: 10009, RED: 403, ENTER: 13, DOWN: 40, A: 65 };

let dash, other, DASH, OTHER;
const page = (body) => `<!doctype html><meta charset="utf-8"><title>dash</title><body>${body}</body>`;

function serve(routes) {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const r = routes[new URL(req.url, 'http://x').pathname];
      if (!r) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': r[0] }); res.end(r[1]());
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test.beforeAll(async () => {
  other = await serve({
    // A page on the wrong origin that tries to drive the loader.
    '/evil': ['text/html', () => page(`<p>evil</p><script>
      for (const a of ['hello', 'back'])   // 'back' would exit the app if accepted
        parent.postMessage({ type: 'tv-bridge', action: a }, '*');</script>`)],
  });
  OTHER = `http://127.0.0.1:${other.address().port}`;
  dash = await serve({
    '/bridge': ['text/html', () => page('<p>dashboard with bridge</p><script type="module" src="/tv-bridge.js"></script>')],
    '/plain': ['text/html', () => page('<p>dashboard without bridge</p>')],
    '/goevil': ['text/html', () => page(`<script>location.href = '${OTHER}/evil';</script>`)],
    '/tv-bridge.js': ['text/javascript', () => BRIDGE],
  });
  DASH = `http://127.0.0.1:${dash.address().port}`;
});
test.afterAll(() => { dash.close(); other.close(); });

// Stubs for the loader page only (the init script runs in every frame).
function stubs(saved) {
  if (location.protocol !== 'file:') return;
  if (saved) localStorage.setItem('hostSettings', JSON.stringify(saved));
  window.__exited = false;
  window.tizen = {
    application: { getCurrentApplication: () => ({ exit: () => { window.__exited = true; } }) },
    tvinputdevice: { registerKeyBatch: (keys) => { window.__keys = keys; } },
  };
  window.close = () => { window.__exited = true; };
  HTMLMediaElement.prototype.play = function () { this.__playing = true; return Promise.resolve(); };
  HTMLMediaElement.prototype.pause = function () { this.__playing = false; };
  let hidden = false;
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => hidden });
  window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
}

async function launch(p, saved) {
  await p.clock.install();
  await p.addInitScript(stubs, saved || null);
  await p.goto(LOADER);
  await p.clock.runFor(1000);
}

const shown = (p, id) => p.evaluate((i) => getComputedStyle(document.getElementById(i)).display !== 'none', id);
const exited = (p) => p.evaluate(() => window.__exited);
const awake = (p) => p.evaluate(() => {
  const v = document.getElementById('keepawake');
  return v.getAttribute('src') === 'keepawake.mp4' && !!v.__playing;
});
const status = (p) => p.locator('#status').textContent();
const dashFrame = (p) => p.frames().find((f) => f !== p.mainFrame() && f.url().startsWith('http'));

// A trusted key press, delivered to whatever has focus (the iframe on the dashboard).
async function key(p, code) {
  const cdp = await p.context().newCDPSession(p);
  for (const type of ['rawKeyDown', 'keyUp'])
    await cdp.send('Input.dispatchKeyEvent', { type, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await cdp.detach();
}

// Wait (real time) until the dashboard iframe has loaded `path`, and its bridge has started if it has one.
async function dashboardReady(p, pathName, { bridge = true } = {}) {
  await expect.poll(() => dashFrame(p)?.url() || '').toContain(pathName);
  const f = dashFrame(p);
  await f.waitForLoadState('load');
  // a reload in progress destroys the context: treat that as "not yet"
  if (bridge) await expect.poll(() => f.evaluate(() => !!window.__tvBridge).catch(() => false)).toBe(true);
  return f;
}

const saved = (url, extra) => ({ url, backAction: 'exit', exitOnHide: true, keepAwake: true, awakeMinutes: 8, ...extra });

test.describe('first launch', () => {
  test('opens settings with the URL field focused, and BACK exits', async ({ page: p }) => {
    await launch(p);
    expect(await shown(p, 'settings')).toBe(true);
    expect(await shown(p, 'splash')).toBe(false);
    await expect.poll(() => p.evaluate(() => document.activeElement.id)).toBe('url');
    expect(await status(p)).toContain('bridge not seen');
    expect(await p.evaluate(() => window.__keys)).toEqual(['ColorF0Red', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    await key(p, KEY.BACK);
    expect(await exited(p)).toBe(true);
  });

  test('refuses a URL without http(s) and saves nothing', async ({ page: p }) => {
    await launch(p);
    await p.fill('#url', 'ha.local/dashboard');
    await p.click('button.go');
    expect(await status(p)).toContain('Enter a dashboard URL');
    expect(await p.evaluate(() => localStorage.getItem('hostSettings'))).toBeNull();
    expect(await shown(p, 'settings')).toBe(true);
  });

  test('Save stores the settings and loads the dashboard', async ({ page: p }) => {
    await launch(p);
    await p.fill('#url', `${DASH}/bridge`);
    await p.click('button.go');
    expect(await shown(p, 'settings')).toBe(false);
    await dashboardReady(p, '/bridge');
    const s = JSON.parse(await p.evaluate(() => localStorage.getItem('hostSettings')));
    expect(s).toMatchObject({ url: `${DASH}/bridge`, backAction: 'exit', keepAwake: true, awakeMinutes: 8 });
  });
});

test.describe('normal launch', () => {
  test('splash shows only the origin, then the dashboard after 3 s', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge?token=SECRET`));
    expect(await shown(p, 'splash')).toBe(true);
    expect(await p.locator('#target').textContent()).toBe(DASH);
    expect(await p.content()).not.toContain('SECRET');
    expect(await awake(p)).toBe(false);          // no keep-awake during the splash
    await p.clock.runFor(2500);
    expect(await shown(p, 'splash')).toBe(false);
    await dashboardReady(p, '/bridge');
  });

  test('BACK on the splash exits even when BACK is set to ignore', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { backAction: 'ignore' }));
    await key(p, KEY.BACK);
    expect(await exited(p)).toBe(true);
  });
});

test.describe('remote inside the dashboard (through the bridge)', () => {
  test('bridge reports hello: settings show "connected"', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    await key(p, KEY.RED);
    await expect.poll(() => shown(p, 'settings')).toBe(true);
    expect(await status(p)).toContain('bridge connected');
  });

  test('BACK exits the app', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    await key(p, KEY.BACK);
    await expect.poll(() => exited(p)).toBe(true);
  });

  test('BACK does nothing when set to ignore', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { backAction: 'ignore' }));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    await key(p, KEY.BACK);
    await key(p, KEY.RED);                       // proves the message path works
    await expect.poll(() => shown(p, 'settings')).toBe(true);
    expect(await exited(p)).toBe(false);
  });

  test('RED opens settings, RED again returns to the same dashboard without reloading', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    const f = await dashboardReady(p, '/bridge');
    await f.evaluate(() => { window.__marker = 1; });
    await key(p, KEY.RED);
    await expect.poll(() => shown(p, 'settings')).toBe(true);
    await p.clock.runFor(100);                   // the loader moves focus to settings after 50 ms
    await key(p, KEY.RED);                       // settings has focus now: handled by the loader itself
    expect(await shown(p, 'settings')).toBe(false);
    expect(await dashFrame(p).evaluate(() => window.__marker)).toBe(1);
  });

  test('a second "settings" message keeps the unsaved draft', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    const f = await dashboardReady(p, '/bridge');
    await key(p, KEY.RED);
    await expect.poll(() => shown(p, 'settings')).toBe(true);
    await p.click('#list button >> nth=0');      // BACK button: exit -> ignore (draft only)
    await f.evaluate(() => parent.postMessage({ type: 'tv-bridge', action: 'settings' }, '*'));
    await expect.poll(() => p.locator('#list button >> nth=0').textContent()).toContain('ignore');
  });

  test('scripted (untrusted) keys in the dashboard are not forwarded', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    const f = await dashboardReady(p, '/bridge');
    await f.evaluate(() => {
      for (const keyCode of [10009, 403, 65])
        window.dispatchEvent(new KeyboardEvent('keydown', { keyCode, bubbles: true }));
    });
    await p.waitForTimeout(300);
    expect(await exited(p)).toBe(false);
    expect(await shown(p, 'settings')).toBe(false);
  });
});

test.describe('message checks', () => {
  test('messages from another origin in the iframe are ignored', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/goevil`));
    await p.clock.runFor(2500);
    await expect.poll(() => dashFrame(p)?.url() || '').toContain('/evil');
    await dashFrame(p).waitForLoadState('load');
    await p.waitForTimeout(300);
    expect(await exited(p)).toBe(false);
    expect(await shown(p, 'settings')).toBe(false);
  });

  test('messages not from the iframe are ignored', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/plain`));
    await p.clock.runFor(2500);
    await p.evaluate(() => window.postMessage({ type: 'tv-bridge', action: 'back' }, '*'));
    await p.waitForTimeout(300);
    expect(await exited(p)).toBe(false);
  });

  test('the bridge does nothing outside the TV app', async ({ page: p }) => {
    await p.goto(`${DASH}/bridge`);
    await p.waitForLoadState('load');
    expect(await p.evaluate(() => !!window.__tvBridge)).toBe(false);
  });
});

test.describe('bridge watchdog', () => {
  test('no hello within 20 s opens settings with an explanation', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/plain`));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/plain', { bridge: false });
    await p.clock.runFor(19000);
    expect(await shown(p, 'settings')).toBe(false);
    await p.clock.runFor(2000);
    expect(await shown(p, 'settings')).toBe(true);
    expect(await status(p)).toContain('The dashboard did not answer');
  });

  test('with the bridge, settings stay closed', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    await p.clock.runFor(30000);
    expect(await shown(p, 'settings')).toBe(false);
  });
});

test.describe('keep-awake', () => {
  test('plays on the dashboard, stops after N idle minutes, restarts on remote activity', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { awakeMinutes: 2 }));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    expect(await awake(p)).toBe(true);
    await p.clock.runFor(60000);
    expect(await awake(p)).toBe(true);
    await p.clock.runFor(75000);                 // past 2 min since launch, plus one 15 s check
    expect(await awake(p)).toBe(false);
    expect(await p.evaluate(() => document.getElementById('keepawake').hasAttribute('src'))).toBe(false);
    await key(p, KEY.A);                         // any key in the dashboard: bridge sends "activity"
    await expect.poll(() => awake(p)).toBe(true);
  });

  test('a dashboard reload (hello) does not count as activity', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { awakeMinutes: 2 }));
    await p.clock.runFor(2500);
    const f = await dashboardReady(p, '/bridge');
    await p.clock.runFor(135000);
    expect(await awake(p)).toBe(false);
    await f.evaluate(() => { window.__old = 1; location.reload(); });
    await expect.poll(() => dashFrame(p).evaluate(() => !window.__old && !!window.__tvBridge).catch(() => false)).toBe(true);
    await p.clock.runFor(15000);
    expect(await awake(p)).toBe(false);
  });

  test('off in settings: never plays', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { keepAwake: false }));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    expect(await awake(p)).toBe(false);
  });
});

test.describe('app hidden (Home key, input change)', () => {
  test('exits when "exit when hidden" is on', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`));
    await p.clock.runFor(2500);
    await p.evaluate(() => window.__setHidden(true));
    expect(await exited(p)).toBe(true);
  });

  test('stays, with keep-awake paused, when it is off', async ({ page: p }) => {
    await launch(p, saved(`${DASH}/bridge`, { exitOnHide: false }));
    await p.clock.runFor(2500);
    await dashboardReady(p, '/bridge');
    expect(await awake(p)).toBe(true);
    await p.evaluate(() => window.__setHidden(true));
    expect(await exited(p)).toBe(false);
    expect(await awake(p)).toBe(false);
    await p.evaluate(() => window.__setHidden(false));
    expect(await awake(p)).toBe(true);
  });
});
