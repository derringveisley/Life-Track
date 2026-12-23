import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../js/dates.js';
import * as C from '../js/core.js';

const at = (day, hh = 9, mm = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, hh, mm); };
const fresh = (day = '2026-01-05') => C.newState(day); // Mon Jan 5 2026
const mk = (s, f, day = '2026-01-05') => C.createItem(s, f, at(day));

test('dates: weeks start Sunday, quarters, years', () => {
  assert.equal(D.weekKey('2026-01-05'), 'W2026-01-04');
  assert.equal(D.weekKey('2026-01-04'), 'W2026-01-04');
  assert.equal(D.weekKey('2026-01-10'), 'W2026-01-04');
  assert.equal(D.weekKey('2026-01-11'), 'W2026-01-11');
  assert.equal(D.weekKey('2027-01-01'), 'W2026-12-27'); // week spans year
  assert.equal(D.quarterKey('2026-03-31'), '2026-Q1');
  assert.equal(D.quarterKey('2026-04-01'), '2026-Q2');
  assert.ok(D.isQuarterEnd('2026-06-30'));
  assert.ok(!D.isQuarterEnd('2026-06-29'));
  assert.ok(D.isYearEnd('2026-12-31'));
  assert.ok(D.isWeekEnd('2026-01-10')); // Saturday
  assert.equal(D.periodEnd('quarter', '2026-Q1'), '2026-03-31');
  assert.equal(D.nextPeriod('week', 'W2026-12-27'), 'W2027-01-03');
  assert.equal(D.nextPeriod('quarter', '2026-Q4'), '2027-Q1');
  assert.equal(D.diffDays('2026-03-07', '2026-03-09'), 2); // across US DST change
  assert.equal(D.timeLabel(new Date(2026, 0, 1, 6, 42)), '6:42am');
  assert.equal(D.timeLabel(new Date(2026, 0, 1, 12, 5)), '12:05pm');
  assert.equal(D.timeLabel(new Date(2026, 0, 1, 0, 5)), '12:05am');
});

test('recurrence: weekdays and every N days', () => {
  const s = fresh();
  const a = mk(s, { kind: 'task', level: 'day', title: 'Gym', recur: { type: 'weekdays', days: [1, 3, 5] } });
  assert.ok(C.isDueOn(a, '2026-01-05'));   // Mon
  assert.ok(!C.isDueOn(a, '2026-01-06'));  // Tue
  assert.ok(C.isDueOn(a, '2026-01-07'));   // Wed
  assert.ok(!C.isDueOn(a, '2026-01-02'));  // before created
  const b = mk(s, { kind: 'task', level: 'day', title: 'Water plants', recur: { type: 'everyN', n: 3 } });
  assert.ok(C.isDueOn(b, '2026-01-05'));
  assert.ok(!C.isDueOn(b, '2026-01-06'));
  assert.ok(C.isDueOn(b, '2026-01-08'));
  const c = mk(s, { kind: 'task', level: 'day', title: 'Short', recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] }, recurEnd: { type: 'date', date: '2026-01-07' } });
  assert.ok(C.isDueOn(c, '2026-01-07'));
  assert.ok(!C.isDueOn(c, '2026-01-08'));
  assert.throws(() => mk(s, { kind: 'task', level: 'day', title: 'x', recur: { type: 'weekdays', days: [] } }));
  assert.throws(() => mk(s, { kind: 'task', level: 'week', title: 'x', recur: { type: 'everyN', n: 2 } }));
});

test('parents: sub-goals need parent; one valid parent per task', () => {
  const s = fresh();
  assert.throws(() => mk(s, { kind: 'sub', level: 'quarter', title: 'No parent' }));
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb' });
  const q = mk(s, { kind: 'sub', level: 'quarter', title: '7-min mile', parentId: g.id });
  const w = mk(s, { kind: 'sub', level: 'week', title: 'Run every day', parentId: q.id });
  const tr = mk(s, { kind: 'trait', level: 'week', title: 'Charitable' });
  assert.ok(mk(s, { kind: 'task', level: 'day', title: 'Run', parentId: w.id }));
  assert.ok(mk(s, { kind: 'task', level: 'day', title: 'Piano', parentId: g.id })); // skip levels
  assert.ok(mk(s, { kind: 'task', level: 'week', title: 'Volunteer', parentId: tr.id }));
  assert.throws(() => mk(s, { kind: 'task', level: 'quarter', title: 'x', parentId: tr.id }));
  assert.throws(() => mk(s, { kind: 'task', level: 'quarter', title: 'x', parentId: w.id }));
  assert.throws(() => mk(s, { kind: 'sub', level: 'quarter', title: 'x', parentId: q.id }));
  assert.equal(g.period, '2026');
  assert.equal(q.period, '2026-Q1');
  assert.equal(w.period, 'W2026-01-04');
  assert.equal(tr.period, 'W2026-01-04');
});

