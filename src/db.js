import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hunts (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  milestones     INTEGER NOT NULL CHECK (milestones BETWEEN 1 AND 50),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'ended')),
  welcome        TEXT NOT NULL DEFAULT '',
  finish_message TEXT NOT NULL DEFAULT '',
  -- Decoy cards: every checkpoint can have several printed QR cards in the
  -- same spot. Only one is real at a time; it moves to another card at a
  -- random moment between shuffle_min and shuffle_max minutes, and right
  -- after anyone scans it. Whenever it can, it moves to a card that no team
  -- still searching there has already checked.
  decoy_message       TEXT NOT NULL DEFAULT '',
  decoys_per_location INTEGER NOT NULL DEFAULT 4,
  shuffle_min         INTEGER NOT NULL DEFAULT 5,
  shuffle_max         INTEGER NOT NULL DEFAULT 10,
  -- After a team scans a decoy, none of its phones can scan for this many
  -- seconds (0 = off), so it cannot try every card at a spot in seconds.
  decoy_cooldown      INTEGER NOT NULL DEFAULT 30,
  created_at     TEXT NOT NULL DEFAULT ${NOW}
);

-- A location in the hunt. 'start' and 'finish' are shared by all teams,
-- 'checkpoint' locations are used by paths, standalone 'decoy' locations only
-- show a message. The label (the real place) is for organisers only: printed
-- cards show public_number instead, as "Checkpoint #417" whatever the kind,
-- so a card or a scrap of the sheet never gives the place away.
CREATE TABLE IF NOT EXISTS codes (
  id              INTEGER PRIMARY KEY,
  hunt_id         INTEGER NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('start', 'checkpoint', 'decoy', 'finish')),
  label           TEXT NOT NULL DEFAULT '',
  public_number   INTEGER,
  message         TEXT NOT NULL DEFAULT '',
  real_card_id    INTEGER,
  next_shuffle_at TEXT,
  created_at      TEXT NOT NULL DEFAULT ${NOW}
);

-- The printed QR cards placed at a location. A location with more than one
-- card has exactly one real card at a time (codes.real_card_id); the rest
-- act as decoys.
CREATE TABLE IF NOT EXISTS cards (
  id      INTEGER PRIMARY KEY,
  code_id INTEGER NOT NULL REFERENCES codes(id) ON DELETE CASCADE,
  token   TEXT NOT NULL UNIQUE,
  slot    INTEGER NOT NULL,
  spot    TEXT NOT NULL DEFAULT '' -- where exactly the card is hidden (organisers only)
);

CREATE TABLE IF NOT EXISTS paths (
  id         INTEGER PRIMARY KEY,
  hunt_id    INTEGER NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#64748b',
  start_clue TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ${NOW}
);

