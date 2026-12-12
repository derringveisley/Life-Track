// Talks to the user's own Apps Script web app (inside their Google Sheet).
// Builds batched operations from the state's dirty cells and calendar queue.

import * as C from './core.js';
import { addDays, dayKey, parseDay } from './dates.js';

const FIXED_LAYOUTS = {
  tasks: [{ key: 'date', name: 'Date', banner: '' }, { key: 'day', name: 'Daily', banner: '' }, { key: 'week', name: 'Weekly', banner: '' }, { key: 'quarter', name: 'Quarterly', banner: '' }],
  gets: [{ key: 'date', name: 'Date', banner: '' }, { key: 'today', name: 'Today', banner: '' }, { key: 'week', name: 'This Week', banner: '' }, { key: 'waiting', name: 'Waiting decisions', banner: '' }],
};
const RESERVED = ['traits', 'tasks', 'gets', '_backup'];

export async function httpTransport(url, secret, ops) {
  const r = await fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret, ops }),
  });
  if (!r.ok) throw new Error('Network error ' + r.status);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Script error');
  return j.results;
}

export async function pair(url, transport = httpTransport) {
  const MSG = 'This sheet is already paired. In the sheet: Extensions → Apps Script → pick resetPairing → Run, then tap Connect again.';
  let res;
  try { [res] = await transport(url, null, [{ op: 'pair' }]); }
  catch (e) { throw /unauthorized/.test(e.message) ? new Error(MSG) : e; }
  if (!res.ok) throw new Error(res.error === 'already paired' ? MSG : res.error);
  return res.data; // {secret, sheetUrl, sheetName}
}

// Unique, valid sheet tab titles for goals (creation order).
export function goalTabs(state) {
  const goals = Object.values(state.items).filter(i => i.kind === 'goal').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const used = new Set(RESERVED.concat(['Traits', 'Tasks', 'Gets']).map(s => s.toLowerCase()));
  return goals.map(g => {
    let base = g.title.replace(/[:\\/?*[\]]/g, '-').slice(0, 80) || 'Goal';
    let name = base, n = 2;
    while (used.has(name.toLowerCase())) name = `${base} (${n++})`;
    used.add(name.toLowerCase());
    return { key: g.id, title: name, kind: 'goal' };
  });
}

const localIso = (day, hhmm = '00:00') => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = parseDay(day); d.setHours(h, m, 0, 0);
  return d.toISOString();
};

// Minutes-before alert for a timed task's event (null = none: reminders off, or a one-off already done).
export function remindMinutes(state, it) {
  const cfg = C.remindSettings(state);
  if (!cfg.on) return null;
  if (!it.recur && it.status === 'done') return null;
  return Math.max(0, cfg.before | 0);
}

function nagSig(plan, cfg) { return JSON.stringify([cfg.on, plan.map(e => [e.day, e.time, e.title])]); }

function eventPayload(state, it) {
  const s = it.sched;
  let date = s.date || dayKey(new Date());
  const start = localIso(date, s.time || '09:00');
  const end = new Date(new Date(start).getTime() + (s.dur || 30) * 60000).toISOString();
  const op = {
    op: 'upsertEvent', eventId: it.calEventId || null,
    title: (it.status === 'done' ? '✓ ' : '') + it.title, start, end, recur: null,
    remind: remindMinutes(state, it),
  };
  if (it.recur) {
    op.recur = { ...it.recur };
    if (it.recurEnd && it.recurEnd.type === 'date' && it.recurEnd.date) op.recur.until = localIso(it.recurEnd.date, '23:59');
  }
  return op;
}

