// v2.7.0 (SPEC.md "v2.7.0 addendum: Start, follow-up and finish nudges"): one nudge at a time, a ladder that climbs one level every two
// days from playful to a daily decision, a 10-minute timer with a leave-off note, a Finish line and close-out on projects near the end,
// follow-ups for jobs and people, points with a weekly streak that never records a break, and a phone outbox built from dates alone.
// Schema 27 with clean migrations and a downgrade guard. Private records never get a nudge record.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone, PRIV } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), P = view('priv'), N = view('nudges'), J = view('jobs'), SO = view('social');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
async function vault(state) { const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); return ad; }

const D0 = '2026-12-07'; // a Monday
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const at = (d, hm) => ({ date: d, min: Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) });
const fresh = () => S.validateState(clone(S.defaultState()));
// A fresh state whose nudges started on D0, with one Progress item waiting on the owner since D0.
function one(o) {
  const s = fresh();
  s.nudges.startedOn = D0;
  const x = G.add(s, Object.assign({ name: 'Channel tool', kind: 'app', stage: 'building', waitingOn: 'you' }, o || {}), D0);
  return { s, x, ref: 'progress:' + x.id };
}
const firstOf = (s, d, hm) => N.candidates(s, at(d, hm || '12:00'))[0];

// ---------------------------------------------------------------- wording
test('wording: every line has a known placeholder, no banned word, no dash and at least seven variants per level', () => {
  const groups = [];
  for (const [k, v] of Object.entries(N.BANK)) {
    if (Array.isArray(v)) groups.push([k, v]); else for (const [lv, xs] of Object.entries(v)) groups.push([k + lv, xs]);
  }
  for (const [k, v] of Object.entries(N.PHONE)) groups.push(['phone ' + k, v]);
  assert.ok(groups.length >= 13);
  for (const [name, lines] of groups) {
    assert.ok(lines.length >= 7, name + ' has seven lines');
    assert.equal(new Set(lines).size, lines.length, name + ' has no repeats');
    for (const line of lines) {
      for (const w of N.BANNED) assert.ok(!new RegExp('\\b' + w + '\\b', 'i').test(line), name + ': ' + line);
      assert.ok(!/[—–]| - /.test(line), 'no dash: ' + line);
      for (const m of line.match(/\{[a-z]+\}/g) || []) assert.ok(['{name}', '{step}', '{days}', '{cue}', '{label}'].includes(m), m);
    }
  }
  for (const k of Object.keys(N.FINISH_DEFAULTS)) for (const l of N.FINISH_DEFAULTS[k]) assert.ok(!/[—–]/.test(l));
  // the core and its strings: no dash, no HTML sinks, no network
  const core = src('src/core/nudges.js');
  for (const t of core.match(/'[^'\n]*'/g) || []) assert.ok(!/—|–/.test(t), 'no dash in ' + t);
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|EventSource|innerHTML/.test(core));
});

