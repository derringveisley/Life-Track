// Minimal in-memory mock of the Apps Script services used by apps-script/Code.gs.
import fs from 'node:fs';
import vm from 'node:vm';

class Sheet {
  constructor(ss, name, id) { this.ss = ss; this.name = name; this.id = id; this.grid = []; this.maxRows = 1000; this.maxCols = 26; this.hidden = false; this.merges = []; }
  getSheetId() { return this.id; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  cell(r, c) { return (this.grid[r - 1] || [])[c - 1] ?? ''; }
  set(r, c, v) { while (this.grid.length < r) this.grid.push([]); const row = this.grid[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  getLastRow() { for (let r = this.grid.length; r >= 1; r--) if ((this.grid[r - 1] || []).some(v => v !== '')) return r; return 0; }
  getLastColumn() { let m = 0; for (const row of this.grid) for (let c = row.length; c >= 1; c--) if (row[c - 1] !== '') { m = Math.max(m, c); break; } return m; }
  getMaxColumns() { return this.maxCols; }
  getMaxRows() { return this.maxRows; }
  getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
  insertColumnBefore(c) { for (const row of this.grid) if (row.length >= c) row.splice(c - 1, 0, ''); this.maxCols++; return this; }
  insertColumnAfter(c) { for (const row of this.grid) if (row.length > c) row.splice(c, 0, ''); this.maxCols++; return this; }
  insertRowBefore(r) { if (this.grid.length >= r) this.grid.splice(r - 1, 0, []); this.maxRows++; return this; }
  insertRowsAfter(r, n) { this.maxRows += n; return this; }
  deleteRow(r) { this.grid.splice(r - 1, 1); return this; }
  clearContents() { this.grid = []; return this; }
  hideRows() { return this; } hideColumns() { return this; }
  setFrozenRows() { return this; } setFrozenColumns() { return this; }
  setColumnWidth() { return this; } getColumnWidth() { return 100; }
  isSheetHidden() { return this.hidden; } hideSheet() { this.hidden = true; return this; } showSheet() { this.hidden = false; return this; }
}

class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.cell(this.r + i, this.c + j)); out.push(row); } return out; }
  setValues(v) {
    if (v.length !== this.nr || v.some(row => row.length !== this.nc)) throw new Error(`setValues size mismatch: range ${this.nr}x${this.nc}, data ${v.length}x${v[0] && v[0].length}`);
    v.forEach((row, i) => row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x))); return this;
  }
  setValue(x) { this.sh.set(this.r, this.c, x); return this; }
  merge() { this.sh.merges.push([this.r, this.c, this.nc]); return this; }
  breakApart() { this.sh.merges = this.sh.merges.filter(m => m[0] !== this.r); return this; }
}
for (const m of ['setFontWeight', 'setWrap', 'setVerticalAlignment', 'setHorizontalAlignment', 'setBackground', 'setNumberFormat']) Range.prototype[m] = function () { return this; };

class Spreadsheet {
  constructor() { this.sheets = [new Sheet(this, 'Sheet1', 0)]; this.nextId = 100; this.active = null; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { if (this.getSheetByName(n)) throw new Error('dup name ' + n); const s = new Sheet(this, n, this.nextId++); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter(x => x !== s); }
  setActiveSheet(s) { this.active = s; }
  moveActiveSheet(pos) { if (this.active.hidden) throw new Error('cannot move hidden'); this.sheets = this.sheets.filter(x => x !== this.active); this.sheets.splice(pos - 1, 0, this.active); }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/x'; }
  getName() { return 'Goal Tracker'; }
}

export function loadGas() {
  const ss = new Spreadsheet();
  const props = {};
  const cals = {};
  let evn = 0;
  const mkCal = (id, name) => {
    const events = {};
    const cal = {
      id, name, events,
      getId: () => id, getTimeZone: () => 'America/Chicago', isHidden: () => false,
      getEvents: (s, e) => Object.values(events).filter(ev => ev.start < e && ev.end > s).map(wrapEv),
      createEvent: (t, s, e, opt) => { const ev = { id: 'E' + ++evn, title: t, start: s, end: e, desc: opt && opt.description, alerts: null }; events[ev.id] = ev; return wrapEv(ev); },
      createEventSeries: (t, s, e, rec) => { const ev = { id: 'S' + ++evn, title: t, start: s, end: e, rec, series: true }; events[ev.id] = ev; return wrapSer(ev); },
      getEventById: id2 => events[id2] && !events[id2].series ? wrapEv(events[id2]) : null,
      getEventSeriesById: id2 => events[id2] && events[id2].series ? wrapSer(events[id2]) : null,
    };
    const wrapEv = ev => ({
      getId: () => ev.id, getTitle: () => ev.title, isAllDayEvent: () => !!ev.allDay, isRecurringEvent: () => !!ev.series,
      getStartTime: () => ev.start, getEndTime: () => ev.end, getMyStatus: () => ev.status || 'YES', getEventType: () => ev.type || 'DEFAULT',
      setTitle: t => { ev.title = t; }, setTime: (s, e) => { ev.start = s; ev.end = e; }, deleteEvent: () => { delete events[ev.id]; },
      removeAllReminders: () => { ev.alerts = []; }, addPopupReminder: m => { (ev.alerts = ev.alerts || []).push(m); },
    });
    const wrapSer = ev => ({ getId: () => ev.id, removeAllReminders: () => { ev.alerts = []; }, addPopupReminder: m => { (ev.alerts = ev.alerts || []).push(m); }, setTitle: t => { ev.title = t; }, setRecurrence: (r, s, e) => { ev.rec = r; ev.start = s; ev.end = e; }, deleteEventSeries: () => { delete events[ev.id]; } });
    cals[id] = cal; return cal;
  };
  mkCal('me@gmail.com', 'Me');
  mkCal('en.usa#holiday@group.v.calendar.google.com', 'Holidays');
  const ruleObj = () => { const r = { calls: [] }; for (const m of ['onlyOnWeekdays', 'onlyOnMonthDays', 'interval', 'until']) r[m] = (...a) => { r.calls.push([m, a]); return r; }; return r; };
  const ctx = {
    SpreadsheetApp: { getActive: () => ss },
    PropertiesService: { getDocumentProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    LockService: { getDocumentLock: () => ({ tryLock: () => true, releaseLock: () => { } }) },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
    Utilities: {
      getUuid: () => Math.random().toString(36).slice(2),
      formatDate: (d, tz, f) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; },
    },
    Session: { getScriptTimeZone: () => 'America/Chicago' },
    CalendarApp: {
      getAllCalendars: () => Object.values(cals),
      getCalendarById: id => cals[id] || null,
      getOwnedCalendarsByName: n => Object.values(cals).filter(c => c.name === n),
      createCalendar: n => mkCal('goals' + Object.keys(cals).length + '@group.calendar.google.com', n),
      newRecurrence: () => { const rec = { rules: [] }; for (const m of ['addWeeklyRule', 'addDailyRule', 'addMonthlyRule']) rec[m] = () => { const r = ruleObj(); r.kind = m; rec.rules.push(r); return r; }; return rec; },
      Weekday: { SUNDAY: 'SU', MONDAY: 'MO', TUESDAY: 'TU', WEDNESDAY: 'WE', THURSDAY: 'TH', FRIDAY: 'FR', SATURDAY: 'SA' },
      GuestStatus: { NO: 'NO' },
      Color: { GREEN: '10' },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), ctx);
  const post = body => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).s);
  return { ss, props, cals, ctx, post };
}