test('check off: completion time, metric required, no late check-off, undo only today', () => {
  const s = fresh();
  const t = mk(s, { kind: 'task', level: 'day', title: 'Weigh-in', recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] }, metric: { label: 'Weight', unit: 'lb' } });
  assert.throws(() => C.checkOff(s, t.id, at('2026-01-05', 6, 58)));
  C.checkOff(s, t.id, at('2026-01-05', 6, 58), '182.4');
  const rec = s.records[`${t.id}@2026-01-05`];
  assert.equal(rec.status, 'done');
  assert.equal(rec.value, 182.4);
  assert.equal(C.recordLine(rec), 'Weigh-in ✓ 182.4 lb 6:58am');
  assert.throws(() => C.checkOff(s, t.id, at('2026-01-05', 7), '180'));
  // next day: cannot undo yesterday
  assert.throws(() => C.uncheck(s, t.id, at('2026-01-06')));
  // correction allowed
  C.correctMetric(s, rec.id, '181.4');
  assert.equal(s.records[rec.id].value, 181.4);
  // non-recurring: can't check off after its day closed
  const o = mk(s, { kind: 'task', level: 'day', title: 'Call dentist' });
  assert.throws(() => C.checkOff(s, o.id, at('2026-01-06')));
  C.checkOff(s, o.id, at('2026-01-05', 10));
  C.uncheck(s, o.id, at('2026-01-05', 11));
  assert.equal(s.items[o.id].status, 'active');
  assert.equal(Object.values(s.records).filter(r => r.itemId === o.id).length, 0);
});

test('closing days: missed repeats recorded, one-offs prompt, imported auto-missed, multi-day gap', () => {
  const s = fresh();
  const gym = mk(s, { kind: 'task', level: 'day', title: 'Gym', recur: { type: 'weekdays', days: [1, 2, 3, 4, 5] } });
  const call = mk(s, { kind: 'task', level: 'day', title: 'Call dentist' });
  const cal = mk(s, { kind: 'task', level: 'day', title: 'Standup', src: { calId: 'c', eventId: 'e', day: '2026-01-05' }, time: '09:00' });
  const milk = mk(s, { kind: 'get', level: 'today', title: 'Milk' });
  C.checkOff(s, gym.id, at('2026-01-05', 7));
  // open app Thursday: Mon, Tue, Wed close
  C.closeThrough(s, at('2026-01-08'));
  assert.equal(s.meta.lastClosed, '2026-01-07');
  assert.equal(s.records[`${gym.id}@2026-01-05`].status, 'done');
  assert.equal(s.records[`${gym.id}@2026-01-06`].status, 'missed');
  assert.equal(s.records[`${gym.id}@2026-01-07`].status, 'missed');
  assert.ok(!s.records[`${gym.id}@2026-01-08`]); // today not closed
  assert.equal(s.items[cal.id].status, 'closed');
  assert.ok(Object.values(s.records).some(r => r.itemId === cal.id && r.status === 'missed'));
  const types = s.prompts.map(p => [p.type, s.items[p.itemId].title]);
  assert.deepEqual(types.sort(), [['get', 'Milk'], ['task', 'Call dentist']]);
  // idempotent
  C.closeThrough(s, at('2026-01-08'));
  assert.equal(s.prompts.length, 2);
  // resolve: move dentist to today, milk to week
  const pd = s.prompts.find(p => p.itemId === call.id);
  assert.deepEqual(C.promptChoices(s, pd).map(c => c[0]), ['today', 'week', 'quarter', 'drop']);
  C.resolvePrompt(s, pd.id, 'today', at('2026-01-08'));
  assert.equal(s.items[call.id].period, '2026-01-08');
  assert.equal(s.items[call.id].carried, 1);
  const moved = Object.values(s.records).find(r => r.itemId === call.id && r.status === 'moved');
  assert.equal(moved.day, '2026-01-05');
  assert.equal(C.recordLine(moved), 'Call dentist — Moved → Today (carried 1)');
  const pm = s.prompts.find(p => p.itemId === milk.id);
  C.resolvePrompt(s, pm.id, 'week', at('2026-01-08'));
  assert.equal(s.items[milk.id].level, 'week');
  assert.equal(s.items[milk.id].period, 'W2026-01-04');
  assert.equal(s.prompts.length, 0);
  // dentist appears on today's list
  assert.ok(C.tasksForDay(s, '2026-01-08').some(t => t.id === call.id));
});

test('week close: weekly subs roll over, traits rated, weekly repeats missed, linked tasks go standalone', () => {
  const s = fresh();
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb' });
  const w = mk(s, { kind: 'sub', level: 'week', title: 'Run every day', parentId: g.id });
  const tr = mk(s, { kind: 'trait', level: 'week', title: 'Charitable' });
  const trash = mk(s, { kind: 'task', level: 'day', title: "Take out grandma's trash", parentId: tr.id });
  const rep = mk(s, { kind: 'task', level: 'day', title: 'Call grandma', parentId: tr.id, recur: { type: 'weekdays', days: [2] }, recurEnd: { type: 'parent' } });
  const meal = mk(s, { kind: 'task', level: 'week', title: 'Meal prep', recur: { type: 'weekly' } });
  C.checkOff(s, trash.id, at('2026-01-05', 17, 10));
  C.closeThrough(s, at('2026-01-11')); // Sunday next week
  // sub rolled
  assert.equal(s.items[w.id].period, 'W2026-01-11');
  assert.ok(Object.values(s.records).some(r => r.itemId === w.id && r.status === 'rolled'));
  // weekly repeat missed
  assert.equal(s.records[`${meal.id}@W2026-01-04`].status, 'missed');
  assert.equal(s.records[`${meal.id}@W2026-01-04`].day, '2026-01-10');
  // trait prompt
  const tp = s.prompts.find(p => p.type === 'trait');
  assert.ok(tp);
  const sum = C.traitSummary(s, tr.id);
  assert.equal(sum.done, 1);       // trash done
  assert.equal(sum.counted, 2);    // + Tue call missed
  C.resolvePrompt(s, tp.id, '4', at('2026-01-11'));
  assert.equal(s.items[tr.id].status, 'closed');
  assert.equal(s.items[tr.id].rating, 4);
  assert.equal(s.items[rep.id].status, 'ended'); // ended with parent
  const row = C.traitRow(s, tr.id);
  assert.equal(row[1], 'Charitable');
  assert.equal(row[2], '4');
  assert.equal(row[3], '50%');
});

