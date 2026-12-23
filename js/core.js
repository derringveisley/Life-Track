// Core domain logic. Pure functions over a plain state object (no DOM, no network).
// Every mutation marks affected sheet cells dirty and queues calendar ops.

import {
  addDays, diffDays, weekday, periodKey, periodEnd, nextPeriod,
  isWeekEnd, isQuarterEnd, isYearEnd, yearKey, periodLabel, timeLabel, dayKey,
} from './dates.js';

export const VERSION = 1;

export const uid = () =>
  (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    : Math.random().toString(36).slice(2) + Date.now().toString(36);

export function newState(today) {
  return {
    v: VERSION,
    items: {},
    records: {},
    prompts: [],          // pending review decisions
    meta: { createdDay: today, lastClosed: addDays(today, -1) },
    dirty: {},            // sheet cells to (re)write: key -> true
    calOps: [],           // calendar ops queue
    sheet: null,          // google sheet bookkeeping (owned by google.js)
    cal: null,            // calendar bookkeeping (owned by google.js)
  };
}

// ---------- helpers ----------

export const LEVEL_OF_KIND = { goal: ['year'], sub: ['quarter', 'week'], trait: ['week'], task: ['day', 'week', 'quarter'], get: ['today', 'week', 'waiting'] };

export const isRecurring = it => !!it.recur;
export const isImported = it => !!it.src;

export function parent(state, it) { return it.parentId ? state.items[it.parentId] || null : null; }

export function rootGoal(state, it) {
  let p = it, guard = 0;
  while (p && guard++ < 10) {
    if (p.kind === 'goal') return p;
    p = parent(state, p);
  }
  return null;
}

export function linkedTrait(state, it) {
  const p = parent(state, it);
  return p && p.kind === 'trait' ? p : null;
}

export function children(state, id) {
  return Object.values(state.items).filter(x => x.parentId === id);
}

export function descendants(state, id) {
  const out = [];
  const walk = pid => { for (const c of children(state, pid)) { out.push(c); walk(c.id); } };
  walk(id);
  return out;
}

const activeLike = s => s === 'active';

// Allowed parent kinds/levels for a new item
export function allowedParents(state, kind, level) {
  const all = Object.values(state.items).filter(x => x.status === 'active');
  const goals = all.filter(x => x.kind === 'goal');
  const qsubs = all.filter(x => x.kind === 'sub' && x.level === 'quarter');
  const wsubs = all.filter(x => x.kind === 'sub' && x.level === 'week');
  const traits = all.filter(x => x.kind === 'trait');
  if (kind === 'sub' && level === 'quarter') return goals;
  if (kind === 'sub' && level === 'week') return [...qsubs, ...goals];
  if (kind === 'task' && level === 'day') return [...wsubs, ...qsubs, ...goals, ...traits];
  if (kind === 'task' && level === 'week') return [...qsubs, ...goals, ...traits];
  if (kind === 'task' && level === 'quarter') return goals;
  return [];
}

export function validParent(state, kind, level, parentId) {
  if (!parentId) return !(kind === 'sub'); // sub-goals require a parent
  return allowedParents(state, kind, level).some(p => p.id === parentId);
}

// ---------- recurrence ----------

function cleanMonthdays(r) {
  const days = [...new Set((r.days || []).map(Number).filter(d => Number.isInteger(d) && d >= 1 && d <= 31))].sort((a, b) => a - b);
  if (!days.length) throw new Error('Pick at least one day of the month');
  return { type: 'monthdays', days };
}

export function isDueOn(it, day) {
  if (!it.recur || it.level !== 'day') return false;
  if (day < it.createdDay) return false;
  if (it.startDay && day < it.startDay) return false;             // created to start on a later day
  if (it.sched && it.sched.date && day < it.sched.date) return false; // scheduled to start later
  if (it.endedDay && day >= it.endedDay) return false;
  if (it.recurEnd && it.recurEnd.type === 'date' && it.recurEnd.date && day > it.recurEnd.date) return false;
  const r = it.recur;
  if (r.type === 'weekdays') return (r.days || []).includes(weekday(day));
  if (r.type === 'monthdays') return (r.days || []).includes(+day.slice(8, 10)); // 29–31 skip shorter months
  if (r.type === 'everyN') {
    const d = diffDays(r.anchor || it.createdDay, day);
    return d >= 0 && d % Math.max(1, r.n | 0) === 0;
  }
  return false;
}

// For weekly/quarterly recurring tasks: is an instance due in period pk?
export function isDueInPeriod(it, pk) {
  if (!it.recur || it.level === 'day') return false;
  const level = it.level;
  const start = periodKeyStart(level, pk);
  if (pk < periodKey(level, it.startDay || it.createdDay)) return false; // before it existed / started
  if (it.endedDay && it.endedDay <= periodEnd(level, pk)) return false; // ended (dropped/parent closed) during or before this period
  if (it.recurEnd && it.recurEnd.type === 'date' && it.recurEnd.date && it.recurEnd.date < start) return false;
  return true;
}

function periodKeyStart(level, pk) {
  if (level === 'week') return pk.slice(1);
  if (level === 'quarter') { const [y, q] = pk.split('-Q').map(Number); return `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`; }
  return pk;
}

export const instanceKey = (it, pk) => `${it.id}@${pk}`;

export function instancePk(it, day) {
  return periodKey(it.level === 'day' ? 'day' : it.level, day);
}

export function instanceRecord(state, it, pk) {
  return state.records[instanceKey(it, pk)] || null;
}

// ---------- sheet locations ----------

// Where a record for this item is written in the sheet.
export function locOf(state, it) {
  if (it.kind === 'get') return { tab: 'gets', col: it.level === 'waiting' ? 'waiting' : it.level };
  if (it.kind === 'trait') return { tab: 'traits', col: it.id };
  if (it.kind === 'goal') return { tab: it.id, col: 'direct' };
  if (it.kind === 'sub') {
    const g = rootGoal(state, it);
    return { tab: g ? g.id : 'tasks', col: (it.level === 'quarter' ? 'q:' : 'w:') + it.id };
  }
  // task
  const p = parent(state, it);
  if (p && p.kind === 'trait') return { tab: 'traits', col: p.id };
  if (p) {
    const g = rootGoal(state, p);
    if (p.kind === 'goal') return { tab: p.id, col: 'direct' };
    if (p.kind === 'sub') return { tab: g ? g.id : 'tasks', col: (p.level === 'quarter' ? 'q:' : 'w:') + p.id };
  }
  return { tab: 'tasks', col: it.level };
}

export function markDirty(state, rec) {
  if (!rec || !rec.loc) return;
  if (rec.loc.tab === 'traits') state.dirty[`traits|${rec.loc.col}`] = true;
  else state.dirty[`${rec.loc.tab}|${rec.day}|${rec.loc.col}`] = true;
}

function addRecord(state, it, fields) {
  const id = fields.id || uid();
  const g = rootGoal(state, it);
  const rec = {
    id, itemId: it.id, kind: it.kind, level: it.level, title: it.title,
    unit: it.metric ? it.metric.unit : '', loc: locOf(state, it),
    goalId: g ? g.id : null, carried: it.carried || 0, ...fields,
  };
  state.records[id] = rec;
  markDirty(state, rec);
  return rec;
}

function removeRecord(state, id) {
  const rec = state.records[id];
  if (!rec) return;
  delete state.records[id];
  markDirty(state, rec);
}

// ---------- item creation / editing ----------

export function createItem(state, fields, now = new Date()) {
  const today = dayKey(now);
  const it = {
    id: fields.id || uid(),
    kind: fields.kind,
    title: (fields.title || '').trim(),
    level: fields.level,
    parentId: fields.parentId || null,
    status: 'active',
    createdDay: today,
    createdAt: now.toISOString(),
    carried: 0,
    recur: fields.recur || null,
    recurEnd: fields.recur ? (fields.recurEnd || { type: 'never' }) : null,
    metric: fields.metric || null,
    track: fields.kind === 'goal' && fields.track ? checkTrack(fields.track) : null,
    sched: fields.sched || null,
    src: fields.src || null,
    time: fields.time || null,       // imported events: "HH:MM"
    endTime: fields.endTime || null,
    waitUntil: fields.waitUntil || null,
    note: fields.note || '',
    startDay: fields.recur && fields.startDay && fields.startDay > today ? fields.startDay : null,
  };
  if (!it.title) throw new Error('Title is required');
  if (!LEVEL_OF_KIND[it.kind] || !LEVEL_OF_KIND[it.kind].includes(it.level)) throw new Error('Invalid level');
  if (!validParent(state, it.kind, it.level, it.parentId)) throw new Error('Invalid parent');
  if (it.kind === 'task' && it.parentId && state.items[it.parentId].kind === 'trait' && it.level === 'quarter') throw new Error('Invalid parent');
  if (it.recur) {
    if (it.kind !== 'task') throw new Error('Only tasks can repeat');
    if (it.level === 'day' && !['weekdays', 'monthdays', 'everyN'].includes(it.recur.type)) throw new Error('Invalid repeat');
    if (it.level === 'week' && it.recur.type !== 'weekly') throw new Error('Invalid repeat');
    if (it.level === 'quarter' && it.recur.type !== 'quarterly') throw new Error('Invalid repeat');
    if (it.recur.type === 'weekdays' && !(it.recur.days || []).length) throw new Error('Pick at least one day');
    if (it.recur.type === 'monthdays') it.recur = cleanMonthdays(it.recur);
    if (it.recur.type === 'everyN') {
      it.recur = { type: 'everyN', n: Math.max(1, it.recur.n | 0), anchor: it.recur.anchor || today };
    }
  }
  if (it.src) {
    // imported calendar task: daily, standalone, period = event day
    it.parentId = null;
    it.period = it.src.day;
  } else if (it.kind === 'get') {
    if (it.level === 'today') it.period = today;
    else if (it.level === 'week') it.period = periodKey('week', today);
    else it.period = null;
  } else if (!it.recur) {
    const lvl = it.kind === 'goal' ? 'year' : (it.level === 'today' ? 'day' : it.level);
    if (fields.period && fields.period < periodKey(lvl, today)) throw new Error('Pick today or a later date');
    it.period = fields.period || periodKey(lvl, today);
  } else {
    it.period = null;
  }
  // scheduled weekly/quarterly tasks move to the period containing the scheduled date
  if (it.sched && it.kind === 'task' && !it.recur && it.sched.date) {
    it.period = periodKey(it.level, it.sched.date);
  }
  state.items[it.id] = it;
  if (it.kind === 'trait') state.dirty[`traits|${it.id}`] = true;
  if (it.kind === 'goal' || it.kind === 'sub') state.dirty[`layout|${(rootGoal(state, it) || it).id}`] = true;
  if (it.sched && it.kind === 'task') queueCal(state, { op: 'upsert', itemId: it.id });
  return it;
}

export function editItem(state, id, changes) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  if (it.src) {
    // imported tasks: only metric can't be set; nothing editable except via calendar
    throw new Error('Calendar tasks are edited in Google Calendar');
  }
  const before = JSON.stringify({ t: it.title, s: it.sched, r: it.recur, e: it.recurEnd, p: it.parentId });
  if ('title' in changes) {
    const t = (changes.title || '').trim();
    if (!t) throw new Error('Title is required');
    it.title = t;
  }
  if ('parentId' in changes && changes.parentId !== it.parentId) {
    if (!validParent(state, it.kind, it.level, changes.parentId)) throw new Error('Invalid parent');
    it.parentId = changes.parentId || null;
  }
  if ('metric' in changes) it.metric = changes.metric || null;
  if ('track' in changes && it.kind === 'goal') {
    it.track = changes.track ? checkTrack(changes.track) : null;
    state.dirty[`layout|${it.id}`] = true;
    // keep the sheet's percentages in step with the new start/target
    for (const r of Object.values(state.records)) if (r.itemId === it.id && r.status === 'progress') {
      r.pct = it.track ? progressPct(it.track, r.value) : null; r.unit = it.track ? it.track.unit : ''; markDirty(state, r);
    }
  }
  if ('recur' in changes && it.kind === 'task') {
    it.recur = changes.recur || null;
    if (it.recur && it.recur.type === 'everyN') it.recur = { type: 'everyN', n: Math.max(1, it.recur.n | 0), anchor: it.recur.anchor || it.createdDay };
    if (it.recur && it.recur.type === 'monthdays') it.recur = cleanMonthdays(it.recur);
    if (it.recur) it.period = null;
    else if (!it.period) it.period = periodKey(it.level, dayKey(new Date()));
  }
  if ('recurEnd' in changes) it.recurEnd = it.recur ? (changes.recurEnd || { type: 'never' }) : null;
  if ('note' in changes) it.note = changes.note || '';
  if ('sched' in changes && it.kind === 'task') {
    it.sched = changes.sched || null;
    if (it.sched && !it.recur && it.sched.date) it.period = periodKey(it.level, it.sched.date);
  }
  const after = JSON.stringify({ t: it.title, s: it.sched, r: it.recur, e: it.recurEnd, p: it.parentId });
  if (before !== after) {
    if (it.kind === 'goal' || it.kind === 'sub') state.dirty[`layout|${(rootGoal(state, it) || it).id}`] = true;
    if (it.kind === 'trait') state.dirty[`traits|${it.id}`] = true;
    if (it.kind === 'task' && (it.sched || it.calEventId)) queueCal(state, { op: it.sched ? 'upsert' : 'delete', itemId: it.id, eventId: it.calEventId });
    if (!it.sched && it.calEventId) it.calEventId = null;
  }
  return it;
}

