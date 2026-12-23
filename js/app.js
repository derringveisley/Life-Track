import * as C from './core.js';
import * as D from './dates.js';
import * as S from './sync.js';
import { loadState, saveState, requestPersistence, getSetting, setSetting } from './store.js';

// ---------------- state ----------------
let state = null;
let conn = getSetting('conn');           // { url, secret, sheetUrl, sheetName }
const APP_VERSION = 'v22';
let ui = getSetting('ui', { listTab: 'tasks' });
if (!['day', 'week', 'month'].includes(ui.schedLevel)) ui.schedLevel = ui.schedLevel === 'quarter' ? 'month' : 'day';
if (!['tasks', 'gets'].includes(ui.listTab)) ui.listTab = 'tasks';
let viewDay = null;                      // day shown on Plan (null = today)
let sync = { status: conn ? 'idle' : 'off', msg: '', at: null, busy: false };
let reviewDeferredOn = null;             // day the user tapped "Later"
let lastDay = null;

const $ = s => document.querySelector(s);
const now = () => new Date();
const today = () => D.dayKey(now());

// Element builder: never uses innerHTML for data.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'text') el.textContent = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const svgEl = (tag, attrs) => { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v); return el; };

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------- persistence + sync ----------------
let saving = Promise.resolve();
function save() { saving = saving.then(() => saveState(state)).catch(e => toast('Could not save: ' + e.message)); return saving; }

function commit() { save(); render(); scheduleSync(); }

function act(fn) {
  try { const r = fn(); commit(); return r; }
  catch (e) { toast(e.message); return undefined; }
}

let syncTimer = null;
function scheduleSync(delay = 2500) {
  if (!conn) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

async function runSync() {
  if (!conn || sync.busy) return;
  if (!navigator.onLine) { setSync('offline', 'Offline — will sync later'); return; }
  sync.busy = true;
  setSync('busy', 'Syncing…');
  try {
    const sum = await S.syncOnce(state, conn, now());
    if (state.sheet && state.sheet.url && conn.sheetUrl !== state.sheet.url) { conn.sheetUrl = state.sheet.url; setSetting('conn', conn); }
    await save();
    sync.at = new Date();
    setSync(sum.errors ? 'err' : 'ok', sum.errors ? 'Some items didn’t sync: ' + sum.errors[0] : 'Synced');
    render();
  } catch (e) {
    const m = String(e.message || e);
    if (/unauthorized|not paired/.test(m)) setSync('err', 'Sheet disconnected — reconnect in Settings');
    else setSync('err', navigator.onLine ? 'Sync failed — will retry' : 'Offline — will sync later');
    scheduleSync(60000);
  } finally {
    sync.busy = false;
  }
}

function setSync(status, msg) {
  sync.status = status; sync.msg = msg;
  const b = $('#syncBtn');
  const label = { off: 'Not connected', idle: 'Ready', busy: 'Syncing…', ok: 'Synced', err: 'Sync issue', offline: 'Offline' }[status];
  b.className = 'sync ' + status;
  b.querySelector('.sync-msg').textContent = status === 'err' ? 'Sync issue' : status === 'offline' ? 'Offline' : '';
  b.setAttribute('aria-label', 'Sync: ' + (msg || label));
  b.title = msg || label;
}

// ---------------- labels ----------------
const DOWS = D.DOW_SHORT;
const ordinal = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
const listJoin = a => a.length < 3 ? a.join(' and ') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
function repeatLabel(it) {
  const r = it.recur;
  if (!r) return '';
  if (r.type === 'weekdays') {
    const d = [...r.days].sort();
    if (d.length === 7) return 'Every day';
    if (d.join() === '1,2,3,4,5') return 'Weekdays';
    if (d.join() === '0,6') return 'Weekends';
    return d.map(x => DOWS[x]).join(', ');
  }
  if (r.type === 'monthdays') return 'Monthly on the ' + listJoin(r.days.map(ordinal));
  if (r.type === 'everyN') return r.n === 1 ? 'Every day' : `Every ${r.n} days`;
  if (r.type === 'weekly') return 'Every week';
  if (r.type === 'quarterly') return 'Every quarter';
  return '';
}

function chain(it) {
  const parts = [];
  let p = C.parent(state, it), guard = 0;
  while (p && guard++ < 6) { parts.unshift(p); p = C.parent(state, p); }
  return parts;
}

function chainTag(it) {
  const parts = chain(it);
  if (!parts.length) return null;
  if (parts[0].kind === 'trait') return h('span', { class: 'tag trait' }, '✦ ', parts[0].title);
  return h('span', { class: 'tag goal' }, '◆ ', parts.map(p => p.title).join(' › '));
}

const kindName = { goal: 'Goal', sub: 'Sub-goal', trait: 'Trait', task: 'Task', get: 'Get' };
const levelName = { year: 'Yearly', quarter: 'Quarterly', week: 'Weekly', day: 'Daily', today: 'Today', waiting: 'Waiting' };

function parentLabel(p) {
  if (p.kind === 'goal') return `Goal: ${p.title}`;
  if (p.kind === 'trait') return `Trait: ${p.title}`;
  return `${p.level === 'quarter' ? 'Quarterly' : 'Weekly'}: ${p.title}`;
}

// ---------------- rows ----------------
function doneRecordToday(it, day) {
  if (it.recur) return C.instanceRecord(state, it, C.instancePk(it, day));
  return it.doneRec ? state.records[it.doneRec] : null;
}

function reschedBox(it, day) {
  if (day < today() || !C.rescheduleLevels(state, it).length) return null;
  if (it.kind === 'task' && C.isDoneOn(state, it, day)) return null;
  const b = h('button', { class: 'resched', type: 'button', 'aria-label': 'Reschedule ' + it.title, title: 'Reschedule', onclick: () => openReschedule(it) });
  const svg = svgEl('svg', { viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M5 12h12m-4.5-4.5L17 12l-4.5 4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  b.append(svg);
  return b;
}

function taskTime(it) { return it.time || (it.sched && it.sched.time) || null; }

function taskRow(it, day = today(), opts = {}) {
  const done = C.isDoneOn(state, it, day);
  const rec = done ? doneRecordToday(it, day) : null;
  const meta = [];
  if (opts.showTime === false) { /* time column shown separately */ }
  if (rec && rec.at) meta.push(h('span', null, '✓ ', D.timeLabel(new Date(rec.at)), typeof rec.value === 'number' ? ` · ${rec.value}${rec.unit ? ' ' + rec.unit : ''}` : ''));
  if (it.src) meta.push(h('span', { class: 'tag cal' }, 'Calendar'));
  if (it.recur) meta.push(h('span', null, '↻ ', repeatLabel(it)));
  if (it.metric && !done) meta.push(h('span', null, '# ', it.metric.label || 'value', it.metric.unit ? ` (${it.metric.unit})` : ''));
  if (it.level !== 'day' && opts.context === 'today' && (it.sched || opts.plannedHere || isPlannedOn(it, day))) meta.push(h('span', null, levelName[it.level] + ' task'));
  if (opts.planTag && it.plan && it.plan.day >= today() && !done) meta.push(h('span', null, '📌 ' + D.dayLabel(it.plan.day)));
  if (it.carried) meta.push(h('span', null, `Carried ${it.carried}×`));
  const tag = opts.hideChain ? null : chainTag(it);
  if (tag) meta.push(tag);
  const t = taskTime(it);
  return h('li', { class: 'row' + (done ? ' done' : ''), 'data-id': it.id },
    h('button', {
      class: 'check' + (done ? ' on' : ''), type: 'button', 'aria-pressed': done ? 'true' : 'false',
      'aria-label': (done ? 'Undo ' : 'Complete ') + it.title,
      onclick: () => toggleTask(it, day, done),
    }),
    opts.timeCol ? h('span', { class: 'time' }, t ? D.hhmmLabel(t) : '') : null,
    h('div', { class: 'body' },
      h('div', { class: 't' }, it.title),
      meta.length ? h('div', { class: 'm' }, meta) : null),
    reschedBox(it, day),
    h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it, { day }) }, '⋯'));
}

function toggleTask(it, day, done) {
  if (day < today()) { toast('Past days are locked'); return; }
  if (day > today()) { toast('You can check this off on the day'); return; }
  if (done) { act(() => C.uncheck(state, it.id, now())); return; }
  if (it.metric) { openMetric(it); return; }
  act(() => C.checkOff(state, it.id, now()));
}

function getRow(it) {
  const done = it.status === 'done';
  const meta = [];
  if (it.level === 'waiting' && it.waitUntil) {
    const left = D.diffDays(today(), it.waitUntil);
    meta.push(h('span', null, left > 0 ? `⏳ ${left} day${left === 1 ? '' : 's'} left` : '⏳ Ready to decide'));
  }
  if (done && it.doneAt) meta.push(h('span', null, '✓ ', D.timeLabel(new Date(it.doneAt))));
  if (it.carried) meta.push(h('span', null, `Carried ${it.carried}×`));
  return h('li', { class: 'row' + (done ? ' done' : '') },
    it.level === 'waiting' ? h('span', { class: 'check sq get', 'aria-hidden': 'true', style: 'opacity:.35' }) :
      h('button', {
        class: 'check sq get' + (done ? ' on' : ''), type: 'button', 'aria-label': (done ? 'Undo ' : 'Got ') + it.title,
        onclick: () => act(() => done ? C.uncheck(state, it.id, now()) : C.checkOff(state, it.id, now())),
      }),
    h('div', { class: 'body' }, h('div', { class: 't' }, it.title), meta.length ? h('div', { class: 'm' }, meta) : null),
    h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it) }, '⋯'));
}

const sec = (title, action, ...content) => h('section', { class: 'sec' },
  h('div', { class: 'sec-h' }, h('h2', null, title), action || null), ...content);
const linkBtn = (label, fn) => h('button', { class: 'link', type: 'button', onclick: fn }, label);
const list = items => items.length ? h('ul', { class: 'list' }, items) : null;
const empty = text => h('div', { class: 'empty' }, text);

// ---------------- views ----------------
function route() {
  const hsh = (location.hash || '#plan').slice(1);
  if (hsh.startsWith('goal-')) return { name: 'goal', id: hsh.slice(5) };
  if (hsh === 'tasks' || hsh === 'gets') return { name: 'lists', tab: hsh };
  if (hsh === 'traits') return { name: 'goals', traits: true };
  return { name: ['plan', 'goals', 'lists', 'settings'].includes(hsh) ? hsh : 'plan' };
}