test('trait task moved forward after trait closes becomes standalone', () => {
  const s = fresh();
  const tr = mk(s, { kind: 'trait', level: 'week', title: 'Charitable' });
  const t = mk(s, { kind: 'task', level: 'day', title: 'Donate clothes', parentId: tr.id }, '2026-01-10');
  C.closeThrough(s, at('2026-01-11'));
  const tp = s.prompts.find(p => p.type === 'trait');
  C.resolvePrompt(s, tp.id, '3', at('2026-01-11'));
  const p = s.prompts.find(p => p.itemId === t.id);
  C.resolvePrompt(s, p.id, 'today', at('2026-01-11'));
  assert.equal(s.items[t.id].parentId, null);
  assert.deepEqual(C.locOf(s, s.items[t.id]), { tab: 'tasks', col: 'day' });
});

test('quarter + year close order on Jan 1: subs roll, goal keep/drop', () => {
  const s = C.newState('2026-12-30');
  const g = C.createItem(s, { kind: 'goal', level: 'year', title: 'Learn piano' }, at('2026-12-30'));
  const q = C.createItem(s, { kind: 'sub', level: 'quarter', title: 'Learn 3 songs', parentId: g.id }, at('2026-12-30'));
  C.closeThrough(s, at('2027-01-01'));
  assert.equal(s.items[q.id].period, '2027-Q1');
  const gp = s.prompts.find(p => p.type === 'goal');
  assert.ok(gp);
  C.resolvePrompt(s, gp.id, 'keep', at('2027-01-01'));
  assert.equal(s.items[g.id].period, '2027');
  assert.equal(s.items[g.id].status, 'active');
  // drop path on a second goal
  const s2 = C.newState('2026-12-30');
  const g2 = C.createItem(s2, { kind: 'goal', level: 'year', title: 'Buy car' }, at('2026-12-30'));
  const q2 = C.createItem(s2, { kind: 'sub', level: 'quarter', title: 'Save 5k', parentId: g2.id }, at('2026-12-30'));
  const t2 = C.createItem(s2, { kind: 'task', level: 'day', title: 'Transfer', parentId: g2.id, recur: { type: 'weekdays', days: [1] }, recurEnd: { type: 'parent' } }, at('2026-12-30'));
  const t3 = C.createItem(s2, { kind: 'task', level: 'day', title: 'Check prices', parentId: g2.id, recur: { type: 'weekdays', days: [2] }, recurEnd: { type: 'never' } }, at('2026-12-30'));
  C.closeThrough(s2, at('2027-01-01'));
  C.resolvePrompt(s2, s2.prompts.find(p => p.type === 'goal').id, 'drop', at('2027-01-01'));
  assert.equal(s2.items[g2.id].status, 'dropped');
  assert.equal(s2.items[q2.id].status, 'dropped');
  assert.equal(s2.items[t2.id].status, 'ended');
  assert.equal(s2.items[t3.id].status, 'active');
  assert.equal(s2.items[t3.id].parentId, null);
});

test('dropped weekly repeat mid-week is not also recorded missed', () => {
  const s = fresh();
  const meal = mk(s, { kind: 'task', level: 'week', title: 'Meal prep', recur: { type: 'weekly' } });
  C.dropItem(s, meal.id, '2026-01-06');
  C.closeThrough(s, at('2026-01-11'));
  assert.ok(!s.records[`${meal.id}@W2026-01-04`]);
  assert.equal(Object.values(s.records).filter(r => r.itemId === meal.id).length, 1);
});

test('goal progress is manual: start → target, one entry per day, plus a task tally', () => {
  const s = fresh();
  assert.throws(() => mk(s, { kind: 'goal', level: 'year', title: 'X', track: { start: 5, target: 5 } }), /different/);
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb', track: { start: 200, target: 180, unit: 'lb' } });
  const plain = mk(s, { kind: 'goal', level: 'year', title: 'Learn piano' });
  const run = mk(s, { kind: 'task', level: 'day', title: 'Run', parentId: g.id, recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] } });
  C.checkOff(s, run.id, at('2026-01-05'));
  C.closeThrough(s, at('2026-01-07')); // Jan 6 missed — doesn't affect the bar
  let p = C.goalProgress(s, g.id, '2026');
  assert.deepEqual([p.pct, p.value, p.tasksDone], [0, null, 1]);
  // due: tracked goals only, from the day they exist
  assert.deepEqual(C.progressDue(s, '2026-01-05').map(x => x.id), [g.id]);
  assert.deepEqual(C.progressDue(s, '2026-01-04'), []);
  C.recordProgress(s, g.id, '2026-01-05', 198, at('2026-01-05', 20));
  C.recordProgress(s, g.id, '2026-01-06', 194, at('2026-01-07', 8)); // catch-up for yesterday
  C.recordProgress(s, g.id, '2026-01-06', 195, at('2026-01-07', 9)); // overwrite same day
  assert.equal(C.progressSeries(s, g.id).length, 2);
  p = C.goalProgress(s, g.id, '2026');
  assert.deepEqual([p.pct, p.value, p.day], [25, 195, '2026-01-06']);
  assert.equal(C.progressDue(s, '2026-01-06').length, 0);
  assert.throws(() => C.recordProgress(s, g.id, '2026-01-08', 190, at('2026-01-07')), /future/);
  assert.throws(() => C.recordProgress(s, plain.id, '2026-01-07', 1, at('2026-01-07')), /start and target/);
  // past target clamps; going the wrong way is 0
  assert.equal(C.progressPct(g.track, 170), 100);
  assert.equal(C.progressPct(g.track, 205), 0);
  assert.equal(C.progressPct({ start: 0, target: 12 }, 3), 25); // counting up works too
  // sheet: Progress column, hidden from day lists in the app
  const r = s.records[C.progressId(g.id, '2026-01-06')];
  assert.equal(C.recordLine(r), '195 lb · 25%');
  assert.ok(s.dirty[`${g.id}|2026-01-06|progress`]);
  assert.equal(C.recordsOn(s, '2026-01-06').filter(x => x.status === 'progress').length, 0);
  // clearing removes the entry
  C.recordProgress(s, g.id, '2026-01-05', '', at('2026-01-07'));
  assert.equal(C.progressSeries(s, g.id).length, 1);
  // skip
  C.skipProgress(s, '2026-01-07');
  assert.ok(C.progressSkipped(s, '2026-01-07'));
  assert.ok(!C.progressSkipped(s, '2026-01-06'));
});

