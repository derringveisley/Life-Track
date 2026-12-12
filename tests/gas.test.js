// Runs the real Apps Script code against an in-memory mock, driven by the real sync module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGas } from './gas-mock.js';
import * as C from '../js/core.js';
import * as S from '../js/sync.js';

const at = (day, hh = 9, mm = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, hh, mm); };

function setup() {
  const g = loadGas();
  const transport = async (url, secret, ops) => {
    const r = g.post({ secret, ops });
    if (!r.ok) throw new Error(r.error);
    for (const x of r.results) if (!x.ok) throw new Error('op failed: ' + x.error);
    return r.results;
  };
  return { g, transport };
}

const tab = (g, title) => g.ss.getSheetByName(title);
const rowsOf = sh => sh.grid.map(r => r.slice());

test('unpaired callers are refused; wrong secret refused', async () => {
  const { g } = setup();
  assert.equal(g.post({ ops: [{ op: 'info' }] }).error, 'not paired');
  const p = g.post({ ops: [{ op: 'pair' }] });
  assert.ok(p.results[0].data.secret);
  assert.equal(g.post({ secret: 'nope', ops: [{ op: 'info' }] }).error, 'unauthorized');
  const again = g.post({ ops: [{ op: 'pair' }] }); // already paired: refused, no secret leaked
  assert.equal(again.results[0].ok, false);
  assert.equal(again.results[0].error, 'already paired');
  assert.equal(again.results[0].data, undefined);
  assert.equal(g.post({ ops: [{ op: 'pair' }, { op: 'info' }] }).error, 'unauthorized'); // pair can't smuggle other ops
});