function render() {
  if (!state) return;
  const r = route();
  if (r.tab && ui.listTab !== r.tab) { ui.listTab = r.tab; setSetting('ui', ui); }
  const view = $('#view');
  let node, title, sub = '';
  const t = today();
  switch (r.name) {
    case 'goals': title = 'Goals'; sub = D.yearKey(t); node = viewGoals(); break;
    case 'goal': ({ node, title, sub } = viewGoal(r.id)); break;
    case 'lists': title = 'Lists'; node = viewLists(); break;
    case 'settings': title = 'Settings'; node = viewSettings(); break;
    default: ({ title, sub } = planTitle()); node = viewPlan();
  }
  $('#title').textContent = title;
  $('#subtitle').textContent = sub;
  $('#subtitle').hidden = !sub;
  view.replaceChildren(node);
  for (const a of document.querySelectorAll('.tabs a')) {
    const on = a.dataset.tab === r.name || (r.name === 'goal' && a.dataset.tab === 'goals');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('#fab').hidden = r.name === 'settings' || (r.name === 'plan' && ui.schedLevel === 'day' && anchor() < t);
  renderDrawer(r.name === 'plan');
}

function promptBanner() {
  if (!state.prompts.length) return null;
  return h('div', { class: 'banner' },
    h('p', null, `${state.prompts.length} item${state.prompts.length === 1 ? '' : 's'} to review`),
    h('button', { class: 'btn primary', type: 'button', onclick: openReview }, 'Review'));
}

// ----- Plan (day / week / month) -----
const anchor = () => viewDay || today();
const schedPk = () => D.periodKey(ui.schedLevel, anchor());
const curPk = () => D.periodKey(ui.schedLevel, today());
function schedIsPast() { return schedPk() < curPk(); }
let showDone = false;      // reveal today's completed items
let drawerOpen = false;    // backlog drawer expanded

function planTitle() {
  return { title: D.periodLabel('month', D.periodKey('month', anchor())), sub: '' };
}

// The anchor day `n` periods away from day k at the current level.
function schedStep(k, n) {
  const lvl = ui.schedLevel;
  if (lvl === 'day') return D.addDays(k, n);
  let pk = D.periodKey(lvl, k);
  for (let i = 0; i < Math.abs(n); i++) pk = n > 0 ? D.nextPeriod(lvl, pk) : D.periodKey(lvl, D.addDays(D.periodStart(lvl, pk), -1));
  return pk === D.periodKey(lvl, today()) ? today() : D.periodStart(lvl, pk);
}
function setAnchor(d) { viewDay = !d || d === today() ? null : d; }
function schedGo(n) { setAnchor(schedStep(anchor(), n)); render(); window.scrollTo(0, 0); }
function weekGo(n) {
  if (ui.schedLevel === 'day') setAnchor(D.addDays(anchor(), 7 * n));
  else setAnchor(schedStep(anchor(), n));
  render();
}
function schedOpen(level, day) {
  ui.schedLevel = level; setSetting('ui', ui);
  setAnchor(day);
  if (route().name !== 'plan') location.hash = '#plan'; else render();
  window.scrollTo(0, 0);
}
const dayWord = d => d === today() ? 'today' : d === D.addDays(today(), 1) ? 'tomorrow' : d === D.addDays(today(), -1) ? 'yesterday' : D.dayLabel(d);

function viewPlan() {
  const wrap = h('div', { class: 'plan' });
  wrap.append(promptBanner() || '');
  if (!conn) wrap.append(h('div', { class: 'banner' }, h('p', null, 'Connect your Google Sheet to record progress and sync your calendar.'), h('a', { class: 'btn', href: '#settings' }, 'Set up')));
  wrap.append(segmented([['day', 'Day'], ['week', 'Week'], ['month', 'Month']], ui.schedLevel, v => {
    const a = anchor();
    ui.schedLevel = v; setSetting('ui', ui);
    setAnchor(D.periodKey(v, a) === D.periodKey(v, today()) ? today() : (v === 'day' ? a : D.periodStart(v, D.periodKey(v, a))));
    render();
  }));
  const lvl = ui.schedLevel;
  if (lvl !== 'month') wrap.append(weekStrip());
  if (lvl === 'day') wrap.append(dayView(anchor()));
  else if (lvl === 'week') wrap.append(weekView(schedPk()));
  else wrap.append(monthView(schedPk()));
  return wrap;
}

// Items on a day that is today or later: tasks due/dated that day + planned reminders.
function dayItems(d) {
  const seen = new Set();
  const out = [];
  for (const it of [...C.tasksForDay(state, d), ...C.plannedFor(state, d)]) if (!seen.has(it.id)) { seen.add(it.id); out.push(it); }
  return out;
}
const isPlannedOn = (it, d) => !!(it.plan && it.plan.day === d && C.isPlannable(it));
const itemDone = (it, d) => it.kind === 'sub' ? it.status === 'done' : C.isDoneOn(state, it, d);
// Row for an item on today: tasks (incl. planned weekly/quarterly tasks) or planned sub-goals.
function dayRow(it, d, timeCol = false) {
  return it.kind === 'sub' ? plannedRow(it, d) : taskRow(it, d, { timeCol, context: 'today' });
}

// How busy a day is (for the week strip and month grid).
function dayLoad(d) {
  const t = today();
  const good = r => ['done', 'subdone', 'goaldone'].includes(r.status);
  if (d < t) {
    let done = 0, missed = 0;
    for (const r of C.recordsOn(state, d)) { if (r.kind === 'trait') continue; if (good(r)) done++; else if (r.status === 'missed') missed++; }
    return { open: 0, done, missed };
  }
  let open = dayItems(d).filter(it => !itemDone(it, d)).length;
  if (d === t) open += C.listFor(state, 'get', 'today', t).filter(g => g.status === 'active').length;
  const done = d === t ? C.recordsOn(state, d).filter(good).length : 0;
  return { open, done, missed: 0 };
}
function dots(l) {
  const out = [];
  for (let i = 0; i < Math.min(3, l.open); i++) out.push(h('i', { class: 'dot' }));
  if (l.done && !l.open) out.push(h('i', { class: 'dot good' }));
  if (l.missed) out.push(h('i', { class: 'dot bad' }));
  return h('span', { class: 'dots', 'aria-hidden': 'true' }, out);
}
const loadWords = l => l.open ? `, ${l.open} to do` : l.missed ? `, ${l.done} done, ${l.missed} missed` : l.done ? `, ${l.done} done` : '';

// Seven days across the top: tap a day, swipe to change weeks. Days are drop targets.
function weekStrip() {
  const a = anchor(), t = today(), ws = D.weekStart(a);
  const sel = ui.schedLevel === 'day' ? a : null;
  const cells = [];
  for (let i = 0; i < 7; i++) {
    const d = D.addDays(ws, i), l = dayLoad(d);
    cells.push(h('button', {
      class: 'ws-day' + (d === t ? ' today' : '') + (d === sel ? ' sel' : '') + (d < t ? ' past' : ''), type: 'button',
      'data-drop-day': d >= t ? d : null, 'aria-pressed': d === sel ? 'true' : 'false', 'aria-label': D.dayLabel(d) + loadWords(l),
      onclick: () => schedOpen('day', d),
    }, h('span', { class: 'ws-dow' }, DOWS[i].slice(0, 1)), h('span', { class: 'ws-num' }, String(+d.slice(8))), dots(l)));
  }
  const thisWeek = D.weekKey(a) === D.weekKey(t);
  return h('div', { class: 'wstrip-wrap' },
    h('div', { class: 'wstrip', 'data-strip': '1' }, cells),
    h('div', { class: 'ws-foot' },
      h('span', { class: 'muted small' }, ui.schedLevel === 'week' ? `${D.dayLabel(ws, false)} – ${D.dayLabel(D.addDays(ws, 6), false)}` : dayHeading(a)),
      !thisWeek || (ui.schedLevel === 'day' && a !== t) ? h('button', { class: 'chip small-chip', type: 'button', onclick: () => schedOpen(ui.schedLevel, t) }, 'Today') : null));
}
function dayHeading(d) {
  const t = today();
  return d === t ? 'Today · ' + D.dayLabel(d) : d === D.addDays(t, 1) ? 'Tomorrow · ' + D.dayLabel(d) : d === D.addDays(t, -1) ? 'Yesterday · ' + D.dayLabel(d) : D.dayLabel(d);
}

function dayView(d) {
  const t = today();
  const wrap = h('div');
  if (d < t) { wrap.append(pastDay(d)); return wrap; }
  if (d === t) { const pc = progressCard(); if (pc) wrap.append(pc); }
  // Completed items stay where they are (grayed). Late ones (time passed, not done) show red in their
  // hour AND as a chip in Anytime, marked with their time.
  // An Anytime task checked off today leaves the chips and shows in the plan at the time it was checked off.
  const items = dayItems(d);
  const timed = items.filter(it => taskTime(it));
  const doneAt = it => {
    if (d !== t || taskTime(it) || !itemDone(it, d)) return null;
    const rec = doneRecordToday(it, d);
    if (!rec || !rec.at) return null;
    const at = new Date(rec.at);
    return D.dayKey(at) === d ? at.getHours() * 60 + at.getMinutes() : null;
  };
  const checkedOff = items.map(it => ({ it, s: doneAt(it) })).filter(x => x.s !== null).map(x => ({ ...x, e: Math.min(24 * 60, x.s + 15), doneAt: true }));
  const placed = new Set(checkedOff.map(x => x.it.id));
  const untimed = C.sortByDayOrder(state, d, items.filter(it => (!taskTime(it) && !placed.has(it.id)) || isLate(it, d)));
  const band = anytimeGroup(d, untimed);
  if (d === t) {
    const gets = C.listFor(state, 'get', 'today', t).filter(g => g.status === 'active' || (g.status === 'done' && g.doneDay === t));
    if (gets.length) wrap.append(sec('Get today', linkBtn('Add', () => openForm({ kind: 'get', level: 'today' })), list(gets.map(getRow))));
  }
  wrap.append(timeline(d, timed, band, checkedOff));
  if (d > t && D.diffDays(t, d) > 7) wrap.append(h('p', { class: 'hint' }, 'Google Calendar events show up to a week ahead.'));
  return wrap;
}

// Anytime (untimed) tasks: a strip of chips right after the current hour's row (other days: the first row).
function anytimeGroup(d, untimed) {
  const els = untimed.map(it => anyChip(it, d));
  const openN = untimed.filter(it => !itemDone(it, d)).length;
  const grp = h('div', { class: 'anytime chips', 'data-day': d, 'aria-label': 'Anytime' },
    els.length ? els : h('div', { class: 'any-empty' }, 'Drop here for anytime'));
  return h('div', { class: 'any-strip' + (els.length ? '' : ' none') },
    h('span', { class: 'any-lab' }, 'Anytime', openN ? h('b', null, String(openN)) : null), grp);
}
function isLate(it, d) {
  return d === today() && !it.src && !!taskTime(it) && !itemDone(it, d) && endMin(it) <= now().getHours() * 60 + now().getMinutes();
}
function anyChip(it, d) {
  const t = today();
  const done = itemDone(it, d);
  const tm = taskTime(it);   // set only for a late timed task shown here too
  const el = h('div', { class: 'chip-any' + (done ? ' done' : '') + (tm ? ' late' : ''), 'data-id': it.id },
    d === t ? h('button', { class: 'check mini' + (done ? ' on' : ''), type: 'button', 'aria-pressed': done ? 'true' : 'false', 'aria-label': (done ? 'Undo ' : 'Complete ') + it.title, onclick: () => toggleTask(it, d, done) }) : null,
    h('button', { class: 'chip-t', type: 'button', 'aria-label': `${it.title}, ${tm ? 'not done at ' + D.hhmmLabel(tm) : 'anytime'}. Options`, onclick: () => openActions(it, { day: d }) },
      it.title, tm ? h('span', { class: 'chip-was' }, D.hhmmLabel(tm)) : null));
  if (!it.src && !done) el.dataset.drag = 'anytime';
  return el;
}

// ----- timeline -----
const toMin = t => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
const fromMin = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function endMin(it) {
  const s = toMin(taskTime(it));
  if (it.endTime) { const e = toMin(it.endTime); return e > s ? e : s + 30; }
  return s + ((it.sched && it.sched.dur) || 30);
}
const hourLabel = hr => hr === 0 || hr === 24 ? '12am' : hr < 12 ? hr + 'am' : hr === 12 ? '12pm' : (hr - 12) + 'pm';

// Hour-by-hour planner on a true time grid: every hour row is the same height and a task's block is as
// tall as it is long (15 min = a quarter row), so a 2-hour task spans two rows. Overlapping tasks sit side
// by side. The Anytime strip sits after the current hour's row (other days: after the first row) and is the
// only part that grows; a task running across it is drawn in two pieces.
const HOUR_PX = 56;
function timeline(d, timed, band, extra = []) {
  const isToday = d === today();
  const nowH = isToday ? now().getHours() : -1;
  let from = 6, to = 22;
  if (isToday) { from = Math.min(from, nowH); to = Math.max(to, nowH + 1); }
  const evs = timed.map(it => { const s0 = toMin(taskTime(it)); return { it, s: s0, e: Math.min(24 * 60, Math.max(endMin(it), s0 + 15)) }; })
    .concat(extra).sort((a, b) => a.s - b.s || a.it.title.localeCompare(b.it.title));
  for (const ev of evs) { from = Math.min(from, Math.floor(ev.s / 60)); to = Math.max(to, Math.ceil(ev.e / 60)); }
  to = Math.min(24, to);
  const split = Math.min(to, (isToday ? nowH : from) + 1);
  const parts = [segment(d, from, split, evs, nowH), band];
  if (to > split) parts.push(segment(d, split, to, evs, nowH));
  return h('section', { class: 'sec' }, h('div', { class: 'sec-h' }, h('h2', null, 'Day plan')), ...parts);
}

function segment(d, from, to, evs, nowH) {
  const canDrop = d >= today();
  const seg = h('div', { class: 'tl-seg', style: `height:${(to - from) * HOUR_PX}px`, 'data-slot-day': canDrop ? d : null, 'data-from': from, 'data-to': to });
  for (let hr = from; hr < to; hr++) {
    const past = nowH >= 0 && hr < nowH, cur = hr === nowH;
    seg.append(h('div', { class: 'slot' + (past ? ' past' : '') + (cur ? ' now' : ''), 'data-hour': hr, style: `top:${(hr - from) * HOUR_PX}px;height:${HOUR_PX}px` },
      h('div', { class: 'slot-h' }, hourLabel(hr), cur ? h('span', { class: 'slot-now' }, 'now') : null),
      canDrop ? h('button', { class: 'slot-add', type: 'button', 'aria-label': `Add a task at ${hourLabel(hr)}`,
        onclick: () => openForm({ kind: 'task', level: 'day', day: d, time: fromMin(hr * 60) }) }) : null));
  }
  const area = h('div', { class: 'tl-area' });
  seg.append(area);
  // pieces of events inside this segment, laid out in side-by-side columns where they overlap
  const lo = from * 60, hi = to * 60;
  const pieces = evs.filter(ev => ev.s < hi && ev.e > lo).map(ev => ({ ...ev, ps: Math.max(ev.s, lo), pe: Math.min(ev.e, hi) }));
  let cluster = [], end = -1;
  const flush = () => {
    const cols = [];
    for (const p of cluster) { let c = cols.findIndex(x => x <= p.ps); if (c < 0) { c = cols.length; cols.push(0); } cols[c] = p.pe; p.col = c; }
    // let a block widen into columns to its right that are free for its whole time
    for (const p of cluster) {
      p.span = 1;
      for (let c = p.col + 1; c < cols.length; c++) {
        if (cluster.some(q => q.col === c && q.ps < p.pe && q.pe > p.ps)) break;
        p.span++;
      }
    }
    for (const p of cluster) area.append(tlBlock(p, cols.length, d, lo));
    cluster = [];
  };
  for (const p of pieces) { if (cluster.length && p.ps >= end) { flush(); end = -1; } cluster.push(p); end = Math.max(end, p.pe); }
  if (cluster.length) flush();
  if (d === today()) {
    const m = now().getHours() * 60 + now().getMinutes();
    if (m >= lo && m < hi) area.append(h('div', { class: 'tl-now', style: `top:${(m - lo) / 60 * HOUR_PX}px`, 'aria-hidden': 'true' }));
  }
  return seg;
}

function tlBlock(p, ncol, d, lo) {
  const { it } = p;
  const t = today();
  const done = p.past ? p.ok : itemDone(it, d);
  const late = !p.past && isLate(it, d);
  const cont = p.ps > p.s;   // continuation of a task that started above the Anytime strip
  const top = (p.ps - lo) / 60 * HOUR_PX, height = (p.pe - p.ps) / 60 * HOUR_PX - 2;
  const w = 100 / ncol;
  const endLabel = D.hhmmLabel(fromMin(Math.min(p.e, 24 * 60 - 1)));
  const size = height < 20 ? ' tiny' : height < 40 ? ' short' : '';
  const el = h('div', {
    class: 'tl-ev' + size + (it.src ? ' cal' : '') + (done ? ' done' : '') + (p.past && !done ? ' missed' : '') + (late ? ' late' : '') + (ncol / p.span > 1.5 ? ' narrow' : '') + (cont ? ' cont' : ''),
    'data-id': it.id, 'data-start': fromMin(p.s),
    style: `top:${top}px;height:${Math.max(14, height)}px;left:calc(${p.col * w}% + 2px);width:calc(${w * p.span}% - 4px)`,
  },
    d === t && !it.src && !cont ? h('button', {
      class: 'check mini' + (done ? ' on' : ''), type: 'button', 'aria-pressed': done ? 'true' : 'false',
      'aria-label': (done ? 'Undo ' : 'Complete ') + it.title, onclick: () => toggleTask(it, d, done),
    }) : null,
    p.past ? h('div', { class: 'tl-body' },
      h('span', { class: 'tl-t' }, cont ? `${it.title} (cont.)` : it.title),
      h('span', { class: 'tl-m' }, p.label || [D.hhmmLabel(fromMin(p.s)), h('span', { class: 'tl-end' }, ` – ${endLabel}`)]))
    : h('button', { class: 'tl-body', type: 'button', 'aria-label': `${it.title}, ${p.doneAt ? 'done at ' : ''}${D.hhmmLabel(fromMin(p.s))}. Options`, onclick: () => openActions(it, { day: d }) },
      h('span', { class: 'tl-t' }, cont ? `${it.title} (cont.)` : it.title),
      p.doneAt ? h('span', { class: 'tl-m' }, 'Done ' + D.hhmmLabel(fromMin(p.s)))
        : h('span', { class: 'tl-m' }, D.hhmmLabel(taskTime(it)), h('span', { class: 'tl-end' }, ` – ${endLabel}`), it.src ? ' · Calendar' : '', it.recur ? ' · ↻' : '', late ? ' · not done' : '')));
  if (!it.src && !done && d >= t && !cont) el.dataset.drag = 'slot';
  return el;
}

// A past day: what was planned and done, as a grayed, read-only hour grid. Done tasks sit at their planned
// time (or the time they were checked off); ones not done are marked so. Other records are listed below.
const NOT_DONE = { missed: 'not done', planmissed: 'not done', moved: 'moved', rolled: 'rolled over', dropped: 'dropped' };
function pastDay(d) {
  const evs = [], chips = [], other = [], seen = new Set();
  const plannedTime = it => it && ((it.recur && taskTime(it)) || (it.sched && it.sched.date === d && it.sched.time) || (it.time && it.src && it.period === d && it.time)) || null;
  const place = (it, ok, label, tm, dur) => {
    if (tm) { const s0 = toMin(tm); evs.push({ it, s: s0, e: Math.min(24 * 60, s0 + Math.max(15, dur || 15)), past: true, ok, label }); }
    else chips.push({ it, ok, label });
  };
  for (const r of C.recordsOn(state, d)) {
    if (r.kind === 'trait') continue;
    if (r.kind !== 'task' || !(r.status === 'done' || NOT_DONE[r.status])) { other.push(r); continue; }
    if (seen.has(r.itemId)) continue;
    seen.add(r.itemId);
    const live = state.items[r.itemId];
    const it = live || { id: r.itemId, title: r.title };
    const pt = plannedTime(live);
    const dur = live && live.sched && live.sched.dur;
    if (r.status === 'done') {
      const at = r.at ? new Date(r.at) : null;
      const doneTm = r.time || (at && D.dayKey(at) === d ? fromMin(at.getHours() * 60 + at.getMinutes()) : null);
      place(it, true, pt ? null : (doneTm ? 'Done ' + D.hhmmLabel(doneTm) : 'done'), pt || doneTm, pt ? dur : 15);
    } else place(it, false, NOT_DONE[r.status] + (r.movedTo ? ' → ' + r.movedTo : ''), pt || r.time, pt ? dur : r.dur);
  }
  // still waiting for a decision (the morning check-in)
  for (const it of Object.values(state.items)) {
    if (it.kind === 'task' && it.level === 'day' && !it.recur && it.status === 'active' && it.period === d && !seen.has(it.id)) place(it, false, 'not done', plannedTime(it), it.sched && it.sched.dur);
  }
  const wrap = h('div');
  if (!evs.length && !chips.length && !other.length) { wrap.append(empty('Nothing recorded this day.')); return wrap; }
  if (evs.length || chips.length) {
    const band = h('div', { class: 'any-strip' + (chips.length ? '' : ' none') },
      h('span', { class: 'any-lab' }, 'Anytime'),
      h('div', { class: 'anytime chips' }, chips.map(c => h('div', { class: 'chip-any' + (c.ok ? ' done' : ' missed') },
        h('span', { class: 'chip-t' }, c.it.title, c.ok ? null : h('span', { class: 'chip-was' }, c.label))))));
    const tl = timeline(d, [], band, evs);
    tl.classList.add('past-plan');
    wrap.append(tl);
  }
  if (other.length) wrap.append(sec('Also recorded', null, list(other.map(recRow))));
  return wrap;
}

function weekView(wk) {
  const wrap = h('div');
  const t = today(), start = wk.slice(1);
  for (let i = 0; i < 7; i++) {
    const d = D.addDays(start, i);
    let body;
    if (d < t) {
      const recs = C.recordsOn(state, d).filter(r => r.kind !== 'trait');
      body = list(recs.map(recRow)) || h('p', { class: 'muted small' }, 'Nothing recorded.');
    } else {
      let items = dayItems(d).sort((a, b) => (taskTime(a) || '99').localeCompare(taskTime(b) || '99') || a.createdAt.localeCompare(b.createdAt));
      body = list(items.map(it => d === t ? dayRow(it, d, !!taskTime(it)) : peekRow(it, d, !!taskTime(it))))
        || h('p', { class: 'muted small' }, 'Nothing yet.');
    }
    wrap.append(h('section', { class: 'sec day-sec' + (d === t ? ' now' : ''), 'data-drop-day': d >= t ? d : null },
      h('div', { class: 'sec-h' }, linkBtn(dayHeading(d), () => schedOpen('day', d)),
        d >= t ? linkBtn('+', () => openForm({ kind: 'task', level: 'day', day: d })) : null),
      body));
  }
  return wrap;
}

function monthView(mk) {
  const t = today(), ms = D.periodStart('month', mk), me = D.periodEnd('month', mk);
  const grid = h('div', { class: 'mv-grid', 'data-strip': '1' });
  for (const w of DOWS) grid.append(h('div', { class: 'mv-dow', 'aria-hidden': 'true' }, w.slice(0, 1)));
  for (let d = D.weekStart(ms); !(d > me && D.weekday(d) === 0); d = D.addDays(d, 1)) {
    const inM = d >= ms && d <= me, l = dayLoad(d);
    grid.append(h('button', {
      class: 'mv-day' + (inM ? '' : ' out') + (d === t ? ' today' : '') + (d < t ? ' past' : ''), type: 'button',
      'data-drop-day': d >= t ? d : null, 'aria-label': D.dayLabel(d) + loadWords(l), onclick: () => schedOpen('day', d),
    }, h('span', { class: 'mv-num' }, String(+d.slice(8))), dots(l)));
  }
  return h('div', null,
    h('div', { class: 'mv-head' },
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Previous month', onclick: () => schedGo(-1) }, '‹'),
      h('span', { class: 'mv-mid' }, mk !== curPk() ? h('button', { class: 'chip small-chip', type: 'button', onclick: () => schedOpen('month', t) }, 'Back to this month') : null),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Next month', onclick: () => schedGo(1) }, '›')),
    grid,
    h('p', { class: 'hint' }, 'Dots show what’s left to do; green means all done, red means something was missed. Tap a day to open it.'));
}

// ----- backlog drawer (weekly & quarterly items not tied to a day) -----
function drawerDay() { return ui.schedLevel === 'day' && anchor() >= today() ? anchor() : today(); }
function renderDrawer(on) {
  const el = $('#drawer');
  document.body.classList.toggle('has-drawer', !!on);
  if (!on) { el.hidden = true; el.replaceChildren(); return; }
  const t = today(), d = drawerDay();
  const cands = C.planCandidates(state, d, t);
  const weekGets = C.listFor(state, 'get', 'week', D.weekKey(t)).filter(g => g.status === 'active');
  const n = cands.length + weekGets.length;
  el.hidden = false;
  el.classList.toggle('open', drawerOpen);
  const handle = h('button', { class: 'drawer-h', type: 'button', 'aria-expanded': drawerOpen ? 'true' : 'false', onclick: () => { drawerOpen = !drawerOpen; renderDrawer(true); } },
    h('span', { class: 'grip', 'aria-hidden': 'true' }),
    h('span', { class: 'drawer-title' }, 'Backlog'),
    h('span', { class: 'count' }, String(n)),
    h('span', { class: 'drawer-chev', 'aria-hidden': 'true' }, drawerOpen ? '▾' : '▴'));
  if (!drawerOpen) { el.replaceChildren(handle); return; }
  const row = it => {
    const meta = [h('span', null, `${levelName[it.level]} ${it.kind === 'sub' ? 'sub-goal' : 'task'}`)];
    if (it.recur) meta.push(h('span', null, '↻ ', repeatLabel(it)));
    if (it.plan && it.plan.day >= t) meta.push(h('span', null, '📌 ' + D.dayLabel(it.plan.day)));
    if (it.carried) meta.push(h('span', null, `Rolled over ${it.carried}×`));
    const tag = chainTag(it); if (tag) meta.push(tag);
    return h('li', { class: 'row', 'data-id': it.id, 'data-drag': 'backlog' },
      h('span', { class: 'grab', 'aria-hidden': 'true' }, '⋮⋮'),
      h('div', { class: 'body' }, h('div', { class: 't' }, it.title), h('div', { class: 'm' }, meta)),
      h('button', { class: 'plus-btn', type: 'button', 'aria-label': `Plan ${it.title} for ${dayWord(d)}`, onclick: () => planFromBacklog(it, d) }, '+'));
  };
  const weekly = cands.filter(x => x.level === 'week'), quarterly = cands.filter(x => x.level === 'quarter');
  const body = h('div', { class: 'drawer-b' },
    h('p', { class: 'hint', style: 'margin-top:0' }, `Tap + to plan for ${dayWord(d)}, or hold and drag onto a day or a time.`),
    weekly.length ? sec('This week', linkBtn('Add', () => openForm({ kind: 'task', level: 'week' })), list(weekly.map(row))) : null,
    quarterly.length ? sec('This quarter', linkBtn('Add', () => openForm({ kind: 'task', level: 'quarter' })), list(quarterly.map(row))) : null,
    weekGets.length ? sec('Get this week', null, list(weekGets.map(getRow))) : null,
    n ? null : empty('Nothing waiting. Weekly and quarterly tasks and sub-goals show here until you plan them onto a day.'),
    n && !weekly.length ? h('div', { class: 'adds' }, h('button', { class: 'chip', type: 'button', onclick: () => openForm({ kind: 'task', level: 'week' }) }, '+ Weekly task')) : null);
  el.replaceChildren(handle, body);
}
function planFromBacklog(it, d) {
  act(() => C.planItem(state, it.id, d, now()));
  toast(`Planned for ${dayWord(d)}`);
}

// Read-only row for a day that isn't today (future preview).
function peekRow(it, d, timeCol = false, opts = {}) {
  const meta = [];
  if (it.src) meta.push(h('span', { class: 'tag cal' }, 'Calendar'));
  if (it.recur) meta.push(h('span', null, '↻ ', repeatLabel(it)));
  if (C.isPlannable(it)) meta.push(h('span', null, `${levelName[it.level]} ${it.kind === 'sub' ? 'sub-goal' : 'task'}`));
  if (opts.planTag && it.plan && it.plan.day >= today()) meta.push(h('span', null, '📌 ' + D.dayLabel(it.plan.day)));
  const tag = chainTag(it);
  if (tag) meta.push(tag);
  const t = taskTime(it);
  return h('li', { class: 'row peek', 'data-id': it.id },
    h('span', { class: 'check' + (it.kind === 'sub' ? ' sq' : '') + ' off', 'aria-hidden': 'true' }),
    timeCol ? h('span', { class: 'time' }, t ? D.hhmmLabel(t) : '') : null,
    h('div', { class: 'body' }, h('div', { class: 't' }, it.title), meta.length ? h('div', { class: 'm' }, meta) : null),
    reschedBox(it, d),
    h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it, { day: d }) }, '⋯'));
}