test('wording: the same nudge reads differently on each of seven days, and a line with a missing value is skipped', () => {
  const { s } = one();
  const seen = new Set();
  for (let k = 0; k < 7; k++) { const d = add(D0, 8 + k); seen.add(N.lineFor(Object.assign({}, firstOf(s, d), { level: 2 }), d)); }
  assert.equal(seen.size, 7);
  // no days: the lines that need {days} are never chosen
  for (let k = 0; k < 7; k++) { const line = N.lineFor({ ref: 'job:abc', phase: 'followup', level: 3, name: 'PM at Acme', step: 'x', days: null }, add(D0, k)); assert.ok(!/\{|undefined|null| 0 days/.test(line), line); }
});

// ---------------------------------------------------------------- schema 27
test('schema 27: default nudges, every older schema migrates to them, and plan fields on projects are kept and checked', () => {
  assert.equal(S.SCHEMA, 27);
  const d = S.defaultState().nudges;
  assert.deepEqual(d, N.defaultState());
  assert.deepEqual(d.settings, { on: true, game: true, badge: true, quietFrom: '23:00', quietTo: '06:00', windows: N.DEFAULT_WINDOWS, phone: { on: false, perDay: 3, text: 'name', step: true }, due: L.reminders.defaultSettings(), learn: true, focusLink: '' });
  assert.deepEqual(d.settings.windows.mon, ['07:15', '12:55', '20:55']);
  assert.deepEqual(d.settings.windows.fri, ['12:55']);
  for (let n = 1; n <= 26; n++) {
    const o = clone(S.defaultState()); o.schema = n; delete o.nudges;
    const v = S.validateState(o);
    assert.equal(v.schema, 27, 'schema ' + n); assert.deepEqual(v.nudges, N.defaultState());
  }
  // a schema 26 copy that somehow holds a nudges key gets the defaults, not the stray value
  const s26 = Object.assign(clone(S.defaultState()), { schema: 26, nudges: { settings: { on: 'yes' } } });
  assert.deepEqual(S.validateState(s26).nudges, N.defaultState());
  // plan fields on a Progress item and a Work project
  const s = fresh();
  const x = G.add(s, { name: 'Site', kind: 'website' }, D0);
  Object.assign(x, { firstStep: '  Open the repo  ', cue: 'After coffee', planAt: '2026-12-08T09:30', leftOff: 'Line 1\nLine 2', nickname: 'Blue', finish: { checks: [{ label: 'Check links', done: true }], close: '', later: '' } });
  s.projects = [{ id: 'pj1', name: 'Client work', kind: 'client', status: 'active', nextDate: D0, firstStep: '', archived: false }];
  const v = S.validateState(s);
  const vx = v.progress[0];
  assert.deepEqual([vx.firstStep, vx.cue, vx.planAt, vx.leftOff, vx.nickname], ['Open the repo', 'After coffee', '2026-12-08T09:30', 'Line 1\nLine 2', 'Blue']);
  assert.deepEqual(vx.finish, { checks: [{ label: 'Check links', done: true }] });
  assert.ok(!('firstStep' in v.projects.find((p) => p.id === 'pj1')), 'an empty first step is left out');
  for (const bad of [{ planAt: '2026-12-08 09:30' }, { planAt: '2026-02-30T09:30' }, { firstStep: 'x'.repeat(121) }, { finish: { checks: [{ label: '', done: false }] } }, { finish: { checks: new Array(13).fill({ label: 'a' }) } }, { finish: 'yes' }]) {
    const t = fresh(); const y = G.add(t, { name: 'Y' }, D0); Object.assign(y, bad);
    assert.throws(() => S.validateState(t), /Invalid data/, JSON.stringify(bad));
  }
});

test('schema 27: bad nudge data is refused with a plain reason', () => {
  const bads = [
    { items: { 'nope:1': {} } }, { items: { 'progress:a b': {} } }, { items: { 'progress:a': { act: '2026-13-01' } } },
    { sessions: [{ ref: 'progress:a', on: D0, min: 0 }] }, { sessions: [{ ref: 'progress:a', on: D0, min: 241 }] },
    { log: [{ at: 'x', ref: 'progress:a', level: 5, ch: 'app', out: 'started' }] }, { log: [{ at: 'x', ref: 'progress:a', level: 1, ch: 'sms', out: 'started' }] },
    { game: { points: -1 } }, { game: { weeks: ['2026-12-08'] } }, { game: { tokens: 3 } },
    { settings: { quietFrom: '25:00' } }, { settings: { windows: { mon: ['07:15', '08:00', '09:00', '10:00'] } } }, { settings: { windows: { mon: ['7:15'] } } },
    { settings: { phone: { text: 'everything' } } }, { settings: { phone: { perDay: 4 } } }, { settings: { on: 'yes' } },
    { timer: { ref: 'progress:a', at: -1, min: 10 } }, { startedOn: 'today' }, 'nudges',
  ];
  for (const b of bads) {
    const s = fresh(); s.nudges = typeof b === 'string' ? b : Object.assign(N.defaultState(), b);
    assert.throws(() => S.validateState(s), /Invalid data/, JSON.stringify(b));
  }
  // windows are sorted and de-duplicated; a missing day reads as none
  const s = fresh(); s.nudges.settings.windows = { mon: ['20:55', '07:15', '07:15'] };
  const w = S.validateState(s).nudges.settings.windows;
  assert.deepEqual(w.mon, ['07:15', '20:55']); assert.deepEqual(w.tue, []);
});

test('downgrade guard: an older copy never silently replaces plans, nudge history or changed nudge settings', () => {
  const older = Object.assign(clone(S.defaultState()), { sourceSchema: 26 });
  assert.deepEqual(S.droppedData(fresh(), older), []);
  const { s, ref, x } = one();
  N.setPlan(s, ref, { firstStep: 'Open the repo' }, { today: D0 });
  assert.deepEqual(S.droppedData(s, older), ['first steps, plans and Finish lines', 'nudge history and points']);
  assert.ok(S.droppedData(s, Object.assign(clone(S.defaultState()), { sourceSchema: 25 })).includes('projects in progress'));
  const t = fresh(); N.setSettings(t, { quietFrom: '22:00' });
  assert.deepEqual(S.droppedData(t, older), ['nudge settings']);
  assert.ok(x.firstStep);
  assert.deepEqual(S.droppedData(s, Object.assign(clone(S.defaultState()), { sourceSchema: 27 })), []);
});

// ---------------------------------------------------------------- the ladder
test('ladder: nothing for two days, then level 1, 2, 3 and 4 every two days, and level 4 stays a daily decision', () => {
  const { s, ref } = one();
  assert.equal(firstOf(s, D0), undefined);
  assert.equal(firstOf(s, add(D0, 1)), undefined);
  const lv = (k) => firstOf(s, add(D0, k)).level;
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9, 30].map(lv), [1, 1, 2, 2, 3, 3, 4, 4, 4]);
  const c = firstOf(s, add(D0, 8));
  assert.equal(c.ref, ref); assert.equal(c.phase, 'start'); assert.equal(c.days, 8);
  assert.match(c.line, /Channel tool/);
  assert.deepEqual(N.decisions(s, at(add(D0, 8), '12:00')).map((d) => d.ref), [ref]);
  assert.deepEqual(N.decisions(s, at(add(D0, 7), '12:00')), []);
});

