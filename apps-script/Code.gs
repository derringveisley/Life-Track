/**
 * Goal Tracker — Google Apps Script backend.
 * Lives inside YOUR Google Sheet (Extensions → Apps Script). Runs as you, so it can
 * write this sheet and read/write your Google Calendar. The phone app talks to it.
 *
 * Deploy: Deploy → New deployment → Web app → Execute as: Me → Who has access: Anyone.
 * The first app that connects is paired with a secret; other callers are refused.
 * To pair a new phone: run resetPairing() once from the editor, then connect again.
 */

const VERSION = 3;
const SS = SpreadsheetApp.getActive();
const PROPS = PropertiesService.getDocumentProperties();
const KEY_ROW = 1, BANNER_ROW = 2, HEADER_ROW = 3, FIRST_DATA_ROW = 4;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function doGet() {
  return json({ ok: true, app: 'goal-tracker', version: VERSION, paired: !!PROPS.getProperty('secret') });
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json({ ok: false, error: 'Bad request' }); }
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(25000)) return json({ ok: false, error: 'Busy, try again' });
  try {
    const ops = body.ops || [];
    const secret = PROPS.getProperty('secret');
    const isPair = ops.length === 1 && ops[0].op === 'pair';
    if (!secret) {
      if (!isPair) return json({ ok: false, error: 'not paired' });
    } else if (!isPair && body.secret !== secret) {
      return json({ ok: false, error: 'unauthorized' });
    }
    const results = ops.map(o => {
      try {
        if (!OPS[o.op]) throw new Error('Unknown op ' + o.op);
        return { ok: true, data: OPS[o.op](o) };
      } catch (err) {
        return { ok: false, error: String((err && err.message) || err) };
      }
    });
    return json({ ok: true, results });
  } finally {
    lock.releaseLock();
  }
}