// A weekly/quarterly item shown on a day (reminder) or in a period list. Checking it off completes the item.
function plannedRow(it, d, opts = {}) {
  if (it.kind === 'task') return d === today() ? taskRow(it, d, { context: 'today', planTag: opts.list, plannedHere: !opts.list }) : peekRow(it, d, false, { planTag: true });
  const t = today();
  const done = it.status === 'done';
  const meta = [h('span', null, `${levelName[it.level]} sub-goal`)];
  if (it.carried) meta.push(h('span', null, `Rolled over ${it.carried}×`));
  if (opts.list && it.plan && it.plan.day >= t && !done) meta.push(h('span', null, '📌 ' + D.dayLabel(it.plan.day)));
  const tag = chainTag(it);
  if (tag) meta.push(tag);
  const canCheck = d === t && (it.status === 'active' || it.doneDay === t);
  return h('li', { class: 'row' + (done ? ' done' : ''), 'data-id': it.id },
    canCheck ? h('button', {
      class: 'check sq' + (done ? ' on' : ''), type: 'button', 'aria-label': (done ? 'Undo ' : 'Complete ') + it.title,
      onclick: () => act(() => done ? C.uncheck(state, it.id, now()) : C.checkOff(state, it.id, now())),
    }) : h('span', { class: 'check sq off' + (done ? ' on' : ''), 'aria-hidden': 'true' }),
    h('div', { class: 'body' }, h('div', { class: 't' }, it.title), h('div', { class: 'm' }, meta)),
    done ? null : reschedBox(it, d),
    h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it, { day: d }) }, '⋯'));
}

const REC_ICON = { done: '✓', subdone: '★', goaldone: '★', missed: '✗', moved: '→', rolled: '→', dropped: '—', kept: '→', decided: '—', waitlonger: '⏳' };
function recRow(r) {
  const it = state.items[r.itemId];
  const time = r.at ? D.timeLabel(new Date(r.at)) : '';
  const val = typeof r.value === 'number' ? `${r.value}${r.unit ? ' ' + r.unit : ''}` : '';
  const what = {
    done: ['Done', time, val].filter(Boolean).join(' · '), subdone: 'Sub-goal done' + (time ? ' · ' + time : ''), goaldone: 'Goal done' + (time ? ' · ' + time : ''),
    missed: 'Not done', moved: 'Moved → ' + r.movedTo, rolled: 'Rolled over → ' + r.movedTo, dropped: 'Dropped', kept: 'Kept for ' + r.movedTo,
    decided: 'Decided against', waitlonger: r.movedTo,
  }[r.status] || r.status;
  const good = ['done', 'subdone', 'goaldone'].includes(r.status);
  const canFix = r.status === 'done' && val && it && it.metric;
  return h('li', { class: 'row rec' + (good ? ' good' : r.status === 'missed' ? ' bad' : '') },
    h('span', { class: 'rec-i', 'aria-hidden': 'true' }, REC_ICON[r.status] || '•'),
    h('div', { class: 'body' }, h('div', { class: 't' }, r.title), h('div', { class: 'm' }, h('span', null, what), r.kind === 'get' ? h('span', { class: 'tag cal' }, 'Get') : null)),
    canFix ? h('button', { class: 'link', type: 'button', onclick: () => openCorrection({ value: r.value, day: r.day, recId: r.id }, it) }, 'Correct') : null);
}

// The second box: move an item to another day, week or quarter.
function openReschedule(it) {
  const t = today();
  const levels = C.rescheduleLevels(state, it);
  if (!levels.length) return;
  const err = h('p', { class: 'err', hidden: true });
  const go = target => {
    try {
      const r = C.reschedule(state, it.id, target, now());
      closeSheet(); commit();
      const where = target.level === 'day' ? (target.day === t ? 'today' : target.day === D.addDays(t, 1) ? 'tomorrow' : D.dayLabel(target.day))
        : target.level === 'week' ? (target.pk === D.weekKey(t) ? 'this week' : target.pk === D.nextPeriod('week', D.weekKey(t)) ? 'next week' : D.periodLabel('week', target.pk))
          : (target.pk === D.quarterKey(t) ? 'this quarter' : D.periodLabel('quarter', target.pk));
      toast((r.planned ? 'Planned for ' : 'Moved to ') + where + (r.linkLost ? ` · unlinked from ${r.linkLost}` : ''), 3600);
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  };
  const chip = (label, target, on) => h('button', { class: 'chip', type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: () => go(target) }, label);
  const isHere = target => {
    if (target.level === 'day') return (it.kind === 'task' && it.level === 'day' && it.period === target.day) || (it.plan && it.plan.day === target.day);
    return it.level === target.level && it.period === target.pk && !it.plan;
  };
  const parts = [h('p', { class: 'muted', style: 'margin-top:0' }, it.title)];
  if (levels.includes('day')) {
    const tm = D.addDays(t, 1);
    const dateIn = h('input', { class: 'input', type: 'date', min: t, value: D.addDays(t, 2), 'aria-label': 'Pick a day' });
    parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'A day'),
      h('div', { class: 'adds' },
        isHere({ level: 'day', day: t }) ? null : chip('Today', { level: 'day', day: t }),
        isHere({ level: 'day', day: tm }) ? null : chip('Tomorrow', { level: 'day', day: tm })),
      h('div', { class: 'inline', style: 'margin-top:8px' }, dateIn, h('button', { class: 'btn', type: 'button', onclick: () => go({ level: 'day', day: dateIn.value }) }, 'Move'))));
  }
  if (levels.includes('week')) {
    const wk = D.weekKey(t), nw = D.nextPeriod('week', wk);
    const wIn = h('input', { class: 'input', type: 'date', min: t, value: D.addDays(nw.slice(1), 7), 'aria-label': 'Any day in the week' });
    parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'A week (no set day)'),
      h('div', { class: 'adds' },
        isHere({ level: 'week', pk: wk }) ? null : chip('This week', { level: 'week', pk: wk }),
        chip('Next week', { level: 'week', pk: nw })),
      h('div', { class: 'inline', style: 'margin-top:8px' }, wIn, h('button', { class: 'btn', type: 'button', onclick: () => go({ level: 'week', pk: D.weekKey(wIn.value || t) }) }, 'Move'))));
  }
  if (levels.includes('quarter')) {
    const q = D.quarterKey(t), nq = D.nextPeriod('quarter', q), nq2 = D.nextPeriod('quarter', nq);
    parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'A quarter (any time)'),
      h('div', { class: 'adds' },
        isHere({ level: 'quarter', pk: q }) ? null : chip('This quarter', { level: 'quarter', pk: q }),
        chip(D.periodLabel('quarter', nq), { level: 'quarter', pk: nq }),
        chip(D.periodLabel('quarter', nq2), { level: 'quarter', pk: nq2 }))));
  }
  const note = it.kind === 'sub' ? 'Picking a day plans this sub-goal for that day; it stays open until you check it off.'
    : it.recur ? 'Picks the day you’ll do this period’s instance.'
      : it.level !== 'day' ? `It stays a ${levelName[it.level].toLowerCase()} task when you pick a day: it shows on that day and checking it off there completes it.` : '';
  if (note) parts.push(h('p', { class: 'hint' }, note));
  parts.push(err);
  openSheet('Reschedule', h('div', null, parts));
}