test('waiting gets: timer expiry prompts; no = decided against', () => {
  const s = fresh();
  const p3 = mk(s, { kind: 'get', level: 'waiting', title: '3D printer', waitUntil: '2026-01-19' });
  C.closeThrough(s, at('2026-01-18'));
  assert.equal(s.prompts.filter(p => p.type === 'wait').length, 0);
  C.closeThrough(s, at('2026-01-19'));
  const wp = s.prompts.find(p => p.type === 'wait');
  assert.ok(wp);
  assert.throws(() => C.resolvePrompt(s, wp.id, 'waiting', at('2026-01-19')));
  C.resolvePrompt(s, wp.id, 'waiting', at('2026-01-19'), 14);
  assert.equal(s.items[p3.id].waitUntil, '2026-02-02');
  C.closeThrough(s, at('2026-02-02'));
  const wp2 = s.prompts.find(p => p.type === 'wait');
  C.resolvePrompt(s, wp2.id, 'no', at('2026-02-02'));
  assert.equal(s.items[p3.id].status, 'dropped');
  assert.ok(Object.values(s.records).some(r => r.itemId === p3.id && C.recordLine(r) === '3D printer — Decided against'));
  // get today path
  const af = mk(s, { kind: 'get', level: 'waiting', title: 'Air fryer', waitUntil: '2026-02-03' }, '2026-02-02');
  C.closeThrough(s, at('2026-02-03'));
  C.resolvePrompt(s, s.prompts.find(p => p.itemId === af.id).id, 'today', at('2026-02-03'));
  assert.equal(s.items[af.id].level, 'today');
  assert.equal(s.items[af.id].period, '2026-02-03');
});

test('scheduled task moved forward clears schedule and queues calendar delete', () => {
  const s = fresh();
  const t = mk(s, { kind: 'task', level: 'day', title: 'Dentist', sched: { date: '2026-01-05', time: '15:00', dur: 30 } });
  assert.equal(s.calOps.length, 1);
  t.calEventId = 'evt1';
  s.calOps = [];
  C.closeThrough(s, at('2026-01-06'));
  C.resolvePrompt(s, s.prompts[0].id, 'week', at('2026-01-06'));
  assert.equal(s.items[t.id].sched, null);
  assert.deepEqual(s.calOps[0], { op: 'delete', itemId: t.id, eventId: 'evt1' });
});

test('scheduled weekly task lands in the period of its date and on that day', () => {
  const s = fresh();
  const t = mk(s, { kind: 'task', level: 'week', title: 'Oil change', sched: { date: '2026-01-14', time: '10:00', dur: 60 } });
  assert.equal(t.period, 'W2026-01-11');
  assert.ok(C.tasksForDay(s, '2026-01-14').some(x => x.id === t.id));
});

test('delete removes records; delete goal marks tab deleted', () => {
  const s = fresh();
  const g = mk(s, { kind: 'goal', level: 'year', title: 'G' });
  const t = mk(s, { kind: 'task', level: 'day', title: 'T', parentId: g.id });
  C.checkOff(s, t.id, at('2026-01-05'));
  s.dirty = {};
  C.deleteItem(s, g.id);
  assert.equal(Object.keys(s.items).length, 0);
  assert.equal(Object.keys(s.records).length, 0);
  assert.equal(s.dirty[`deletedTab|${g.id}`], 'G');
});

test('sheet layout and cell text', () => {
  const s = fresh();
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb' });
  const q = mk(s, { kind: 'sub', level: 'quarter', title: 'Run a 7-minute mile', parentId: g.id });
  const w1 = mk(s, { kind: 'sub', level: 'week', title: 'Run every day', parentId: q.id });
  const w2 = mk(s, { kind: 'sub', level: 'week', title: 'Meal prep', parentId: g.id });
  const run = mk(s, { kind: 'task', level: 'day', title: '15-min run', parentId: w1.id });
  const L = C.goalLayout(s, g.id);
  assert.deepEqual(L.map(c => c.key), ['date', 'progress', 'direct', 'q:' + q.id, 'w:' + w1.id, 'w:' + w2.id]);
  assert.equal(L[3].banner, 'Run a 7-minute mile');
  assert.equal(L[4].banner, 'Run a 7-minute mile');
  assert.equal(L[5].banner, '');
  C.checkOff(s, run.id, at('2026-01-05', 6, 42));
  assert.equal(C.cellText(s, g.id, '2026-01-05', 'w:' + w1.id), '15-min run ✓ 6:42am');
  assert.ok(s.dirty[`${g.id}|2026-01-05|w:${w1.id}`]);
  const solo = mk(s, { kind: 'task', level: 'day', title: 'Call dentist' });
  C.closeThrough(s, at('2026-01-06'));
  C.resolvePrompt(s, s.prompts[0].id, 'drop', at('2026-01-06'));
  assert.equal(C.cellText(s, 'tasks', '2026-01-05', 'day'), 'Call dentist — Dropped');
});