test('ladder: an upgrade starts every item fresh from the day nudges began, not from the day it was made', () => {
  const s = fresh();
  G.add(s, { name: 'Old app', kind: 'app', waitingOn: 'you', stage: 'building' }, '2026-09-01');
  N.startOnce(s, D0);
  assert.equal(s.nudges.startedOn, D0);
  N.startOnce(s, add(D0, 5));
  assert.equal(s.nudges.startedOn, D0, 'set once');
  assert.equal(firstOf(s, add(D0, 1)), undefined);
  assert.equal(firstOf(s, add(D0, 2)).level, 1);
});

test('ladder: start, a date, park and shrink reset it; snooze hides it for a day without resetting', () => {
  let { s, ref } = one();
  const d6 = add(D0, 6);
  N.snooze(s, ref, { today: d6 });
  assert.equal(firstOf(s, d6), undefined);
  assert.equal(firstOf(s, add(D0, 7)).level, 3, 'snooze does not reset the ladder');
  N.start(s, ref, 10, { today: d6, at: 1 });
  assert.equal(firstOf(s, add(D0, 7)), undefined, 'started today: the next nudge is two days later');
  assert.equal(firstOf(s, add(D0, 8)).level, 1);
  ({ s, ref } = one());
  N.setDate(s, ref, add(D0, 10), { today: d6 });
  assert.equal(firstOf(s, add(D0, 9)), undefined);
  assert.equal(firstOf(s, add(D0, 10)).level, 1);
  assert.throws(() => N.setDate(s, ref, add(D0, 1), { today: d6 }), /today or a later date/);
  ({ s, ref } = one());
  N.park(s, ref, undefined, { today: d6 });
  assert.equal(firstOf(s, add(D0, 19)), undefined, 'parked for 14 days');
  assert.deepEqual(N.parked(s, at(d6, '12:00')).map((p) => [p.name, p.until]), [['Channel tool', add(d6, 14)]]);
  assert.equal(firstOf(s, add(d6, 14)).level, 1, 'back after the park, at level 1');
  N.unpark(s, ref, { today: add(d6, 15) });
  assert.deepEqual(N.parked(s, at(add(d6, 15), '12:00')), []);
  ({ s, ref } = one());
  N.shrink(s, ref, 'Open the file', { today: d6 });
  assert.equal(s.progress[0].firstStep, 'Open the file');
  assert.equal(firstOf(s, add(d6, 2)).step, 'Open the file');
  assert.throws(() => N.shrink(s, ref, '', { today: d6 }), /first step/);
});

test('ladder: phases by who it waits on; asking for a follow-up date stays level 1; an idea or Claude\'s turn gets nothing', () => {
  const s = fresh(); s.nudges.startedOn = D0;
  const a = G.add(s, { name: 'Waits on me', waitingOn: 'you', stage: 'built', kind: 'app' }, D0);
  const b = G.add(s, { name: 'Waits on Ana', waitingOn: 'someone', stage: 'test' }, D0);
  const c = G.add(s, { name: 'Resting', waitingOn: 'none', stage: 'building' }, D0);
  G.add(s, { name: 'Just an idea', waitingOn: 'none', stage: 'idea' }, D0);
  G.add(s, { name: 'Claude turn', waitingOn: 'claude', stage: 'building' }, D0);
  const all = (d) => Object.fromEntries(N.candidates(s, at(d, '12:00')).map((x) => [x.name, [x.phase, x.level, !!x.ask]]));
  assert.deepEqual(all(D0), { 'Waits on Ana': ['followup', 1, true] });
  assert.deepEqual(all(add(D0, 9)), { 'Waits on me': ['finish', 4, false], 'Waits on Ana': ['followup', 1, true], Resting: ['comeback', 2, false] });
  // a follow-up date turns the ask into a real follow-up on that date
  N.setDate(s, 'progress:' + b.id, add(D0, 3), { today: D0 });
  assert.deepEqual(all(add(D0, 3))['Waits on Ana'], ['followup', 1, false]);
  assert.equal(N.candidates(s, at(add(D0, 3), '12:00')).find((x) => x.name === 'Waits on Ana').days, null, 'the real wait is unknown, so no count');
  // followed up: logged, points, and the next date three working days on (Thursday to the next Tuesday)
  const pts = N.followedUp(s, 'progress:' + b.id, undefined, { today: add(D0, 3) });
  assert.equal(pts, 5);
  assert.equal(s.nudges.items['progress:' + b.id].dateOn, add(D0, 8));
  // the finish phase names the next Finish line step
  assert.equal(N.candidates(s, at(add(D0, 9), '12:00')).find((x) => x.name === 'Waits on me').step, 'run the tests');
  assert.ok(a && c);
});