function activeTraits() {
  const wk = D.weekKey(today());
  return Object.values(state.items).filter(x => x.kind === 'trait' && x.status === 'active' && x.period === wk)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

// ----- Goals -----
function viewGoals() {
  const y = D.yearKey(today());
  const goals = Object.values(state.items).filter(x => x.kind === 'goal').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const active = goals.filter(g => g.status === 'active');
  const closed = goals.filter(g => g.status !== 'active');
  const wrap = h('div');
  wrap.append(promptBanner() || '');
  wrap.append(sec('Yearly goals', linkBtn('Add goal', () => openForm({ kind: 'goal', level: 'year' })),
    active.length ? h('div', null, active.map(g => goalCard(g, y))) : empty('No goals yet. A goal is something you want to accomplish this year — “Lose 20 lb”, “Learn piano”, “Buy a car”.')));
  wrap.append(traitsSection());
  if (closed.length) wrap.append(sec('Finished & dropped', null, h('div', null, closed.map(g => goalCard(g, y)))));
  return wrap;
}

function goalCard(g, y) {
  const p = C.goalProgress(state, g.id, y);
  return h('a', { class: 'card', href: '#goal-' + g.id },
    h('h3', null, g.title, g.status !== 'active' ? h('span', { class: 'muted', style: 'font-weight:400' }, ` · ${g.status === 'done' ? 'Done' : 'Dropped'}`) : ''),
    p.track ? h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': p.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${p.pct}%` })) : null,
    h('div', { class: 'pct' },
      h('span', null, p.track ? progressText(p) : h('span', { class: 'link-ish' }, 'Set a start and target →')),
      h('span', null, tallyText(p.tasksDone) + (p.track ? ` · ${p.pct}%` : ''))));
}

function viewGoal(id) {
  const g = state.items[id];
  if (!g || g.kind !== 'goal') return { node: empty('This goal no longer exists.'), title: 'Goal', sub: '' };
  const y = D.yearKey(today());
  const p = C.goalProgress(state, g.id, y);
  const wrap = h('div');
  wrap.append(h('a', { href: '#goals', class: 'link', style: 'display:inline-block;padding:6px 0' }, '‹ Goals'));
  wrap.append(h('div', { class: 'card' },
    p.track ? h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': p.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${p.pct}%` })) : null,
    h('div', { class: 'pct' }, h('span', null, p.track ? progressText(p) : 'No start and target yet'), p.track ? h('strong', null, `${p.pct}%`) : null),
    h('p', { class: 'muted small', style: 'margin:6px 0 0' }, `${tallyText(p.tasksDone)} for this goal in ${y}`),
    h('div', { class: 'btn-row' },
      g.status === 'active' && p.track ? h('button', { class: 'btn primary', type: 'button', onclick: () => openProgress(g, today()) }, 'Record progress') : null,
      g.status === 'active' && !p.track ? h('button', { class: 'btn primary', type: 'button', onclick: () => openForm({ edit: g }) }, 'Set start & target') : null,
      g.status === 'active' ? h('button', { class: 'btn', type: 'button', onclick: () => openForm({ kind: 'sub', level: 'quarter', parentId: g.id }) }, '+ Sub-goal') : null,
      g.status === 'active' ? h('button', { class: 'btn', type: 'button', onclick: () => openForm({ kind: 'task', level: 'day', parentId: g.id }) }, '+ Task') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => openActions(g) }, 'More'))));

  const tree = h('div', { class: 'tree' });
  const kids = C.children(state, g.id);
  const directTasks = kids.filter(k => k.kind === 'task' && showInTree(k));
  if (directTasks.length) tree.append(sec('Tasks for this goal', null, list(directTasks.map(t => taskRow(t, today(), { hideChain: true })))));
  const qsubs = kids.filter(k => k.kind === 'sub' && k.level === 'quarter');
  const wsubs = kids.filter(k => k.kind === 'sub' && k.level === 'week');
  if (qsubs.some(s => s.status === 'active')) tree.append(sec('Quarterly sub-goals', null, h('div', null, qsubs.filter(s => s.status === 'active').map(subNode))));
  if (wsubs.some(s => s.status === 'active')) tree.append(sec('Weekly sub-goals', null, h('div', null, wsubs.filter(s => s.status === 'active').map(subNode))));
  const closedSubs = C.descendants(state, g.id).filter(s => s.kind === 'sub' && s.status !== 'active');
  if (closedSubs.length) tree.append(sec('Completed & dropped sub-goals', null, list(closedSubs.map(s =>
    h('li', { class: 'row done' }, h('span', { class: 'check sq' + (s.status === 'done' ? ' on' : '') }),
      h('div', { class: 'body' }, h('div', { class: 't' }, s.title), h('div', { class: 'm' }, `${levelName[s.level]} · ${s.status === 'done' ? 'Done ' + D.dayLabel(s.doneDay) : 'Dropped'}`)),
      h('button', { class: 'more', type: 'button', onclick: () => openActions(s), 'aria-label': 'Options' }, '⋯'))))));
  if (!tree.childNodes.length) tree.append(empty('Break this goal down: add a quarterly sub-goal (e.g. “Run a 7-minute mile”) or a task.'));
  wrap.append(tree);

  if (g.track) wrap.append(progressBlock(g));
  // metrics
  const metricTasks = C.descendants(state, g.id).filter(t => t.kind === 'task' && t.metric);
  for (const mt of metricTasks) wrap.append(metricBlock(mt));
  return { node: wrap, title: g.title, sub: g.status === 'active' ? `Goal · ${g.period}` : (g.status === 'done' ? 'Done' : 'Dropped') };
}

function showInTree(t) {
  if (t.status === 'active') return true;
  if (t.status === 'done' && t.doneDay === today()) return true;
  return false;
}

function subNode(s) {
  const kids = C.children(state, s.id);
  const tasks = kids.filter(k => k.kind === 'task' && showInTree(k));
  const weeklies = kids.filter(k => k.kind === 'sub' && k.status === 'active');
  return h('div', { class: 'node' },
    h('div', { class: 'node-h' },
      h('button', { class: 'check sq', type: 'button', 'aria-label': 'Mark sub-goal done: ' + s.title, onclick: () => markSubDone(s) }),
      h('div', { class: 'body' },
        h('div', { class: 'lvl' }, `${levelName[s.level]} · ${D.periodLabel(s.level, s.period)}${s.carried ? ` · rolled over ${s.carried}×` : ''}`),
        h('div', { class: 't' }, s.title)),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + s.title, onclick: () => openActions(s) }, '⋯')),
    list(tasks.map(t => taskRow(t, today(), { hideChain: true }))),
    weeklies.map(subNode),
    h('div', { class: 'adds' },
      h('button', { class: 'chip', type: 'button', onclick: () => openForm({ kind: 'task', level: s.level === 'quarter' ? 'week' : 'day', parentId: s.id }) }, '+ Task'),
      s.level === 'quarter' ? h('button', { class: 'chip', type: 'button', onclick: () => openForm({ kind: 'sub', level: 'week', parentId: s.id }) }, '+ Weekly sub-goal') : null));
}

async function markSubDone(s) {
  if (await confirmSheet('Mark done?', `Mark “${s.title}” as achieved?`, 'Mark done')) act(() => C.checkOff(state, s.id, now()));
}

const fmtN = v => String(Math.round(v * 100) / 100);
const tallyText = n => `${n} task${n === 1 ? '' : 's'} done`;
function progressText(p) {
  const u = p.track.unit ? ' ' + p.track.unit : '';
  const range = `${fmtN(p.track.start)} → ${fmtN(p.track.target)}${u}`;
  return p.value === null ? `Start ${range}` : `${fmtN(p.value)}${u} · goal ${range}`;
}

