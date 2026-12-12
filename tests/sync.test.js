import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../js/core.js';
import * as S from '../js/sync.js';

const at = (day, hh = 9, mm = 0) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, hh, mm); };

function fakeScript() {
  const sheet = { tabs: {}, cells: {}, traits: {}, backup: null, layouts: {} };
  const events = {}; let n = 0; let secret = null;
  const calls = [];
  const transport = async (url, sec, ops) => {
    calls.push(ops.map(o => o.op));
    if (ops[0].op === 'pair') { if (secret) return [{ ok: false, error: 'already paired' }]; secret = 's3cret'; return [{ ok: true, data: { secret, sheetUrl: 'u' } }]; }
    if (sec !== secret) throw new Error('unauthorized');
    return ops.map(o => {
      switch (o.op) {
        case 'ensureCalendar': return { ok: true, data: { calendarId: 'goals' } };
        case 'upsertEvent': { const id = o.eventId || 'ev' + (++n); events[id] = o; return { ok: true, data: { eventId: id } }; }
        case 'deleteEvent': delete events[o.eventId]; return { ok: true, data: {} };
        case 'listEvents': return { ok: true, data: { events: [] } };
        case 'listGoalEvents': return { ok: true, data: { events: Object.entries(events).filter(([, e]) => !e.recur).map(([id, e]) => ({ id, start: e.start, end: e.end })) } };
        case 'sheetSync':
          for (const t of o.tabs) sheet.tabs[t.key] = t.deleted ? t.title + ' (deleted)' : t.title;
          Object.assign(sheet.layouts, o.layouts);
          for (const c of o.cells) sheet.cells[`${c.tab}|${c.day}|${c.col}`] = c.text;
          for (const t of o.traits) sheet.traits[t.id] = t.values;
          if (o.backup) sheet.backup = o.backup;
          return { ok: true, data: { sheetUrl: 'https://sheet' } };
        case 'restore': return { ok: true, data: { backup: sheet.backup } };
        case 'setNags': sheet.nags = o.events; return { ok: true, data: { count: o.events.length } };
      }
      return { ok: false, error: 'unknown' };
    });
  };
  return { sheet, events, calls, transport };
}

test('pair once; second pair refused with guidance', async () => {
  const f = fakeScript();
  const p = await S.pair('u', f.transport);
  assert.equal(p.secret, 's3cret');
  await assert.rejects(S.pair('u', f.transport), /resetPairing/);
});