test('ranking: a plan time comes first, then the higher level, then a project near the finish', () => {
  const s = fresh(); s.nudges.startedOn = D0;
  const a = G.add(s, { name: 'Alpha', waitingOn: 'you', stage: 'fixes', kind: 'other' }, D0);
  const b = G.add(s, { name: 'Beta', waitingOn: 'you', stage: 'fixes', kind: 'other' }, D0);
  N.setChecks(s, b.id, ['One', 'Two', 'Three', 'Four', 'Five']);
  for (let i = 0; i < 4; i++) N.toggleCheck(s, b.id, i, true);
  assert.equal(N.finishOf(b).lastMile, true); assert.equal(N.finishOf(b).pct, 80); assert.equal(N.finishOf(b).next, 'Five');
  assert.deepEqual(N.candidates(s, at(add(D0, 2), '12:00')).map((x) => x.name), ['Beta', 'Alpha'], 'last mile first at the same level');
  const c = G.add(s, { name: 'Gamma', waitingOn: 'you', stage: 'building' }, D0);
  N.setPlan(s, 'progress:' + c.id, { firstStep: 'Open the repo', cue: 'After lunch', planAt: add(D0, 2) + 'T13:30' }, { today: D0 });
  assert.equal(firstOf(s, add(D0, 2), '13:00').name, 'Beta', 'before the plan time');
  const cue = firstOf(s, add(D0, 2), '13:30');
  assert.deepEqual([cue.name, cue.phase, cue.level], ['Gamma', 'cue', 1]);
  assert.match(cue.line, /Gamma|After lunch|Open the repo/);
  assert.ok(a);
});

// ---------------------------------------------------------------- other sources
test('sources: a Work project by its next date, a job follow-up and an overdue person, who never climbs past level 2', () => {
  const s = fresh(); s.nudges.startedOn = D0;
  s.projects = [{ id: 'pj1', name: 'Client site', kind: 'client', status: 'active', nextDate: add(D0, 1), nextAction: 'Send the draft', archived: false }];
  J.addJob(s, { role: 'PM', org: 'Acme', followUp: add(D0, 1) }, D0);
  const p = SO.addPerson(s, { name: 'Sam', cadenceDays: 7 });
  const c = N.candidates(s, at(add(D0, 30), '12:00'));
  const byRef = Object.fromEntries(c.map((x) => [x.src, x]));
  assert.equal(byRef.project.level, 4); assert.equal(byRef.project.step, 'Send the draft');
  assert.equal(byRef.job.name, 'PM at Acme'); assert.equal(byRef.job.days, null);
  assert.equal(byRef.person.level, 2, 'a check-in stays friendly');
  assert.match(N.followUpLine(byRef.job), /follow up on my application/);
  // done: the job is marked followed up and leaves the list; the person is reached today
  N.done(s, byRef.job.ref, { today: add(D0, 30) });
  N.done(s, 'person:' + p.id, { today: add(D0, 30) });
  const after = N.candidates(s, at(add(D0, 30), '12:00')).map((x) => x.src);
  assert.deepEqual(after, ['project']);
  assert.throws(() => N.done(s, 'project:pj1', { today: D0 }), /timer/);
  // drop: a project is paused, a Progress item archived; nothing deleted
  N.drop(s, 'project:pj1', { today: D0 });
  assert.equal(s.projects[0].status, 'paused');
});

// ---------------------------------------------------------------- timer, points and the streak
test('timer: start, stop with minutes and a leave-off note, ten points and the week marked; one timer at a time', () => {
  const { s, ref, x } = one();
  const t0 = Date.UTC(2026, 11, 9, 15, 0);
  N.start(s, ref, 10, { today: add(D0, 2), at: t0, level: 1, ch: 'app' });
  const tm = N.timerOf(s, t0 + 6 * 60000);
  assert.deepEqual([tm.ref, tm.min, tm.done, tm.leftMs], [ref, 10, false, 4 * 60000]);
  assert.equal(N.timerOf(s, t0 + 11 * 60000).done, true);
  const pts = N.stop(s, { leftOff: 'Stopped at the login page', firstStep: 'Fix the login button' }, { today: add(D0, 2), at: t0 + 12 * 60000 });
  assert.equal(pts, 10);
  assert.equal(N.timerOf(s), null);
  assert.deepEqual(s.nudges.sessions, [{ ref, on: add(D0, 2), min: 12 }]);
  assert.equal(x.leftOff, 'Stopped at the login page'); assert.equal(x.firstStep, 'Fix the login button');
  assert.deepEqual(s.nudges.game.weeks, [D0]);
  assert.equal(N.gameOf(s, add(D0, 2)).streak, 1);
  assert.throws(() => N.stop(s, {}, { today: D0 }), /No timer/);
  assert.throws(() => N.start(s, 'progress:missing', 10, { today: D0 }), /gone/);
  // the minutes can be corrected, within 1 to 240
  N.start(s, ref, 25, { today: add(D0, 3), at: t0 });
  assert.throws(() => N.stop(s, { minutes: 0 }, { today: add(D0, 3) }), /Minutes/);
  N.stop(s, { minutes: 25 }, { today: add(D0, 3), at: t0 + 60000 });
  assert.equal(s.nudges.sessions[1].min, 25);
  // a secret-looking note is refused
  N.start(s, ref, 10, { today: add(D0, 3), at: t0 });
  assert.throws(() => N.stop(s, { leftOff: '4111 1111 1111 1111' }, { today: add(D0, 3), at: t0 + 60000 }), /ID number or a card number/);
});