export function queueCal(state, op) {
  // coalesce: latest op per item wins
  state.calOps = state.calOps.filter(o => !(o.itemId && o.itemId === op.itemId));
  state.calOps.push(op);
}

// ---------- today / lists ----------

// Tasks to show on a given day (today)
export function tasksForDay(state, day) {
  const out = [];
  const openOrDoneThatDay = it => it.status === 'active' || (it.status === 'done' && it.doneDay === day);
  for (const it of Object.values(state.items)) {
    if (it.kind !== 'task') continue;
    if (it.level === 'day') {
      if (it.recur) {
        if ((isDueOn(it, day) && it.status === 'active') || instanceRecord(state, it, day)) out.push(it);
      } else if (it.period === day && openOrDoneThatDay(it)) {
        out.push(it);
      }
    } else if (!it.recur && it.sched && it.sched.date === day && openOrDoneThatDay(it)) {
      out.push(it);
    }
  }
  return out;
}

export function isDoneOn(state, it, day) {
  if (it.kind === 'task' && it.recur) {
    const rec = instanceRecord(state, it, instancePk(it, day));
    return !!(rec && rec.status === 'done');
  }
  return it.status === 'done';
}

// Items in a list (tasks/subs/gets) for a period
export function listFor(state, kind, level, pk) {
  return Object.values(state.items).filter(it => {
    if (it.kind !== kind || it.level !== level) return false;
    if (it.recur) {
      if (level === 'day') return it.status === 'active';
      return it.status === 'active' || !!instanceRecord(state, it, pk);
    }
    if (level === 'waiting') return it.status === 'active';
    if (it.period !== pk) return false;
    return it.status === 'active' || it.status === 'done';
  });
}

