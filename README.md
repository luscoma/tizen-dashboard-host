# Tizen Dashboard Host

A small side-loadable app for Samsung TVs that shows a dashboard (I use a Home
Assistant dashboard) full screen, without the Samsung internet browser.

The dashboard runs full screen in an iframe and gets focus, so the remote
drives the dashboard as usual (arrows, ENTER, number keys). The host page
handles everything TV-specific:

- **Settings (RED):** dashboard URL, BACK behaviour, exit when the TV hides
  the app (Home key, input change, standby), and keep-awake. There is no
  built-in URL: the first launch opens settings so you can type it in once.
- **BACK:** exits the app (or is ignored, if you prefer).
- **Keep-awake:** while on, a hidden, muted, looping video packaged in the app
  keeps the TV screensaver away until N minutes (default 8) after the last
  remote activity. After that, the TV's normal screensaver and standby take
  over, so a static dashboard doesn't sit on an OLED forever. Tested on an
  S95D (Tizen 9): a video from a packaged file works even when invisible, but
  a blob-URL video does not, and neither does `setScreenSaver` alone.

## The dashboard needs `ha/tv-bridge.js`

When the iframe has focus, every remote key goes to the dashboard page only.
The host can't see them, and the dashboard page has no Tizen APIs, so it can't
exit the app itself. `ha/tv-bridge.js` closes that gap: it forwards intents,
never raw keys, to the host with `postMessage`:

| Message    | When                                                  |
|------------|-------------------------------------------------------|
| `hello`    | the module starts (settings then show "bridge connected") |
| `back`     | BACK key                                              |
| `settings` | RED key                                               |
| `activity` | any other key or pointer input (at most every 10 s)   |

It only runs when the page is framed by a packaged `file://` app, so it does
nothing in a normal browser tab, and it never blocks or changes key handling.
The host only accepts these messages from the configured dashboard's origin.

Install it in Home Assistant as a dashboard resource of type **module**
(Settings → Dashboards → Resources, e.g. copy it to `/config/www/` and add
`/local/tv-bridge.js?v=1`). Without it, BACK and RED inside the dashboard do
nothing and keep-awake stops after N minutes, so if no `hello` arrives within
20 s of the dashboard loading, the host opens settings and says so.

Only real input counts as activity (synthetic events are ignored), so a script
on the dashboard can't keep the screen awake.

The dashboard must allow being framed (for Home Assistant:
`http: use_x_frame_options: false`). That lets any site frame your Home
Assistant, so only do it on an instance that isn't reachable from the
internet, or relax the header just for the TV in your reverse proxy.

## Building

This repo assumes you have the `tizen` and `sdb` CLI tools set up and in your
path. Setting up the Tizen tools is an incredible level of pain; how I did it
is sort of documented in this more complicated [trmnl
app](https://github.com/luscoma/trmnl-tizen).

`tizen/.gitignore` ignores everything by default (the folder doubles as the
build directory), so new source files must be force-added.

## Testing

`test/loader.spec.mjs` runs the loader and the bridge in headless Chromium,
without a TV. The loader is opened as a `file://` page, as on the TV, with the
Tizen APIs, video playback and page visibility stubbed. Dashboards come from a
local server, and remote keys are sent as trusted key events. A fake clock
covers the splash, the 20 s bridge watchdog and the keep-awake idle cutoff.

```sh
npm install
npx playwright install chromium   # once
npm test
```

It can't check what only the TV shows: whether the screensaver really stays
off, overscan, and focus quirks of the TV browser.