test('state survives JSON round trip', () => {
  const s = fresh();
  mk(s, { kind: 'goal', level: 'year', title: 'G' });
  const copy = JSON.parse(JSON.stringify(s));
  assert.deepEqual(copy, s);
});

test('calendar import: create, move, delete, keep done, multi-day, all-day', () => {
  const s = fresh();
  const now = at('2026-01-05', 8);
  const ev = (o) => ({ calId: 'primary', id: 'e1', title: 'Standup', allDay: false, start: at('2026-01-05', 9).toISOString(), end: at('2026-01-05', 9, 15).toISOString(), ...o });
  let r = C.importEvents(s, [ev()], '2026-01-05', '2026-01-12', now);
  assert.equal(r.added, 1);
  const t = Object.values(s.items)[0];
  assert.equal(t.time, '09:00');
  assert.equal(t.period, '2026-01-05');
  // re-import unchanged: no-op
  r = C.importEvents(s, [ev()], '2026-01-05', '2026-01-12', now);
  assert.deepEqual(r, { added: 0, removed: 0, changed: 0 });
  // moved to Jan 6 → old removed, new added
  r = C.importEvents(s, [ev({ start: at('2026-01-06', 9).toISOString(), end: at('2026-01-06', 10).toISOString() })], '2026-01-05', '2026-01-12', now);
  assert.equal(r.added, 1); assert.equal(r.removed, 1);
  const t2 = Object.values(s.items)[0];
  assert.equal(t2.period, '2026-01-06');
  // done today, then deleted in calendar → stays
  const s2 = fresh();
  C.importEvents(s2, [ev()], '2026-01-05', '2026-01-12', now);
  const x = Object.values(s2.items)[0];
  C.checkOff(s2, x.id, at('2026-01-05', 9, 20));
  C.importEvents(s2, [], '2026-01-05', '2026-01-12', now);
  assert.ok(s2.items[x.id]);
  // multi-day all-day: Jan 7-9 (end exclusive Jan 10)
  const s3 = fresh();
  C.importEvents(s3, [{ calId: 'p', id: 'trip', title: 'Trip', allDay: true, startDay: '2026-01-07', endDay: '2026-01-10' }], '2026-01-05', '2026-01-12', now);
  assert.deepEqual(Object.values(s3.items).map(i => i.period).sort(), ['2026-01-07', '2026-01-08', '2026-01-09']);
  // imported tasks are standalone daily
  assert.deepEqual(C.locOf(s3, Object.values(s3.items)[0]), { tab: 'tasks', col: 'day' });
});

test('goals calendar read-back: drag moves task, delete clears schedule, pending local edit wins', () => {
  const s = fresh();
  const now = at('2026-01-05', 8);
  const t = mk(s, { kind: 'task', level: 'week', title: 'Oil change', sched: { date: '2026-01-07', time: '10:00', dur: 60 } });
  t.calEventId = 'g1'; s.calOps = [];
  C.readbackGoalEvents(s, [{ id: 'g1', start: at('2026-01-13', 14).toISOString(), end: at('2026-01-13', 15).toISOString() }], '2026-01-05', '2026-07-01', now);
  assert.deepEqual(s.items[t.id].sched, { date: '2026-01-13', time: '14:00', dur: 60 });
  assert.equal(s.items[t.id].period, 'W2026-01-11');
  C.readbackGoalEvents(s, [], '2026-01-05', '2026-07-01', now);
  assert.equal(s.items[t.id].sched, null);
  const u = mk(s, { kind: 'task', level: 'day', title: 'Dentist', sched: { date: '2026-01-05', time: '15:00', dur: 30 } });
  u.calEventId = 'g2';
  C.readbackGoalEvents(s, [], '2026-01-05', '2026-07-01', now); // op pending → untouched
  assert.ok(s.items[u.id].sched);
});

