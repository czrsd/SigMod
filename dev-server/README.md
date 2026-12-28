# SigMod v11 dev server (mod.czrsd.com/dev)

`sigmally.com` enforces a Content Security Policy (CSP) that allows `mod.czrsd.com` and blocks `localhost`.
Development runs on the VPS at `https://mod.czrsd.com/dev/` instead of localhost.

## Files

- `SigMod.dev.user.js` - development userscript. Loads CSS, locales, API, and WebSocket from `https://mod.czrsd.com/dev/`.
- `sigmod.css` - development stylesheet, served directly by nginx at `https://mod.czrsd.com/dev/sigmod.css` with no-cache headers.
- `locales/` - development language packs, served at `https://mod.czrsd.com/dev/locales/`.
- `release/SigMod.user.js` - release variant that loads assets and API from production.
- `release/sigmod.css` - release stylesheet.

## First setup

1. Deploy the current workspace to the dev server:

   `npm --prefix server run deploy:dev`

2. Open this URL in Firefox / Chrome:

   `https://mod.czrsd.com/dev/SigMod.dev.user.js`

3. Install it in Violentmonkey (and disable your normal/release SigMod userscript while testing DEV).

## Development loop

- Edit `client/src/*`, `dev-server/sigmod.css`, `dev-server/locales/*`, or `server/src/*`.
- Run `npm --prefix server run deploy:dev` from the repo root.
  - This rebuilds the userscripts (`node client/build.js`), syncs your local workspace (including uncommitted changes) to `/var/www/sigmod_v5_dev` on `private-vps` over SSH, builds the dev server, and reloads `sigmod-v5-dev` in PM2.
- Pass `--with-admin` to also rebuild the admin dashboard on the VPS.
- The dev userscript appends `?t=<timestamp>` to CSS and locale URLs so changes appear immediately on refresh.