test('full sync: tabs, layouts, cells, calendar events, backup, restore', async () => {
  const f = fakeScript();
  const conn = { url: 'u', secret: (await S.pair('u', f.transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const g = C.createItem(s, { kind: 'goal', level: 'year', title: 'Lose 20 lb' }, now);
  const q = C.createItem(s, { kind: 'sub', level: 'quarter', title: '7-min mile', parentId: g.id }, now);
  const run = C.createItem(s, { kind: 'task', level: 'day', title: '15-min run', parentId: q.id, sched: { date: '2026-01-05', time: '06:30', dur: 15 } }, now);
  C.checkOff(s, run.id, at('2026-01-05', 6, 42));
  const sum = await S.syncOnce(s, conn, now, f.transport);
  assert.equal(sum.errors, undefined);
  assert.equal(s.cal.goalsCalId, 'goals');
  assert.ok(s.items[run.id].calEventId);
  assert.equal(f.events[s.items[run.id].calEventId].title, '✓ 15-min run');
  assert.deepEqual(Object.values(f.sheet.tabs), ['Lose 20 lb', 'Traits', 'Tasks', 'Gets']);
  assert.ok(f.sheet.layouts.tasks && f.sheet.layouts[g.id]);
  assert.equal(f.sheet.cells[`${g.id}|2026-01-05|q:${q.id}`], '15-min run ✓ 6:42am');
  assert.deepEqual(s.dirty, {});
  assert.deepEqual(s.calOps, []);
  // restore into a "new phone"
  const restored = await S.restore(conn, f.transport);
  assert.ok(restored.items[run.id]);
  // second sync sends no layouts (already done) and no backup if unchanged
  await S.syncOnce(s, conn, now, f.transport);
  const lastSheetOp = f.calls.at(-1);
  assert.deepEqual(lastSheetOp, ['sheetSync']);
});

test('failed sheet write keeps dirty cells for next time', async () => {
  const f = fakeScript();
  const conn = { url: 'u', secret: (await S.pair('u', f.transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const t = C.createItem(s, { kind: 'task', level: 'day', title: 'Call dentist' }, now);
  C.checkOff(s, t.id, now);
  const flaky = async (u, sec, ops) => { if (ops[0].op === 'sheetSync') throw new Error('offline'); return f.transport(u, sec, ops); };
  await assert.rejects(S.syncOnce(s, conn, now, flaky), /offline/);
  assert.ok(s.dirty['tasks|2026-01-05|day']);
  await S.syncOnce(s, conn, now, f.transport);
  assert.equal(f.sheet.cells['tasks|2026-01-05|day'], 'Call dentist ✓ 7:00am');
});

test('deleted goal tab renamed and stays renamed', async () => {
  const f = fakeScript();
  const conn = { url: 'u', secret: (await S.pair('u', f.transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const g = C.createItem(s, { kind: 'goal', level: 'year', title: 'Learn piano' }, now);
  await S.syncOnce(s, conn, now, f.transport);
  C.deleteItem(s, g.id);
  await S.syncOnce(s, conn, now, f.transport);
  assert.equal(f.sheet.tabs[g.id], 'Learn piano (deleted)');
  await S.syncOnce(s, conn, now, f.transport);
  assert.equal(f.sheet.tabs[g.id], 'Learn piano (deleted)');
});

test('duplicate goal names get unique tabs; reserved names avoided', () => {
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05');
  C.createItem(s, { kind: 'goal', level: 'year', title: 'Lose weight' }, now);
  C.createItem(s, { kind: 'goal', level: 'year', title: 'Lose weight' }, new Date(+now + 1000));
  C.createItem(s, { kind: 'goal', level: 'year', title: 'Traits' }, new Date(+now + 2000));
  assert.deepEqual(S.goalTabs(s).map(t => t.title), ['Lose weight', 'Lose weight (2)', 'Traits (2)']);
});

test('drag in Google Calendar moves the task on next sync', async () => {
  const f = fakeScript();
  const conn = { url: 'u', secret: (await S.pair('u', f.transport)).secret };
  const s = C.newState('2026-01-05');
  const now = at('2026-01-05', 7);
  const t = C.createItem(s, { kind: 'task', level: 'day', title: 'Dentist', sched: { date: '2026-01-05', time: '15:00', dur: 30 } }, now);
  await S.syncOnce(s, conn, now, f.transport);
  const ev = f.events[s.items[t.id].calEventId];
  ev.start = at('2026-01-05', 16).toISOString(); ev.end = at('2026-01-05', 16, 45).toISOString();
  await S.syncOnce(s, conn, now, f.transport);
  assert.deepEqual(s.items[t.id].sched, { date: '2026-01-05', time: '16:00', dur: 45 });
});

test('an empty app never overwrites the sheet backup (fresh install before Restore)', async () => {
  const f = fakeScript();
  const conn = { url: 'u', secret: (await S.pair('u', f.transport)).secret };
  const full = C.newState('2026-01-05');
  C.createItem(full, { kind: 'task', level: 'day', title: 'Keep me' }, at('2026-01-05'));
  await S.syncOnce(full, conn, at('2026-01-05', 10), f.transport);
  assert.match(f.sheet.backup, /Keep me/);
  const empty = C.newState('2026-01-06');
  await S.syncOnce(empty, conn, at('2026-01-06', 10), f.transport);
  assert.match(f.sheet.backup, /Keep me/);
  assert.equal(Object.keys((await S.restore(conn, f.transport)).items).length, 1);
});
