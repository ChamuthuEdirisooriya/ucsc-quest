# Deploying UCSC Quest

Code: https://github.com/ChamuthuEdirisooriya/ucsc-quest

## Server

- Node.js 22.13 or newer (tested on 24). No separate database server: it uses a SQLite file.
- Run **one** instance. Live updates and the login limit are kept in that process.
- The `data/` folder must be on a **persistent disk**. It holds every hunt, team and scan.
- Serve it over **HTTPS** at a public address that phones can reach.

```bash
npm ci --omit=dev
```

```bash
npm start
```

## Settings (environment variables)

| Variable | Set it to | Notes |
| --- | --- | --- |
| `ADMIN_PASSWORD` | a long, unique password | Required. The organisers sign in to `/admin/` with it. Share it privately, never in the repo. |
| `NODE_ENV` | `production` | Marks cookies Secure (HTTPS only), and stops the server starting without `ADMIN_PASSWORD`. |
| `PUBLIC_URL` | the site's address, e.g. `https://quest.example.com` | Printed into every QR code. Set it **before** the cards are printed, and don't change it after. |
| `PORT` | e.g. `3000` | The port the app listens on (default 3000). |
| `DATABASE_FILE` | e.g. `/var/lib/ucsc-quest/hunt.db` | Optional. Default is `data/hunt.db` in the app folder. Must be on the persistent disk. |
| `TRUST_PROXY` | the proxy's address, e.g. `loopback` or `1` | **Only** if the app sits behind a reverse proxy (nginx, Caddy, a platform router). Without it, client IPs and HTTPS detection are wrong. Leave it unset if phones connect to Node directly. |

## Behind a reverse proxy

- Forward the `Host` and `X-Forwarded-*` headers, and set `TRUST_PROXY`.
- Don't buffer `/api/hunts/*/stream`: it is a live event stream for the dashboard. With nginx, the app already sends `X-Accel-Buffering: no`.

## First run

The server creates a fresh database with its own secret on first start; nothing needs copying over.

1. Open `https://<your address>/admin/` and sign in with `ADMIN_PASSWORD`.
2. Settings tab: check that the QR link address shows the public `https://` address.
3. Back up the database file before the event and after it.

Changing `ADMIN_PASSWORD` signs every organiser out. Deleting the database file deletes all hunts.