// ---------- planning weekly/quarterly items onto a day ----------
// A plan is a reminder: the item shows on that day; checking it off there completes the item itself.

export const isPlannable = it => (it.kind === 'task' || it.kind === 'sub') && (it.level === 'week' || it.level === 'quarter') && !it.src;

// Why `it` can't be planned on `day` (null = it can). For recurring tasks, pk = that period's instance.
function planProblem(state, it, day, today) {
  if (!it || !isPlannable(it)) return 'Only weekly and quarterly tasks and sub-goals can be planned onto a day';
  if (!day || day < today) return 'Pick today or a later day';
  if (it.status !== 'active') return 'This item is no longer open';
  const pk = periodKey(it.level, day);
  if (it.kind === 'task' && it.recur) {
    if (!isDueInPeriod(it, pk)) return 'Not due then';
    if (instanceRecord(state, it, pk)) return 'Already done for that period';
    return null;
  }
  if (it.kind === 'sub') return pk >= it.period ? null : 'That day is before this sub-goal’s period';
  return pk === it.period ? null : `Pick a day in ${periodLabel(it.level, it.period)}`;
}

export function canPlan(state, it, day, today) { return !planProblem(state, it, day, today); }

// Items that could be planned onto `day` (weekly first, then quarterly).
export function planCandidates(state, day, today) {
  const rank = it => (it.level === 'week' ? 0 : 2) + (it.kind === 'task' ? 0 : 1);
  return Object.values(state.items)
    .filter(it => isPlannable(it) && canPlan(state, it, day, today) && !(it.plan && it.plan.day === day))
    .sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
}

export function planItem(state, id, day, now = new Date()) {
  const it = state.items[id];
  const today = dayKey(now);
  const why = planProblem(state, it, day, today);
  if (why) throw new Error(why);
  it.plan = { day };
  if (it.kind === 'task' && it.recur) it.plan.pk = periodKey(it.level, day);
  return it;
}

export function unplanItem(state, id) {
  const it = state.items[id];
  if (it) delete it.plan;
}

// Items planned onto `day`: open ones, plus ones completed that day.
export function plannedFor(state, day) {
  return Object.values(state.items).filter(it => {
    if (!it.plan || it.plan.day !== day || !isPlannable(it)) return false;
    if (it.kind === 'task' && it.recur) {
      const rec = it.plan.pk ? instanceRecord(state, it, it.plan.pk) : null;
      if (rec) return rec.status === 'done' && rec.day === day;
      return it.status === 'active';
    }
    if (it.status === 'active') return true;
    return it.status === 'done' && it.doneDay === day;
  });
}

// Move a one-off daily task: to another day (`toDay`), or to this week's list with no set day ('week').
export function moveTask(state, id, dest, now = new Date()) {
  const it = state.items[id];
  const today = dayKey(now);
  if (!it || it.kind !== 'task' || it.level !== 'day' || it.recur || it.src) throw new Error('Only one-off daily tasks can be moved');
  if (it.status !== 'active' || it.period < today) throw new Error('This task is closed');
  const from = it.period;
  const was = it.sched && it.sched.time && it.sched.date === from ? { time: it.sched.time, dur: it.sched.dur || null } : {};
  let label;
  if (dest === 'week') {
    if (periodKey('week', from) !== periodKey('week', today)) throw new Error('Only this week’s tasks can move to this week');
    it.level = 'week';
    it.period = periodKey('week', today);
    const par = parent(state, it);
    if (par && (par.status !== 'active' || !validParent(state, 'task', 'week', par.id))) it.parentId = null;
    label = 'This week';
  } else {
    if (!dest || dest < today) throw new Error('Pick today or a later day');
    if (dest === from) throw new Error('It’s already on that day');
    it.period = dest;
    label = periodLabel('day', dest);
  }
  if (it.sched) {
    if (dest === 'week') {
      if (it.calEventId) queueCal(state, { op: 'delete', itemId: it.id, eventId: it.calEventId });
      it.sched = null; it.calEventId = null;
    } else {
      it.sched = { ...it.sched, date: dest };
      queueCal(state, { op: 'upsert', itemId: it.id });
    }
  }
  if (from === today) addRecord(state, it, { status: 'moved', day: today, pk: from, movedTo: label, ...was });
  return it;
}

// ---------- reschedule (the second box on a row) ----------
// target: { level: 'day', day } | { level: 'week', pk } | { level: 'quarter', pk }
// Returns the list of allowed target levels for an item (empty = can't reschedule).
export function rescheduleLevels(state, it) {
  if (!it || it.src || it.status !== 'active') return [];
  if (it.kind === 'sub') return ['day', it.level];
  if (it.kind !== 'task') return [];
  if (it.recur) return it.level === 'day' ? [] : ['day'];
  return ['day', 'week', 'quarter'];
}

export function reschedule(state, id, target, now = new Date()) {
  const it = state.items[id];
  const today = dayKey(now);
  if (!target || !rescheduleLevels(state, it).includes(target.level)) throw new Error('Can’t move this there');
  const curPk = lvl => periodKey(lvl, today);
  // planning (stays at its level): weekly/quarterly items onto a day in a period they can be in
  if (target.level === 'day' && isPlannable(it)) {
    const day = target.day;
    if (!day || day < today) throw new Error('Pick today or a later day');
    if (it.kind === 'sub' || it.recur || periodKey(it.level, day) === it.period) return { planned: planItem(state, id, day, now) };
    // a one-off weekly/quarterly task moved to a day in another period: move the task there, then plan it
    moveToPeriod(state, it, it.level, periodKey(it.level, day), today);
    return { planned: planItem(state, id, day, now) };
  }
  if (target.level === 'day') return { moved: moveTask(state, id, target.day, now) };
  const pk = target.pk;
  if (!pk || pk < curPk(target.level)) throw new Error('Pick this ' + target.level + ' or a later one');
  if (it.kind === 'sub' && target.level !== it.level) throw new Error('Sub-goals keep their level');
  if (it.level === target.level && it.period === pk) throw new Error('It’s already there');
  const linkLost = moveToPeriod(state, it, target.level, pk, today);
  return { moved: it, linkLost };
}

