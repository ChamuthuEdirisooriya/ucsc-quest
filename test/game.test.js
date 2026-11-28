import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import * as game from '../src/game.js';

// The pause after a wrong scan is off unless a test turns it on: most tests scan several wrong cards in a row.
function setup({ milestones = 3, checkpoints = 5, paths = 3, cooldown = 0 } = {}) {
  const db = openDb(':memory:');
  const huntId = game.createHunt(db, { name: 'Test hunt', milestones });
  game.createCodes(db, huntId, 'checkpoint', Array.from({ length: checkpoints }, (_, i) => ({ label: `Spot ${i + 1}` })));
  game.createCodes(db, huntId, 'decoy', [{ label: 'Decoy', message: 'Nice try!' }]);
  game.generatePaths(db, huntId, paths);
  const bundle = game.getBundle(db, huntId);
  for (const p of bundle.paths) {
    game.savePath(db, p.id, {
      start_clue: `start ${p.name}`,
      steps: p.steps.map((s) => ({ code_id: s.code_id, clue: `${p.name} clue ${s.position}` })),
    });
  }
  game.updateHunt(db, huntId, { status: 'live', decoy_cooldown: cooldown });
  const codes = game.getBundle(db, huntId).codes;
  const byKind = (k) => codes.filter((c) => c.kind === k);
  return { db, huntId, start: byKind('start')[0].cards[0], finish: byKind('finish')[0].id, decoy: byKind('decoy')[0].cards[0] };
}

const stepsOf = (db, huntId, team) => game.getBundle(db, huntId).paths.find((p) => p.id === team.path_id).steps;
// The card that is currently real at a location.
const real = (db, codeId) => game.getCard(db, game.realCardId(db, game.getCode(db, codeId)));
const fakes = (db, codeId) => {
  const realId = game.realCardId(db, game.getCode(db, codeId));
  return db.prepare('SELECT * FROM cards WHERE code_id = ? AND id != ?').all(codeId, realId);
};

test('generated paths all have the same number of distinct milestones', () => {
  const { db, huntId } = setup({ milestones: 4, checkpoints: 6, paths: 5 });
  const { paths } = game.getBundle(db, huntId);
  assert.equal(paths.length, 5);
  for (const p of paths) {
    const ids = p.steps.map((s) => s.code_id);
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, 4);
  }
  // 6 checkpoints, 5 paths: first stops should be spread out
  assert.equal(new Set(paths.map((p) => p.steps[0].code_id)).size, 5);
});

test('teams are spread across different paths', () => {
  const { db, huntId, start } = setup({ paths: 3 });
  const teams = ['A', 'B', 'C'].map((n) => game.registerTeam(db, huntId, n, start));
  assert.equal(new Set(teams.map((t) => t.path_id)).size, 3);
  assert.throws(() => game.registerTeam(db, huntId, 'a', start), /already taken/);
});

test('a team walks its path to the shared destination', () => {
  const { db, huntId, start, finish } = setup();
  let team = game.registerTeam(db, huntId, 'Walkers', start);
  const steps = stepsOf(db, huntId, team);
  assert.match(game.teamView(db, team).clue, /^start /);

  assert.equal(game.scanCard(db, real(db, finish), team).type, 'early');
  assert.equal(game.scanCard(db, real(db, steps[1].code_id), team).type, 'off-path'); // ahead of itself

  for (const s of steps) {
    const r = game.scanCard(db, real(db, s.code_id), team);
    assert.equal(r.type, 'found');
    assert.equal(r.position, s.position);
    team = game.getTeamByToken(db, huntId, team.token);
    assert.equal(game.teamView(db, team).clue, s.clue);
  }
  assert.equal(game.scanCard(db, real(db, steps[0].code_id), team).type, 'again');
  const done = game.scanCard(db, real(db, finish), team);
  assert.deepEqual(done, { type: 'finished', justFinished: true });
  team = game.getTeamByToken(db, huntId, team.token);
  assert.equal(game.teamView(db, team).rank, 1);
});