function progressBlock(g) {
  const series = C.progressSeries(state, g.id);
  const fig = h('div', { class: 'fig' });
  const svg = svgEl('svg', { role: 'img', 'aria-label': `${g.title} progress over time` });
  fig.append(svg);
  const pts = [{ day: g.createdDay, value: g.track.start, start: true }, ...series].filter((x, i, a) => !(x.start && a[1] && a[1].day === x.day));
  new ResizeObserver(() => drawChart(svg, pts, { target: g.track.target })).observe(fig);
  const u = g.track.unit ? ' ' + g.track.unit : '';
  return sec(`Progress${g.track.unit ? ` (${g.track.unit})` : ''}`, linkBtn('Edit target', () => openForm({ edit: g })),
    fig,
    series.length ? h('ul', { class: 'list vals' }, series.slice(-10).reverse().map(v => h('li', { class: 'row' },
      h('div', { class: 'body' }, h('div', { class: 't' }, D.dayLabel(v.day)), h('div', { class: 'm' }, `${v.pct}%`)),
      h('span', { class: 'num' }, fmtN(v.value) + u),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Change value for ' + D.dayLabel(v.day), onclick: () => openProgress(g, v.day) }, '✎')))) : empty('No entries yet. You’ll be asked each evening, or tap Record progress.'));
}

// Record one goal's value for a day (goal page, or editing an earlier entry).
function openProgress(g, day) {
  const rec = state.records[C.progressId(g.id, day)];
  const inp = h('input', { class: 'input', type: 'number', inputmode: 'decimal', step: 'any', id: 'pv', value: rec ? fmtN(rec.value) : '', placeholder: lastValueHint(g) });
  const err = h('p', { class: 'err', hidden: true });
  const saveIt = () => {
    try { C.recordProgress(state, g.id, day, inp.value === '' && !rec ? (() => { throw new Error('Enter a number'); })() : inp.value, now()); closeSheet(); commit(); toast('Progress saved'); }
    catch (e) { err.textContent = e.message; err.hidden = false; }
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') saveIt(); });
  openSheet('Record progress', h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, `${g.title} · ${D.dayLabel(day)}`),
    h('div', { class: 'field' }, h('label', { for: 'pv' }, `Where are you now?${g.track.unit ? ` (${g.track.unit})` : ''}`), inp,
      h('p', { class: 'hint' }, `Start ${fmtN(g.track.start)} → target ${fmtN(g.track.target)}${g.track.unit ? ' ' + g.track.unit : ''}.${rec ? ' Clear it to remove this day’s entry.' : ''}`)),
    err,
    h('button', { class: 'btn primary block', type: 'button', onclick: saveIt }, 'Save')));
}

function lastValueHint(g) {
  const s = C.progressSeries(state, g.id);
  return s.length ? `Last: ${fmtN(s[s.length - 1].value)}` : `Start: ${fmtN(g.track.start)}`;
}

const checkinTime = () => state.meta.checkinTime || '20:00';
const hhmm = d => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// End-of-day check-in: yesterday's (catch-up) first, else today's once it's past the check-in time.
function progressCard() {
  const t = today(), y = D.addDays(t, -1);
  let day = null;
  if (y >= state.meta.createdDay && !C.progressSkipped(state, y) && C.progressDue(state, y).length) day = y;
  else if (hhmm(now()) >= checkinTime() && !C.progressSkipped(state, t) && C.progressDue(state, t).length) day = t;
  if (!day) return null;
  const goals = C.progressDue(state, day);
  const vals = {};
  const err = h('p', { class: 'err', hidden: true });
  const save = () => {
    const entries = Object.entries(vals).filter(([, v]) => v !== '');
    if (!entries.length) { err.textContent = 'Enter at least one number, or tap Skip.'; err.hidden = false; return; }
    try { for (const [id, v] of entries) C.recordProgress(state, id, day, v, now()); commit(); toast('Progress saved'); }
    catch (e) { err.textContent = e.message; err.hidden = false; }
  };
  return h('div', { class: 'checkin' },
    h('div', { class: 'checkin-h' }, h('strong', null, day === t ? 'Record today’s progress' : `Record yesterday’s progress`),
      h('span', { class: 'muted small' }, D.dayLabel(day))),
    goals.map(g => {
      const id = 'ci-' + g.id;
      const inp = h('input', { class: 'input', id, type: 'number', inputmode: 'decimal', step: 'any', placeholder: lastValueHint(g), oninput: e => { vals[g.id] = e.target.value; } });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
      return h('div', { class: 'checkin-row' },
        h('label', { for: id }, g.title, h('span', { class: 'muted small' }, ` → ${fmtN(g.track.target)}${g.track.unit ? ' ' + g.track.unit : ''}`)),
        h('div', { class: 'inline' }, inp, g.track.unit ? h('span', { class: 'muted' }, g.track.unit) : null));
    }),
    err,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', type: 'button', onclick: () => act(() => C.skipProgress(state, day)) }, 'Skip'),
      h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save')));
}

function metricBlock(t) {
  const series = C.metricSeries(state, t.id);
  const fig = h('div', { class: 'fig' });
  const svg = svgEl('svg', { role: 'img', 'aria-label': `${t.metric.label || t.title} over time` });
  fig.append(svg);
  const draw = () => drawChart(svg, series, t.metric);
  const ro = new ResizeObserver(draw);
  ro.observe(fig);
  const recent = series.slice(-8).reverse();
  return sec(`${t.metric.label || t.title}${t.metric.unit ? ` (${t.metric.unit})` : ''} · ${t.title}`, null,
    series.length ? fig : empty('No values yet. Check off this task to record one.'),
    recent.length ? h('ul', { class: 'list vals' }, recent.map(v => h('li', { class: 'row' },
      h('div', { class: 'body' }, h('div', { class: 't' }, D.dayLabel(v.day)), h('div', { class: 'm' }, D.timeLabel(new Date(v.at)))),
      h('span', { class: 'num' }, String(v.value)),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Correct value', onclick: () => openCorrection(v, t) }, '✎')))) : null);
}

function drawChart(svg, series, metric) {
  const W = svg.clientWidth || svg.parentNode.clientWidth, H = svg.clientHeight || 200;
  svg.replaceChildren();
  if (!W || !series.length) return;
  const vals = series.map(s => s.value);
  const target = metric.target !== null && metric.target !== undefined && metric.target !== '' ? +metric.target : null;
  let lo = Math.min(...vals, ...(target !== null ? [target] : [])), hi = Math.max(...vals, ...(target !== null ? [target] : []));
  if (hi === lo) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
  const L = 40, R = 10, T = 10, B = 22;
  const d0 = series[0].day, d1 = series[series.length - 1].day;
  const span = Math.max(1, D.diffDays(d0, d1));
  const x = day => L + (W - L - R) * (series.length === 1 ? 0.5 : D.diffDays(d0, day) / span);
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const fmt = v => (Math.abs(hi - lo) < 10 ? v.toFixed(1) : Math.round(v)).toString();
  for (const v of [lo + pad, (lo + hi) / 2, hi - pad]) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }));
    const tx = svgEl('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }); tx.textContent = fmt(v); svg.append(tx);
  }
  if (target !== null) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: y(target), y2: y(target), stroke: 'var(--done)', 'stroke-dasharray': '5 4', 'stroke-width': 1.5 }));
    const tt = svgEl('text', { x: W - R, y: y(target) - 5, 'text-anchor': 'end', style: 'fill:var(--done)' }); tt.textContent = 'Target ' + target; svg.append(tt);
  }
  const path = series.map((s, i) => `${i ? 'L' : 'M'}${x(s.day).toFixed(1)},${y(s.value).toFixed(1)}`).join('');
  svg.append(svgEl('path', { d: path, fill: 'none', stroke: 'var(--goal)', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  for (const s of series.slice(-40)) svg.append(svgEl('circle', { cx: x(s.day), cy: y(s.value), r: 3.2, fill: 'var(--goal)' }));
  const a = svgEl('text', { x: L, y: H - 4 }); a.textContent = D.dayLabel(d0, false); svg.append(a);
  if (series.length > 1 && W > 260) { const b = svgEl('text', { x: W - R, y: H - 4, 'text-anchor': 'end' }); b.textContent = D.dayLabel(d1, false); svg.append(b); }
}

// ----- Traits -----
function traitsSection() {
  const wrap = h('div', { id: 'traits' });
  const traits = activeTraits();
  wrap.append(sec('This week I am', linkBtn('Add trait', () => openForm({ kind: 'trait', level: 'week' })),
    traits.length ? h('div', null, traits.map(traitCard)) :
      empty('Pick a character trait to practice this week — “Charitable”, “Patient”, “Disciplined” — then add tasks that live it out.')));
  const past = Object.values(state.items).filter(x => x.kind === 'trait' && x.status !== 'active')
    .sort((a, b) => (b.period || '').localeCompare(a.period || ''));
  if (past.length) wrap.append(sec('Past traits', null, list(past.slice(0, 30).map(tr => {
    const s = C.traitSummary(state, tr.id);
    return h('li', { class: 'row' },
      h('div', { class: 'body' }, h('div', { class: 't' }, tr.title), h('div', { class: 'm' }, D.periodLabel('week', tr.period), s.counted ? ` · ${s.pct}% of tasks` : '')),
      h('strong', { style: 'color:var(--trait);font-size:18px' }, tr.rating ? `${tr.rating}/5` : '—'));
  }))));
  return wrap;
}

function traitCard(tr) {
  const t = today();
  const tasks = C.children(state, tr.id).filter(k => k.kind === 'task' && (k.status === 'active' || (k.status === 'done' && k.period >= tr.period.slice(1))));
  const s = C.traitSummary(state, tr.id);
  return h('div', { class: 'card trait' },
    h('div', { style: 'display:flex;align-items:flex-start;gap:8px' },
      h('h3', { style: 'flex:1' }, tr.title),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + tr.title, onclick: () => openActions(tr) }, '⋯')),
    h('p', { class: 'muted', style: 'margin:0 0 8px;font-size:14px' }, s.counted ? `${s.done} of ${s.counted} done so far · rate yourself 1–5 at week’s end` : 'Rate yourself 1–5 at the end of the week'),
    list(tasks.map(k => taskRow(k, t, { hideChain: true }))),
    h('div', { class: 'adds' }, h('button', { class: 'chip', type: 'button', onclick: () => openForm({ kind: 'task', level: 'day', parentId: tr.id }) }, '+ Task')));
}

// ----- Lists (tasks + gets) -----
function segmented(options, value, onPick) {
  return h('div', { class: 'seg', role: 'group' }, options.map(([v, label]) =>
    h('button', { type: 'button', 'aria-pressed': v === value ? 'true' : 'false', onclick: () => onPick(v) }, label)));
}

function viewLists() {
  const t = today();
  const wrap = h('div');
  wrap.append(promptBanner() || '');
  wrap.append(segmented([['tasks', 'Tasks'], ['gets', 'Gets']], ui.listTab, v => { ui.listTab = v; setSetting('ui', ui); render(); }));
  const done = [];
  if (ui.listTab === 'gets') {
    const sorted = items => items.sort((a, b) => (a.waitUntil || '').localeCompare(b.waitUntil || '') || a.createdAt.localeCompare(b.createdAt));
    const todayG = C.listFor(state, 'get', 'today', t), weekG = C.listFor(state, 'get', 'week', D.weekKey(t));
    done.push(...todayG.filter(g => g.status === 'done' && g.doneDay === t), ...weekG.filter(g => g.status === 'done' && g.doneDay === t));
    wrap.append(sec('Get today', linkBtn('Add', () => openForm({ kind: 'get', level: 'today' })),
      list(sorted(todayG.filter(g => g.status === 'active')).map(getRow)) || empty('Nothing to get today.')));
    wrap.append(sec('Get this week', linkBtn('Add', () => openForm({ kind: 'get', level: 'week' })),
      list(sorted(weekG.filter(g => g.status === 'active')).map(getRow)) || empty('Nothing on this week’s list. Add things to grab on your next store run.')));
    wrap.append(sec('Waiting', linkBtn('Add', () => openForm({ kind: 'get', level: 'waiting' })),
      list(sorted(C.listFor(state, 'get', 'waiting', null)).map(getRow)) || empty('Thinking about buying something? Put it on a timer — you’ll be asked if you still want it.')));
  } else {
    const split = (items, day) => { const o = []; for (const it of items) (C.isDoneOn(state, it, day) ? done : o).push(it); return o; };
    const byCreated = (a, b) => a.createdAt.localeCompare(b.createdAt);
    const dayT = split(C.tasksForDay(state, t).filter(x => x.level === 'day'), t).sort(byCreated);
    wrap.append(sec('Today', linkBtn('Add', () => openForm({ kind: 'task', level: 'day' })), list(dayT.map(it => taskRow(it, t))) || empty('Nothing left for today.')));
    const wk = split(C.listFor(state, 'task', 'week', D.weekKey(t)), t).sort(byCreated);
    wrap.append(sec('This week', linkBtn('Add', () => openForm({ kind: 'task', level: 'week' })), list(wk.map(it => taskRow(it, t, { planTag: true }))) || empty('No weekly tasks.')));
    const q = split(C.listFor(state, 'task', 'quarter', D.quarterKey(t)), t).sort(byCreated);
    wrap.append(sec('This quarter', linkBtn('Add', () => openForm({ kind: 'task', level: 'quarter' })), list(q.map(it => taskRow(it, t, { planTag: true }))) || empty('No quarterly tasks — e.g. “Pay property tax”.')));
    const rules = Object.values(state.items).filter(x => x.kind === 'task' && x.recur && x.status === 'active')
      .sort((a, b) => a.title.localeCompare(b.title));
    if (rules.length) wrap.append(sec('Repeating', null, list(rules.map(it => h('li', { class: 'row' },
      h('div', { class: 'body' }, h('div', { class: 't' }, it.title),
        h('div', { class: 'm' }, h('span', null, '↻ ', repeatLabel(it)), taskTime(it) ? h('span', null, D.hhmmLabel(taskTime(it))) : null,
          it.recurEnd && it.recurEnd.type === 'date' ? h('span', null, 'until ' + D.dayLabel(it.recurEnd.date, false)) : null,
          it.recurEnd && it.recurEnd.type === 'parent' ? h('span', null, 'ends with parent') : null, chainTag(it))),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it) }, '⋯'))))));
    const tomorrow = D.addDays(t, 1);
    const planned = Object.values(state.items).filter(x => x.kind === 'task' && x.level === 'day' && !x.recur && x.period > t && x.status === 'active')
      .sort((a, b) => a.period.localeCompare(b.period) || (taskTime(a) || '').localeCompare(taskTime(b) || ''));
    if (planned.length) wrap.append(sec('Coming up', null, list(planned.map(it => h('li', { class: 'row tap', onclick: e => { if (!e.target.closest('button')) schedOpen('day', it.period); } },
      h('span', { class: 'time' }, it.period === tomorrow ? 'Tmrw' : D.dayLabel(it.period, false)),
      h('div', { class: 'body' }, h('div', { class: 't' }, it.title), h('div', { class: 'm' }, taskTime(it) ? D.hhmmLabel(taskTime(it)) : null, it.src ? h('span', { class: 'tag cal' }, 'Calendar') : null, chainTag(it))),
      h('button', { class: 'more', type: 'button', 'aria-label': 'Options for ' + it.title, onclick: () => openActions(it) }, '⋯'))))));
  }
  if (done.length) wrap.append(h('section', { class: 'sec done-sec' },
    h('button', { class: 'link done-toggle', type: 'button', 'aria-expanded': showDone ? 'true' : 'false', onclick: () => { showDone = !showDone; render(); } },
      showDone ? `Hide completed (${done.length})` : `Completed (${done.length}) — show`),
    showDone ? list(done.map(it => it.kind === 'get' ? getRow(it) : taskRow(it, t))) : null));
  return wrap;
}

// ----- Settings -----
function viewSettings() {
  const wrap = h('div');
  const urlIn = h('input', { class: 'input', type: 'url', placeholder: 'https://script.google.com/macros/s/…/exec', value: conn ? conn.url : '', autocomplete: 'off', inputmode: 'url', id: 'scriptUrl' });
  const err = h('p', { class: 'err', hidden: true });
  const connectBtn = h('button', {
    class: 'btn primary', type: 'button', onclick: async () => {
      const url = urlIn.value.trim();
      err.hidden = true;
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { err.textContent = 'Paste the Web app URL from Apps Script (it starts with https://script.google.com/).'; err.hidden = false; return; }
      connectBtn.disabled = true; connectBtn.textContent = 'Connecting…';
      try {
        const p = await S.pair(url);
        conn = { url, secret: p.secret, sheetUrl: p.sheetUrl, sheetName: p.sheetName };
        setSetting('conn', conn);
        setSync('idle', 'Connected');
        toast('Connected to ' + (p.sheetName || 'your sheet'));
        // A fresh install connecting to a sheet that already has data: offer to restore before any sync.
        if (!Object.keys(state.items).length && !Object.keys(state.records).length) {
          let data = null;
          try { data = await S.restore(conn); } catch (_) { data = null; }
          if (data && data.items && Object.keys(data.items).length) {
            const n = Object.keys(data.items).length;
            if (await confirmSheet('Restore your data?', `This sheet has a backup with ${n} item${n === 1 ? '' : 's'}. Restore it to this phone?`, 'Restore')) {
              state = data;
              state.sheet = { ...(data.sheet || {}), lastBackup: null };
              C.closeThrough(state, now());
              await save();
              toast('Restored');
            }
          }
        }
        render();
        runSync();
      } catch (e) {
        err.textContent = /Failed to fetch|NetworkError|Load failed/.test(e.message) ? 'Couldn’t reach that URL. Check it’s the Web app URL and that access is set to “Anyone”.' : e.message;
        err.hidden = false;
      } finally { connectBtn.disabled = false; connectBtn.textContent = 'Connect'; }
    },
  }, 'Connect');

  if (conn) {
    wrap.append(sec('Google', null, h('div', { class: 'card' },
      h('dl', { class: 'kv' },
        h('dt', null, 'Sheet'), h('dd', null, conn.sheetUrl ? h('a', { href: conn.sheetUrl, target: '_blank', rel: 'noopener' }, conn.sheetName || 'Open sheet') : (conn.sheetName || 'Connected')),
        h('dt', null, 'Status'), h('dd', null, sync.msg || 'Ready'),
        h('dt', null, 'Last sync'), h('dd', null, sync.at ? D.timeLabel(sync.at) : '—'),
        h('dt', null, 'Waiting'), h('dd', null, `${Object.keys(state.dirty).length} sheet cell(s), ${state.calOps.length} calendar change(s)`)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => runSync() }, 'Sync now'),
        h('button', { class: 'btn', type: 'button', onclick: doRestore }, 'Restore from sheet'),
        h('button', {
          class: 'btn danger', type: 'button', onclick: async () => {
            if (!await confirmSheet('Disconnect?', 'Your data stays on this phone. To reconnect this sheet later, run resetPairing in Apps Script first.', 'Disconnect', true)) return;
            conn = null; setSetting('conn', null); setSync('off', ''); render();
          },
        }, 'Disconnect')))));
  } else {
    wrap.append(sec('Connect Google', null, h('div', { class: 'card' },
      h('p', { style: 'margin-top:0' }, 'Paste the Web app URL from your sheet’s Apps Script (see the setup guide).'),
      h('div', { class: 'field' }, h('label', { for: 'scriptUrl' }, 'Apps Script Web app URL'), urlIn),
      err,
      h('div', { class: 'btn-row' }, connectBtn))));
  }
  const ciIn = h('input', { class: 'input', type: 'time', id: 'checkinTime', value: checkinTime(), style: 'max-width:160px',
    onchange: e => { if (e.target.value) act(() => { state.meta.checkinTime = e.target.value; }); } });
  wrap.append(sec('Daily check-in', null, h('div', { class: 'card' },
    h('div', { class: 'field', style: 'margin:0' }, h('label', { for: 'checkinTime' }, 'Ask for goal progress from'), ciIn,
      h('p', { class: 'hint' }, 'From this time, Plan asks where you are on each goal. If you miss a day, it asks about yesterday the next time you open the app.')))));
  wrap.append(remindersSection());
  wrap.append(sec('Your data', null, h('div', { class: 'card' },
    h('p', { style: 'margin-top:0' }, 'Everything is stored on this phone and backed up to a hidden tab in your sheet each sync.'),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn', type: 'button', onclick: async () => {
          try { await navigator.clipboard.writeText(JSON.stringify(state)); toast('Copied all data'); } catch { toast('Copy not allowed here'); }
        },
      }, 'Copy data (JSON)'),
      h('button', { class: 'btn danger', type: 'button', onclick: eraseAll }, 'Erase everything')))));
  wrap.append(h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px' },
    h('p', { class: 'hint' }, 'Life Track · works offline · ' + APP_VERSION),
    h('button', { class: 'btn', type: 'button', onclick: checkForUpdate }, 'Check for updates')));
  return wrap;
}

function remindersSection() {
  const r = C.remindSettings(state);
  const set = ch => act(() => { state.meta.remind = { ...C.remindSettings(state), ...ch }; });
  const sel = (id, val, opts, key, label) => h('select', { class: 'input', id, 'aria-label': label, style: 'max-width:170px', onchange: e => set({ [key]: +e.target.value }) },
    opts.map(([v, l]) => h('option', { value: v, selected: v === val ? true : null }, l)));
  const time = (id, val, key, label) => h('input', { class: 'input', type: 'time', id, value: val, 'aria-label': label, style: 'max-width:140px', onchange: e => { if (e.target.value) set({ [key]: e.target.value }); } });
  return sec('Reminders', null, h('div', { class: 'card' },
    h('label', { class: 'switch' }, h('span', { class: 'lab', style: 'margin:0' }, 'Phone reminders (Google Calendar)'),
      h('input', { type: 'checkbox', id: 'remOn', checked: r.on ? true : null, onchange: e => set({ on: e.target.checked }) })),
    r.on ? h('div', null,
      h('div', { class: 'field' }, h('label', { for: 'remBefore' }, 'Scheduled tasks: alert'),
        sel('remBefore', r.before, [[0, 'At start time'], [5, '5 min before'], [10, '10 min before'], [15, '15 min before'], [30, '30 min before'], [60, '1 hour before']], 'before', 'Alert before scheduled tasks')),
      h('div', { class: 'field' }, h('label', { for: 'remEvery' }, 'Unscheduled tasks not done yet: remind every'),
        sel('remEvery', r.every, [[1, '1 hour'], [2, '2 hours'], [3, '3 hours'], [4, '4 hours'], [6, '6 hours']], 'every', 'Remind every'),
        h('div', { class: 'inline', style: 'margin-top:8px' }, h('span', { class: 'muted' }, 'from'), time('remFrom', r.from, 'from', 'Reminders start'), h('span', { class: 'muted' }, 'to'), time('remTo', r.to, 'to', 'Reminders end')))) : null,
    h('p', { class: 'hint' }, 'Reminders are Google Calendar alerts: scheduled tasks on your “Goals” calendar, and a “Life Track reminders” calendar listing what’s left. Install the Google Calendar app and allow its notifications. They update each time the app syncs, so a task you check off while offline may still be listed.')));
}