// Move a one-off task or sub-goal to `level`/`pk`. Records "Moved" when it leaves a current period.
function moveToPeriod(state, it, level, pk, today) {
  const fromLevel = it.level, from = it.period;
  const wasCurrent = from === periodKey(fromLevel, today);
  let linkLost = null;
  if (wasCurrent) {
    const label = level === 'week' && pk === periodKey('week', today) ? 'This week' : periodLabel(level, pk);
    addRecord(state, it, { status: 'moved', day: today, pk: from, movedTo: label });
  }
  delete it.plan;
  it.level = level;
  it.period = pk;
  if (it.kind === 'task') {
    const par = parent(state, it);
    if (par && (par.status !== 'active' || !validParent(state, 'task', level, par.id))) { linkLost = par.title; it.parentId = null; }
    if (it.sched) {
      if (it.calEventId) queueCal(state, { op: 'delete', itemId: it.id, eventId: it.calEventId });
      it.sched = null; it.calEventId = null;
    }
  }
  if (it.kind === 'sub') state.dirty[`layout|${(rootGoal(state, it) || it).id}`] = true;
  return linkLost;
}

// ---------- priority order within a day ----------
export function setDayOrder(state, day, ids) {
  if (!state.order) state.order = {};
  state.order[day] = ids.filter(x => typeof x === 'string');
}
export function sortByDayOrder(state, day, items) {
  const ord = (state.order && state.order[day]) || [];
  const pos = id => { const i = ord.indexOf(id); return i < 0 ? 1e6 : i; };
  return [...items].sort((a, b) => pos(a.id) - pos(b.id) || a.createdAt.localeCompare(b.createdAt));
}

// Everything recorded on a day (for looking back).
export const SHEET_ONLY = new Set(['planmissed', 'progress']);
export function recordsOn(state, day) {
  return Object.values(state.records).filter(r => r.day === day && !SHEET_ONLY.has(r.status))
    .sort((a, b) => ((a.at || '~') + a.id).localeCompare((b.at || '~') + b.id));
}

// ---------- check off ----------

export function checkOff(state, id, now = new Date(), value = null) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  const today = dayKey(now);
  if (it.metric && (value === null || value === '' || isNaN(+value))) throw new Error(`Enter ${it.metric.label || 'a value'}`);
  const v = it.metric ? +value : null;
  const at = now.toISOString();
  if (it.kind === 'task' && it.recur) {
    if (it.level === 'day' && !isDueOn(it, today)) throw new Error('Not due today');
    const pk = instancePk(it, today);
    const key = instanceKey(it, pk);
    if (state.records[key]) throw new Error('Already done');
    addRecord(state, it, { id: key, status: 'done', day: today, pk, at, value: v });
    return;
  }
  if (it.status !== 'active') throw new Error('Not active');
  if (it.kind === 'task' && it.level === 'day' && it.period !== today) throw new Error('This day is closed');
  if (it.kind === 'task' && it.level !== 'day' && it.period !== periodKey(it.level, today)) throw new Error('This period is closed');
  it.status = 'done';
  it.doneAt = at;
  it.doneDay = today;
  const rec = addRecord(state, it, { status: it.kind === 'sub' ? 'subdone' : (it.kind === 'goal' ? 'goaldone' : 'done'), day: today, pk: it.period, at, value: v });
  it.doneRec = rec.id;
  if (it.kind === 'sub' || it.kind === 'goal') cascadeParentClosed(state, it, today, false);
  if (it.kind === 'task' && it.calEventId) queueCal(state, { op: 'upsert', itemId: it.id });
}

// Mark a task done on an earlier day (e.g. "I actually did this yesterday"), at `time` (HH:MM) that day.
// A one-off task moves back to that day; anything recording it as not done / moved that day is replaced.
export function doneOnDay(state, id, day, time, now = new Date()) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  const today = dayKey(now);
  if (it.kind !== 'task' || it.src) throw new Error('Only your own tasks can be marked done on another day');
  if (!day || day >= today) throw new Error('Pick an earlier day');
  if (day < addDays(today, -7)) throw new Error('Only the last 7 days');
  if (!/^\d\d:\d\d$/.test(time || '')) throw new Error('Pick a time');
  const [hh, mm] = time.split(':').map(Number);
  const when = new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), hh, mm);
  const at = when.toISOString();
  if (it.metric) throw new Error('Tasks that record a number can only be checked off on their day');
  const v = null;
  const clearDay = () => {
    for (const r of Object.values(state.records)) {
      if (r.itemId === it.id && r.day === day && ['missed', 'moved', 'planmissed', 'rolled'].includes(r.status)) {
        if (r.status === 'moved' && it.carried) it.carried--;
        removeRecord(state, r.id);
      }
    }
    state.prompts = state.prompts.filter(p => !(p.itemId === it.id && p.day === day));
  };
  if (it.recur) {
    if (it.level === 'day' && !isDueOn(it, day)) throw new Error('It wasn’t due that day');
    const pk = instancePk(it, day);
    const key = instanceKey(it, pk);
    const old = state.records[key];
    if (old && old.status === 'done') throw new Error('Already done');
    clearDay();
    if (state.records[key]) removeRecord(state, key);
    addRecord(state, it, { id: key, status: 'done', day, pk, at, time, value: v });
    return it;
  }
  if (it.status !== 'active') throw new Error('Not active');
  if (it.level !== 'day' && periodKey(it.level, day) !== it.period) throw new Error('It wasn’t in that ' + it.level);
  clearDay();
  if (it.level === 'day') {
    it.period = day;
    if (it.sched) { it.sched = { ...it.sched, date: day }; if (it.calEventId) queueCal(state, { op: 'upsert', itemId: it.id }); }
  }
  if (it.plan) delete it.plan;
  it.status = 'done';
  it.doneAt = at;
  it.doneDay = day;
  const rec = addRecord(state, it, { status: 'done', day, pk: it.period, at, time, value: v });
  it.doneRec = rec.id;
  return it;
}

// Undo a check-off made today
export function uncheck(state, id, now = new Date()) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  const today = dayKey(now);
  if (it.kind === 'task' && it.recur) {
    const key = instanceKey(it, instancePk(it, today));
    const rec = state.records[key];
    if (!rec || rec.day !== today) throw new Error('Only today\'s check-offs can be undone');
    removeRecord(state, key);
    return;
  }
  if (it.status !== 'done' || it.doneDay !== today) throw new Error('Only today\'s check-offs can be undone');
  removeRecord(state, it.doneRec);
  it.status = 'active';
  delete it.doneAt; delete it.doneDay; delete it.doneRec;
  if (it.kind === 'sub' || it.kind === 'goal') {
    // restore recurring tasks ended today by this completion
    for (const d of descendants(state, it.id)) {
      if (d.recur && d.endedDay === today && d.endedBy === it.id) { d.status = 'active'; delete d.endedDay; delete d.endedBy; }
    }
  }
  if (it.kind === 'task' && it.calEventId) queueCal(state, { op: 'upsert', itemId: it.id });
}

