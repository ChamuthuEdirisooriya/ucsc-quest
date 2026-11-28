import test from 'node:test';
import assert from 'node:assert/strict';
import * as views from '../src/views.js';

function view(overrides = {}) {
  return {
    hunt: { id: 1, name: 'UCSC Quest', status: 'live', milestones: 3, finish_message: 'Well done', welcome: 'Hi', shuffle_min: 5, shuffle_max: 10 },
    team: { name: 'Null <Pointers>', join_code: 'ABC123', started_at: '2026-10-17T08:00:00Z', finished_at: null },
    total: 3,
    progress: 1,
    clue: 'Under the <b>oak</b>',
    finished: false,
    rank: null,
    ...overrides,
  };
}

test('team page shows the known flash messages', () => {
  const html = views.teamPage(view(), { s: 'found', n: '1' });
  assert.match(html, /Milestone 1 found/);
  assert.match(html, /class="field f-green"/);
});

test('team page ignores inherited keys and hostile query values', () => {
  for (const s of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    const html = views.teamPage(view(), { s, field: '"><script>alert(1)</script>', n: '<img src=x>' });
    assert.doesNotMatch(html, /<script>alert/);
    assert.doesNotMatch(html, /<img src=x>/);
    assert.match(html, /class="field f-blue"/); // falls back to the plain clue screen
  }
});

test('team page escapes the team name and clue', () => {
  const html = views.teamPage(view(), {});
  assert.match(html, /Null &lt;Pointers&gt;/);
  assert.match(html, /Under the &lt;b&gt;oak&lt;\/b&gt;/);
});

test('finish screen announces the place', () => {
  const html = views.teamPage(view({ finished: true, progress: 3, rank: 2, team: { ...view().team, finished_at: '2026-10-17T08:42:00Z' } }), {});
  assert.match(html, /2nd<span class="sr-only"> place<\/span>/);
  assert.match(html, /42m 0s/);
});

test('the team switch page names both teams safely', () => {
  const html = views.switchTeamPage({ id: 1, name: 'UCSC Quest' }, { name: '<Old>' }, { name: 'New & Co', join_code: 'ABC123' });
  assert.match(html, /This phone is on &lt;Old&gt;/);
  assert.match(html, /Switch to New &amp; Co/);
  assert.match(html, /name="confirm" value="1"/);
});

test('the paused page renders its countdown markup and offers the same card again', () => {
  const hunt = { id: 1, name: 'UCSC Quest' };
  const html = views.cooldownPage(hunt, { name: '<Guessers>' }, 75, { token: 'abc"def' });
  assert.match(html, /&lt;Guessers&gt;/);
  assert.match(html, /data-left="75">1:15</);
  assert.match(html, /href="\/q\/abc&quot;def"/);
  const done = views.cooldownPage(hunt, { name: 'G' }, 0, null);
  assert.match(done, /The pause is over/);
  assert.doesNotMatch(done, /data-left="|href="\/q\//);
});

test('the clue screen shows the pause only while it lasts', () => {
  assert.match(views.teamPage(view({ cooldown: 9 }), {}), /data-left="9">0:09</);
  assert.doesNotMatch(views.teamPage(view({ cooldown: 0 }), {}), /data-left="/);
  assert.doesNotMatch(views.teamPage(view({ cooldown: 9, hunt: { ...view().hunt, status: 'ended' } }), {}), /data-left="/);
});