async function doRestore() {
  if (!await confirmSheet('Restore from sheet?', 'Replaces everything on this phone with the last backup saved in your sheet.', 'Restore', true)) return;
  try {
    const data = await S.restore(conn);
    if (!data || !data.items) throw new Error('Backup is empty');
    state = data;
    state.sheet = { ...(data.sheet || {}), lastBackup: null };
    C.closeThrough(state, now());
    await save();
    render();
    toast('Restored');
    maybeOpenReview();
  } catch (e) { toast(e.message); }
}

async function eraseAll() {
  const ok = await confirmSheet('Erase everything?', 'Deletes all goals, tasks, gets and history from this phone. Your Google Sheet is not changed.', 'Erase', true);
  if (!ok) return;
  state = C.newState(today());
  await save();
  render();
  toast('Erased');
}

// ---------------- sheets (modals) ----------------
let sheetResolve = null;
function openSheet(title, body, onClose) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').replaceChildren(body);
  $('#sheet').hidden = false;
  openSheet.onClose = onClose || null;
  setTimeout(() => { const f = $('#sheetBody').querySelector('input:not([type=checkbox]):not([type=date]),textarea'); if (f && !f.disabled) f.focus({ preventScroll: true }); }, 60);
}
function closeSheet() {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true;
  $('#sheetBody').replaceChildren();
  const cb = openSheet.onClose; openSheet.onClose = null;
  if (sheetResolve) { const r = sheetResolve; sheetResolve = null; r(false); }
  if (cb) cb();
}

function confirmSheet(title, message, okLabel = 'OK', danger = false) {
  return new Promise(resolve => {
    const body = h('div', null,
      h('p', { style: 'margin-top:0' }, message),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => closeSheet() }, 'Cancel'),
        h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'button', onclick: () => { const r = sheetResolve; sheetResolve = null; closeSheet(); r(true); } }, okLabel)));
    if (sheetResolve) sheetResolve(false);
    openSheet(title, body);
    sheetResolve = resolve;
  });
}

function openMetric(it) {
  const inp = h('input', { class: 'input', type: 'number', inputmode: 'decimal', step: 'any', id: 'mv' });
  const err = h('p', { class: 'err', hidden: true });
  const submit = () => {
    try { C.checkOff(state, it.id, now(), inp.value); closeSheet(); commit(); }
    catch (e) { err.textContent = e.message; err.hidden = false; }
  };
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  openSheet(it.title, h('div', null,
    h('div', { class: 'field' }, h('label', { for: 'mv' }, `${it.metric.label || 'Value'}${it.metric.unit ? ` (${it.metric.unit})` : ''}`), inp),
    it.metric.target !== null && it.metric.target !== undefined && it.metric.target !== '' ? h('p', { class: 'hint' }, `Target: ${it.metric.target}`) : null,
    err,
    h('button', { class: 'btn primary block', type: 'button', onclick: submit }, 'Save & check off')));
}

function openCorrection(v, t) {
  const inp = h('input', { class: 'input', type: 'number', inputmode: 'decimal', step: 'any', value: String(v.value), id: 'cv' });
  const err = h('p', { class: 'err', hidden: true });
  openSheet('Correct value', h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, `${t.title} · ${D.dayLabel(v.day)}`),
    h('div', { class: 'field' }, h('label', { for: 'cv' }, `${t.metric.label || 'Value'}${t.metric.unit ? ` (${t.metric.unit})` : ''}`), inp),
    err,
    h('button', {
      class: 'btn primary block', type: 'button', onclick: () => {
        try { C.correctMetric(state, v.recId, inp.value); closeSheet(); commit(); toast('Updated'); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
      },
    }, 'Save')));
}

// ----- item actions -----
function openSetTime(it, day) {
  const t = today();
  let def = (it.sched && it.sched.time) || '09:00';
  if (day === t) { const n = now(), m = Math.ceil((n.getHours() * 60 + n.getMinutes()) / 15) * 15; if (toMin(def) < m) def = fromMin(Math.min(m, 23 * 60 + 45)); }
  const inp = h('input', { class: 'input', type: 'time', value: def, step: 900, 'aria-label': 'Time' });
  openSheet(`${it.title} · ${dayWord(day)}`, h('div', null,
    h('div', { class: 'field' }, inp),
    h('button', { class: 'btn primary block', type: 'button', onclick: () => {
      const v = inp.value;
      if (!/^\d\d:\d\d$/.test(v)) { toast('Pick a time'); return; }
      closeSheet();
      act(() => C.setTime(state, it.id, day, v, now(), it.sched && it.sched.dur));
      toast(`${it.title} · ${D.hhmmLabel(v)}`);
    } }, 'Save')));
}

// Tasks that can be marked done on an earlier day (your own, no number to record; a repeat must have been due)
function canDoneEarlier(it) {
  if (!it || it.kind !== 'task' || it.src || it.metric || it.status !== 'active') return false;
  const y = D.addDays(today(), -1);
  if (it.recur) return (it.level !== 'day' || C.isDueOn(it, y)) && !C.isDoneOn(state, it, y);
  return it.level === 'day' || D.periodKey(it.level, y) === it.period;
}
function openDoneEarlier(it, day) {
  const def = taskTime(it) || fromMin(Math.min(Math.floor((now().getHours() * 60 + now().getMinutes()) / 15) * 15, 23 * 60 + 45));
  const inp = h('input', { class: 'input', type: 'time', value: def, step: 900, 'aria-label': 'Time it was done' });
  openSheet(`Done ${dayWord(day)}: ${it.title}`, h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, 'What time did you do it?'),
    h('div', { class: 'field' }, inp),
    h('button', { class: 'btn primary block', type: 'button', onclick: () => {
      const v = inp.value;
      if (!/^\d\d:\d\d$/.test(v)) { toast('Pick a time'); return; }
      closeSheet();
      if (act(() => C.doneOnDay(state, it.id, day, v, now()))) toast(`${it.title} · done ${dayWord(day)} ${D.hhmmLabel(v)}`);
    } }, 'Mark done')));
}

function openActions(it, ctx = {}) {
  const t = today();
  const btns = [];
  const done = it.kind === 'task' && it.recur ? C.isDoneOn(state, it, t) : it.status === 'done';
  if (it.src) {
    openSheet(it.title, h('div', null,
      h('p', { style: 'margin-top:0' }, 'From your Google Calendar', it.time ? ` · ${D.hhmmLabel(it.time)}` : '', '. Move or delete it in Google Calendar and this task follows.')));
    return;
  }
  if (it.status === 'active') btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); openForm({ edit: it }); } }, 'Edit'));
  if (it.status === 'active' && reschedBox(it, ctx.day || today())) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); openReschedule(it); } }, 'Reschedule…'));
  if (it.kind === 'task' && it.status === 'active' && !done && (ctx.day || t) >= t) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); openSetTime(it, ctx.day || t); } }, taskTime(it) ? 'Change time…' : 'Set a time…'));
  if (it.kind === 'task' && it.sched && it.sched.time && it.status === 'active') btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); act(() => C.clearTime(state, it.id)); toast('Moved to Anytime'); } }, 'Remove time (move to Anytime)'));
  if ((ctx.day || t) === t && !done && canDoneEarlier(it)) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); openDoneEarlier(it, D.addDays(t, -1)); } }, 'Done yesterday…'));
  if (done && (it.recur ? true : it.doneDay === t)) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); act(() => C.uncheck(state, it.id, now())); } }, 'Undo check-off'));
  // planning weekly/quarterly items onto a day
  if (C.isPlannable(it) && it.status === 'active' && !done) {
    if (ctx.day && ctx.day >= t && it.plan && it.plan.day === ctx.day) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); act(() => C.unplanItem(state, it.id)); toast('Removed from ' + (ctx.day === t ? 'today' : D.dayLabel(ctx.day))); } }, 'Remove from ' + (ctx.day === t ? 'today' : D.dayLabel(ctx.day))));
    else if (it.plan && it.plan.day >= t) btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); act(() => C.unplanItem(state, it.id)); } }, 'Unplan (was ' + (it.plan.day === t ? 'today' : D.dayLabel(it.plan.day)) + ')'));
  }
  if ((it.kind === 'goal') && it.status === 'active') btns.push(h('button', { class: 'btn block', type: 'button', onclick: async () => { closeSheet(); if (await confirmSheet('Goal achieved?', `Mark “${it.title}” as done?`, 'Mark done')) act(() => C.checkOff(state, it.id, now())); } }, 'Mark goal done'));
  if (it.kind === 'sub' && it.status === 'active') btns.push(h('button', { class: 'btn block', type: 'button', onclick: () => { closeSheet(); act(() => C.checkOff(state, it.id, now())); } }, 'Mark sub-goal done'));
  if (it.status === 'active' && it.kind !== 'trait') btns.push(h('button', {
    class: 'btn block', type: 'button', onclick: async () => {
      closeSheet();
      const extra = (it.kind === 'goal' || it.kind === 'sub') ? ' Its sub-goals are dropped too; repeating tasks set to “end with parent” stop; other tasks become standalone.' : '';
      if (await confirmSheet(it.recur ? 'Stop repeating?' : 'Drop?', `“${it.title}” will be recorded as dropped.${extra}`, it.recur ? 'Stop' : 'Drop', true)) act(() => C.dropItem(state, it.id, today()));
    },
  }, it.recur ? 'Stop repeating (drop)' : 'Drop'));
  btns.push(h('button', {
    class: 'btn block danger', type: 'button', onclick: async () => {
      closeSheet();
      const n = (it.kind === 'goal' || it.kind === 'sub' || it.kind === 'trait') ? C.descendants(state, it.id).length : 0;
      const msg = `Deletes “${it.title}”${n ? ` and ${n} item${n === 1 ? '' : 's'} under it` : ''}, including history. Use this for mistakes — Drop keeps a record.${it.kind === 'goal' ? ' Its sheet tab is kept and marked “(deleted)”.' : ''}`;
      if (await confirmSheet('Delete?', msg, 'Delete', true)) {
        act(() => C.deleteItem(state, it.id));
        if (it.kind === 'goal' && route().name === 'goal') location.hash = '#goals';
      }
    },
  }, 'Delete'));
  const info = [];
  const ch = chain(it);
  if (ch.length) info.push(h('p', { class: 'muted', style: 'margin:0 0 10px' }, ch.map(parentLabel).join(' › ')));
  if (it.recur) info.push(h('p', { class: 'muted', style: 'margin:0 0 10px' }, '↻ ', repeatLabel(it)));
  openSheet(`${kindName[it.kind]}: ${it.title}`, h('div', null, info, h('div', { style: 'display:grid;gap:8px' }, btns)));
}