// Correct a metric value on an existing done record (any day)
export function correctMetric(state, recId, value) {
  const rec = state.records[recId];
  if (!rec || rec.status !== 'done' || rec.value === null || rec.value === undefined) throw new Error('No metric on this record');
  if (value === '' || isNaN(+value)) throw new Error('Enter a number');
  rec.value = +value;
  markDirty(state, rec);
}

// ---------- drop / delete ----------

// When a goal/sub/trait finishes, is dropped, or ends.
function cascadeParentClosed(state, p, today, dropping) {
  for (const c of children(state, p.id)) {
    if (c.kind === 'sub') {
      if (dropping && c.status === 'active') dropItem(state, c.id, today, true);
      continue;
    }
    if (c.kind === 'task') {
      if (c.recur && c.status === 'active' && c.recurEnd && c.recurEnd.type === 'parent') {
        c.status = 'ended'; c.endedDay = today; c.endedBy = p.id;
        if (c.calEventId) queueCal(state, { op: 'delete', itemId: c.id, eventId: c.calEventId });
      } else if (dropping || p.kind === 'trait') {
        // becomes standalone (future records go to the Tasks tab)
        if (c.status === 'active') c.parentId = null;
      }
    }
  }
}

export function dropItem(state, id, today, cascade = false) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  if (it.status !== 'active') return;
  it.status = 'dropped';
  it.closedDay = today;
  if (it.recur) {
    it.endedDay = today;
    addRecord(state, it, { status: 'dropped', day: today, pk: null });
  } else {
    addRecord(state, it, { status: 'dropped', day: today, pk: it.period });
  }
  if (it.kind === 'goal' || it.kind === 'sub') cascadeParentClosed(state, it, today, true);
  if (it.calEventId) queueCal(state, { op: 'delete', itemId: it.id, eventId: it.calEventId });
}

// Delete = mistake: removes item and its records. Goals/subs delete their subtree.
export function deleteItem(state, id) {
  const it = state.items[id];
  if (!it) return [];
  const victims = [it];
  if (it.kind === 'goal' || it.kind === 'sub' || it.kind === 'trait') victims.push(...descendants(state, id));
  const ids = new Set(victims.map(v => v.id));
  for (const r of Object.values(state.records)) if (ids.has(r.itemId)) removeRecord(state, r.id);
  for (const v of victims) {
    if (v.calEventId) queueCal(state, { op: 'delete', itemId: v.id, eventId: v.calEventId });
    delete state.items[v.id];
  }
  state.prompts = state.prompts.filter(p => !ids.has(p.itemId));
  if (it.kind === 'goal') state.dirty[`deletedTab|${it.id}`] = it.title;
  else if (it.kind === 'sub') { const g = rootGoal(state, it); if (g) state.dirty[`layout|${g.id}`] = true; }
  if (it.kind === 'trait') state.dirty[`traits|${it.id}`] = true;
  return victims;
}

// ---------- period closing / review ----------

// Close every period that ended before `today`. Applies automatic outcomes,
// queues prompts for decisions. Idempotent.
export function closeThrough(state, now = new Date()) {
  const today = dayKey(now);
  let d = addDays(state.meta.lastClosed, 1);
  let guard = 0;
  while (d < today && guard++ < 4000) {
    closeDay(state, d);
    if (isWeekEnd(d)) closeWeek(state, periodKey('week', d), d);
    if (isQuarterEnd(d)) closeQuarter(state, periodKey('quarter', d), d);
    if (isYearEnd(d)) closeYear(state, yearKey(d), d);
    state.meta.lastClosed = d;
    d = addDays(d, 1);
  }
  // expired waiting gets
  for (const it of Object.values(state.items)) {
    if (it.kind === 'get' && it.level === 'waiting' && it.status === 'active' && it.waitUntil && it.waitUntil <= today) {
      addPrompt(state, { type: 'wait', itemId: it.id, day: today });
    }
  }
  return state.prompts;
}

function addPrompt(state, p) {
  if (state.prompts.some(x => x.type === p.type && x.itemId === p.itemId && x.pk === p.pk)) return;
  state.prompts.push({ id: uid(), ...p });
}

function closeDay(state, d) {
  if (state.order) delete state.order[d];
  for (const it of Object.values(state.items)) {
    // planned onto this day but not done: recorded on the sheet only (the app keeps it open)
    if (it.plan && it.plan.day === d && isPlannable(it) && !it.plan.missed) {
      const open = it.kind === 'task' && it.recur
        ? (it.status === 'active' || (it.endedDay && it.endedDay > d)) && !(it.plan.pk && instanceRecord(state, it, it.plan.pk) && instanceRecord(state, it, it.plan.pk).day <= d)
        : (it.status === 'active' || (it.status === 'done' && it.doneDay > d) || (it.status === 'dropped' && it.closedDay > d));
      if (open) { addRecord(state, it, { status: 'planmissed', day: d, pk: it.plan.pk || it.period }); it.plan.missed = true; }
    }
    if (it.kind === 'task' && it.level === 'day') {
      if (it.recur) {
        // isDueOn already excludes days on/after endedDay (dropped/ended items)
        if (isDueOn(it, d) && !instanceRecord(state, it, d)) {
          addRecord(state, it, { id: instanceKey(it, d), status: 'missed', day: d, pk: d });
        }
        if (it.status === 'active' && it.recurEnd && it.recurEnd.type === 'date' && it.recurEnd.date && it.recurEnd.date <= d) {
          it.status = 'ended'; it.endedDay = addDays(d, 1);
        }
      } else if (it.src) {
        if (it.period === d && it.status === 'active') {
          it.status = 'closed';
          addRecord(state, it, { status: 'missed', day: d, pk: d });
        }
      } else if (it.period === d && it.status === 'active') {
        addPrompt(state, { type: 'task', itemId: it.id, pk: d, day: d });
      }
    }
    if (it.kind === 'get' && it.level === 'today' && it.period === d && it.status === 'active') {
      addPrompt(state, { type: 'get', itemId: it.id, pk: d, day: d });
    }
  }
}

function closeWeek(state, wk, endDay) {
  for (const it of Object.values(state.items)) {
    if (it.kind === 'task' && it.level === 'week') {
      if (it.recur) {
        if (isDueInPeriod(it, wk) && !instanceRecord(state, it, wk)) {
          addRecord(state, it, { id: instanceKey(it, wk), status: 'missed', day: endDay, pk: wk });
        }
      } else if (it.period === wk && it.status === 'active') {
        addPrompt(state, { type: 'task', itemId: it.id, pk: wk, day: endDay });
      }
      endByDate(it, endDay);
    }
    if (it.kind === 'sub' && it.level === 'week' && it.period === wk && it.status === 'active') {
      const np = nextPeriod('week', wk);
      addRecord(state, it, { status: 'rolled', day: endDay, pk: wk, movedTo: periodLabel('week', np) });
      it.period = np;
      it.carried = (it.carried || 0) + 1;
    }
    if (it.kind === 'trait' && it.period === wk && it.status === 'active') {
      addPrompt(state, { type: 'trait', itemId: it.id, pk: wk, day: endDay });
    }
    if (it.kind === 'get' && it.level === 'week' && it.period === wk && it.status === 'active') {
      addPrompt(state, { type: 'get', itemId: it.id, pk: wk, day: endDay });
    }
  }
}