function json(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// Run this from the editor to let a new phone pair.
function resetPairing() {
  PROPS.deleteProperty('secret');
}

// Run once from the editor to grant permissions before deploying.
function authorize() {
  CalendarApp.getAllCalendars();
  SS.getName();
}

const OPS = {
  pair() {
    if (PROPS.getProperty('secret')) throw new Error('already paired');
    const s = Utilities.getUuid() + Utilities.getUuid();
    PROPS.setProperty('secret', s);
    return { secret: s, sheetUrl: SS.getUrl(), sheetName: SS.getName() };
  },

  info() {
    return { version: VERSION, sheetUrl: SS.getUrl(), sheetName: SS.getName(), tz: Session.getScriptTimeZone() };
  },

  // ---------- calendar ----------

  ensureCalendar(o) {
    const name = o.name || 'Goals';
    let id = PROPS.getProperty('goalsCalId');
    let cal = id ? CalendarApp.getCalendarById(id) : null;
    if (!cal) {
      const found = CalendarApp.getOwnedCalendarsByName(name);
      cal = found.length ? found[0] : CalendarApp.createCalendar(name);
      PROPS.setProperty('goalsCalId', cal.getId());
    }
    return { calendarId: cal.getId() };
  },

  // Events from every calendar except holidays/birthdays/hidden and the Goals calendar.
  listEvents(o) {
    const start = new Date(o.from), end = new Date(o.to);
    const goalsId = PROPS.getProperty('goalsCalId'), nagId = PROPS.getProperty('nagCalId');
    const out = [];
    CalendarApp.getAllCalendars().forEach(cal => {
      const id = cal.getId();
      if (id === goalsId || id === nagId) return;
      if (/#holiday@|#contacts@|addressbook#/.test(id)) return;
      try { if (cal.isHidden()) return; } catch (e) { }
      const tz = cal.getTimeZone();
      cal.getEvents(start, end).forEach(ev => {
        try { if (ev.getMyStatus() === CalendarApp.GuestStatus.NO) return; } catch (e) { }
        try { if (String(ev.getEventType()) === 'BIRTHDAY') return; } catch (e) { }
        const allDay = ev.isAllDayEvent();
        const item = { calId: id, id: ev.getId(), title: ev.getTitle(), allDay: allDay };
        if (allDay) {
          item.startDay = Utilities.formatDate(ev.getStartTime(), tz, 'yyyy-MM-dd');
          item.endDay = Utilities.formatDate(ev.getEndTime(), tz, 'yyyy-MM-dd'); // exclusive
          if (item.endDay <= item.startDay) item.endDay = Utilities.formatDate(new Date(ev.getStartTime().getTime() + 864e5), tz, 'yyyy-MM-dd');
        } else {
          item.start = ev.getStartTime().toISOString();
          item.end = ev.getEndTime().toISOString();
        }
        out.push(item);
      });
    });
    return { events: out };
  },

  // One-off events on the Goals calendar (to notice drags/deletes made in Google Calendar).
  listGoalEvents(o) {
    const cal = goalsCal();
    const evs = cal.getEvents(new Date(o.from), new Date(o.to))
      .filter(ev => !ev.isRecurringEvent())
      .map(ev => ({ id: ev.getId(), start: ev.getStartTime().toISOString(), end: ev.getEndTime().toISOString() }));
    return { events: evs };
  },

  upsertEvent(o) {
    const cal = goalsCal();
    const s = new Date(o.start), en = new Date(o.end);
    if (o.recur) {
      const rec = buildRecurrence(o.recur);
      if (o.eventId) {
        const ser = cal.getEventSeriesById(o.eventId);
        if (ser) { ser.setTitle(o.title); ser.setRecurrence(rec, s, en); setAlert(ser, o.remind); return { eventId: o.eventId }; }
      }
      const ns = cal.createEventSeries(o.title, s, en, rec); setAlert(ns, o.remind);
      return { eventId: ns.getId() };
    }
    if (o.eventId) {
      const ev = cal.getEventById(o.eventId);
      if (ev) { ev.setTitle(o.title); ev.setTime(s, en); setAlert(ev, o.remind); return { eventId: o.eventId }; }
    }
    const ne = cal.createEvent(o.title, s, en); setAlert(ne, o.remind);
    return { eventId: ne.getId() };
  },

  // Replace the reminder calendar's events in [from, to) with o.events [{start, title, desc}].
  // Each is a 5-minute event with a notification at its start.
  setNags(o) {
    const cal = nagCal(o.name || 'Life Track reminders');
    cal.getEvents(new Date(o.from), new Date(o.to)).forEach(ev => { try { ev.deleteEvent(); } catch (e) { } });
    (o.events || []).slice(0, 60).forEach(e => {
      const s = new Date(e.start);
      const ev = cal.createEvent(e.title, s, new Date(s.getTime() + 5 * 60000), { description: e.desc || '' });
      setAlert(ev, 0);
    });
    return { count: Math.min(60, (o.events || []).length) };
  },

  deleteEvent(o) {
    const cal = goalsCal();
    if (!o.eventId) return { deleted: false };
    const ser = cal.getEventSeriesById(o.eventId);
    if (ser) { try { ser.deleteEventSeries(); return { deleted: true }; } catch (e) { } }
    const ev = cal.getEventById(o.eventId);
    if (ev) { ev.deleteEvent(); return { deleted: true }; }
    return { deleted: false };
  },

  // ---------- sheet ----------

  // o.tabs: [{key, title, kind:'goal'|'fixed', deleted}] in display order
  // o.layouts: {key: [{key,name,banner,group}]}
  // o.cells: [{tab, day, col, text}]
  // o.traits: [{id, values:[week, trait, rating, pct, tasks] | null}]
  // o.backup: string | undefined
  sheetSync(o) {
    const sheets = {};
    (o.tabs || []).forEach(t => {
      const sh = ensureTab(t.key, t.deleted ? t.title + ' (deleted)' : t.title, t.key === 'traits');
      sheets[t.key] = sh;
    });
    Object.keys(o.layouts || {}).forEach(k => {
      const sh = sheets[k] || ensureTab(k, k, false);
      applyLayout(sh, o.layouts[k]);
    });
    const rowCache = {};
    (o.cells || []).forEach(c => {
      const sh = sheets[c.tab] || tabByKey(c.tab);
      if (!sh) return;
      const keys = headerKeys(sh);
      const col = keys.indexOf(c.col) + 1;
      if (col < 1) return;
      const row = findOrInsertDateRow(sh, c.day, rowCache);
      sh.getRange(row, col).setValue(safe(c.text)).setWrap(true).setVerticalAlignment('top');
    });
    if (o.traits && o.traits.length) {
      const sh = sheets.traits || ensureTab('traits', 'Traits', true);
      o.traits.forEach(t => writeTraitRow(sh, t.id, t.values));
    }
    if (typeof o.backup === 'string') writeBackup(o.backup);
    orderTabs((o.tabs || []).map(t => t.key));
    removeBlankDefault();
    return { sheetUrl: SS.getUrl() };
  },

  restore() {
    const sh = SS.getSheetByName('_backup');
    if (!sh || sh.getLastRow() < 1) return { backup: null };
    const vals = sh.getRange(1, 1, sh.getLastRow(), 1).getValues().map(r => String(r[0]));
    return { backup: vals.join('') };
  },
};

// Popup alert `min` minutes before; null/undefined = leave the event without alerts.
function setAlert(ev, min) {
  if (min === undefined) return; // older app: don't touch
  try { ev.removeAllReminders(); if (min !== null) ev.addPopupReminder(Math.max(0, Math.min(40320, min | 0))); } catch (e) { }
}

function nagCal(name) {
  const id = PROPS.getProperty('nagCalId');
  let cal = id ? CalendarApp.getCalendarById(id) : null;
  if (!cal) {
    const found = CalendarApp.getOwnedCalendarsByName(name);
    cal = found.length ? found[0] : CalendarApp.createCalendar(name, { color: CalendarApp.Color.GREEN });
    PROPS.setProperty('nagCalId', cal.getId());
  }
  return cal;
}

function goalsCal() {
  const id = PROPS.getProperty('goalsCalId');
  const cal = id ? CalendarApp.getCalendarById(id) : null;
  if (!cal) throw new Error('Goals calendar missing');
  return cal;
}

function buildRecurrence(r) {
  const W = [CalendarApp.Weekday.SUNDAY, CalendarApp.Weekday.MONDAY, CalendarApp.Weekday.TUESDAY,
    CalendarApp.Weekday.WEDNESDAY, CalendarApp.Weekday.THURSDAY, CalendarApp.Weekday.FRIDAY, CalendarApp.Weekday.SATURDAY];
  const rec = CalendarApp.newRecurrence();
  let rule;
  if (r.type === 'weekdays') rule = rec.addWeeklyRule().onlyOnWeekdays(r.days.map(d => W[d]));
  else if (r.type === 'monthdays') rule = rec.addMonthlyRule().onlyOnMonthDays(r.days);
  else if (r.type === 'everyN') rule = rec.addDailyRule().interval(Math.max(1, r.n | 0));
  else if (r.type === 'weekly') rule = rec.addWeeklyRule();
  else if (r.type === 'quarterly') rule = rec.addMonthlyRule().interval(3);
  else throw new Error('Bad recurrence');
  if (r.until) rule.until(new Date(r.until));
  return rec;
}

// ----- tabs -----

function sheetById(id) {
  const s = SS.getSheets();
  for (let i = 0; i < s.length; i++) if (String(s[i].getSheetId()) === String(id)) return s[i];
  return null;
}

function tabByKey(key) {
  const id = PROPS.getProperty('tab:' + key);
  return id ? sheetById(id) : null;
}

function uniqueName(title, self) {
  let name = String(title).replace(/[:\\\/\?\*\[\]]/g, '-').slice(0, 95) || 'Untitled';
  let n = 2, base = name;
  while (true) {
    const other = SS.getSheetByName(name);
    if (!other || (self && other.getSheetId() === self.getSheetId())) return name;
    name = base + ' (' + n++ + ')';
  }
}

function ensureTab(key, title, isTraits) {
  let sh = tabByKey(key);
  if (!sh) {
    sh = SS.insertSheet(uniqueName(title));
    PROPS.setProperty('tab:' + key, String(sh.getSheetId()));
    if (isTraits) {
      sh.getRange(1, 1, 1, 6).setValues([['key', 'Week of', 'Trait', 'Rating (1–5)', 'Tasks done', 'Tasks']]).setFontWeight('bold');
      sh.hideColumns(1);
      sh.setFrozenRows(1);
      sh.setColumnWidth(6, 420);
    } else {
      sh.setFrozenRows(HEADER_ROW);
      sh.setFrozenColumns(1);
    }
  } else if (sh.getName() !== title) {
    sh.setName(uniqueName(title, sh));
  }
  return sh;
}

function headerKeys(sh) {
  const n = Math.max(1, sh.getLastColumn());
  const vals = sh.getRange(KEY_ROW, 1, 1, n).getValues()[0].map(String);
  while (vals.length && !vals[vals.length - 1]) vals.pop();
  return vals;
}

// Insert any new columns (never deletes or reorders existing ones), then redraw headers/banners.
function applyLayout(sh, cols) {
  const keys = headerKeys(sh);
  cols.forEach((c, i) => {
    if (keys.indexOf(c.key) >= 0) return;
    const at = i === 0 ? 0 : keys.indexOf(cols[i - 1].key) + 1; // 0-based insert index
    if (at < keys.length) sh.insertColumnBefore(at + 1);
    else if (at + 1 > sh.getMaxColumns()) sh.insertColumnAfter(sh.getMaxColumns());
    keys.splice(at, 0, c.key);
  });
  const n = keys.length;
  const byKey = {};
  cols.forEach(c => byKey[c.key] = c);
  sh.getRange(KEY_ROW, 1, 1, n).setValues([keys]);
  sh.getRange(HEADER_ROW, 1, 1, n).setValues([keys.map(k => byKey[k] ? byKey[k].name : (k === 'date' ? 'Date' : '(removed)'))])
    .setFontWeight('bold').setWrap(true).setVerticalAlignment('bottom');
  const banner = sh.getRange(BANNER_ROW, 1, 1, n);
  banner.breakApart();
  banner.setValues([keys.map(() => '')]);
  let i = 0;
  while (i < n) {
    const c = byKey[keys[i]];
    if (c && c.banner) {
      let j = i;
      while (j + 1 < n && byKey[keys[j + 1]] && byKey[keys[j + 1]].group === c.group && c.group) j++;
      const r = sh.getRange(BANNER_ROW, i + 1, 1, j - i + 1);
      sh.getRange(BANNER_ROW, i + 1).setValue(safe(c.banner));
      if (j > i) r.merge();
      r.setFontWeight('bold').setHorizontalAlignment('center').setBackground('#e8ecff');
      i = j + 1;
    } else i++;
  }
  sh.hideRows(KEY_ROW);
  sh.setColumnWidth(1, 120);
  for (let k = 2; k <= n; k++) if (sh.getColumnWidth(k) < 180) sh.setColumnWidth(k, 200);
}

function findOrInsertDateRow(sh, day, cache) {
  const id = sh.getSheetId();
  if (!cache[id]) {
    const last = sh.getLastRow();
    cache[id] = last >= FIRST_DATA_ROW
      ? sh.getRange(FIRST_DATA_ROW, 1, last - FIRST_DATA_ROW + 1, 1).getValues().map(r => String(r[0]).slice(0, 10))
      : [];
  }
  const list = cache[id];
  let idx = list.indexOf(day);
  if (idx >= 0) return FIRST_DATA_ROW + idx;
  // keep rows in date order
  let pos = list.length;
  for (let i = 0; i < list.length; i++) if (list[i] && list[i] > day) { pos = i; break; }
  const row = FIRST_DATA_ROW + pos;
  if (pos < list.length) sh.insertRowBefore(row);
  const [y, m, d] = day.split('-').map(Number);
  sh.getRange(row, 1).setNumberFormat('@').setValue(day + ' ' + DOW[new Date(y, m - 1, d).getDay()]).setVerticalAlignment('top');
  list.splice(pos, 0, day);
  return row;
}

function writeTraitRow(sh, id, values) {
  const last = sh.getLastRow();
  const ids = last >= 2 ? sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0])) : [];
  const idx = ids.indexOf(id);
  if (!values) {
    if (idx >= 0) sh.deleteRow(idx + 2);
    return;
  }
  const row = idx >= 0 ? idx + 2 : last + 1;
  sh.getRange(row, 1, 1, 6).setValues([[id].concat(values.map(safe))]).setWrap(true).setVerticalAlignment('top');
}