test('streak: weeks with a session or a follow-up count, a repair token every four weeks covers a short gap, and a break is never recorded', () => {
  const { s, ref } = one();
  const week = (k) => add(D0, 7 * k);
  for (let k = 0; k < 4; k++) { N.start(s, ref, 10, { today: week(k), at: 1 }); N.stop(s, { minutes: 10 }, { today: week(k), at: 60001 }); }
  let g = N.gameOf(s, week(3));
  assert.deepEqual([g.streak, g.tokens, g.thisWeek], [4, 1, true]);
  // the week in progress with nothing yet never reads as a break
  assert.equal(N.gameOf(s, week(4)).streak, 4);
  // skip week 4, work in week 5: the token covers it
  N.start(s, ref, 10, { today: week(5), at: 1 }); N.stop(s, { minutes: 10 }, { today: week(5), at: 60001 });
  g = N.gameOf(s, week(5));
  assert.deepEqual([g.streak, g.tokens], [6, 0]);
  assert.deepEqual(s.nudges.game.covered, [week(4)]);
  // a longer gap starts a new streak; nothing stores the break
  N.start(s, ref, 10, { today: week(9), at: 1 }); N.stop(s, { minutes: 10 }, { today: week(9), at: 60001 });
  assert.equal(N.gameOf(s, week(9)).streak, 1);
  assert.deepEqual(Object.keys(s.nudges.game).sort(), ['covered', 'points', 'tokens', 'weeks']);
  // points off: nothing is added, the streak still counts
  N.setSettings(s, { game: false });
  const before = s.nudges.game.points;
  N.start(s, ref, 10, { today: week(10), at: 1 }); assert.equal(N.stop(s, { minutes: 10 }, { today: week(10), at: 60001 }), 0);
  assert.equal(s.nudges.game.points, before);
  assert.equal(N.gameOf(s, week(10)).on, false);
});

test('points: a first plan, a forward stage move once, and a close-out; moving back and forth earns nothing', () => {
  const { s, ref, x } = one({ stage: 'building' });
  N.setPlan(s, ref, { firstStep: 'Open the repo' }, { today: D0 });
  assert.equal(s.nudges.game.points, 5);
  N.setPlan(s, ref, { firstStep: 'Open the repo' }, { today: D0 });
  assert.equal(s.nudges.game.points, 5, 'no change, no points');
  G.setStage(s, x.id, 'built', D0);
  assert.equal(s.nudges.game.points, 30);
  G.setStage(s, x.id, 'building', D0); G.setStage(s, x.id, 'built', D0);
  assert.equal(s.nudges.game.points, 30, 'a stage already reached earns nothing');
  G.setStage(s, x.id, 'test', D0, 'update');
  assert.equal(s.nudges.game.points, 30, 'an update moves it, not the owner');
});

// ---------------------------------------------------------------- Finish line and close-out
test('Finish line: defaults by kind, ticks, an edited list keeps its ticks, a reset brings the defaults back', () => {
  const { s, x } = one({ kind: 'website', stage: 'built' });
  assert.deepEqual(N.checksOf(x).map((c) => c.label), N.FINISH_DEFAULTS.website.slice());
  N.toggleCheck(s, x.id, 0, true);
  assert.deepEqual(N.finishOf(x).done, 1);
  N.setChecks(s, x.id, ['Proofread the pages', 'Go live', '  ', 'Tell three people']);
  assert.deepEqual(x.finish.checks, [{ label: 'Proofread the pages', done: true }, { label: 'Go live', done: false }, { label: 'Tell three people', done: false }]);
  assert.throws(() => N.setChecks(s, x.id, []), /at least one/);
  assert.throws(() => N.setChecks(s, x.id, new Array(13).fill('a').map((a, i) => a + i)), /up to 12/);
  assert.throws(() => N.toggleCheck(s, x.id, 9, true), /not on the Finish line/);
  N.resetChecks(s, x.id);
  assert.equal(x.finish, undefined);
  assert.equal(N.checksOf(x).length, N.FINISH_DEFAULTS.website.length);
  // survives a save
  N.toggleCheck(s, x.id, 1, true);
  assert.deepEqual(S.validateState(s).progress[0].finish.checks[1], { label: 'Check the links', done: true });
});