test('planning weekly/quarterly items onto a day; checking off there completes the item', () => {
  const s = fresh(); // Mon Jan 5 2026, week W2026-01-04 (Sun Jan 4 – Sat Jan 10)
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Fit' });
  const ws = mk(s, { kind: 'sub', level: 'week', title: 'Run 3x', parentId: g.id });
  const wt = mk(s, { kind: 'task', level: 'week', title: 'Call grandma' });
  const rw = mk(s, { kind: 'task', level: 'week', title: 'Clean car', recur: { type: 'weekly' } });
  const qt = mk(s, { kind: 'task', level: 'quarter', title: 'Taxes' });
  const day = mk(s, { kind: 'task', level: 'day', title: 'Daily thing' });
  const today = '2026-01-05';
  const cands = C.planCandidates(s, '2026-01-07', today).map(x => x.id);
  assert.deepEqual(new Set(cands), new Set([ws.id, wt.id, rw.id, qt.id]));
  assert.ok(!cands.includes(day.id));
  // weekly task can't be planned outside its week; sub-goal can (it rolls over); past days refused
  assert.throws(() => C.planItem(s, wt.id, '2026-01-12', at(today)), /Pick a day in/);
  assert.ok(C.canPlan(s, ws, '2026-01-12', today));
  assert.throws(() => C.planItem(s, wt.id, '2026-01-04', at(today)), /today or a later/);
  assert.throws(() => C.planItem(s, day.id, '2026-01-07', at(today)), /Only weekly/);
  C.planItem(s, wt.id, '2026-01-07', at(today));
  C.planItem(s, rw.id, '2026-01-07', at(today));
  C.planItem(s, ws.id, '2026-01-06', at(today));
  assert.deepEqual(new Set(C.plannedFor(s, '2026-01-07').map(x => x.id)), new Set([wt.id, rw.id]));
  assert.ok(!C.planCandidates(s, '2026-01-07', today).some(x => x.id === wt.id)); // already planned that day
  // on Wed: check off the reminders → items complete
  C.closeThrough(s, at('2026-01-07'));
  C.checkOff(s, wt.id, at('2026-01-07', 10));
  C.checkOff(s, rw.id, at('2026-01-07', 11));
  assert.equal(s.items[wt.id].status, 'done');
  assert.equal(s.records[`${rw.id}@W2026-01-04`].status, 'done');
  assert.deepEqual(new Set(C.plannedFor(s, '2026-01-07').map(x => x.id)), new Set([wt.id, rw.id])); // still shown, as done
  assert.equal(C.plannedFor(s, '2026-01-08').length, 0);
  // sub planned Tue, not done: stays open in the app; recorded missed for the sheet only
  assert.equal(s.items[ws.id].status, 'active');
  assert.equal(C.plannedFor(s, '2026-01-08').length, 0);
  const pm = Object.values(s.records).filter(r => r.itemId === ws.id);
  assert.equal(pm.length, 1);
  assert.equal(pm[0].status, 'planmissed');
  assert.equal(pm[0].day, '2026-01-06');
  assert.equal(C.recordLine(pm[0]), 'Run 3x ✗ (planned)');
  assert.ok(s.dirty[`${g.id}|2026-01-06|w:${ws.id}`]);
  assert.equal(C.recordsOn(s, '2026-01-06').length, 0);           // hidden in the app
  // the done reminders on Wed are not marked missed
  C.closeThrough(s, at('2026-01-08'));
  assert.ok(!Object.values(s.records).some(r => r.status === 'planmissed' && (r.itemId === wt.id || r.itemId === rw.id)));
  // unplan
  C.unplanItem(s, rw.id);
  assert.ok(!s.items[rw.id].plan);
});

test('moved by review clears plan; move daily task to this week or a later day', () => {
  const s = fresh();
  const wt = mk(s, { kind: 'task', level: 'week', title: 'Call grandma' });
  C.planItem(s, wt.id, '2026-01-09', at('2026-01-05'));
  C.closeThrough(s, at('2026-01-11')); // week closed → prompt
  const p = s.prompts.find(x => x.itemId === wt.id);
  C.resolvePrompt(s, p.id, 'week', at('2026-01-11'));
  assert.ok(!s.items[wt.id].plan);

  const s2 = fresh();
  const a = mk(s2, { kind: 'task', level: 'day', title: 'Buy stamps' });
  const b = mk(s2, { kind: 'task', level: 'day', title: 'Email Sam', sched: { date: '2026-01-05', time: '09:00', dur: 30 } });
  C.moveTask(s2, a.id, 'week', at('2026-01-05', 15));
  assert.equal(s2.items[a.id].level, 'week');
  assert.equal(s2.items[a.id].period, 'W2026-01-04');
  assert.equal(s2.items[a.id].carried, 0);
  assert.ok(Object.values(s2.records).some(r => r.itemId === a.id && r.status === 'moved' && r.movedTo === 'This week'));
  assert.ok(C.listFor(s2, 'task', 'week', 'W2026-01-04').some(x => x.id === a.id));
  C.moveTask(s2, b.id, '2026-01-06', at('2026-01-05', 15));
  assert.equal(s2.items[b.id].period, '2026-01-06');
  assert.equal(s2.items[b.id].sched.date, '2026-01-06');
  assert.ok(s2.calOps.some(o => o.itemId === b.id && o.op === 'upsert'));
  assert.ok(C.tasksForDay(s2, '2026-01-06').some(x => x.id === b.id));
  assert.throws(() => C.moveTask(s2, b.id, '2026-01-04', at('2026-01-05')), /later day/);
  assert.throws(() => C.moveTask(s2, b.id, '2026-01-06', at('2026-01-05')), /already/);
  // nothing prompts tonight for either
  C.closeThrough(s2, at('2026-01-06'));
  assert.ok(!s2.prompts.some(x => x.itemId === a.id || x.itemId === b.id));
});

test('items created for a future day or period', () => {
  const s = fresh();
  const t = mk(s, { kind: 'task', level: 'day', title: 'Dentist prep', period: '2026-01-08' });
  assert.ok(!C.tasksForDay(s, '2026-01-05').some(x => x.id === t.id));
  assert.ok(C.tasksForDay(s, '2026-01-08').some(x => x.id === t.id));
  assert.throws(() => mk(s, { kind: 'task', level: 'day', title: 'Past', period: '2026-01-04' }), /today or a later/);
  const r = mk(s, { kind: 'task', level: 'day', title: 'Stretch', recur: { type: 'weekdays', days: [1, 2, 3, 4, 5] }, startDay: '2026-01-12' });
  assert.ok(!C.isDueOn(r, '2026-01-06'));
  assert.ok(C.isDueOn(r, '2026-01-12'));
  C.closeThrough(s, at('2026-01-09'));
  assert.ok(!Object.values(s.records).some(x => x.itemId === r.id)); // no misses before it starts
  const w = mk(s, { kind: 'task', level: 'week', title: 'Plan meals', recur: { type: 'weekly' }, startDay: '2026-01-11' }, '2026-01-09');
  assert.ok(!C.isDueInPeriod(w, 'W2026-01-04'));
  assert.ok(C.isDueInPeriod(w, 'W2026-01-11'));
  // history for a day
  C.checkOff(s, t.id, at('2026-01-08', 8));
  assert.deepEqual(C.recordsOn(s, '2026-01-08').map(x => x.itemId), [t.id]);
});

