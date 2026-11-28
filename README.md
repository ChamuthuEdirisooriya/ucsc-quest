# UCSC Quest

A QR-code scavenger hunt platform for the UCSC IEEE Student Branch. Teams register by scanning a shared start QR, get assigned their own path of milestones, and all paths end at the same final destination. Organisers write the clues, print the QR codes, and follow every team live from an admin dashboard.

## How it works

- **Start QR** — the first scan on a phone registers a team (team name only) and assigns a path. Teams are spread across paths, so with as many paths as teams every team gets a different one.
- **Paths** — every path has exactly the same number of milestones (set per hunt), followed by the shared **final destination** QR.
- **Per-path clues** — a checkpoint can belong to several paths. When it's scanned, the clue shown depends on the team's path, so the same QR can send different teams to different next locations.
- **Partly shared checkpoints** — a checkpoint can be on some paths and skipped by others, so some teams use it and others never see it. The path generator spreads checkpoints evenly across paths, so most checkpoints end up on some paths but not all. The checkpoint overview lists which paths use each one and which skip it.
- **Decoy cards** — each checkpoint has a set of identical-looking QR cards placed together, by default 1 real + 4 decoys. Only one card is real at a time. The real QR moves to a random other card at a random time every 5–10 minutes (you can change the range), and straight after a team scans it. That way a team can't just watch which card the team before them scanned. Whenever it can, the real QR moves to a card that no team still searching there has checked yet, so a card a team already found to be fake doesn't turn real behind its back. If every other card has been checked, the timer leaves the real QR where it is. A decoy card shows a message such as "Not this one! Keep looking" and never moves a team forward. The finish can have decoy cards too.
- **Pause after a wrong scan** — scanning a code the team isn't meant to pauses it for 30 seconds by default (0 turns it off). That's a decoy, a location that isn't the team's next stop (not on its path, or further ahead), or the final destination before every milestone. Scanning a milestone it already found doesn't count. Until the pause is over, no phone on that team can scan anything, so a team can't find the real card by trying every card in a few seconds, or its next stop by scanning every location it passes. A scan during the pause shows a countdown and checks nothing. The clue screen shows the countdown too. Changing the pause in Settings applies straight away, also to teams that are paused, and moving or correcting a team from the dashboard lifts its pause. A phone with no team sees the same "Find the start" page at every card that isn't real, standalone decoys included, so a phone kept off the team can't rule cards out without being paused. Finished teams are never paused.
- **Standalone decoys** — single fake QR codes, each with its own message, that you can put anywhere.
- **Team identity** — the phone that registers keeps a cookie that identifies the team, so the team should scan with the same phone the whole way. Each team also gets a 6-character team code that can link a second phone if needed.
- **Scan rules** — scanning the next milestone moves the team forward. Re-scanning a milestone they already found shows its clue again. Any other QR (another path's checkpoint, or skipping ahead) shows "not your next stop", is logged and pauses the team (see above). The finish QR only completes the hunt after all milestones are found; scanning it earlier pauses the team too, and shows the same "not your next stop" as any other wrong stop, so a team can't find out where the finish is before it has every milestone.

## Admin dashboard

`/admin/` (password from `ADMIN_PASSWORD`):

- **Live tracking** — leaderboard with progress bars, where each team is heading next, time since their last scan, wrong-scan and decoy counts, a race board per path, and a live activity feed (updates instantly through Server-Sent Events). Click a team to see its route and timeline, rename it, move it to another path, correct its progress, or delete it.
- **Paths & clues** — generate any number of paths from your checkpoint pool (checkpoints are spread evenly, with a different first stop for each path where possible), or build paths by hand. Choose the checkpoint for each milestone and write the clue that QR shows for that path. A checkpoint overview shows which QRs are shared and which are exclusive. Validation blocks going live until every path is complete.
- **QR codes** — add checkpoints (one location per line) with their decoy cards, and add standalone decoys. Change the number of cards at any location, see which card is real at the moment (this updates live), shuffle by hand, and print cut-out cards on A4. Under each card, note where exactly it is hidden ("behind the plant pot"), so organisers can find every card later.
- **Place names stay off paper** — a printed card shows only the hunt name and a number such as "Checkpoint #417 • Card 2". The real place name is kept on the dashboard, which shows the number next to each location. Every location gets a random number, and standalone decoys and the finish are printed as checkpoints too, so a card or a scrap of the sheet can't tell anyone where it goes or what it is. Only the start card says "Start".
- **Settings** — welcome, finish and decoy-card messages, milestone count, decoys per new checkpoint, shuffle timing, the pause after a wrong scan, and the public base URL encoded in the QR codes.

Hunts move from **draft → live → ended**. Players can't play a draft hunt, but a signed-in admin can ("Test as player").

## Design

- **Colour chapters.** Each player screen is a full-screen field in an IEEE brand colour, and the colour tells you the state: blue is your clue, green means found or finished, yellow means a decoy or the wrong stop, cyan is information, navy is the closing section. Teams can read their state at a glance, even in bright sun.
- **The logo.** The supplied logo is white on transparent. It is used as a CSS mask, so it takes the ink colour of whatever field it sits on (`public/brand/`).
- **The trace.** The progress track is drawn in the emblem's circuit-trace style: ring pads on a trace, one per milestone, ending at the destination node.
- **Type.** General Sans throughout, loaded from Fontshare.
- **Photograph.** "University of Colombo School of Computing" by Sameera Shaakunthala, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/), via [Wikimedia Commons](https://commons.wikimedia.org/w/index.php?curid=50611869). It is shown duotone in IEEE blue (`public/img/ucsc-building.jpg`), with the credit in the footer of the join page.

## Running it

Requires Node.js 22.13+ (uses the built-in `node:sqlite`, so there are no native dependencies).

```bash
npm install
```

```bash
ADMIN_PASSWORD=choose-something npm start
```

Open http://localhost:3000/admin/.

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD` | `admin` | Dashboard password. **Set this for a real event.** |
| `PORT` | `3000` | HTTP port |
| `DATABASE_FILE` | `data/hunt.db` | SQLite database file |
| `PUBLIC_URL` | (request host) | Base URL encoded in QR codes; it can also be set from the Settings tab |
| `NODE_ENV` | | Set to `production` behind HTTPS to mark cookies `Secure`; the server then refuses to start without `ADMIN_PASSWORD` |
| `TRUST_PROXY` | (off) | Only behind a reverse proxy: which proxies to trust for client IPs and HTTPS detection, as a hop count (`1`), `true`, or addresses/subnets (`loopback` for a proxy on the same machine). Leave it unset when phones connect directly, so they cannot spoof their address past the login limit |

Organiser sign-ins last 7 days. **Sign out** ends the session on the server, and changing `ADMIN_PASSWORD` signs everyone out.

**Before printing QR codes**, make sure their base URL can be reached from players' phones. `localhost` won't work. For a local event, use the machine's Wi-Fi address (the Settings tab suggests it). For a real event, deploy behind HTTPS and set `PUBLIC_URL`.

## Typical setup

1. Create a hunt and choose how many milestones each team visits.
2. **QR codes** tab: add your checkpoint locations. Each one gets 1 real card plus decoy cards.
3. **Paths & clues** tab: generate one path per team you expect, then write the starting clue and the clue for each milestone. Each clue points to that path's next location.
4. **Settings**: set the public URL. Then print the QR cards, put each location's cards together at that spot (cards with the same number go together), and note on the **QR codes** tab where each card went.
5. Click **Go live**, and watch the **Live tracking** tab.

## Development

```bash
npm run dev
```

```bash
npm test
```

Code layout: `src/game.js` (all game rules), `src/server.js` (routes and API), `src/views.js` (player pages and print sheet), `src/db.js` (schema), `public/admin/` (dashboard), `public/play.css` (player styles).