test('close-out: Launched, archived, the note and the Later list kept, a trophy, a hundred points and the week marked', () => {
  const { s, x, ref } = one({ kind: 'app', stage: 'fixes' });
  N.start(s, ref, 10, { today: D0, at: 1 });
  assert.throws(() => N.closeOut(s, x.id, { close: ' ' }, { today: D0 }), /close-out note/);
  const pts = N.closeOut(s, x.id, { close: 'Shipped 1.0 to my PC.', later: 'Dark mode\nExport to CSV' }, { today: add(D0, 1) });
  assert.equal(pts, 100);
  assert.deepEqual([x.stage, x.archived, x.finish.closedOn, x.finish.later], ['launched', true, add(D0, 1), 'Dark mode\nExport to CSV']);
  assert.equal(N.timerOf(s), null, 'a running timer on it stops');
  assert.deepEqual(N.trophies(s).map((t) => [t.name, t.on]), [['Channel tool', add(D0, 1)]]);
  assert.deepEqual(N.laterList(s).map((t) => t.later), ['Dark mode\nExport to CSV']);
  assert.equal(N.candidates(s, at(add(D0, 30), '12:00')).length, 0);
  assert.ok(!(ref in s.nudges.items));
  assert.deepEqual(S.validateState(s).progress[0].finish.close, 'Shipped 1.0 to my PC.');
});

// ---------------------------------------------------------------- settings and the phone
test('settings: quiet hours, up to three windows a day outside them, and how much the phone shows', () => {
  const s = fresh();
  N.setSettings(s, { windows: { sat: ['09:00', '18:00'] }, phone: { perDay: 2, text: 'kind' } });
  assert.deepEqual(s.nudges.settings.windows.sat, ['09:00', '18:00']);
  assert.deepEqual([s.nudges.settings.phone.perDay, s.nudges.settings.phone.text], [2, 'kind']);
  assert.throws(() => N.setSettings(s, { windows: { mon: ['23:30'] } }), /quiet hours/);
  assert.throws(() => N.setSettings(s, { quietFrom: '20:00' }), /20:55 window on Monday falls in your quiet hours/);
  assert.throws(() => N.setSettings(s, { windows: { mon: '07:00, 08:00, 09:00, 10:00' } }), /Up to 3/);
  assert.throws(() => N.setSettings(s, { windows: { mon: ['7am'] } }), /HH:MM/);
  assert.throws(() => N.setSettings(s, { phone: { text: 'all' } }), /how much/);
  N.setSettings(s, { windows: { mon: '06:30 12:00' } });
  assert.deepEqual(s.nudges.settings.windows.mon, ['06:30', '12:00']);
  assert.equal(N.quiet(s.nudges.settings, 23 * 60), true); assert.equal(N.quiet(s.nudges.settings, 5 * 60 + 59), true); assert.equal(N.quiet(s.nudges.settings, 6 * 60), false);
  assert.ok(S.validateState(s));
});

test('phone text: generic at levels 1 and 2, the kind or a nickname at 3, the name at 4, capped by the setting', () => {
  const st = N.defaultSettings(), base = { ref: 'progress:a1', name: 'Secret name', kind: 'website', nick: '', days: 6 };
  for (const lv of [1, 2]) { const t = N.phoneText(Object.assign({}, base, { level: lv }), st, D0); assert.equal(t.title, 'LifeOS'); assert.ok(N.PHONE.generic.includes(t.body)); }
  const t3 = N.phoneText(Object.assign({}, base, { level: 3 }), st, D0);
  assert.equal(t3.title, 'LifeOS'); assert.match(t3.body, /A website/); assert.ok(!t3.body.includes('Secret'));
  assert.match(N.phoneText(Object.assign({}, base, { level: 3, nick: 'Blue' }), st, D0).body, /Blue/);
  const t4 = N.phoneText(Object.assign({}, base, { level: 4 }), st, D0);
  assert.equal(t4.title, 'LifeOS: Secret name');
  const capped = Object.assign(N.defaultSettings(), { phone: { on: true, perDay: 3, text: 'generic', step: true } });
  assert.ok(N.PHONE.generic.includes(N.phoneText(Object.assign({}, base, { level: 4 }), capped, D0).body));
  const kind = Object.assign(N.defaultSettings(), { phone: { on: true, perDay: 3, text: 'kind', step: true } });
  assert.equal(N.phoneText(Object.assign({}, base, { level: 4 }), kind, D0).title, 'LifeOS');
});