test('a shared QR gives each path its own clue; other paths see off-path', () => {
  const db = openDb(':memory:');
  const huntId = game.createHunt(db, { name: 'Overlap', milestones: 2 });
  const [shared, onlyA, onlyB] = game.createCodes(db, huntId, 'checkpoint', [{ label: 'Shared' }, { label: 'A only' }, { label: 'B only' }]);
  const [unused] = game.createCodes(db, huntId, 'checkpoint', [{ label: 'Nobody' }]);
  const pa = game.createPath(db, huntId);
  const pb = game.createPath(db, huntId);
  game.savePath(db, pa, { start_clue: 'go', steps: [{ code_id: shared, clue: 'A: shared -> A only' }, { code_id: onlyA, clue: 'A: to finish' }] });
  game.savePath(db, pb, { start_clue: 'go', steps: [{ code_id: onlyB, clue: 'B: to shared' }, { code_id: shared, clue: 'B: shared -> finish' }] });
  game.updateHunt(db, huntId, { status: 'live', decoy_cooldown: 0 }); // B scans two wrong stops in a row
  const start = game.getBundle(db, huntId).codes.find((c) => c.kind === 'start').cards[0];

  let a = game.registerTeam(db, huntId, 'A', start);
  let b = game.registerTeam(db, huntId, 'B', start);
  if (a.path_id !== pa) [a, b] = [b, a];

  game.scanCard(db, real(db, shared), a);
  a = game.getTeamByToken(db, huntId, a.token);
  assert.equal(game.teamView(db, a).clue, 'A: shared -> A only');

  assert.equal(game.scanCard(db, real(db, onlyA), b).type, 'off-path');
  assert.equal(game.scanCard(db, real(db, unused), b).type, 'off-path');
  game.scanCard(db, real(db, onlyB), b);
  game.scanCard(db, real(db, shared), b);
  b = game.getTeamByToken(db, huntId, b.token);
  assert.equal(game.teamView(db, b).clue, 'B: shared -> finish');
});

test('standalone decoys show their message and never change progress', () => {
  const { db, huntId, start, decoy } = setup();
  const team = game.registerTeam(db, huntId, 'Fooled', start);
  assert.deepEqual(game.scanCard(db, decoy, team), { type: 'decoy', message: 'Nice try!' });
  assert.deepEqual(game.scanCard(db, decoy, null), { type: 'no-team' }); // the message is only for teams
  assert.equal(game.getTeamByToken(db, huntId, team.token).progress, 0);
});

test('each checkpoint gets one real card plus decoy cards', () => {
  const { db, huntId } = setup();
  for (const c of game.getBundle(db, huntId).codes.filter((c) => c.kind === 'checkpoint')) {
    assert.equal(c.cards.length, 5); // default: 1 real + 4 decoys
    assert.ok(c.cards.some((k) => k.id === c.real_card_id));
  }
});

test('decoy cards at a location do nothing; the real card moves after it is scanned', () => {
  const { db, huntId, start } = setup();
  let team = game.registerTeam(db, huntId, 'Seekers', start);
  const first = stepsOf(db, huntId, team)[0].code_id;

  for (const fake of fakes(db, first)) {
    const r = game.scanCard(db, fake, team);
    assert.equal(r.type, 'decoy');
    assert.match(r.message, /real code is hiding/);
  }
  assert.equal(game.getTeamByToken(db, huntId, team.token).progress, 0);

  const realCard = real(db, first);
  assert.equal(game.scanCard(db, realCard, team).type, 'found');
  const moved = real(db, first);
  assert.notEqual(moved.id, realCard.id);
  // Copying the card the last team scanned no longer works.
  let other = game.registerTeam(db, huntId, 'Copycats', start);
  assert.equal(game.scanCard(db, realCard, other).type, 'decoy');
});

test('the real card shuffles on a timer between shuffle_min and shuffle_max minutes', () => {
  const { db, huntId } = setup();
  game.updateHunt(db, huntId, { shuffle_min: 5, shuffle_max: 10 });
  const cp = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint');
  const t0 = Date.now();
  const id0 = game.shuffleRealCard(db, cp.id, t0);
  const due = Date.parse(game.getCode(db, cp.id).next_shuffle_at);
  assert.ok(due >= t0 + 5 * 60_000 && due <= t0 + 10 * 60_000);
  assert.equal(game.realCardId(db, cp, t0 + 4 * 60_000), id0);
  assert.notEqual(game.realCardId(db, cp, t0 + 11 * 60_000), id0);
});

// The real card at a location at time t, applying any timed shuffle that is due.
const later = (db, codeId, t) => game.realCardId(db, game.getCode(db, codeId), t);

test('a timed shuffle never moves the real card onto a card the team already checked', () => {
  const { db, huntId, start } = setup();
  const team = game.registerTeam(db, huntId, 'Searchers', start);
  const spot = stepsOf(db, huntId, team)[0].code_id;
  const checked = fakes(db, spot).slice(0, 2);
  for (const card of checked) assert.equal(game.scanCard(db, card, team).type, 'decoy');

  let t = Date.now();
  let previous = real(db, spot).id;
  let moves = 0;
  for (let i = 0; i < 40; i++) {
    t += 11 * 60_000;
    const now = later(db, spot, t);
    assert.ok(!checked.some((c) => c.id === now), 'real card moved onto a checked card');
    if (now !== previous) moves++;
    previous = now;
  }
  assert.equal(moves, 40, 'the timer should still move the real card every time');
});