test('end to end against real script: goal tree sheet with banners, date rows, traits, tasks, gets, backup', async () => {
  const { g, transport } = setup();
  const conn = { url: 'x', secret: (await S.pair('x', transport)).secret };
  const s = C.newState('2026-01-05');
  const d0 = at('2026-01-05', 6);
  const goal = C.createItem(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb' }, d0);
  const q = C.createItem(s, { kind: 'sub', level: 'quarter', title: 'Run a 7-minute mile', parentId: goal.id }, new Date(+d0 + 1));
  const w = C.createItem(s, { kind: 'sub', level: 'week', title: 'Run every day', parentId: q.id }, new Date(+d0 + 2));
  const run = C.createItem(s, { kind: 'task', level: 'day', title: '15-min run', parentId: w.id, recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] } }, new Date(+d0 + 3));
  const weigh = C.createItem(s, { kind: 'task', level: 'day', title: 'Weigh-in', parentId: goal.id, metric: { label: 'Weight', unit: 'lb' }, recur: { type: 'weekdays', days: [1] } }, new Date(+d0 + 4));
  const tr = C.createItem(s, { kind: 'trait', level: 'week', title: 'Charitable' }, d0);
  const trash = C.createItem(s, { kind: 'task', level: 'day', title: "Take out grandma's trash", parentId: tr.id }, d0);
  const solo = C.createItem(s, { kind: 'task', level: 'day', title: '=Call dentist' }, d0); // formula-looking title
  const milk = C.createItem(s, { kind: 'get', level: 'today', title: 'Milk' }, d0);
  C.checkOff(s, run.id, at('2026-01-05', 6, 42));
  C.checkOff(s, weigh.id, at('2026-01-05', 6, 58), 182.4);
  C.checkOff(s, trash.id, at('2026-01-05', 17, 10));
  C.checkOff(s, milk.id, at('2026-01-05', 18, 0));
  await S.syncOnce(s, conn, at('2026-01-05', 19), transport);

  // tab order
  assert.deepEqual(g.ss.getSheets().map(x => x.name), ['Lose 20 lb', 'Traits', 'Tasks', 'Gets', '_backup']);
  const gt = tab(g, 'Lose 20 lb');
  const G = rowsOf(gt);
  assert.deepEqual(G[0].slice(0, 5), ['date', 'progress', 'direct', 'q:' + q.id, 'w:' + w.id]);   // hidden key row
  assert.deepEqual(G[1].slice(0, 5), ['', '', '', 'Run a 7-minute mile', '']);           // banner row (merged D:E)
  assert.deepEqual(gt.merges, [[2, 4, 2]]);
  assert.deepEqual(G[2].slice(0, 5), ['Date', 'Progress', 'Direct', '(direct)', 'Run every day']);
  assert.equal(G[3][0], '2026-01-05 Mon');
  assert.equal(G[3][2], 'Weigh-in ✓ 182.4 lb 6:58am');
  assert.equal(G[3][4], '15-min run ✓ 6:42am');

  // next day: missed run, new weekly sub under the quarterly → column inserted inside the banner group
  C.closeThrough(s, at('2026-01-07', 8));
  for (const p of s.prompts.slice()) C.resolvePrompt(s, p.id, p.type === 'get' ? 'drop' : 'drop', at('2026-01-07', 8));
  const w2 = C.createItem(s, { kind: 'sub', level: 'week', title: 'Hill sprints', parentId: q.id }, at('2026-01-07', 8));
  const w3 = C.createItem(s, { kind: 'sub', level: 'week', title: 'Meal prep', parentId: goal.id }, at('2026-01-07', 8, 1));
  await S.syncOnce(s, conn, at('2026-01-07', 9), transport);
  const G2 = rowsOf(gt);
  assert.deepEqual(G2[0].slice(0, 7), ['date', 'progress', 'direct', 'q:' + q.id, 'w:' + w.id, 'w:' + w2.id, 'w:' + w3.id]);
  assert.deepEqual(gt.merges, [[2, 4, 3]]);
  assert.deepEqual(G2[2].slice(0, 7), ['Date', 'Progress', 'Direct', '(direct)', 'Run every day', 'Hill sprints', 'Meal prep']);
  // existing data shifted correctly with the inserted column
  assert.equal(G2[3][4], '15-min run ✓ 6:42am');
  assert.equal(G2[3][5] ?? '', '');
  assert.equal(G2[4][0], '2026-01-06 Tue');
  assert.equal(G2[4][4], '15-min run ✗');

  // tasks tab: formula-looking text is escaped; dropped
  const T = rowsOf(tab(g, 'Tasks'));
  assert.deepEqual(T[2].slice(0, 4), ['Date', 'Daily', 'Weekly', 'Quarterly']);
  assert.equal(T[3][1], "'=Call dentist — Dropped");
  // gets
  const Gt = rowsOf(tab(g, 'Gets'));
  assert.equal(Gt[3][1], 'Milk ✓ 6:00pm');
  // traits row
  const Tr = rowsOf(tab(g, 'Traits'));
  assert.equal(Tr[0][1], 'Week of');
  assert.equal(Tr[1][0], tr.id);
  assert.equal(Tr[1][2], 'Charitable');
  assert.match(Tr[1][5], /Take out grandma's trash ✓ 5:10pm/);
  // backup is hidden and restorable
  assert.ok(tab(g, '_backup').hidden);
  const restored = await S.restore(conn, transport);
  assert.ok(restored.items[goal.id]);

  // backfilled earlier date inserts a row in order (correction to Jan 5 weigh-in)
  const rec = Object.values(s.records).find(r => r.itemId === weigh.id);
  C.correctMetric(s, rec.id, 181.9);
  await S.syncOnce(s, conn, at('2026-01-07', 10), transport);
  assert.equal(rowsOf(gt)[3][2], 'Weigh-in ✓ 181.9 lb 6:58am');

  // manual progress: set start/target later, record two days → Progress column
  C.editItem(s, goal.id, { track: { start: 200, target: 180, unit: 'lb' } });
  C.recordProgress(s, goal.id, '2026-01-06', 198, at('2026-01-07', 10, 5));
  C.recordProgress(s, goal.id, '2026-01-07', 195, at('2026-01-07', 10, 6));
  await S.syncOnce(s, conn, at('2026-01-07', 10, 10), transport);
  const G3 = rowsOf(gt);
  assert.equal(G3[4][1], '198 lb · 10%');
  assert.equal(G3[5][0], '2026-01-07 Wed');
  assert.equal(G3[5][1], '195 lb · 25%');
  // changing the target rewrites the percentages
  C.editItem(s, goal.id, { track: { start: 200, target: 190, unit: 'lb' } });
  await S.syncOnce(s, conn, at('2026-01-07', 10, 20), transport);
  assert.equal(rowsOf(gt)[5][1], '195 lb · 50%');

  // rename goal → tab renamed; delete goal → "(deleted)" and order kept
  C.editItem(s, goal.id, { title: 'Lose 25 lb' });
  await S.syncOnce(s, conn, at('2026-01-07', 11), transport);
  assert.equal(g.ss.getSheets()[0].name, 'Lose 25 lb');
  C.deleteItem(s, goal.id);
  await S.syncOnce(s, conn, at('2026-01-07', 12), transport);
  assert.deepEqual(g.ss.getSheets().map(x => x.name), ['Lose 25 lb (deleted)', 'Traits', 'Tasks', 'Gets', '_backup']);
});