test('outbox: up to 20 sends over 7 days, inside the windows and out of quiet hours, at most the daily cap and one per item a day', () => {
  const s = fresh(); s.nudges.startedOn = add(D0, -30);
  for (let i = 0; i < 6; i++) G.add(s, { name: 'Item ' + i, waitingOn: 'you', stage: 'building' }, add(D0, -30));
  G.add(s, { name: 'Ask me', waitingOn: 'someone', stage: 'test' }, add(D0, -30));
  const now = Object.assign(at(D0, '08:00'), {});
  const box = N.outbox(s, now);
  assert.ok(box.length <= 20 && box.length > 0);
  const byDay = new Map(), pairs = new Set();
  for (const e of box) {
    const d = new Date(e.at), date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    byDay.set(date, (byDay.get(date) || 0) + 1);
    assert.ok(!pairs.has(date + e.ref), 'one per item a day'); pairs.add(date + e.ref);
    const dayKey = N.DAYS[(new Date(Date.parse(date + 'T00:00:00Z')).getUTCDay() + 6) % 7];
    assert.ok(N.DEFAULT_WINDOWS[dayKey].includes(hm), 'in a window: ' + date + ' ' + hm);
    assert.ok(!(date === D0 && hm <= '08:00'), 'nothing in the past');
    assert.notEqual(e.ref, 'progress:' + s.progress[6].id, 'a date ask stays in the app');
    assert.ok(e.title === 'LifeOS' || e.title.startsWith('LifeOS: '));
  }
  for (const n of byDay.values()) assert.ok(n <= 3);
  assert.equal(byDay.get(D0), 2, 'Monday: 12:55 and 20:55 left after 08:00');
  // a lower daily cap, no first step on the phone
  N.setSettings(s, { phone: { perDay: 1, step: false } });
  const b2 = N.outbox(s, now);
  assert.ok(b2.every((e) => e.step === ''));
  assert.ok(b2.length <= 7);
  // nudges off: nothing
  N.setSettings(s, { on: false });
  assert.deepEqual(N.outbox(s, now), []);
  assert.deepEqual(N.alarms(s, now), []);
});

test('ingest: phone taps on unlock start, snooze or log a session; unknown items and future events are skipped', () => {
  const { s, ref } = one();
  const t = (d, h) => new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), h, 0).getTime();
  const k = N.ingest(s, [
    { type: 'shown', ref, at: t(add(D0, 4), 13), level: 2 },
    { type: 'start', ref, at: t(add(D0, 4), 13) },
    { type: 'session', ref, at: t(add(D0, 4), 13), min: 10 },
    { type: 'start', ref: 'progress:gone', at: t(add(D0, 4), 13) },
    { type: 'start', ref, at: t(add(D0, 9), 13) },
    { type: 'bogus', ref, at: 1 }, null, 'x',
  ], { today: add(D0, 4) });
  assert.equal(k, 3);
  assert.deepEqual(s.nudges.sessions, [{ ref, on: add(D0, 4), min: 10 }]);
  assert.equal(s.nudges.game.points, 10);
  assert.deepEqual(s.nudges.log.map((e) => [e.ch, e.out]), [['phone', 'sent'], ['phone', 'started']]);
  assert.equal(firstOf(s, add(D0, 5)), undefined);
  assert.equal(N.ingest(s, 'nope'), 0);
});

// ---------------------------------------------------------------- privacy
test('privacy: the nudge records hold ids, dates and numbers only, never a name, a step or a note', () => {
  const MARK = 'ZZLEAKZZ';
  const s = fresh(); s.nudges.startedOn = D0;
  const x = G.add(s, { name: MARK + ' app', waitingOn: 'you', stage: 'built', notes: MARK }, D0);
  const ref = 'progress:' + x.id;
  N.setPlan(s, ref, { firstStep: MARK + ' step', cue: MARK, nickname: MARK }, { today: D0 });
  N.start(s, ref, 10, { today: D0, at: 1 }); N.stop(s, { leftOff: MARK + ' note' }, { today: D0, at: 60001 });
  N.snooze(s, ref, { today: D0 }); N.park(s, ref, undefined, { today: D0 });
  N.setChecks(s, x.id, [MARK + ' check']);
  N.closeOut(s, x.id, { close: MARK, later: MARK }, { today: D0 });
  const v = S.validateState(s);
  assert.ok(!JSON.stringify(v.nudges).includes(MARK));
  assert.ok(!JSON.stringify(N.counts(v, at(D0, '12:00'))).includes(MARK));
  assert.deepEqual(Object.keys(N.counts(v, at(D0, '12:00'))).sort(), ['decisions', 'due', 'minutesWeek', 'parked', 'sessionsWeek', 'startsWeek']);
});