function writeBackup(str) {
  let sh = SS.getSheetByName('_backup');
  if (!sh) { sh = SS.insertSheet('_backup'); }
  const chunks = [];
  for (let i = 0; i < str.length; i += 40000) chunks.push([str.slice(i, i + 40000)]);
  if (!chunks.length) chunks.push(['']);
  sh.clearContents();
  if (sh.getMaxRows() < chunks.length) sh.insertRowsAfter(sh.getMaxRows(), chunks.length - sh.getMaxRows());
  sh.getRange(1, 1, chunks.length, 1).setNumberFormat('@').setValues(chunks);
  if (!sh.isSheetHidden()) sh.hideSheet();
}

function orderTabs(keys) {
  const want = keys.map(tabByKey).filter(Boolean);
  const b = SS.getSheetByName('_backup');
  if (b) want.push(b);
  const current = SS.getSheets().map(s => s.getSheetId());
  const wantIds = want.map(s => s.getSheetId());
  const curFiltered = current.filter(id => wantIds.indexOf(id) >= 0);
  if (JSON.stringify(curFiltered) === JSON.stringify(wantIds) && current.slice(0, wantIds.length).join() === wantIds.join()) return;
  want.forEach((sh, i) => {
    if (sh.isSheetHidden()) { sh.showSheet(); SS.setActiveSheet(sh); SS.moveActiveSheet(i + 1); sh.hideSheet(); }
    else { SS.setActiveSheet(sh); SS.moveActiveSheet(i + 1); }
  });
}

function removeBlankDefault() {
  ['Sheet1', 'Hoja 1', 'Feuille 1', 'Tabelle1'].forEach(n => {
    const sh = SS.getSheetByName(n);
    if (sh && SS.getSheets().length > 1 && sh.getLastRow() === 0 && sh.getLastColumn() === 0) SS.deleteSheet(sh);
  });
}

// Prevent user text being read as a formula.
function safe(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