-- Step N of a path: the checkpoint the team must find, and the clue that
-- checkpoint's QR shows to teams on this path (pointing to step N+1, or to
-- the final destination after the last step).
CREATE TABLE IF NOT EXISTS path_steps (
  path_id  INTEGER NOT NULL REFERENCES paths(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  code_id  INTEGER REFERENCES codes(id) ON DELETE SET NULL,
  clue     TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (path_id, position)
);

CREATE TABLE IF NOT EXISTS teams (
  id           INTEGER PRIMARY KEY,
  hunt_id      INTEGER NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  path_id      INTEGER REFERENCES paths(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  token        TEXT NOT NULL UNIQUE,
  join_code    TEXT NOT NULL,
  progress     INTEGER NOT NULL DEFAULT 0,
  started_at   TEXT NOT NULL DEFAULT ${NOW},
  -- When the team reached its current progress (ties on the board go to whoever got there first).
  progress_at  TEXT NOT NULL DEFAULT ${NOW},
  last_seen_at TEXT NOT NULL DEFAULT ${NOW},
  finished_at  TEXT,
  -- When the team last made a wrong scan (a decoy, a stop off its path or too
  -- far ahead, or the finish too early) while searching. It is paused for the
  -- hunt's current decoy_cooldown from then, so changing the setting applies at once.
  decoy_at     TEXT,
  UNIQUE (hunt_id, join_code)
);

CREATE TABLE IF NOT EXISTS scans (
  id      INTEGER PRIMARY KEY,
  hunt_id INTEGER NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  team_id INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  code_id INTEGER REFERENCES codes(id) ON DELETE SET NULL,
  card_id INTEGER REFERENCES cards(id) ON DELETE SET NULL,
  result  TEXT NOT NULL,
  position INTEGER, -- for 'advance': the milestone the scan reached
  at      TEXT NOT NULL DEFAULT ${NOW}
);

-- Signed-in organisers. The cookie holds a random token; only its hash is kept.
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash   TEXT PRIMARY KEY,
  password_tag TEXT NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_codes_hunt ON codes(hunt_id);
CREATE INDEX IF NOT EXISTS idx_cards_code ON cards(code_id);
CREATE INDEX IF NOT EXISTS idx_paths_hunt ON paths(hunt_id);
CREATE INDEX IF NOT EXISTS idx_teams_hunt ON teams(hunt_id);
CREATE INDEX IF NOT EXISTS idx_scans_hunt ON scans(hunt_id, id);
CREATE INDEX IF NOT EXISTS idx_scans_team ON scans(team_id, id);
CREATE INDEX IF NOT EXISTS idx_scans_code ON scans(code_id);
CREATE INDEX IF NOT EXISTS idx_scans_card ON scans(card_id);
CREATE INDEX IF NOT EXISTS idx_teams_path ON teams(path_id);
CREATE INDEX IF NOT EXISTS idx_steps_code ON path_steps(code_id);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const legacy = db.prepare("SELECT 1 FROM pragma_table_info('codes') WHERE name = 'token'").get();
  if (legacy) throw new Error(`${file} was created by an older version without decoy cards. Delete it (or set DATABASE_FILE) and restart.`);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

const hasColumn = (db, table, column) =>
  Boolean(db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column));

/** Bring databases made by earlier versions up to the current schema. */
function migrate(db) {
  if (!hasColumn(db, 'scans', 'position')) db.exec('ALTER TABLE scans ADD COLUMN position INTEGER');
  if (!hasColumn(db, 'teams', 'progress_at')) {
    db.exec(`ALTER TABLE teams ADD COLUMN progress_at TEXT;
      UPDATE teams SET progress_at = COALESCE(
        (SELECT MAX(s.at) FROM scans s WHERE s.team_id = teams.id AND s.result = 'advance'), started_at);`);
  }
  if (!hasColumn(db, 'hunts', 'decoy_cooldown')) db.exec('ALTER TABLE hunts ADD COLUMN decoy_cooldown INTEGER NOT NULL DEFAULT 30');
  if (!hasColumn(db, 'teams', 'decoy_at')) db.exec('ALTER TABLE teams ADD COLUMN decoy_at TEXT');
  if (!hasColumn(db, 'cards', 'spot')) db.exec("ALTER TABLE cards ADD COLUMN spot TEXT NOT NULL DEFAULT ''");
  if (!hasColumn(db, 'codes', 'public_number')) db.exec('ALTER TABLE codes ADD COLUMN public_number INTEGER');
  const unnumbered = db.prepare("SELECT id, hunt_id FROM codes WHERE kind != 'start' AND public_number IS NULL ORDER BY id").all();
  const number = db.prepare('UPDATE codes SET public_number = ? WHERE id = ?');
  for (const c of unnumbered) number.run(freePublicNumber(db, c.hunt_id), c.id);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_codes_public_number ON codes(hunt_id, public_number)');
}

/**
 * A random number for a location's printed cards that is not yet used in the
 * hunt. Random rather than counting up, so the numbers do not reveal which
 * locations were added together (checkpoints first, then decoys) or the finish.
 */
export function freePublicNumber(db, huntId) {
  const taken = new Set(db.prepare('SELECT public_number AS n FROM codes WHERE hunt_id = ? AND public_number IS NOT NULL').all(huntId).map((r) => r.n));
  const free = [];
  for (let n = 100; n <= 999; n++) if (!taken.has(n)) free.push(n);
  return free.length ? free[crypto.randomInt(free.length)] : Math.max(...taken) + 1;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(db, key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(db, key, value) {
  if (value === null || value === undefined || value === '') {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  } else {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  }
}