test('calendar: Goals calendar created once; scheduled task event lifecycle; import skips holidays/declined', async () => {
  const { g, transport } = setup();
  const conn = { url: 'x', secret: (await S.pair('x', transport)).secret };
  const me = g.cals['me@gmail.com'];
  me.events.a = { id: 'a', title: 'Dentist', start: at('2026-01-06', 15), end: at('2026-01-06', 16) };
  me.events.b = { id: 'b', title: 'Declined mtg', start: at('2026-01-06', 10), end: at('2026-01-06', 11), status: 'NO' };
  g.cals['en.usa#holiday@group.v.calendar.google.com'].events.h = { id: 'h', title: 'Holiday', start: at('2026-01-06', 0), end: at('2026-01-07', 0), allDay: true };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const t = C.createItem(s, { kind: 'task', level: 'day', title: 'Run', sched: { date: '2026-01-05', time: '06:30', dur: 20 }, recur: { type: 'weekdays', days: [1, 3, 5] }, recurEnd: { type: 'date', date: '2026-03-01' } }, now);
  const o = C.createItem(s, { kind: 'task', level: 'week', title: 'Oil change', sched: { date: '2026-01-08', time: '10:00', dur: 60 } }, now);
  await S.syncOnce(s, conn, now, transport);
  const goalsId = s.cal.goalsCalId;
  assert.match(goalsId, /^goals/);
  const gc = g.cals[goalsId];
  const ser = gc.events[s.items[t.id].calEventId];
  assert.ok(ser.series);
  assert.deepEqual(ser.rec.rules[0].calls.map(c => c[0]), ['onlyOnWeekdays', 'until']);
  assert.equal(JSON.stringify(ser.rec.rules[0].calls[0][1][0]), JSON.stringify(['MO', 'WE', 'FR']));
  // imported: only Dentist
  const imported = Object.values(s.items).filter(i => i.src);
  assert.deepEqual(imported.map(i => [i.title, i.period, i.time]), [['Dentist', '2026-01-06', '15:00']]);
  // second sync: no duplicate calendar
  await S.syncOnce(s, conn, now, transport);
  assert.equal(Object.values(g.cals).filter(c => c.name === 'Goals').length, 1);
  assert.equal(Object.values(g.cals).filter(c => c.name === 'Life Track reminders').length, 1);
  // timed events get a 10-minute alert by default
  assert.deepEqual(ser.alerts, [10]);
  assert.deepEqual(gc.events[s.items[o.id].calEventId].alerts, [10]);
  // drop the oil change → event deleted
  const oid = s.items[o.id].calEventId;
  C.dropItem(s, o.id, '2026-01-05');
  await S.syncOnce(s, conn, now, transport);
  assert.ok(!gc.events[oid]);
});