function closeQuarter(state, qk, endDay) {
  for (const it of Object.values(state.items)) {
    if (it.kind === 'task' && it.level === 'quarter') {
      if (it.recur) {
        if (isDueInPeriod(it, qk) && !instanceRecord(state, it, qk)) {
          addRecord(state, it, { id: instanceKey(it, qk), status: 'missed', day: endDay, pk: qk });
        }
      } else if (it.period === qk && it.status === 'active') {
        addPrompt(state, { type: 'task', itemId: it.id, pk: qk, day: endDay });
      }
      endByDate(it, endDay);
    }
    if (it.kind === 'sub' && it.level === 'quarter' && it.period === qk && it.status === 'active') {
      const np = nextPeriod('quarter', qk);
      addRecord(state, it, { status: 'rolled', day: endDay, pk: qk, movedTo: periodLabel('quarter', np) });
      it.period = np;
      it.carried = (it.carried || 0) + 1;
    }
  }
}

// Weekly/quarterly recurring tasks whose end date has passed stop after this period.
function endByDate(it, endDay) {
  if (it.recur && it.status === 'active' && it.recurEnd && it.recurEnd.type === 'date' && it.recurEnd.date && it.recurEnd.date <= endDay) {
    it.status = 'ended';
    it.endedDay = addDays(endDay, 1);
  }
}

function closeYear(state, yk, endDay) {
  for (const it of Object.values(state.items)) {
    if (it.kind === 'goal' && it.period === yk && it.status === 'active') {
      addPrompt(state, { type: 'goal', itemId: it.id, pk: yk, day: endDay });
    }
  }
}

// Choices available for a prompt (labels relative to today)
export function promptChoices(state, p) {
  const it = state.items[p.itemId];
  if (!it) return [];
  if (p.type === 'task') {
    if (it.level === 'day') return [['today', 'Today'], ['week', 'This week'], ['quarter', 'This quarter'], ['drop', 'Drop']];
    if (it.level === 'week') return [['week', 'This week'], ['quarter', 'This quarter'], ['drop', 'Drop']];
    return [['quarter', 'This quarter'], ['drop', 'Drop']];
  }
  if (p.type === 'get') {
    if (it.level === 'today') return [['today', 'Today'], ['week', 'This week'], ['waiting', 'Waiting'], ['drop', 'Drop']];
    return [['week', 'This week'], ['waiting', 'Waiting'], ['drop', 'Drop']];
  }
  if (p.type === 'wait') return [['today', 'Get today'], ['week', 'This week'], ['waiting', 'Wait longer'], ['no', 'No']];
  if (p.type === 'trait') return [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']];
  if (p.type === 'goal') return [['keep', 'Keep'], ['drop', 'Drop']];
  return [];
}

const DEST_LABEL = { today: 'Today', week: 'Week', quarter: 'Quarter', waiting: 'Waiting' };

// Apply a decision. `waitDays` required for waiting choices.
export function resolvePrompt(state, promptId, choice, now = new Date(), waitDays = null) {
  const idx = state.prompts.findIndex(p => p.id === promptId);
  if (idx < 0) throw new Error('Prompt not found');
  const p = state.prompts[idx];
  const it = state.items[p.itemId];
  const today = dayKey(now);
  if (!it) { state.prompts.splice(idx, 1); return; }
  const valid = promptChoices(state, p).map(c => c[0]);
  if (!valid.includes(choice)) throw new Error('Invalid choice');

  if (p.type === 'task' || p.type === 'get' || p.type === 'wait') {
    if (choice === 'drop') {
      dropItem(state, it.id, p.day);
    } else if (choice === 'no') {
      it.status = 'dropped'; it.closedDay = today;
      addRecord(state, it, { status: 'decided', day: today, pk: null });
    } else {
      if (choice === 'waiting' && !(waitDays > 0)) throw new Error('Pick how long to wait');
      const fromDay = p.type === 'wait' ? today : p.day;
      it.carried = (it.carried || 0) + (p.type === 'wait' ? 0 : 1);
      addRecord(state, it, {
        status: p.type === 'wait' ? (choice === 'waiting' ? 'waitlonger' : 'moved') : 'moved',
        day: fromDay, pk: it.period,
        movedTo: choice === 'waiting' ? `Waiting until ${addDays(today, waitDays)}` : DEST_LABEL[choice],
        ...(it.sched && it.sched.time && it.sched.date === fromDay ? { time: it.sched.time, dur: it.sched.dur || null } : {}),
      });
      // move
      delete it.plan;
      if (it.kind === 'task') {
        it.level = choice === 'today' ? 'day' : choice;
        it.period = periodKey(it.level, today);
        // parent must still be valid for the new level and active
        const par = parent(state, it);
        if (par && (par.status !== 'active' || !validParent(state, 'task', it.level, par.id))) it.parentId = null;
        if (it.sched) {
          it.sched = null;
          if (it.calEventId) queueCal(state, { op: 'delete', itemId: it.id, eventId: it.calEventId });
          it.calEventId = null;
        }
      } else {
        it.level = choice;
        if (choice === 'today') it.period = today;
        else if (choice === 'week') it.period = periodKey('week', today);
        else { it.period = null; it.waitUntil = addDays(today, waitDays); it.waitedSince = it.waitedSince || today; }
      }
    }
  } else if (p.type === 'trait') {
    const rating = +choice;
    it.status = 'closed';
    it.rating = rating;
    it.closedDay = today;
    state.dirty[`traits|${it.id}`] = true;
    cascadeParentClosed(state, it, today, false);
  } else if (p.type === 'goal') {
    if (choice === 'drop') dropItem(state, it.id, p.day);
    else {
      const ny = String(+p.pk + 1);
      addRecord(state, it, { status: 'kept', day: p.day, pk: p.pk, movedTo: ny });
      it.period = ny < yearKey(today) ? yearKey(today) : ny;
      it.carried = (it.carried || 0) + 1;
    }
  }
  state.prompts.splice(idx, 1);
}

// ---------- times (drag onto the day timeline) ----------

// Give a task a clock time on `day` (it then shows on the timeline and goes to Google Calendar).
// Repeating daily tasks get that time on every day they repeat.
export function setTime(state, id, day, time, now = new Date(), dur = null) {
  const it = state.items[id];
  if (!it) throw new Error('Not found');
  if (it.src) throw new Error('Calendar events are moved in Google Calendar');
  if (it.kind === 'sub') throw new Error('Sub-goals don’t take a time — they stay in Anytime');
  if (it.kind !== 'task') throw new Error('Only tasks can have a time');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time || '')) throw new Error('Pick a time');
  const today = dayKey(now);
  if (day < today) throw new Error('Pick today or a later day');
  if (it.status !== 'active') throw new Error('This task is finished');
  const d = dur || (it.sched && it.sched.dur) || 30;
  if (it.recur) {
    if (it.level !== 'day') throw new Error('Repeating weekly or quarterly tasks: edit them to set a time');
    // series starts on the first day it's due from today (keeps every-N-days in step with the calendar)
    const probe = { ...it, sched: null };
    let start = today;
    for (let i = 0; i < 400; i++) { const k = addDays(today, i); if (isDueOn(probe, k)) { start = k; break; } }
    if (it.recur.type === 'everyN') it.recur = { ...it.recur, anchor: start };
    return editItem(state, id, { sched: { date: start, time, dur: d } });
  }
  if (it.level === 'day' && it.period !== day) throw new Error('Move it to that day first');
  if (it.plan) delete it.plan;
  return editItem(state, id, { sched: { date: day, time, dur: d } });
}