// ----- add / edit form -----
function openForm(opts = {}) {
  const editing = opts.edit || null;
  let kind = editing ? editing.kind : (opts.kind || defaultKindForRoute());
  let level = editing ? editing.level : (opts.level || C.LEVEL_OF_KIND[kind][0]);
  const forDay = !editing && opts.day && opts.day > today() ? opts.day : today();
  const f = {
    title: editing ? editing.title : '',
    parentId: editing ? editing.parentId : (opts.parentId || null),
    recurMode: editing && editing.recur ? (editing.recur.type === 'weekdays' ? 'days' : editing.recur.type === 'monthdays' ? 'month' : editing.recur.type === 'everyN' ? 'n' : 'on') : 'none',
    days: editing && editing.recur && editing.recur.days ? [...editing.recur.days] : [D.weekday(today())],
    n: editing && editing.recur && editing.recur.n ? editing.recur.n : 2,
    mdays: editing && editing.recur && editing.recur.type === 'monthdays' ? [...editing.recur.days] : [+forDay.slice(8, 10)],
    endType: editing && editing.recurEnd ? editing.recurEnd.type : 'never',
    endDate: editing && editing.recurEnd && editing.recurEnd.date ? editing.recurEnd.date : D.addDays(today(), 30),
    sched: editing ? !!editing.sched : !!opts.time,
    sDate: editing && editing.sched ? editing.sched.date : forDay,
    sTime: editing && editing.sched ? editing.sched.time : (opts.time || '09:00'),
    sDur: editing && editing.sched ? editing.sched.dur : 30,
    metric: editing ? !!editing.metric : false,
    mLabel: editing && editing.metric ? editing.metric.label : '',
    mUnit: editing && editing.metric ? editing.metric.unit : '',
    mTarget: editing && editing.metric && editing.metric.target !== null && editing.metric.target !== undefined ? String(editing.metric.target) : '',
    wait: 14, waitCustom: '',
    tStart: editing && editing.track ? String(editing.track.start) : '',
    tTarget: editing && editing.track ? String(editing.track.target) : '',
    tUnit: editing && editing.track ? editing.track.unit : '',
  };
  // parent must be compatible with initial kind/level
  if (f.parentId && !editing && !C.validParent(state, kind, level, f.parentId)) {
    const p = state.items[f.parentId];
    if (p && kind === 'task') {
      for (const l of ['day', 'week', 'quarter']) if (C.validParent(state, 'task', l, f.parentId)) { level = l; break; }
    }
  }
  const body = h('div');
  const err = h('p', { class: 'err', hidden: true });

  const draw = () => {
    const titleIn = h('input', { class: 'input', id: 'fTitle', value: f.title, maxlength: 200, autocomplete: 'off', placeholder: placeholderFor(kind), oninput: e => { f.title = e.target.value; } });
    titleIn.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    const parts = [];
    if (!editing) parts.push(segmented([['task', 'Task'], ['get', 'Get'], ['goal', 'Goal'], ['sub', 'Sub-goal'], ['trait', 'Trait']], kind, v => {
      kind = v; level = C.LEVEL_OF_KIND[v][0]; if (!C.validParent(state, kind, level, f.parentId)) f.parentId = null;
      if (kind === 'sub' && !f.parentId) { const ps = C.allowedParents(state, 'sub', level); f.parentId = ps[0] ? ps[0].id : null; }
      draw();
    }));
    parts.push(h('div', { class: 'field' }, h('label', { for: 'fTitle' }, 'Title'), titleIn));

    if (kind === 'task') {
      parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'When'),
        editing ? h('p', { style: 'margin:0' }, levelName[level]) :
          segmented([['day', 'Daily'], ['week', 'Weekly'], ['quarter', 'Quarterly']], level, v => {
            level = v; if (!C.validParent(state, kind, level, f.parentId)) f.parentId = null;
            if (f.recurMode !== 'none') f.recurMode = v === 'day' ? 'days' : 'on';
            draw();
          })));
      if (forDay !== today()) parts.push(h('p', { class: 'hint', style: 'margin-top:-4px' }, f.recurMode !== 'none' ? `Starts ${level === 'day' ? D.dayLabel(forDay) : D.periodLabel(level, D.periodKey(level, forDay))}.` : `For ${D.periodLabel(level, D.periodKey(level, forDay))}.`));
      parts.push(parentField());
      parts.push(repeatFields());
      parts.push(schedFields());
      parts.push(metricFields());
    } else if (kind === 'sub') {
      parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Level'),
        editing ? h('p', { style: 'margin:0' }, levelName[level]) :
          segmented([['quarter', 'Quarterly'], ['week', 'Weekly']], level, v => {
            level = v; if (!C.validParent(state, kind, level, f.parentId)) { const ps = C.allowedParents(state, 'sub', level); f.parentId = ps[0] ? ps[0].id : null; }
            draw();
          })));
      parts.push(parentField(true));
      parts.push(h('p', { class: 'hint' }, 'Sub-goals roll over each period until you check them off or drop them.'));
    } else if (kind === 'get' && !editing) {
      parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'List'),
        segmented([['today', 'Today'], ['week', 'This week'], ['waiting', 'Wait…']], level, v => { level = v; draw(); })));
      if (level === 'waiting') {
        const opts2 = [[3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']];
        parts.push(h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Ask me again in'),
          h('div', { class: 'adds' }, opts2.map(([d, l]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': f.wait === d && !f.waitCustom ? 'true' : 'false', onclick: () => { f.wait = d; f.waitCustom = ''; draw(); } }, l))),
          h('div', { class: 'inline' }, h('input', { class: 'input', type: 'number', min: 1, max: 730, inputmode: 'numeric', placeholder: 'Custom days', value: f.waitCustom, oninput: e => { f.waitCustom = e.target.value; } }), h('span', { class: 'muted' }, 'days'))));
      }
    } else if (kind === 'goal') {
      parts.push(trackFields());
      if (!editing) parts.push(h('p', { class: 'hint' }, 'A yearly goal. Break it into quarterly and weekly sub-goals and daily tasks.'));
    } else if (kind === 'trait' && !editing) {
      parts.push(h('p', { class: 'hint' }, 'A character trait for this week. You’ll rate yourself 1–5 when the week ends.'));
    }
    parts.push(err);
    parts.push(h('button', { class: 'btn primary block', type: 'button', onclick: submit }, editing ? 'Save' : 'Add'));
    body.replaceChildren(...parts);
    $('#sheetTitle').textContent = editing ? `Edit ${kindName[kind].toLowerCase()}` : 'Add';
  };

  const parentField = (required = false) => {
    const ps = C.allowedParents(state, kind, level);
    if (editing && editing.parentId && !ps.some(p => p.id === editing.parentId) && state.items[editing.parentId]) ps.unshift(state.items[editing.parentId]);
    const sel = h('select', { class: 'input', id: 'fParent', onchange: e => { f.parentId = e.target.value || null; if (!f.parentId && f.endType === 'parent') f.endType = 'never'; draw(); } },
      required ? null : h('option', { value: '' }, 'None (standalone)'),
      ps.map(p => h('option', { value: p.id, selected: p.id === f.parentId ? true : null }, parentLabel(p))));
    if (required && !ps.length) return h('div', { class: 'field' }, h('p', { class: 'err' }, level === 'quarter' ? 'Add a yearly goal first.' : 'Add a goal or quarterly sub-goal first.'));
    if (required && !f.parentId && ps[0]) f.parentId = ps[0].id;
    return h('div', { class: 'field' }, h('label', { for: 'fParent' }, required ? 'Part of' : 'Link to'), sel,
      !required && kind === 'task' ? h('p', { class: 'hint' }, level === 'quarter' ? 'Quarterly tasks can link to a yearly goal.' : 'Link to a goal, sub-goal, or this week’s trait — or leave standalone.') : null);
  };

  const repeatFields = () => {
    const wrap = h('div', { class: 'field' }, h('span', { class: 'lab' }, 'Repeat'));
    if (level === 'day') {
      wrap.append(segmented([['none', 'No'], ['days', 'Days of week'], ['month', 'Days of month'], ['n', 'Every N days']], f.recurMode, v => { f.recurMode = v; draw(); }));
      if (f.recurMode === 'days') wrap.append(h('div', { class: 'days', style: 'margin-top:8px' }, DOWS.map((d, i) => h('button', {
        class: 'chip', type: 'button', 'aria-pressed': f.days.includes(i) ? 'true' : 'false',
        onclick: () => { f.days = f.days.includes(i) ? f.days.filter(x => x !== i) : [...f.days, i]; draw(); },
      }, d.slice(0, 2)))));
      if (f.recurMode === 'month') {
        wrap.append(h('div', { class: 'days', style: 'margin-top:8px' }, Array.from({ length: 31 }, (_, i) => i + 1).map(d => h('button', {
          class: 'chip', type: 'button', 'aria-pressed': f.mdays.includes(d) ? 'true' : 'false', 'aria-label': 'Day ' + d,
          onclick: () => { f.mdays = f.mdays.includes(d) ? f.mdays.filter(x => x !== d) : [...f.mdays, d]; draw(); },
        }, String(d)))));
        wrap.append(h('p', { class: 'hint' }, f.mdays.length ? `Repeats monthly on the ${listJoin([...f.mdays].sort((a, b) => a - b).map(ordinal))}.${f.mdays.some(d => d > 28) ? ' Months without that date are skipped.' : ''}` : 'Pick one or more days.'));
      }
      if (f.recurMode === 'n') wrap.append(h('div', { class: 'inline', style: 'margin-top:8px' }, h('span', null, 'Every'),
        h('input', { class: 'input', type: 'number', min: 1, max: 365, inputmode: 'numeric', value: f.n, oninput: e => { f.n = +e.target.value; }, style: 'max-width:100px' }), h('span', null, 'days')));
    } else {
      wrap.append(h('label', { class: 'switch' }, h('span', null, level === 'week' ? 'Every week' : 'Every quarter'),
        h('input', { type: 'checkbox', checked: f.recurMode !== 'none' ? true : null, onchange: e => { f.recurMode = e.target.checked ? 'on' : 'none'; draw(); } })));
    }
    if (f.recurMode !== 'none') {
      const ends = [['never', 'Never'], ['date', 'On a date']];
      if (f.parentId) ends.unshift(['parent', 'With parent']);
      if (!ends.some(e => e[0] === f.endType)) f.endType = 'never';
      wrap.append(h('div', { style: 'margin-top:10px' }, h('span', { class: 'lab' }, 'Repeat ends'), segmented(ends, f.endType, v => { f.endType = v; draw(); })));
      if (f.endType === 'date') wrap.append(h('input', { class: 'input', type: 'date', value: f.endDate, min: today(), oninput: e => { f.endDate = e.target.value; }, style: 'margin-top:8px' }));
      if (f.endType === 'parent') wrap.append(h('p', { class: 'hint' }, 'Stops when the goal, sub-goal or trait it’s linked to is done, dropped, or (for traits) the week ends.'));
    }
    return wrap;
  };

  const schedFields = () => {
    const wrap = h('div', { class: 'field' });
    wrap.append(h('label', { class: 'switch' }, h('span', { class: 'lab', style: 'margin:0' }, 'Schedule on calendar'),
      h('input', { type: 'checkbox', checked: f.sched ? true : null, onchange: e => { f.sched = e.target.checked; draw(); } })));
    if (f.sched) {
      const durs = [[15, '15 min'], [30, '30 min'], [45, '45 min'], [60, '1 hr'], [90, '1.5 hr'], [120, '2 hr'], [180, '3 hr']];
      wrap.append(h('div', { class: 'inline' },
        h('input', { class: 'input', type: 'date', value: f.sDate, min: today(), oninput: e => { f.sDate = e.target.value; }, 'aria-label': f.recurMode !== 'none' ? 'Starting' : 'Date' }),
        h('input', { class: 'input', type: 'time', value: f.sTime, oninput: e => { f.sTime = e.target.value; }, 'aria-label': 'Time' }),
        h('select', { class: 'input', 'aria-label': 'Length', onchange: e => { f.sDur = +e.target.value; } }, durs.map(([v, l]) => h('option', { value: v, selected: v === f.sDur ? true : null }, l)))));
      wrap.append(h('p', { class: 'hint' }, f.recurMode !== 'none' ? 'Adds a repeating event to your “Goals” calendar, starting on this date.' : 'Adds an event to your “Goals” calendar.'));
    }
    return wrap;
  };

  const trackFields = () => h('div', { class: 'field' },
    h('span', { class: 'lab' }, 'Track progress'),
    h('div', { class: 'inline' },
      h('input', { class: 'input', type: 'number', step: 'any', inputmode: 'decimal', placeholder: 'Start (200)', value: f.tStart, oninput: e => { f.tStart = e.target.value; }, 'aria-label': 'Starting number' }),
      h('span', { class: 'muted' }, '→'),
      h('input', { class: 'input', type: 'number', step: 'any', inputmode: 'decimal', placeholder: 'Target (180)', value: f.tTarget, oninput: e => { f.tTarget = e.target.value; }, 'aria-label': 'Target number' }),
      h('input', { class: 'input', placeholder: 'Unit (lbs)', value: f.tUnit, maxlength: 20, oninput: e => { f.tUnit = e.target.value; }, 'aria-label': 'Unit', style: 'max-width:110px' })),
    h('p', { class: 'hint' }, 'Each evening you’ll enter where you are; progress is how far you’ve come from start to target. Leave blank to skip tracking.'));

  const metricFields = () => {
    const wrap = h('div', { class: 'field' });
    wrap.append(h('label', { class: 'switch' }, h('span', { class: 'lab', style: 'margin:0' }, 'Record a number when done'),
      h('input', { type: 'checkbox', checked: f.metric ? true : null, onchange: e => { f.metric = e.target.checked; draw(); } })));
    if (f.metric) wrap.append(h('div', { class: 'inline' },
      h('input', { class: 'input', placeholder: 'What (e.g. Weight)', value: f.mLabel, oninput: e => { f.mLabel = e.target.value; }, 'aria-label': 'Metric name' }),
      h('input', { class: 'input', placeholder: 'Unit (lb)', value: f.mUnit, oninput: e => { f.mUnit = e.target.value; }, 'aria-label': 'Unit', style: 'max-width:110px' }),
      h('input', { class: 'input', type: 'number', step: 'any', inputmode: 'decimal', placeholder: 'Target (optional)', value: f.mTarget, oninput: e => { f.mTarget = e.target.value; }, 'aria-label': 'Target' })));
    return wrap;
  };

  const submit = () => {
    err.hidden = true;
    try {
      if (!f.title.trim()) throw new Error('Give it a title');
      let recur = null, recurEnd = null, sched = null, metric = null;
      if (kind === 'task') {
        if (f.recurMode !== 'none') {
          if (level === 'day' && f.recurMode === 'days') { if (!f.days.length) throw new Error('Pick at least one day'); recur = { type: 'weekdays', days: [...f.days].sort() }; }
          else if (level === 'day' && f.recurMode === 'month') { if (!f.mdays.length) throw new Error('Pick at least one day of the month'); recur = { type: 'monthdays', days: [...f.mdays].sort((a, b) => a - b) }; }
          else if (level === 'day' && f.recurMode === 'n') { if (!(f.n >= 1)) throw new Error('Enter how many days'); recur = { type: 'everyN', n: f.n | 0, anchor: editing && editing.recur && editing.recur.anchor ? editing.recur.anchor : (f.sched ? f.sDate : forDay) }; }
          else if (level === 'week') recur = { type: 'weekly' };
          else if (level === 'quarter') recur = { type: 'quarterly' };
          recurEnd = { type: f.endType, date: f.endType === 'date' ? f.endDate : undefined };
          if (f.endType === 'date' && (!f.endDate || f.endDate < today())) throw new Error('Pick an end date from today on');
        }
        if (f.sched) {
          if (!f.sDate || !f.sTime) throw new Error('Pick a date and time');
          if (f.sDate < today() && !(editing && editing.sched && editing.sched.date === f.sDate)) throw new Error('Pick today or a later date');
          sched = { date: f.sDate, time: f.sTime, dur: f.sDur };
        }
        if (f.metric) metric = { label: f.mLabel.trim() || 'Value', unit: f.mUnit.trim(), target: f.mTarget === '' ? null : +f.mTarget };
      }
      let track = null;
      if (kind === 'goal' && (f.tStart !== '' || f.tTarget !== '')) track = C.checkTrack({ start: f.tStart, target: f.tTarget, unit: f.tUnit });
      if (editing) {
        const ch = { title: f.title };
        if (kind === 'task' || kind === 'sub') ch.parentId = f.parentId || null;
        if (kind === 'task') { ch.recur = recur; ch.recurEnd = recurEnd; ch.sched = sched; ch.metric = metric; }
        if (kind === 'goal') ch.track = track;
        C.editItem(state, editing.id, ch);
      } else {
        const fields = { kind, level, title: f.title, parentId: (kind === 'task' || kind === 'sub') ? f.parentId : null, recur, recurEnd, sched, metric, track };
        if (kind === 'task' && forDay > today()) {
          if (recur) fields.startDay = level === 'day' ? forDay : D.periodStart(level, D.periodKey(level, forDay));
          else fields.period = D.periodKey(level, forDay);
        }
        if (kind === 'get' && level === 'waiting') {
          const days = f.waitCustom ? +f.waitCustom : f.wait;
          if (!(days >= 1)) throw new Error('How many days should it wait?');
          fields.waitUntil = D.addDays(today(), days | 0);
        }
        C.createItem(state, fields, now());
      }
      closeSheet();
      commit();
      toast(editing ? 'Saved' : 'Added');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  };

  openSheet(editing ? 'Edit' : 'Add', body);
  draw();
}

function placeholderFor(kind) {
  return { task: 'e.g. 15-minute run', get: 'e.g. New pillow', goal: 'e.g. Lose 20 lb', sub: 'e.g. Run a 7-minute mile', trait: 'e.g. Charitable' }[kind];
}

function defaultKindForRoute() {
  const r = route().name;
  if (r === 'goals' || r === 'goal') return 'goal';
  if (r === 'lists' && ui.listTab === 'gets') return 'get';
  return 'task';
}

// ---------------- review ----------------
const TYPE_ORDER = { task: 0, get: 1, trait: 2, goal: 3, wait: 4 };

function openReview() {
  reviewDeferredOn = null;
  const body = h('div');
  const pending = { waitFor: null };
  const draw = () => {
    const ps = state.prompts.filter(p => state.items[p.itemId])
      .sort((a, b) => (a.day || '').localeCompare(b.day || '') || TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
    if (!ps.length) { closeSheet(); toast('All caught up'); return; }
    const parts = [h('p', { class: 'muted', style: 'margin-top:0' }, 'Unfinished repeating and calendar tasks were recorded as not done. Decide what happens to the rest.')];
    let lastGroup = null;
    for (const p of ps) {
      const it = state.items[p.itemId];
      const group = groupLabel(p, it);
      if (group !== lastGroup) { parts.push(h('h3', { style: 'font-size:14px;color:var(--muted);margin:16px 0 8px' }, group)); lastGroup = group; }
      parts.push(promptCard(p, it, pending, draw));
    }
    parts.push(h('button', { class: 'btn block', type: 'button', style: 'margin-top:8px', onclick: () => { reviewDeferredOn = today(); closeSheet(); } }, 'Finish later'));
    body.replaceChildren(...parts);
  };
  openSheet('Review', body, () => render());
  draw();
}

function pkLevel(pk) {
  if (!pk) return 'day';
  if (pk.startsWith('W')) return 'week';
  if (/-Q\d$/.test(pk)) return 'quarter';
  if (/^\d{4}$/.test(pk)) return 'year';
  return 'day';
}

function groupLabel(p, it) {
  if (p.type === 'wait') return 'Still want these?';
  if (p.type === 'trait') return 'Rate your week';
  if (p.type === 'goal') return `End of ${p.pk}`;
  return `Unfinished · ${D.periodLabel(pkLevel(p.pk), p.pk || p.day)}`;
}

function promptCard(p, it, pending, redraw) {
  const choose = (choice, days = null) => {
    try { C.resolvePrompt(state, p.id, choice, now(), days); save(); scheduleSync(); pending.waitFor = null; redraw(); }
    catch (e) { toast(e.message); }
  };
  const meta = [];
  const ch = chain(it);
  if (ch.length) meta.push(ch.map(x => x.title).join(' › '));
  if (it.carried) meta.push(`carried ${it.carried}×`);
  if (p.type === 'trait') {
    const s = C.traitSummary(state, it.id);
    return h('div', { class: 'rv' },
      h('div', { class: 'rt' }, `How ${it.title.toLowerCase()} were you this week?`),
      h('div', { class: 'rm' }, D.periodLabel('week', p.pk), s.counted ? ` · ${s.done} of ${s.counted} tasks done` : ''),
      s.recs.filter(r => !C.SHEET_ONLY.has(r.status)).length ? h('ul', null, s.recs.filter(r => !C.SHEET_ONLY.has(r.status)).map(r => h('li', null, C.recordLine(r), ` (${D.dayLabel(r.day)})`))) : null,
      h('div', { class: 'rate' }, [1, 2, 3, 4, 5].map(n => h('button', { class: 'chip', type: 'button', 'aria-label': `Rate ${n} of 5`, onclick: () => choose(String(n)) }, String(n)))));
  }
  if (p.type === 'goal') {
    const prog = C.goalProgress(state, it.id, p.pk);
    return h('div', { class: 'rv' },
      h('div', { class: 'rt' }, it.title),
      h('div', { class: 'rm' }, `${prog.track ? prog.pct + '% · ' : ''}${tallyText(prog.tasksDone)} in ${p.pk}. Keep it for ${+p.pk + 1}?`),
      h('div', { class: 'choices' }, h('button', { class: 'chip', type: 'button', onclick: () => choose('keep') }, 'Keep'), h('button', { class: 'chip', type: 'button', onclick: () => choose('drop') }, 'Drop')));
  }
  if (p.type === 'wait') meta.unshift(`waiting since ${D.dayLabel(it.waitedSince || it.createdDay, false)}`);
  const choices = C.promptChoices(state, p);
  const card = h('div', { class: 'rv' },
    h('div', { class: 'rt' }, p.type === 'wait' ? `Still want ${it.title}?` : it.title),
    meta.length ? h('div', { class: 'rm' }, meta.join(' · ')) : null,
    h('div', { class: 'choices' }, choices.map(([v, l]) => h('button', {
      class: 'chip', type: 'button', 'aria-pressed': pending.waitFor === p.id && v === 'waiting' ? 'true' : 'false',
      onclick: () => { if (v === 'waiting') { pending.waitFor = pending.waitFor === p.id ? null : p.id; redraw(); } else choose(v); },
    }, l))));
  if (pending.waitFor === p.id) {
    card.append(h('div', { class: 'choices' }, [[3, '3 days'], [7, '1 week'], [14, '2 weeks'], [30, '1 month']].map(([d, l]) =>
      h('button', { class: 'chip', type: 'button', onclick: () => choose('waiting', d) }, l))));
  }
  return card;
}

function maybeOpenReview() {
  if (state.prompts.length && reviewDeferredOn !== today() && $('#sheet').hidden) openReview();
}

// ---------------- lifecycle ----------------
function tick() {
  const t = today();
  if (t !== lastDay) {
    lastDay = t;
    C.closeThrough(state, now());
    save();
    render();
    maybeOpenReview();
    scheduleSync(500);
  }
}

async function boot() {
  window.__lifeTrackStarted = true;
  state = await loadState();
  if (!state || !state.items) state = C.newState(today());
  if (!state.calOps) state.calOps = [];
  if (!state.dirty) state.dirty = {};
  if (!state.prompts) state.prompts = [];
  requestPersistence();
  setSync(conn ? 'idle' : 'off', '');
  lastDay = null;
  tick();
  if (conn) scheduleSync(300);
}

document.addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
window.addEventListener('hashchange', () => { closeSheet(); render(); window.scrollTo(0, 0); });
window.addEventListener('online', () => scheduleSync(500));
window.addEventListener('offline', () => setSync('offline', 'Offline — will sync later'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state) { tick(); scheduleSync(800); } });
window.addEventListener('scroll', () => $('.top').classList.toggle('scrolled', window.scrollY > 4), { passive: true });
setInterval(() => { if (state) tick(); }, 30000);
$('#fab').addEventListener('click', () => {
  const r = route();
  if (r.name === 'goal') { openForm({ kind: 'sub', level: 'quarter', parentId: r.id }); return; }
  if (r.name === 'lists') { openForm(ui.listTab === 'gets' ? { kind: 'get', level: 'today' } : { kind: 'task', level: 'day' }); return; }
  if (r.name === 'plan') { openForm({ kind: 'task', level: 'day', day: drawerDay() }); return; }
  openForm({});
});
// ----- hold-and-drag on Plan: reorder Anytime, drop on the timeline (time) or on a day -----
let drag = null;
let dragJustEnded = -1e9;
const DRAG_HOLD_MS = 380;

document.addEventListener('touchstart', e => {
  const li = e.target.closest('[data-drag][data-id]');
  const ctl = e.target.closest('button, a, input, select');
  if (!li || e.touches.length !== 1 || (ctl && !ctl.matches('.chip-t, .tl-body'))) return;
  const p = e.touches[0];
  drag = { li, src: li.dataset.drag, id: li.dataset.id, x0: p.clientX, y0: p.clientY, x: p.clientX, y: p.clientY, active: false };
  drag.timer = setTimeout(startDrag, DRAG_HOLD_MS);
}, { passive: true });

function startDrag() {
  if (!drag) return;
  const r = drag.li.getBoundingClientRect();
  drag.active = true;
  drag.dx = drag.x0 - r.left; drag.dy = drag.y0 - r.top;
  const g = drag.li.cloneNode(true);
  g.classList.add('drag-ghost');
  g.removeAttribute('data-drag');
  g.style.width = r.width + 'px';
  document.body.append(g);
  drag.ghost = g;
  drag.li.classList.add('drag-src');
  document.body.classList.add('dragging-now');
  if (drag.src === 'backlog') $('#drawer').classList.add('peek');
  // a "next day" drop spot, mid-screen on the right, while dragging in Day view
  if (ui.schedLevel !== 'week' && ui.schedLevel !== 'month') {
    const next = D.addDays(drawerDay(), 1);
    drag.nextEl = h('div', { class: 'drop-next', 'data-drop-day': next, 'aria-hidden': 'true' },
      h('b', null, dayWord(next).replace(/^./, c => c.toUpperCase()) + ' →'), h('span', null, 'Anytime'));
    document.body.append(drag.nextEl);
    const dit = state.items[drag.id];
    if (drawerDay() === today() && canDoneEarlier(dit)) {
      const y = D.addDays(today(), -1);
      drag.prevEl = h('div', { class: 'drop-next drop-prev', 'data-drop-done': y, 'aria-hidden': 'true' },
        h('b', null, '← Yesterday'), h('span', null, 'Done'));
      document.body.append(drag.prevEl);
    }
  }
  if (navigator.vibrate) navigator.vibrate(8);
  moveGhost();
  drag.scroller = setInterval(autoScroll, 16);
}

function moveGhost() {
  const { ghost, x, y } = drag;
  ghost.style.transform = `translate(${x - drag.dx}px, ${y - drag.dy}px)`;
  findTarget();
}

function autoScroll() {
  if (!drag || !drag.active) return;
  const edge = 90, bottom = innerHeight - 150;
  let v = 0;
  if (drag.y < edge) v = -Math.ceil((edge - drag.y) / 6);
  else if (drag.y > bottom) v = Math.ceil((drag.y - bottom) / 6);
  if (v) { window.scrollBy(0, v); findTarget(); }
}

function clearMarks() {
  document.querySelectorAll('.drop-on').forEach(x => x.classList.remove('drop-on'));
  document.querySelectorAll('.drop-ph, .drop-time').forEach(x => x.remove());
}

function findTarget() {
  clearMarks();
  drag.target = null;
  const el = document.elementFromPoint(drag.x, drag.y);
  if (!el) return;
  const t = today();
  const ul = el.closest('.anytime[data-day]');
  if (ul && ul.dataset.day >= t) {
    const horiz = ul.classList.contains('chips');
    const kids = [...ul.children].filter(c => c.dataset.id && c !== drag.li);
    let idx = kids.length;
    for (let i = 0; i < kids.length; i++) {
      const r = kids[i].getBoundingClientRect();
      if (horiz ? (drag.y < r.top || (drag.y <= r.bottom && drag.x < r.left + r.width / 2)) : drag.y < r.top + r.height / 2) { idx = i; break; }
    }
    const ph = h('div', { class: 'drop-ph' + (horiz ? ' v' : ''), 'aria-hidden': 'true' });
    if (kids[idx]) ul.insertBefore(ph, kids[idx]); else ul.append(ph);
    drag.target = { kind: 'list', day: ul.dataset.day, ids: kids.map(k => k.dataset.id), idx };
    return;
  }
  const seg = el.closest('.tl-seg[data-slot-day]');
  if (seg) {
    const r = seg.getBoundingClientRect(), from = +seg.dataset.from, to = +seg.dataset.to;
    let m = from * 60 + Math.floor((drag.y - r.top) / HOUR_PX * 4) * 15;
    m = Math.max(from * 60, Math.min(to * 60 - 15, m));
    const hr = Math.floor(m / 60);
    const row = seg.querySelector(`.slot[data-hour="${hr}"]`);
    if (row) row.classList.add('drop-on');
    seg.append(h('div', { class: 'drop-time', style: `top:${(m - from * 60) / 60 * HOUR_PX}px` }, h('span', null, D.hhmmLabel(fromMin(m)))));
    drag.target = { kind: 'time', day: seg.dataset.slotDay, time: fromMin(m) };
    return;
  }
  const doneEl = el.closest('[data-drop-done]');
  if (doneEl) {
    doneEl.classList.add('drop-on');
    drag.target = { kind: 'done', day: doneEl.dataset.dropDone };
    return;
  }
  const dayEl = el.closest('[data-drop-day]');
  if (dayEl) {
    dayEl.classList.add('drop-on');
    drag.target = { kind: 'day', day: dayEl.dataset.dropDay };
  }
}

document.addEventListener('touchmove', e => {
  if (!drag) return;
  const p = e.touches[0];
  drag.x = p.clientX; drag.y = p.clientY;
  if (!drag.active) {
    if (Math.abs(p.clientY - drag.y0) > 8 || Math.abs(p.clientX - drag.x0) > 8) { clearTimeout(drag.timer); drag = null; }
    return;
  }
  e.preventDefault();
  moveGhost();
}, { passive: false });

function endDrag(cancel) {
  if (!drag) return;
  clearTimeout(drag.timer);
  const d = drag; drag = null;
  if (!d.active) return;
  clearInterval(d.scroller);
  d.ghost.remove();
  if (d.nextEl) d.nextEl.remove();
  if (d.prevEl) d.prevEl.remove();
  d.li.classList.remove('drag-src');
  document.body.classList.remove('dragging-now');
  $('#drawer').classList.remove('peek');
  const target = cancel ? null : d.target;
  clearMarks();
  dragJustEnded = performance.now();
  if (target) dropOn(d, target);
}

function dropOn(d, target) {
  const it = state.items[d.id];
  if (!it) return;
  try {
    if (target.kind === 'list') {
      const ids = target.ids.slice();
      ids.splice(target.idx, 0, it.id);
      if (d.src === 'backlog' || !isOnDay(it, target.day)) {
        moveToDay(it, target.day, d.src);
        if (taskTime(it)) C.clearTime(state, it.id);
      }
      C.setDayOrder(state, target.day, ids);
      commit();
      return;
    }
    if (target.kind === 'done') { openDoneEarlier(it, target.day); return; }
    if (target.kind === 'time') {
      if (it.kind === 'sub') {
        C.planItem(state, it.id, target.day, now());
        commit(); toast('Sub-goals don’t take a time · planned for ' + dayWord(target.day));
        return;
      }
      if (it.kind === 'task' && it.level === 'day' && !it.recur && it.period !== target.day) C.reschedule(state, it.id, { level: 'day', day: target.day }, now());
      if (taskTime(it) === target.time && it.sched && it.sched.date === target.day) return;
      try { C.setTime(state, it.id, target.day, target.time, now(), it.sched && it.sched.dur); }
      catch (e) {
        if (d.src === 'backlog' && C.isPlannable(it)) { C.planItem(state, it.id, target.day, now()); commit(); toast(e.message + ' · planned for ' + dayWord(target.day), 3600); return; }
        throw e;
      }
      commit();
      toast(`${it.title} · ${D.hhmmLabel(target.time)}${target.day === today() ? '' : ' ' + D.dayLabel(target.day)}${it.recur ? ' every time it repeats' : ''}`);
      return;
    }
    if (target.kind === 'day') {
      // lands in that day's Anytime: moved (or planned) there, with any set time removed
      const already = isOnDay(it, target.day) && d.src !== 'backlog';
      const timed = it.kind === 'task' && !it.recur && !!(it.sched && it.sched.time);
      if (already && !timed) return;
      if (!already) moveToDay(it, target.day, d.src);
      if (timed) C.clearTime(state, it.id);
      commit();
      toast(`${d.src === 'backlog' ? 'Planned for' : 'Moved to'} ${dayWord(target.day)} · Anytime`);
    }
  } catch (e) { commit(); toast(e.message); }
}
const isOnDay = (it, day) => (it.kind === 'task' && it.level === 'day' && !it.recur && it.period === day) || isPlannedOn(it, day) || (it.kind === 'task' && it.recur && C.isDueOn(it, day));
function moveToDay(it, day, src) {
  if (C.isPlannable(it)) { C.planItem(state, it.id, day, now()); return; }
  C.reschedule(state, it.id, { level: 'day', day }, now());
}

document.addEventListener('touchend', () => endDrag(false), { passive: true });
document.addEventListener('touchcancel', () => endDrag(true), { passive: true });
document.addEventListener('click', e => { if (performance.now() - dragJustEnded < 400) { e.stopPropagation(); e.preventDefault(); } }, true);
document.addEventListener('contextmenu', e => { if (e.target.closest('[data-drag]')) e.preventDefault(); });

// Swipe on Plan: on the week strip / month grid → change week or month; elsewhere → next/previous day, week or month.
let swipe = null;
$('#view').addEventListener('touchstart', e => {
  if (route().name !== 'plan' || e.touches.length !== 1 || !$('#sheet').hidden) { swipe = null; return; }
  const p = e.touches[0];
  if (e.target.closest('.anytime.chips')) { swipe = null; return; }
  swipe = { x: p.clientX, y: p.clientY, at: performance.now(), strip: !!e.target.closest('[data-strip]') };
}, { passive: true });
$('#view').addEventListener('touchend', e => {
  if (!swipe) return;
  const p = e.changedTouches[0];
  const dx = p.clientX - swipe.x, dy = p.clientY - swipe.y, dt = performance.now() - swipe.at;
  const s = swipe; swipe = null;
  if (performance.now() - dragJustEnded < 400) return;
  if (!(dt < 700 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.8)) return;
  const n = dx < 0 ? 1 : -1;
  if (s.strip && ui.schedLevel !== 'month') weekGo(n); else schedGo(n);
}, { passive: true });

$('#settingsBtn').addEventListener('click', () => { location.hash = '#settings'; });
$('#syncBtn').addEventListener('click', () => { if (conn) { toast(sync.status === 'err' ? sync.msg : 'Syncing…'); runSync(); } else location.hash = '#settings'; });

// Updates: check whenever the app comes to the front; when a new version takes over, reload into it
// (right away if no form is open, otherwise the next time the app goes to the background).
let swReg = null, reloadPending = false;
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { swReg = r; }).catch(() => { });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadPending) return;
    reloadPending = true;
    if ($('#sheet').hidden) location.reload();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (reloadPending) location.reload(); }
    else if (swReg) swReg.update().catch(() => { });
  });
}
async function checkForUpdate() {
  if (!swReg) { toast('Updates work only in the installed app'); return; }
  toast('Checking for updates…');
  try { await swReg.update(); } catch (_) { toast('Couldn’t check — are you online?'); return; }
  const w = swReg.installing || swReg.waiting;
  if (!w) { toast('You’re on the latest version (' + APP_VERSION + ')'); return; }
  toast('Updating…');
  // the new version takes over by itself; controllerchange reloads the page
  setTimeout(() => { if (!reloadPending) location.reload(); }, 8000);
}

boot();