// One full sync. Returns a summary; throws on network/script failure (state left consistent).
export async function syncOnce(state, conn, now = new Date(), transport = httpTransport) {
  if (!conn || !conn.url || !conn.secret) return { skipped: true };
  const call = ops => transport(conn.url, conn.secret, ops);
  const today = dayKey(now);
  const summary = {};
  state.cal = state.cal || {};
  state.sheet = state.sheet || {};

  // --- 1. calendar: ensure Goals calendar, push queued ops, pull events ---
  const ops = [];
  if (!state.cal.goalsCalId) ops.push({ op: 'ensureCalendar', name: 'Goals' });
  // reminder setting changed (or first time): re-send every timed event so its alert matches
  const cfg = C.remindSettings(state);
  const alertKey = cfg.on ? String(cfg.before) : 'off';
  if (state.cal.alertKey !== alertKey) {
    for (const it of Object.values(state.items)) if (it.sched && it.calEventId && !state.calOps.some(o => o.itemId === it.id)) C.queueCal(state, { op: 'upsert', itemId: it.id });
    state.cal.alertKey = alertKey;
  }
  const pending = state.calOps.slice();
  for (const o of pending) {
    const it = state.items[o.itemId];
    if (o.op === 'delete') ops.push({ op: 'deleteEvent', eventId: o.eventId, _ref: o });
    else if (it && it.sched && it.status !== 'deleted') ops.push({ ...eventPayload(state, it), _ref: o });
    else ops.push({ op: 'noop', _ref: o });
  }
  const importTo = addDays(today, 7);
  const goalsTo = addDays(today, 180);
  ops.push({ op: 'listEvents', from: localIso(today), to: localIso(addDays(importTo, 1)) });
  ops.push({ op: 'listGoalEvents', from: localIso(today), to: localIso(addDays(goalsTo, 1)) });
  // every-few-hours reminders for unscheduled tasks: replace the reminder calendar's events (today + 2 days)
  const plan = C.nagPlan(state, now, 3);
  const sig = nagSig(plan, cfg) + '|' + today;
  if (sig !== state.cal.nagSig) {
    ops.push({ op: 'setNags', name: 'Life Track reminders', from: localIso(today), to: localIso(addDays(today, 3)),
      events: plan.map(e => ({ start: localIso(e.day, e.time), title: e.title, desc: e.desc })), _sig: sig });
  }
  const sendOps = ops.filter(o => o.op !== 'noop').map(({ _ref, _sig, ...rest }) => rest);
  const res = await call(sendOps);
  let ri = 0;
  const errors = [];
  for (const o of ops) {
    if (o.op === 'noop') { removeOp(state, o._ref); continue; }
    const r = res[ri++];
    if (o.op === 'ensureCalendar') { if (r.ok) state.cal.goalsCalId = r.data.calendarId; else errors.push(r.error); continue; }
    if (o.op === 'upsertEvent') {
      if (r.ok) {
        const it = state.items[o._ref.itemId];
        if (it && it.sched) it.calEventId = r.data.eventId;
        else if (!state.calOps.some(x => x.op === 'delete' && x.eventId === r.data.eventId)) {
          // item was unscheduled/deleted while we were creating its event: remove the orphan next sync
          state.calOps.push({ op: 'delete', eventId: r.data.eventId });
        }
        removeOp(state, o._ref);
      }
      else errors.push(/Bad recurrence/.test(r.error) ? 'Update the Apps Script in your sheet for monthly repeats on the calendar' : r.error);
      continue;
    }
    if (o.op === 'deleteEvent') { if (r.ok) removeOp(state, o._ref); else errors.push(r.error); continue; }
    if (o.op === 'listEvents') {
      if (r.ok) summary.imported = C.importEvents(state, r.data.events, today, importTo, now); else errors.push(r.error);
      continue;
    }
    if (o.op === 'setNags') {
      if (r.ok) { state.cal.nagSig = o._sig; summary.nags = o.events.length; }
      else errors.push(/Unknown op/.test(r.error) ? 'Update the Apps Script in your sheet to turn on reminders' : r.error);
      continue;
    }
    if (o.op === 'listGoalEvents') {
      if (r.ok) summary.readback = C.readbackGoalEvents(state, r.data.events, today, goalsTo, now); else errors.push(r.error);
    }
  }

  // --- 2. sheet: tabs, layouts, dirty cells, trait rows, backup ---
  const snapshot = state.dirty;
  state.dirty = {};
  try {
    const tabs = goalTabs(state);
    const deleted = Object.keys(snapshot).filter(k => k.startsWith('deletedTab|'));
    for (const k of deleted) tabs.push({ key: k.split('|')[1], title: snapshot[k], kind: 'goal', deleted: true });
    // keep deleted tabs named on later syncs too
    state.sheet.deletedTabs = state.sheet.deletedTabs || {};
    for (const k of deleted) state.sheet.deletedTabs[k.split('|')[1]] = snapshot[k];
    for (const [id, title] of Object.entries(state.sheet.deletedTabs)) {
      if (!tabs.some(t => t.key === id)) tabs.push({ key: id, title, kind: 'goal', deleted: true });
    }
    // goals first (creation order, deleted ones after live ones), then fixed tabs
    const allTabs = [
      ...tabs.filter(t => !t.deleted), ...tabs.filter(t => t.deleted),
      { key: 'traits', title: 'Traits', kind: 'fixed' },
      { key: 'tasks', title: 'Tasks', kind: 'fixed' },
      { key: 'gets', title: 'Gets', kind: 'fixed' },
    ];
    const layouts = {};
    const firstRun = !state.sheet.initialized;
    for (const t of tabs) {
      if (t.deleted) continue;
      if (firstRun || snapshot[`layout|${t.key}`] || !(state.sheet.layoutDone || {})[t.key]) layouts[t.key] = C.goalLayout(state, t.key);
    }
    if (firstRun) Object.assign(layouts, FIXED_LAYOUTS);
    const cells = [];
    const traits = [];
    for (const k of Object.keys(snapshot)) {
      const parts = k.split('|');
      if (parts[0] === 'traits') { traits.push({ id: parts[1], values: state.items[parts[1]] ? C.traitRow(state, parts[1]) : null }); continue; }
      if (parts.length !== 3) continue;
      const [tab, day, col] = parts;
      if (tab !== 'tasks' && tab !== 'gets' && !state.items[tab]) continue; // goal deleted: tab frozen
      cells.push({ tab, day, col, text: C.cellText(state, tab, day, col) });
    }
    cells.sort((a, b) => a.day.localeCompare(b.day));
    const backup = JSON.stringify(backupState(state));
    const op = { op: 'sheetSync', tabs: allTabs, layouts, cells, traits };
    // Never overwrite the sheet's backup with an empty app (e.g. a fresh install before Restore).
    const hasData = Object.keys(state.items || {}).length || Object.keys(state.records || {}).length;
    if (hasData && backup !== state.sheet.lastBackup) op.backup = backup;
    const [r] = await call([op]);
    if (!r.ok) throw new Error(r.error);
    state.sheet.initialized = true;
    state.sheet.layoutDone = state.sheet.layoutDone || {};
    for (const k of Object.keys(layouts)) state.sheet.layoutDone[k] = true;
    if (op.backup) state.sheet.lastBackup = backup;
    state.sheet.url = r.data.sheetUrl;
    summary.cells = cells.length;
  } catch (e) {
    // put back anything we failed to write
    state.dirty = { ...snapshot, ...state.dirty };
    throw e;
  }
  if (errors.length) summary.errors = errors;
  summary.at = now.toISOString();
  return summary;
}

function removeOp(state, ref) {
  const i = state.calOps.indexOf(ref);
  if (i >= 0) state.calOps.splice(i, 1);
}

// What goes in the hidden backup tab (no transient sync bookkeeping that would loop).
export function backupState(state) {
  const { sheet, ...rest } = state;
  return { ...rest, sheet: sheet ? { initialized: sheet.initialized, layoutDone: sheet.layoutDone, deletedTabs: sheet.deletedTabs } : null, backedUpAt: undefined };
}

export async function restore(conn, transport = httpTransport) {
  const [r] = await transport(conn.url, conn.secret, [{ op: 'restore' }]);
  if (!r.ok) throw new Error(r.error);
  if (!r.data.backup) throw new Error('No backup found in this sheet');
  return JSON.parse(r.data.backup);
}