export function clearTime(state, id) {
  const it = state.items[id];
  if (!it || !it.sched) return it;
  return editItem(state, id, { sched: null });
}

// ---------- reminders (Google Calendar) ----------

export const REMIND_DEFAULTS = { on: true, every: 3, from: '09:00', to: '21:00', before: 10 };
export const remindSettings = state => ({ ...REMIND_DEFAULTS, ...((state.meta && state.meta.remind) || {}) });

const hm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// Untimed, not-done items on a day's list (tasks and planned sub-goals). Calendar imports and
// timed tasks are left out: their own calendar alerts cover them.
export function nagItems(state, day) {
  const seen = new Set(), out = [];
  for (const it of [...tasksForDay(state, day), ...plannedFor(state, day)]) {
    if (seen.has(it.id)) continue; seen.add(it.id);
    if (it.src || it.time || (it.sched && it.sched.time)) continue;
    const done = it.kind === 'sub' ? it.status === 'done' : isDoneOn(state, it, day);
    if (!done) out.push(it);
  }
  return sortByDayOrder(state, day, out);
}

// Reminder events for `days` days from today: every N hours between from..to while anything is left.
// Future days only know about what's planned now (repeating tasks, moved/planned items).
export function nagPlan(state, now = new Date(), days = 3) {
  const cfg = remindSettings(state);
  const today = dayKey(now);
  const out = [];
  if (!cfg.on) return out;
  const step = Math.max(1, Math.min(12, cfg.every | 0)) * 60;
  const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  for (let i = 0; i < days; i++) {
    const day = addDays(today, i);
    const items = nagItems(state, day);
    if (!items.length) continue;
    const names = items.map(it => it.title);
    let title = `${names.length} to do: ${names.join(', ')}`;
    if (title.length > 90) title = title.slice(0, 88).replace(/[,\s]+[^,]*$/, '') + '…';
    const desc = names.map(n => '☐ ' + n).join('\n') + '\n\nOpen Life Track to check them off.';
    for (let m = toMin(cfg.from); m <= toMin(cfg.to); m += step) {
      const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      if (day === today && time <= hm(now)) continue;
      out.push({ day, time, title, desc });
    }
  }
  return out;
}

// ---------- progress ----------

// Manual progress: each yearly goal has {start, target, unit}; once a day you record where you are.
export function checkTrack(t) {
  const start = Number(t.start), target = Number(t.target);
  if (t.start === '' || t.start === null || t.start === undefined || !isFinite(start)) throw new Error('Enter a starting number');
  if (t.target === '' || t.target === null || t.target === undefined || !isFinite(target)) throw new Error('Enter a target number');
  if (start === target) throw new Error('Start and target must be different');
  return { start, target, unit: String(t.unit || '').trim().slice(0, 20) };
}

export function progressPct(track, value) {
  if (!track || typeof value !== 'number' || !isFinite(value)) return 0;
  const p = (value - track.start) / (track.target - track.start) * 100;
  return Math.max(0, Math.min(100, Math.round(p)));
}

const fmtNum = v => (typeof v === 'number' ? String(Math.round(v * 100) / 100) : '');
export const progressId = (goalId, day) => `prog:${goalId}:${day}`;

// Record (or overwrite) a goal's progress value for a day. value null/'' removes that day's entry.
export function recordProgress(state, goalId, day, value, now = new Date()) {
  const g = state.items[goalId];
  if (!g || g.kind !== 'goal') throw new Error('Not a goal');
  if (!g.track) throw new Error('Set a start and target first');
  if (day > dayKey(now)) throw new Error('Can’t record the future');
  const id = progressId(goalId, day);
  if (value === null || value === '' || value === undefined) { removeRecord(state, id); return null; }
  const v = Number(value);
  if (!isFinite(v)) throw new Error('Enter a number');
  const rec = addRecord(state, g, { id, status: 'progress', day, pk: day, value: v, unit: g.track.unit,
    pct: progressPct(g.track, v), at: now.toISOString(), loc: { tab: g.id, col: 'progress' } });
  return rec;
}

export function progressSeries(state, goalId) {
  return Object.values(state.records)
    .filter(r => r.itemId === goalId && r.status === 'progress')
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(r => ({ day: r.day, value: r.value, pct: r.pct, recId: r.id, at: r.at }));
}

// Goals that still need a progress entry for `day` (active yearly goals with a start/target, existing that day).
export function progressDue(state, day) {
  return Object.values(state.items)
    .filter(g => g.kind === 'goal' && g.track && g.createdDay <= day &&
      (g.status === 'active' || ((g.doneDay || g.closedDay) && (g.doneDay || g.closedDay) > day)) &&
      !state.records[progressId(g.id, day)])
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function skipProgress(state, day) {
  state.meta.progressSkipped = { ...(state.meta.progressSkipped || {}), [day]: true };
  // keep the list short
  const keys = Object.keys(state.meta.progressSkipped).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 14))) delete state.meta.progressSkipped[k];
}

export const progressSkipped = (state, day) => !!(state.meta.progressSkipped || {})[day];

// What the goal shows: manual progress (latest entry) + a tally of tasks done for it this year.
export function goalProgress(state, goalId, year) {
  const g = state.items[goalId];
  if (!g) return { pct: 0, value: null, day: null, track: null, tasksDone: 0 };
  const series = progressSeries(state, goalId);
  const last = series[series.length - 1] || null;
  let tasksDone = 0;
  const yStart = `${year}-01-01`, yEnd = `${year}-12-31`;
  for (const r of Object.values(state.records)) {
    if (r.goalId === goalId && r.kind === 'task' && r.status === 'done' && r.day >= yStart && r.day <= yEnd) tasksDone++;
  }
  return { pct: last && g.track ? progressPct(g.track, last.value) : 0, value: last ? last.value : null, day: last ? last.day : null, track: g.track || null, tasksDone };
}

// Records for a trait's week (for review + Traits tab)
export function traitSummary(state, traitId) {
  const t = state.items[traitId];
  const recs = Object.values(state.records)
    .filter(r => r.loc && r.loc.tab === 'traits' && r.loc.col === traitId && r.kind === 'task')
    .sort((a, b) => (a.day + (a.at || '')).localeCompare(b.day + (b.at || '')));
  const done = recs.filter(r => r.status === 'done').length;
  const counted = recs.filter(r => ['done', 'missed', 'dropped'].includes(r.status)).length;
  return { trait: t, recs, done, counted, pct: counted ? Math.round(done / counted * 100) : 0 };
}