test('reschedule: day / week / quarter, plans for weekly items, links and records', () => {
  const s = fresh(); // Mon Jan 5 2026
  const g = mk(s, { kind: 'goal', level: 'year', title: 'Fit' });
  const ws = mk(s, { kind: 'sub', level: 'week', title: 'Run 3x', parentId: g.id });
  const d1 = mk(s, { kind: 'task', level: 'day', title: 'Jog', parentId: ws.id });
  const wt = mk(s, { kind: 'task', level: 'week', title: 'Call grandma' });
  const rd = mk(s, { kind: 'task', level: 'day', title: 'Floss', recur: { type: 'weekdays', days: [1] } });
  const T = at('2026-01-05', 12);
  assert.deepEqual(C.rescheduleLevels(s, rd), []);
  assert.deepEqual(C.rescheduleLevels(s, ws), ['day', 'week']);
  // daily → quarter: link to weekly sub-goal can't stay
  const r1 = C.reschedule(s, d1.id, { level: 'quarter', pk: '2026-Q1' }, T);
  assert.equal(s.items[d1.id].level, 'quarter');
  assert.equal(r1.linkLost, 'Run 3x');
  assert.equal(s.items[d1.id].parentId, null);
  const mv = Object.values(s.records).find(r => r.itemId === d1.id && r.status === 'moved');
  assert.equal(mv.movedTo, 'Q1 2026');
  assert.equal(mv.loc.col, 'w:' + ws.id); // recorded where it was
  // weekly task → day in its week = plan; → day next week = move + plan
  C.reschedule(s, wt.id, { level: 'day', day: '2026-01-07' }, T);
  assert.equal(s.items[wt.id].period, 'W2026-01-04');
  assert.equal(s.items[wt.id].plan.day, '2026-01-07');
  C.reschedule(s, wt.id, { level: 'day', day: '2026-01-13' }, T);
  assert.equal(s.items[wt.id].period, 'W2026-01-11');
  assert.equal(s.items[wt.id].level, 'week');
  assert.equal(s.items[wt.id].plan.day, '2026-01-13');
  // → next quarter at quarter level
  C.reschedule(s, wt.id, { level: 'quarter', pk: '2026-Q2' }, T);
  assert.equal(s.items[wt.id].level, 'quarter');
  assert.ok(!s.items[wt.id].plan);
  assert.throws(() => C.reschedule(s, wt.id, { level: 'week', pk: 'W2025-12-28' }, T), /later/);
  // sub-goal → next week (skips this week); can't change level
  C.reschedule(s, ws.id, { level: 'week', pk: 'W2026-01-11' }, T);
  assert.equal(s.items[ws.id].period, 'W2026-01-11');
  assert.throws(() => C.reschedule(s, ws.id, { level: 'quarter', pk: '2026-Q1' }, T), /Can’t move/);
  C.closeThrough(s, at('2026-01-11'));
  assert.equal(s.items[ws.id].carried, 0); // wasn't in last week, so didn't roll
});

test('day priority order', () => {
  const s = fresh();
  const a = mk(s, { kind: 'task', level: 'day', title: 'A' });
  const b = mk(s, { kind: 'task', level: 'day', title: 'B' });
  const c = mk(s, { kind: 'task', level: 'day', title: 'C' });
  assert.deepEqual(C.sortByDayOrder(s, '2026-01-05', [a, b, c]).map(x => x.title), ['A', 'B', 'C']);
  C.setDayOrder(s, '2026-01-05', [c.id, a.id]);
  assert.deepEqual(C.sortByDayOrder(s, '2026-01-05', [a, b, c]).map(x => x.title), ['C', 'A', 'B']);
  C.closeThrough(s, at('2026-01-06'));
  assert.ok(!s.order['2026-01-05']);
});

test('repeat on days of the month (29–31 skip short months); days of week e.g. every Saturday', () => {
  const s = fresh();
  const rent = mk(s, { kind: 'task', level: 'day', title: 'Pay rent', recur: { type: 'monthdays', days: [15, 1, 1, 31] } });
  assert.deepEqual(s.items[rent.id].recur, { type: 'monthdays', days: [1, 15, 31] });
  assert.ok(C.isDueOn(rent, '2026-01-15'));
  assert.ok(C.isDueOn(rent, '2026-02-01'));
  assert.ok(!C.isDueOn(rent, '2026-02-14'));
  assert.ok(C.isDueOn(rent, '2026-01-31'));
  assert.ok(!C.isDueOn(rent, '2026-02-28')); // no 31st in Feb: skipped
  assert.deepEqual(C.tasksForDay(s, '2026-01-15').map(t => t.id), [rent.id]);
  assert.throws(() => mk(s, { kind: 'task', level: 'day', title: 'X', recur: { type: 'monthdays', days: [0, 32] } }), /day of the month/);
  const laundry = mk(s, { kind: 'task', level: 'day', title: 'Wash laundry', recur: { type: 'weekdays', days: [6] } });
  assert.ok(C.isDueOn(laundry, '2026-01-10'));  // Saturday
  assert.ok(!C.isDueOn(laundry, '2026-01-09'));
  // missed monthly instance recorded when the day closes
  C.closeThrough(s, at('2026-01-16'));
  assert.equal(Object.values(s.records).filter(r => r.itemId === rent.id && r.status === 'missed').length, 1);
});