test('reminders: unscheduled tasks every 3 hours on their own calendar; never imported back as tasks', async () => {
  const { g, transport } = setup();
  const conn = { url: 'x', secret: (await S.pair('x', transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 10, 15);
  const bank = C.createItem(s, { kind: 'task', level: 'day', title: 'Call the bank' }, now);
  C.createItem(s, { kind: 'task', level: 'day', title: 'Stretch', recur: { type: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] } }, now);
  C.createItem(s, { kind: 'task', level: 'day', title: 'Dentist', sched: { date: '2026-01-05', time: '15:00', dur: 30 } }, now); // timed: own alert
  await S.syncOnce(s, conn, now, transport);
  const rc = Object.values(g.cals).find(c => c.name === 'Life Track reminders');
  const evs = () => Object.values(rc.events).sort((a, b) => a.start - b.start);
  // today: 12, 3, 6, 9 pm (9 am already passed); next 2 days: Stretch at 9, 12, 3, 6, 9
  assert.deepEqual(evs().filter(e => e.start < at('2026-01-06', 0)).map(e => e.start.getHours()), [12, 15, 18, 21]);
  assert.equal(evs()[0].title, '2 to do: Call the bank, Stretch');
  assert.match(evs()[0].desc, /☐ Call the bank\n☐ Stretch/);
  assert.deepEqual(evs()[0].alerts, [0]);
  assert.equal(evs().filter(e => e.start >= at('2026-01-06', 0)).length, 10);
  assert.equal(evs().filter(e => e.start >= at('2026-01-06', 0))[0].title, '1 to do: Stretch');
  // reminder events are never imported as tasks
  await S.syncOnce(s, conn, at('2026-01-05', 10, 20), transport);
  assert.ok(!Object.values(s.items).some(i => i.src && /to do/.test(i.title)));
  // check off the bank → today's reminders rewritten
  C.checkOff(s, bank.id, at('2026-01-05', 11));
  await S.syncOnce(s, conn, at('2026-01-05', 11), transport);
  assert.equal(evs()[0].title, '1 to do: Stretch');
  assert.equal(evs().length, 14);
  // all done today → no more reminders today
  C.checkOff(s, Object.values(s.items).find(i => i.title === 'Stretch').id, at('2026-01-05', 11, 5));
  await S.syncOnce(s, conn, at('2026-01-05', 11, 6), transport);
  assert.equal(evs().filter(e => e.start < at('2026-01-06', 0)).length, 0);
  // turning reminders off clears them and removes alerts from timed events
  s.meta.remind = { on: false };
  await S.syncOnce(s, conn, at('2026-01-05', 11, 7), transport);
  assert.equal(evs().length, 0);
  const gc = g.cals[s.cal.goalsCalId];
  assert.deepEqual(Object.values(gc.events)[0].alerts, []);
});

test('calendar: monthly repeat on chosen days', async () => {
  const { g, transport } = setup();
  const conn = { url: 'x', secret: (await S.pair('x', transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const t = C.createItem(s, { kind: 'task', level: 'day', title: 'Pay rent', sched: { date: '2026-01-05', time: '09:00', dur: 15 }, recur: { type: 'monthdays', days: [1, 15] } }, now);
  await S.syncOnce(s, conn, now, transport);
  const ev = g.cals[s.cal.goalsCalId].events[s.items[t.id].calEventId];
  assert.equal(ev.rec.rules[0].kind, 'addMonthlyRule');
  assert.equal(JSON.stringify(ev.rec.rules[0].calls[0]), JSON.stringify(['onlyOnMonthDays', [[1, 15]]]));
});