test('when every other card was checked, the timer leaves the real card in place', () => {
  const { db, huntId, start } = setup();
  const team = game.registerTeam(db, huntId, 'Thorough', start);
  const spot = stepsOf(db, huntId, team)[0].code_id;
  const realCard = real(db, spot);
  for (const card of fakes(db, spot)) game.scanCard(db, card, team);

  const t = Date.now() + 11 * 60_000;
  assert.equal(later(db, spot, t), realCard.id);
  assert.ok(Date.parse(game.getCode(db, spot).next_shuffle_at) > t, 'the next shuffle is rescheduled');
  assert.equal(game.scanCard(db, realCard, team, t).type, 'found');
});

test('after a find, the real card avoids cards other teams are still searching past', () => {
  const { db, huntId, start } = setup();
  const finder = game.registerTeam(db, huntId, 'Finder', start);
  const other = game.registerTeam(db, huntId, 'Other', start);
  const spot = stepsOf(db, huntId, finder)[0].code_id;
  const [a, b, c, d] = fakes(db, spot);
  for (const card of [a, b, c]) game.scanCard(db, card, other);
  game.scanCard(db, d, finder);

  // Finder's own checked card (d) is free again once it found the real one.
  assert.equal(game.scanCard(db, real(db, spot), finder).type, 'found');
  assert.equal(real(db, spot).id, d.id);
});

test('moving the real card by hand prefers unchecked cards, and still moves when all are checked', () => {
  const { db, huntId, start } = setup();
  const searcher = game.registerTeam(db, huntId, 'Searcher', start);
  const spot = stepsOf(db, huntId, searcher)[0].code_id;
  const realCard = real(db, spot);
  const [a, b, c, d] = fakes(db, spot);
  for (const card of [a, b, c]) game.scanCard(db, card, searcher);

  assert.equal(game.shuffleRealCard(db, spot), d.id); // the only card not checked yet
  assert.equal(game.scanCard(db, realCard, searcher).type, 'decoy'); // now every other card is checked
  const moved = game.shuffleRealCard(db, spot);
  assert.notEqual(moved, d.id);
  assert.ok([a, b, c, realCard].some((k) => k.id === moved));
});

test('a team that has moved on no longer holds the rotation back', () => {
  const { db, huntId, start } = setup();
  const wanderer = game.registerTeam(db, huntId, 'Wanderer', start);
  const ownStop = stepsOf(db, huntId, wanderer)[0].code_id;
  const spot = game.getBundle(db, huntId).codes.find((k) => k.kind === 'checkpoint' && k.id !== ownStop).id;
  const stuck = real(db, spot).id;
  for (const card of fakes(db, spot)) game.scanCard(db, card, wanderer); // the wrong spot, every card tried

  let t = Date.now() + 11 * 60_000;
  assert.equal(later(db, spot, t), stuck); // everything else checked: stays put
  assert.equal(game.scanCard(db, real(db, ownStop), wanderer).type, 'found'); // finds its real stop elsewhere
  t += 11 * 60_000;
  assert.notEqual(later(db, spot, t), stuck);
});

test('a scan elsewhere that makes no progress keeps the team checks (a second phone)', () => {
  const { db, huntId, start, finish } = setup();
  const team = game.registerTeam(db, huntId, 'Split', start);
  const spot = stepsOf(db, huntId, team)[0].code_id;
  game.updateCode(db, spot, { cards: 2 });
  const realCard = real(db, spot);
  const [checked] = fakes(db, spot);
  assert.equal(game.scanCard(db, checked, team).type, 'decoy'); // phone A at the checkpoint
  assert.equal(game.scanCard(db, real(db, finish), team).type, 'early'); // phone B at the finish

  assert.equal(later(db, spot, Date.now() + 11 * 60_000), realCard.id);
});

test('a finished team checking cards at the finish does not pin the real card there', () => {
  const { db, huntId, start, finish } = setup();
  const team = game.registerTeam(db, huntId, 'Done', start);
  for (const step of stepsOf(db, huntId, team)) assert.equal(game.scanCard(db, real(db, step.code_id), team).type, 'found');
  game.updateCode(db, finish, { cards: 2 });
  const first = real(db, finish);
  assert.equal(game.scanCard(db, first, team).type, 'finished');
  assert.equal(game.scanCard(db, first, team).type, 'finished'); // a teammate scans the same card again

  assert.equal(later(db, finish, Date.now() + 11 * 60_000), first.id);
});