// Metric series for a task: [{day, value, recId}]
export function metricSeries(state, itemId) {
  return Object.values(state.records)
    .filter(r => r.itemId === itemId && r.status === 'done' && typeof r.value === 'number')
    .sort((a, b) => (a.day + (a.at || '')).localeCompare(b.day + (b.at || '')))
    .map(r => ({ day: r.day, value: r.value, recId: r.id, at: r.at }));
}

// ---------- sheet text ----------

export function recordLine(r) {
  const t = r.at ? timeLabel(new Date(r.at)) : '';
  const carried = r.carried ? ` (carried ${r.carried})` : '';
  switch (r.status) {
    case 'done': return `${r.title} ✓ ${typeof r.value === 'number' ? `${r.value}${r.unit ? ' ' + r.unit : ''} ` : ''}${t}`.trim();
    case 'missed': return `${r.title} ✗`;
    case 'planmissed': return `${r.title} ✗ (planned)`;
    case 'progress': return `${fmtNum(r.value)}${r.unit ? ' ' + r.unit : ''}${typeof r.pct === 'number' ? ` · ${r.pct}%` : ''}`;
    case 'dropped': return `${r.title} — Dropped`;
    case 'moved': return `${r.title} — Moved → ${r.movedTo}${carried}`;
    case 'waitlonger': return `${r.title} — ${r.movedTo}`;
    case 'rolled': return `${r.title} — Rolled over → ${r.movedTo}`;
    case 'subdone': return `★ ${r.title} — Done ${t}`.trim();
    case 'goaldone': return `★ ${r.title} — Goal done ${t}`.trim();
    case 'kept': return `${r.title} — Kept for ${r.movedTo}`;
    case 'decided': return `${r.title} — Decided against`;
    default: return r.title;
  }
}

export function cellText(state, tab, day, col) {
  return Object.values(state.records)
    .filter(r => r.loc && r.loc.tab === tab && r.loc.col === col && r.day === day)
    .sort((a, b) => ((a.at || '') + a.id).localeCompare((b.at || '') + b.id))
    .map(recordLine).join('\n');
}

// Goal tab layout: columns + banner groups. Keeps every non-deleted sub.
export function goalLayout(state, goalId) {
  const subs = descendants(state, goalId).filter(s => s.kind === 'sub')
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const cols = [{ key: 'date', name: 'Date', banner: '' }, { key: 'progress', name: 'Progress', banner: '' }, { key: 'direct', name: 'Direct', banner: '' }];
  for (const q of subs.filter(s => s.level === 'quarter')) {
    cols.push({ key: 'q:' + q.id, name: '(direct)', banner: q.title, group: q.id });
    for (const w of subs.filter(s => s.level === 'week' && s.parentId === q.id)) {
      cols.push({ key: 'w:' + w.id, name: w.title, banner: q.title, group: q.id });
    }
  }
  for (const w of subs.filter(s => s.level === 'week' && s.parentId === goalId)) {
    cols.push({ key: 'w:' + w.id, name: w.title, banner: '' });
  }
  return cols;
}

export function traitRow(state, traitId) {
  const s = traitSummary(state, traitId);
  const t = s.trait;
  if (!t) return null;
  return [
    periodLabel('week', t.period),
    t.title,
    t.rating ? String(t.rating) : '',
    s.counted ? `${s.pct}%` : '',
    s.recs.map(r => `${r.day.slice(5)} ${recordLine(r)}`).join('\n'),
  ];
}

// ---------- calendar import / read-back ----------

function hashStr(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// evts: [{calId, id, title, allDay, startDay, endDay(exclusive), start(ISO), end(ISO)}]
// Imported tasks for days in [max(fromDay,today) .. toDay] are replaced by what the calendar says.
export function importEvents(state, evts, fromDay, toDay, now = new Date()) {
  const today = dayKey(now);
  const lo = fromDay > today ? fromDay : today;
  const want = new Map();
  for (const e of evts) {
    let first, last, time = null, endTime = null;
    if (e.allDay) {
      first = e.startDay; last = addDays(e.endDay, -1);
    } else {
      const s = new Date(e.start), en = new Date(e.end);
      first = dayKey(s);
      last = dayKey(new Date(Math.max(+s, +en - 1)));
      time = hhmm(s); endTime = hhmm(en);
    }
    for (let d = first < lo ? lo : first, n = 0; d <= last && d <= toDay && n < 60; d = addDays(d, 1), n++) {
      const key = `${e.calId}|${e.id}|${e.start || e.startDay}|${d}`;
      want.set('cal' + hashStr(key), {
        title: e.title || '(no title)', day: d,
        time: d === first ? time : null, endTime: d === last ? endTime : null,
        src: { calId: e.calId, eventId: e.id, day: d },
      });
    }
  }
  let added = 0, removed = 0, changed = 0;
  for (const it of Object.values(state.items)) {
    if (!it.src || it.period < lo || it.period > toDay) continue;
    if (!want.has(it.id)) {
      if (it.status === 'active') { delete state.items[it.id]; removed++; }
      continue;
    }
    const w = want.get(it.id);
    if (it.status === 'active' && (it.title !== w.title || it.time !== w.time || it.endTime !== w.endTime)) {
      it.title = w.title; it.time = w.time; it.endTime = w.endTime; changed++;
    }
    want.delete(it.id);
  }
  for (const [id, w] of want) {
    const it = {
      id, kind: 'task', level: 'day', title: w.title, parentId: null, status: 'active',
      createdDay: today, createdAt: now.toISOString(), carried: 0, recur: null, recurEnd: null,
      metric: null, sched: null, src: w.src, time: w.time, endTime: w.endTime, period: w.day, note: '',
    };
    state.items[id] = it;
    added++;
  }
  return { added, removed, changed };
}

// Events on the app's Goals calendar (one-off only): reflect drags / deletions made in Google.
// evts: [{id, start(ISO), end(ISO)}], fetched for [fromDay..toDay]
export function readbackGoalEvents(state, evts, fromDay, toDay, now = new Date()) {
  const today = dayKey(now);
  const byId = new Map(evts.map(e => [e.id, e]));
  let moved = 0, cleared = 0;
  for (const it of Object.values(state.items)) {
    if (it.kind !== 'task' || it.recur || !it.calEventId || !it.sched || it.status !== 'active') continue;
    if (state.calOps.some(o => o.itemId === it.id)) continue; // local change pending: app wins
    if (it.sched.date < fromDay || it.sched.date > toDay) continue;
    const e = byId.get(it.calEventId);
    if (!e) { it.sched = null; it.calEventId = null; cleared++; continue; }
    const s = new Date(e.start), en = new Date(e.end);
    const date = dayKey(s), time = hhmm(s), dur = Math.max(5, Math.round((en - s) / 60000));
    if (date === it.sched.date && time === it.sched.time && dur === it.sched.dur) continue;
    if (date < today) continue; // can't move into a closed day
    it.sched = { date, time, dur };
    const np = periodKey(it.level, date);
    if (np >= periodKey(it.level, today)) it.period = np;
    moved++;
  }
  return { moved, cleared };
}