test('privacy: a private project gets no nudge, no record, no outbox entry, and its old records are dropped', async () => {
  const s = fresh(); s.nudges.startedOn = add(D0, -10);
  const pub = G.add(s, { name: 'Public app', waitingOn: 'you', stage: 'building' }, add(D0, -10));
  const sec = G.add(s, { name: 'Secret app', waitingOn: 'you', stage: 'building' }, add(D0, -10));
  N.start(s, 'progress:' + sec.id, 10, { today: add(D0, -1), at: 1 }); N.stop(s, { minutes: 10 }, { today: add(D0, -1), at: 60001 });
  await vault(S.validateState(s));
  await P.setUp(PRIV);
  await P.moveIn('progress', sec.id);
  const main = S.getState();
  assert.ok(N.needsTidy(main), 'the main state still names the private item');
  assert.deepEqual(N.candidates(main, at(D0, '12:00')).map((c) => c.name), ['Public app']);
  assert.ok(N.outbox(main, at(D0, '08:00')).every((e) => e.ref !== 'progress:' + sec.id));
  // every action on it is refused, even through the merged view
  await assert.rejects(P.write((w) => { N.start(w, 'progress:' + sec.id, 10, { today: D0 }); }), /skip private/);
  // the first nudge write tidies it away
  await P.write((w) => { N.tidy(w); });
  const after = S.getState();
  assert.ok(!N.needsTidy(after));
  assert.ok(!JSON.stringify(after.nudges).includes(sec.id));
  // a plan on a private project stays on the project, in the vault, with no nudge record
  await P.write((w) => { N.setPlan(w, 'progress:' + sec.id, { firstStep: 'Private step' }, { today: D0 }); });
  assert.ok(!JSON.stringify(S.getState()).includes('Private step'));
  assert.equal(P.view(S.getState()).progress.find((p) => p.id === sec.id).firstStep, 'Private step');
  assert.ok(!JSON.stringify(S.getState().nudges).includes(sec.id));
  // phone events for it are skipped
  let k = -1;
  await P.write((w) => { k = N.ingest(w, [{ type: 'start', ref: 'progress:' + sec.id, at: Date.now() }]); });
  assert.equal(k, 0);
  assert.ok(pub);
});

test('through the vault: nudge writes save, and a restore of a schema 26 copy is flagged', async () => {
  const { s, ref } = one();
  const ad = await vault(S.validateState(s));
  await S.commit((w) => { N.start(w, ref, 10, { today: D0, at: 1 }); N.stop(w, { minutes: 10, leftOff: 'note' }, { today: D0, at: 60001 }); });
  assert.equal(S.getState().nudges.sessions.length, 1);
  S.lock(); await S.unlock(PASS);
  assert.equal(S.getState().nudges.game.points, 10);
  assert.equal(S.getState().progress[0].leftOff, 'note');
  assert.ok(ad);
});

test('caps: records, sessions and the log stay inside their limits', () => {
  const { s, ref } = one();
  for (let i = 0; i < 520; i++) { N.start(s, ref, 10, { today: D0, at: 1 }); N.stop(s, { minutes: 10 }, { today: D0, at: 60001 }); }
  assert.equal(s.nudges.sessions.length, 500);
  assert.equal(s.nudges.log.length, 500);
  assert.ok(S.validateState(s));
});

test('calendar file: nudge reminders only when ticked, as 15 minute local events with an alarm, generic titles unless real titles are ticked, never private', async () => {
  const { s, x } = one();
  const now = at(add(D0, 2), '08:00');
  const C = L.calendar;
  const plain = C.build(s, { today: now.date, now, stamp: new Date('2026-12-09T13:00:00Z') });
  assert.equal(plain.nudges, 0); assert.ok(!/VALARM/.test(plain.text), 'nothing unless ticked');
  const r = C.build(s, { today: now.date, now, nudges: true, stamp: new Date('2026-12-09T13:00:00Z') });
  assert.equal(r.nudges, 1);
  assert.match(r.text, /DTSTART:20261209T125500\r\nDTEND:20261209T131000\r\n/, 'the first window left that day, 15 minutes, floating local time');
  assert.match(r.text, /BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:LifeOS: next step\r\nTRIGGER:PT0M\r\nEND:VALARM/);
  assert.match(r.text, /SUMMARY:LifeOS: next step/); assert.ok(!r.text.includes('Channel tool'), 'generic by default');
  assert.ok(r.text.includes('UID:' + C.uidOf('nudge', 'progress:' + x.id)), 'one UID per item, so a new import moves it');
  assert.match(C.build(s, { today: now.date, now, nudges: true, realTitles: true }).text, /SUMMARY:LifeOS: Channel tool/);
  // a private item is never in the file, even with the vault open and private items ticked
  await vault(S.validateState(s));
  await P.setUp(PRIV);
  await P.moveIn('progress', x.id);
  assert.ok(P.isPrivate('progress', x.id));
  const q = C.build(S.getState(), { today: now.date, now, nudges: true, includePrivate: true, realTitles: true });
  assert.equal(q.nudges, 0); assert.ok(!q.text.includes('VALARM'));
});