test('removing the real card moves it to a card no team has checked', () => {
  const { db, huntId, start } = setup();
  const team = game.registerTeam(db, huntId, 'Checker', start);
  const spot = stepsOf(db, huntId, team)[0].code_id;
  const slot = (n) => db.prepare('SELECT * FROM cards WHERE code_id = ? AND slot = ?').get(spot, n);
  db.prepare('UPDATE codes SET real_card_id = ? WHERE id = ?').run(slot(3).id, spot);
  assert.equal(game.scanCard(db, slot(1), team).type, 'decoy');
  assert.equal(game.scanCard(db, slot(2), null).type, 'no-team'); // a phone with no team does not count

  game.updateCode(db, spot, { cards: 2 });
  assert.equal(real(db, spot).id, slot(2).id);
});

test('cards can be added and removed at a location', () => {
  const { db, huntId } = setup();
  const cp = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint');
  game.updateCode(db, cp.id, { cards: 7 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cards WHERE code_id = ?').get(cp.id).n, 7);
  game.updateCode(db, cp.id, { cards: 1 });
  const only = db.prepare('SELECT * FROM cards WHERE code_id = ?').all(cp.id);
  assert.equal(only.length, 1);
  assert.equal(game.realCardId(db, game.getCode(db, cp.id)), only[0].id);
  assert.throws(() => game.updateCode(db, cp.id, { cards: 0 }), /between 1 and/);
});

test('cannot go live with incomplete paths or reuse a checkpoint in one path', () => {
  const db = openDb(':memory:');
  const huntId = game.createHunt(db, { name: 'Broken', milestones: 2 });
  const [c1] = game.createCodes(db, huntId, 'checkpoint', [{ label: 'One' }]);
  const p = game.createPath(db, huntId);
  assert.throws(() => game.savePath(db, p, { steps: [{ code_id: c1 }, { code_id: c1 }] }), /same checkpoint twice/);
  game.savePath(db, p, { start_clue: 'x', steps: [{ code_id: c1, clue: 'y' }] });
  assert.throws(() => game.updateHunt(db, huntId, { status: 'live' }), /before going live/);
});

// Pin when each team's advances happened (scans and the team's own record agree).
function arrivedAt(db, team, ...times) {
  const advances = db.prepare("SELECT id FROM scans WHERE team_id = ? AND result = 'advance' ORDER BY id").all(team.id);
  advances.forEach((s, i) => db.prepare('UPDATE scans SET at = ? WHERE id = ?').run(times[i], s.id));
  db.prepare('UPDATE teams SET progress_at = ? WHERE id = ?').run(times.at(-1), team.id);
}

test('the live board ranks equal progress by who reached it first, not by the last scan', () => {
  const { db, huntId, start, decoy } = setup();
  // Registered first, so a tie-break on id alone would wrongly put Late ahead.
  const late = game.registerTeam(db, huntId, 'Late', start);
  const early = game.registerTeam(db, huntId, 'Early', start);
  game.scanCard(db, real(db, stepsOf(db, huntId, early)[0].code_id), early);
  game.scanCard(db, real(db, stepsOf(db, huntId, late)[0].code_id), late);
  arrivedAt(db, early, '2026-10-17T10:05:00.000Z');
  arrivedAt(db, late, '2026-10-17T10:20:00.000Z');
  game.scanCard(db, decoy, early); // a later decoy scan must not cost Early its place
  assert.deepEqual(game.liveData(db, huntId).teams.map((t) => t.name), ['Early', 'Late']);
});

test('moving a team back keeps the time it first reached that milestone', () => {
  const { db, huntId, start } = setup({ paths: 1 });
  const a = game.registerTeam(db, huntId, 'A', start);
  const b = game.registerTeam(db, huntId, 'B', start);
  const steps = stepsOf(db, huntId, a);
  game.scanCard(db, real(db, steps[0].code_id), a);
  game.scanCard(db, real(db, steps[1].code_id), a);
  game.scanCard(db, real(db, steps[0].code_id), b);
  arrivedAt(db, a, '2026-10-17T10:00:00.000Z', '2026-10-17T10:10:00.000Z');
  arrivedAt(db, b, '2026-10-17T10:05:00.000Z');
  game.updateTeam(db, a.id, { progress: 1 }); // the organiser takes milestone 2 away
  assert.deepEqual(game.liveData(db, huntId).teams.map((t) => [t.name, t.progress]), [['A', 1], ['B', 1]]);
});

test('a dialog left open cannot undo progress the team made since', () => {
  const { db, huntId, start, finish } = setup();
  const team = game.registerTeam(db, huntId, 'Runners', start);
  const seen = { path_id: team.path_id, progress: 0, finished_at: null };
  for (const s of stepsOf(db, huntId, team)) game.scanCard(db, real(db, s.code_id), team);
  game.scanCard(db, real(db, finish), team);

  // The stale dialog still shows 0: correcting progress from it is refused...
  assert.throws(() => game.updateTeam(db, team.id, { progress: 0, expect: seen }), (err) => err.status === 409);
  // ...but a rename alone goes through and leaves the finish alone.
  game.updateTeam(db, team.id, { name: 'Runners Up', expect: seen });
  const after = db.prepare('SELECT name, progress, finished_at FROM teams WHERE id = ?').get(team.id);
  assert.equal(after.name, 'Runners Up');
  assert.equal(after.progress, 3);
  assert.ok(after.finished_at);
});

test('checkpoints a team has found stay fixed, and a followed path stays complete', () => {
  const { db, huntId, start } = setup({ paths: 1 });
  const team = game.registerTeam(db, huntId, 'Movers', start);
  const steps = stepsOf(db, huntId, team);
  game.scanCard(db, real(db, steps[0].code_id), team);
  const edit = (order, clue = 'x') => game.savePath(db, team.path_id, { steps: order.map((i) => ({ code_id: steps[i].code_id, clue })) });

  assert.throws(() => edit([1, 0, 2]), /milestone 1.*already found/i); // swapping a found stop
  assert.throws(() => game.savePath(db, team.path_id, { steps: [] }), /already found/); // clearing the route
  assert.throws(() => edit([0]), /stay complete/); // clearing the stops still ahead
  assert.throws(() => edit([0, 1, 2], ''), /stay complete/); // blanking the clues
  edit([0, 2, 1]); // stops not found yet can still move
  // The team was not credited with anything it did not find.
  assert.equal(game.scanCard(db, real(db, steps[0].code_id), team).type, 'again');
  assert.equal(game.scanCard(db, real(db, steps[2].code_id), team).type, 'found');
});

test('a live hunt always keeps a path that new teams can be given', () => {
  const { db, huntId } = setup({ paths: 2 });
  const [a, b] = game.getBundle(db, huntId).paths.map((p) => p.id);
  assert.throws(() => game.generatePaths(db, huntId, 2, { replace: true }), /no ready path/);
  game.deletePath(db, a);
  assert.throws(() => game.deletePath(db, b), /no ready path/);
  assert.throws(() => game.savePath(db, b, { start_clue: '' }), /no ready path/);
  assert.equal(game.getBundle(db, huntId).paths.length, 1);
  // Paused, the organiser can rebuild the paths from scratch.
  game.updateHunt(db, huntId, { status: 'draft' });
  game.generatePaths(db, huntId, 2, { replace: true });
});

test('teams can only be moved to a path that is ready', () => {
  const { db, huntId, start } = setup();
  const team = game.registerTeam(db, huntId, 'Wanderers', start);
  const empty = game.createPath(db, huntId);
  assert.throws(() => game.updateTeam(db, team.id, { path_id: empty }), /not ready/);
  const other = game.getBundle(db, huntId).paths.find((p) => p.id !== team.path_id && p.id !== empty);
  game.updateTeam(db, team.id, { path_id: other.id });
  assert.equal(db.prepare('SELECT path_id FROM teams WHERE id = ?').get(team.id).path_id, other.id);
});

test('generated paths never repeat a route while another route is free', () => {
  for (let run = 0; run < 40; run++) {
    const db = openDb(':memory:');
    const huntId = game.createHunt(db, { name: 'Routes', milestones: 2 });
    game.createCodes(db, huntId, 'checkpoint', [{ label: 'a' }, { label: 'b' }, { label: 'c' }]);
    game.generatePaths(db, huntId, 4);
    game.generatePaths(db, huntId, 2); // 3 checkpoints, 2 stops: exactly 6 routes exist
    const routes = game.getBundle(db, huntId, { cards: false }).paths.map((p) => p.steps.map((s) => s.code_id).join());
    assert.equal(new Set(routes).size, 6, `run ${run}: ${routes.join(' | ')}`);
    assert.throws(() => game.generatePaths(db, huntId, 1), /only 6 different routes.*at most 0 more/);
  }
});

test('changing milestones on a live hunt is refused when it would break every path', () => {
  const { db, huntId } = setup();
  assert.throws(() => game.updateHunt(db, huntId, { milestones: 4 }), /unplayable/);
  assert.equal(game.getHunt(db, huntId).milestones, 3);
});

test('new paths never reuse the name or colour of an existing path', () => {
  const db = openDb(':memory:');
  const huntId = game.createHunt(db, { name: 'Names', milestones: 1 });
  const [a, b, c] = [game.createPath(db, huntId), game.createPath(db, huntId), game.createPath(db, huntId)];
  game.deletePath(db, b);
  const d = game.createPath(db, huntId);
  const rows = db.prepare('SELECT id, name, color FROM paths ORDER BY id').all();
  assert.deepEqual(rows.map((r) => r.name), ['Path A', 'Path C', 'Path B']);
  assert.equal(new Set(rows.map((r) => r.color)).size, 3);
  assert.ok([a, c, d].every(Boolean));
  assert.throws(() => game.createPath(db, huntId, { color: 'red;' }), /Colour/);
});

test('bad input is rejected with a clear message', () => {
  const { db, huntId, start } = setup();
  assert.throws(() => game.createCodes(db, huntId, 'checkpoint', [null]), game.UserError);
  const team = game.registerTeam(db, huntId, 'Short', start);
  assert.throws(() => game.updateTeam(db, team.id, { name: 'x'.repeat(41) }), /40 characters/);
  assert.throws(() => game.registerTeam(db, huntId, 'y'.repeat(41), start), /40 characters/);
});

const scanCount = (db) => db.prepare('SELECT COUNT(*) AS n FROM scans').get().n;

test('new hunts pause a team for 30 seconds after a wrong scan', () => {
  const db = openDb(':memory:');
  assert.equal(game.getHunt(db, game.createHunt(db, { name: 'Fresh', milestones: 2 })).decoy_cooldown, 30);
});

test('a decoy pauses the team; scans while paused change nothing; then scans count again', () => {
  const { db, huntId, start } = setup({ cooldown: 30 });
  const team = game.registerTeam(db, huntId, 'Guessers', start);
  const spot = stepsOf(db, huntId, team)[0].code_id;
  const [fake, other] = fakes(db, spot);
  const t0 = Date.now();

  assert.equal(game.scanCard(db, fake, team, t0).type, 'decoy');
  assert.equal(game.cooldownLeft(db, team.id, t0), 30);
  assert.equal(game.teamView(db, game.getTeamByToken(db, huntId, team.token)).cooldown > 0, true);

  // Any card, real or not, is refused until the pause is over: not logged, nothing moves.
  const realCard = real(db, spot);
  const before = scanCount(db);
  assert.deepEqual(game.scanCard(db, realCard, team, t0 + 10_000), { type: 'cooldown', seconds: 20 });
  assert.deepEqual(game.scanCard(db, other, team, t0 + 29_001), { type: 'cooldown', seconds: 1 });
  assert.equal(scanCount(db), before);
  assert.equal(real(db, spot).id, realCard.id);
  assert.equal(game.getTeamByToken(db, huntId, team.token).progress, 0);

  // The start QR still opens the team's clue while paused.
  assert.equal(game.scanCard(db, start, team, t0 + 10_000).type, 'resume');

  assert.equal(game.cooldownLeft(db, team.id, t0 + 30_000), 0);
  assert.equal(game.scanCard(db, realCard, team, t0 + 30_000).type, 'found');
});

test('a stop off the path, one too far ahead, or the finish too early pauses the team too; an old milestone does not', () => {
  const { db, huntId, start, finish } = setup({ cooldown: 30 });
  const team = game.registerTeam(db, huntId, 'Wanderers', start);
  const steps = stepsOf(db, huntId, team);
  const onPath = new Set(steps.map((s) => s.code_id));
  const offPath = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint' && !onPath.has(c.id)).id;
  let t = Date.now();
  const expectPause = (card, type) => {
    assert.equal(game.scanCard(db, card, team, t).type, type);
    assert.equal(game.cooldownLeft(db, team.id, t), 30);
    t += 30_000;
  };

  expectPause(real(db, offPath), 'off-path');
  expectPause(real(db, steps[1].code_id), 'off-path'); // further ahead than the next stop
  expectPause(real(db, finish), 'early');

  // The card that earned the milestone, scanned again after the real QR moved on to another card.
  const earned = real(db, steps[0].code_id);
  assert.equal(game.scanCard(db, earned, team, t).type, 'found');
  assert.notEqual(real(db, steps[0].code_id).id, earned.id);
  assert.deepEqual(game.scanCard(db, earned, team, t), { type: 'again', position: 1, total: 3 });
  // Another team gets nothing from that card: for it, it is just a decoy now.
  const other = game.registerTeam(db, huntId, 'Copycats', start);
  assert.equal(game.scanCard(db, earned, other, t).type, 'decoy');
  assert.equal(game.scanCard(db, real(db, steps[0].code_id), team, t).type, 'again');
  assert.equal(game.cooldownLeft(db, team.id, t), 0);
});

test('the pause holds only the team that scanned wrong, and can be turned off', () => {
  const { db, huntId, start, decoy } = setup({ cooldown: 45 });
  const paused = game.registerTeam(db, huntId, 'Paused', start);
  const free = game.registerTeam(db, huntId, 'Free', start);
  const t0 = Date.now();

  assert.equal(game.scanCard(db, decoy, paused, t0).type, 'decoy'); // standalone decoys pause too
  assert.equal(game.cooldownLeft(db, paused.id, t0), 45);
  assert.equal(game.cooldownLeft(db, free.id, t0), 0);
  const freeStop = stepsOf(db, huntId, free)[0].code_id;
  assert.equal(game.scanCard(db, real(db, freeStop), free, t0 + 1000).type, 'found');

  game.updateHunt(db, huntId, { decoy_cooldown: 0 });
  assert.equal(game.scanCard(db, decoy, free, t0 + 2000).type, 'decoy');
  assert.equal(game.cooldownLeft(db, free.id, t0 + 2000), 0);
});

test('changing the pause applies at once, also to teams that are paused', () => {
  const { db, huntId, start, decoy } = setup({ cooldown: 600 });
  const team = game.registerTeam(db, huntId, 'Stuck', start);
  const t0 = Date.now();
  game.scanCard(db, decoy, team, t0);
  assert.equal(game.cooldownLeft(db, team.id, t0 + 5000), 595);

  game.updateHunt(db, huntId, { decoy_cooldown: 30 }); // shortened: counts from the decoy
  assert.equal(game.cooldownLeft(db, team.id, t0 + 5000), 25);
  game.updateHunt(db, huntId, { decoy_cooldown: 0 }); // turned off: free straight away
  assert.equal(game.cooldownLeft(db, team.id, t0 + 5000), 0);
  assert.notEqual(game.scanCard(db, decoy, team, t0 + 5000).type, 'cooldown');
});

test('moving or correcting a team from the dashboard lifts its pause; renaming does not', () => {
  const { db, huntId, start, decoy } = setup({ cooldown: 60 });
  const team = game.registerTeam(db, huntId, 'Helped', start);
  game.scanCard(db, decoy, team);
  game.updateTeam(db, team.id, { name: 'Helped Again' });
  assert.ok(game.cooldownLeft(db, team.id) > 0);
  game.updateTeam(db, team.id, { progress: 1 });
  assert.equal(game.cooldownLeft(db, team.id), 0);

  game.scanCard(db, decoy, team);
  assert.ok(game.cooldownLeft(db, team.id) > 0);
  const other = game.getBundle(db, huntId).paths.find((p) => p.id !== team.path_id);
  game.updateTeam(db, team.id, { path_id: other.id }); // a move alone
  assert.equal(game.cooldownLeft(db, team.id), 0);
});

test('a finished team is never paused', () => {
  const { db, huntId, start, finish } = setup({ cooldown: 30 });
  const team = game.registerTeam(db, huntId, 'Champions', start);
  for (const step of stepsOf(db, huntId, team)) game.scanCard(db, real(db, step.code_id), team);
  game.updateCode(db, finish, { cards: 3 });
  const finishedOn = real(db, finish);
  assert.equal(game.scanCard(db, finishedOn, team).type, 'finished');
  const fake = fakes(db, finish).find((k) => k.id !== finishedOn.id);
  assert.equal(game.scanCard(db, fake, team).type, 'decoy');
  assert.equal(game.cooldownLeft(db, team.id), 0);
  assert.equal(game.scanCard(db, fake, team).type, 'decoy');
  const onPath = new Set(stepsOf(db, huntId, team).map((s) => s.code_id));
  const offPath = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint' && !onPath.has(c.id)).id;
  assert.equal(game.scanCard(db, real(db, offPath), team).type, 'off-path');
  assert.equal(game.cooldownLeft(db, team.id), 0);
});

test('a phone with no team cannot tell a decoy card from the real one, or move the real one', () => {
  const { db, huntId, decoy } = setup({ cooldown: 30 });
  const spot = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint').id;
  game.updateCode(db, spot, { cards: 2 });
  const [fake] = fakes(db, spot);
  const realCard = real(db, spot);
  assert.equal(game.scanCard(db, fake, null).type, 'no-team');
  assert.equal(game.scanCard(db, realCard, null).type, 'no-team');
  // Had the scan moved it, the card just scanned would be sure to be fake, so the other one real.
  assert.equal(real(db, spot).id, realCard.id);
  // A standalone decoy could pass for a checkpoint, so it gives nothing away either.
  assert.deepEqual(game.scanCard(db, decoy, null), { type: 'no-team' });
});

test('the pause after a wrong scan must be 0 to 600 whole seconds', () => {
  const { db, huntId } = setup();
  // '', null, true and [5] would read as 0, 0, 1 and 5 if they were just passed to Number().
  for (const bad of [-1, 601, 2.5, 'soon', '', '  ', null, true, [5]]) {
    assert.throws(() => game.updateHunt(db, huntId, { decoy_cooldown: bad }), /between 0 and 600 seconds/);
  }
  assert.throws(() => game.updateHunt(db, huntId, { decoys_per_location: '' }), /Decoys per location/);
  assert.equal(game.updateHunt(db, huntId, { decoy_cooldown: 600 }).decoy_cooldown, 600);
  assert.equal(game.updateHunt(db, huntId, { decoy_cooldown: '45' }).decoy_cooldown, 45);
  // Checked even when the bad value would read as the stored one.
  assert.throws(() => game.updateHunt(db, huntId, { milestones: [3] }), /Milestones per team/);
  const team = game.registerTeam(db, huntId, 'Zero', game.getBundle(db, huntId).codes.find((c) => c.kind === 'start').cards[0]);
  assert.throws(() => game.updateTeam(db, team.id, { name: 'Renamed', progress: null }), /Progress must be/);
  assert.equal(game.getTeamByToken(db, huntId, team.token).name, 'Zero');
});

test('every location but the start gets its own random printed number, which never changes', () => {
  const { db, huntId } = setup({ checkpoints: 8 });
  const codes = game.getBundle(db, huntId).codes;
  const start = codes.find((c) => c.kind === 'start');
  assert.equal(start.public_number, null); // handed out openly, so it needs no cover
  const numbered = codes.filter((c) => c.kind !== 'start');
  const numbers = numbered.map((c) => c.public_number);
  assert.ok(numbers.every((n) => Number.isInteger(n) && n >= 100 && n <= 999));
  assert.equal(new Set(numbers).size, numbers.length);

  const spot = numbered.find((c) => c.kind === 'checkpoint');
  game.updateCode(db, spot.id, { label: 'Renamed', cards: 7 });
  assert.equal(game.getCode(db, spot.id).public_number, spot.public_number);
  // Numbers only have to be unique within a hunt: another hunt may use the same one.
  const other = game.createHunt(db, { name: 'Other', milestones: 1 });
  const [elsewhere] = game.createCodes(db, other, 'checkpoint', [{ label: 'x' }]);
  const otherFinish = game.getBundle(db, other).codes.find((c) => c.kind === 'finish').public_number;
  const shared = numbered.find((c) => c.public_number !== otherFinish);
  const reuse = db.prepare('UPDATE codes SET public_number = ? WHERE id = ?');
  assert.doesNotThrow(() => reuse.run(shared.public_number, elsewhere));
  assert.throws(() => reuse.run(shared.public_number, numbered.find((c) => c.id !== shared.id).id), /UNIQUE/);
});

test('each card keeps a note of where exactly it is hidden', () => {
  const { db, huntId } = setup();
  const spot = game.getBundle(db, huntId).codes.find((c) => c.kind === 'checkpoint');
  const [first, second] = spot.cards;
  assert.equal(first.spot, '');
  assert.equal(game.updateCard(db, first.token, { spot: '  Under the left stair rail ' }).spot, 'Under the left stair rail');
  const cards = game.getBundle(db, huntId).codes.find((c) => c.id === spot.id).cards;
  assert.equal(cards.find((k) => k.id === first.id).spot, 'Under the left stair rail');
  assert.equal(cards.find((k) => k.id === second.id).spot, '');
  assert.equal(game.updateCard(db, first.token, { spot: null }).spot, ''); // cleared, not the word "null"
  assert.throws(() => game.updateCard(db, first.token, { spot: 5 }), /in words/);

  // A deleted card's id goes to the next new card; its token never does.
  const [temp] = game.createCodes(db, huntId, 'decoy', [{ label: 'Temporary' }]);
  const gone = game.getBundle(db, huntId).codes.find((c) => c.id === temp).cards[0];
  game.deleteCode(db, temp);
  game.setCardCount(db, spot.id, spot.cards.length + 1);
  assert.equal(game.getBundle(db, huntId).codes.find((c) => c.id === spot.id).cards.at(-1).id, gone.id);
  assert.throws(() => game.updateCard(db, gone.token, { spot: 'Under the bench' }), /no longer exists/);
});

test('an older database gets printed numbers and card spots when it opens', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt-'));
  let reopened;
  // Close before deleting: Windows cannot delete an open database file.
  t.after(() => {
    reopened?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'old.db');
  const db = openDb(file);
  const huntId = game.createHunt(db, { name: 'Old', milestones: 2 });
  game.createCodes(db, huntId, 'checkpoint', [{ label: 'Library' }, { label: 'Fountain' }]);
  // Turn it back into a database from before these columns existed.
  db.exec('DROP INDEX idx_codes_public_number; ALTER TABLE codes DROP COLUMN public_number; ALTER TABLE cards DROP COLUMN spot');
  db.close();

  reopened = openDb(file);
  const codes = game.getBundle(reopened, huntId).codes;
  assert.equal(codes.find((c) => c.kind === 'start').public_number, null);
  const numbers = codes.filter((c) => c.kind !== 'start').map((c) => c.public_number);
  assert.equal(numbers.length, 3);
  assert.ok(numbers.every((n) => n >= 100 && n <= 999));
  assert.equal(new Set(numbers).size, 3);
  assert.ok(codes.every((c) => c.cards.every((k) => k.spot === '')));
});