test('setTime: drag onto the timeline gives a time; repeating daily tasks get it every day', () => {
  const s = fresh();
  const now = at('2026-01-05', 8);
  const bank = mk(s, { kind: 'task', level: 'day', title: 'Call the bank' });
  C.setTime(s, bank.id, '2026-01-05', '14:30', now);
  assert.deepEqual(s.items[bank.id].sched, { date: '2026-01-05', time: '14:30', dur: 30 });
  assert.ok(s.calOps.some(o => o.itemId === bank.id && o.op === 'upsert'));
  assert.equal(C.nagItems(s, '2026-01-05').length, 0); // timed: no 3-hourly nag
  C.clearTime(s, bank.id);
  assert.equal(s.items[bank.id].sched, null);
  // repeating: starts on the first due day
  const sat = mk(s, { kind: 'task', level: 'day', title: 'Laundry', recur: { type: 'weekdays', days: [6] } });
  C.setTime(s, sat.id, '2026-01-10', '10:00', now);
  assert.equal(s.items[sat.id].sched.date, '2026-01-10');
  assert.ok(C.isDueOn(s.items[sat.id], '2026-01-17'));
  const every3 = mk(s, { kind: 'task', level: 'day', title: 'Water plants', recur: { type: 'everyN', n: 3 } });
  C.setTime(s, every3.id, '2026-01-05', '07:00', now);
  assert.equal(s.items[every3.id].recur.anchor, '2026-01-05');
  // weekly one-off planned onto a day: time replaces the plan
  const oil = mk(s, { kind: 'task', level: 'week', title: 'Oil change' });
  C.planItem(s, oil.id, '2026-01-07', now);
  C.setTime(s, oil.id, '2026-01-07', '09:00', now);
  assert.ok(!s.items[oil.id].plan);
  assert.deepEqual(C.tasksForDay(s, '2026-01-07').map(t => t.id), [oil.id]);
  // refused
  const ws = mk(s, { kind: 'sub', level: 'week', title: 'Run 3x', parentId: mk(s, { kind: 'goal', level: 'year', title: 'G' }).id });
  assert.throws(() => C.setTime(s, ws.id, '2026-01-05', '09:00', now), /Sub-goals/);
  assert.throws(() => C.setTime(s, bank.id, '2026-01-04', '09:00', now), /today or a later/);
  assert.throws(() => C.setTime(s, bank.id, '2026-01-06', '09:00', now), /Move it/);
  const wk = mk(s, { kind: 'task', level: 'week', title: 'Weekly', recur: { type: 'weekly' } });
  assert.throws(() => C.setTime(s, wk.id, '2026-01-05', '09:00', now), /edit them/);
});

test('month periods', async () => {
  const D = await import('../js/dates.js');
  assert.equal(D.periodKey('month', '2026-02-14'), '2026-02');
  assert.equal(D.periodStart('month', '2026-02'), '2026-02-01');
  assert.equal(D.periodEnd('month', '2026-02'), '2026-02-28');
  assert.equal(D.nextPeriod('month', '2026-12'), '2027-01');
  assert.equal(D.periodLabel('month', '2026-12'), 'December 2026');
});

test('done on an earlier day: carried task back to yesterday, recurring missed → done', () => {
  const s = fresh('2026-01-05');
  const call = mk(s, { kind: 'task', level: 'day', title: 'Call dentist', sched: { date: '2026-01-05', time: '10:00', dur: 30 } });
  const gym = mk(s, { kind: 'task', level: 'day', title: 'Gym', recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] } });
  C.closeThrough(s, at('2026-01-06'));
  const p = s.prompts.find(x => x.itemId === call.id);
  C.resolvePrompt(s, p.id, 'today', at('2026-01-06'));
  assert.equal(s.items[call.id].period, '2026-01-06');
  // "I actually did it yesterday at 4pm"
  assert.throws(() => C.doneOnDay(s, call.id, '2026-01-06', '16:00', at('2026-01-06')));
  C.doneOnDay(s, call.id, '2026-01-05', '16:00', at('2026-01-06', 8));
  const it = s.items[call.id];
  assert.equal(it.status, 'done'); assert.equal(it.doneDay, '2026-01-05'); assert.equal(it.period, '2026-01-05');
  assert.equal(it.carried, 0);
  const recs = Object.values(s.records).filter(r => r.itemId === call.id);
  assert.deepEqual(recs.map(r => [r.status, r.day, r.time]), [['done', '2026-01-05', '16:00']]);
  assert.equal(new Date(recs[0].at).getHours(), 16);
  assert.ok(!C.tasksForDay(s, '2026-01-06').some(x => x.id === call.id));
  // recurring: yesterday's "missed" becomes done; today's instance stays open
  assert.equal(s.records[`${gym.id}@2026-01-05`].status, 'missed');
  C.doneOnDay(s, gym.id, '2026-01-05', '07:30', at('2026-01-06', 8));
  assert.equal(s.records[`${gym.id}@2026-01-05`].status, 'done');
  assert.ok(!C.isDoneOn(s, s.items[gym.id], '2026-01-06'));
  assert.throws(() => C.doneOnDay(s, gym.id, '2026-01-05', '08:00', at('2026-01-06', 8)));
});
