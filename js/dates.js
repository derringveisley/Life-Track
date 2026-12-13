// Date helpers. All "day keys" are local calendar dates "YYYY-MM-DD".
// Never use toISOString for local dates.

export const pad = n => String(n).padStart(2, '0');

export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const parseDay = k => {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
};

export const addDays = (k, n) => {
  const d = parseDay(k);
  d.setDate(d.getDate() + n);
  return dayKey(d);
};

// b - a in whole days (DST-safe via rounding)
export const diffDays = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 864e5);

export const weekday = k => parseDay(k).getDay(); // 0 = Sunday

export const weekStart = k => addDays(k, -weekday(k)); // Sunday
export const weekKey = k => 'W' + weekStart(k);
export const quarterKey = k => {
  const d = parseDay(k);
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`;
};
export const yearKey = k => k.slice(0, 4);

// level: 'day' | 'week' | 'quarter' | 'year'
export function periodKey(level, k) {
  if (level === 'day') return k;
  if (level === 'week') return weekKey(k);
  if (level === 'quarter') return quarterKey(k);
  if (level === 'month') return k.slice(0, 7);
  if (level === 'year') return yearKey(k);
  throw new Error('bad level ' + level);
}

export function periodStart(level, pk) {
  if (level === 'day') return pk;
  if (level === 'week') return pk.slice(1);
  if (level === 'quarter') {
    const [y, q] = pk.split('-Q').map(Number);
    return `${y}-${pad((q - 1) * 3 + 1)}-01`;
  }
  if (level === 'month') return `${pk}-01`;
  if (level === 'year') return `${pk}-01-01`;
  throw new Error('bad level ' + level);
}

export function periodEnd(level, pk) {
  if (level === 'day') return pk;
  if (level === 'week') return addDays(pk.slice(1), 6);
  if (level === 'quarter') {
    const [y, q] = pk.split('-Q').map(Number);
    return dayKey(new Date(y, q * 3, 0));
  }
  if (level === 'month') { const [y, m] = pk.split('-').map(Number); return dayKey(new Date(y, m, 0)); }
  if (level === 'year') return `${pk}-12-31`;
  throw new Error('bad level ' + level);
}

export const nextPeriod = (level, pk) => periodKey(level, addDays(periodEnd(level, pk), 1));

export const isWeekEnd = k => weekday(k) === 6;
export const isQuarterEnd = k => periodEnd('quarter', quarterKey(k)) === k;
export const isYearEnd = k => k.endsWith('-12-31');

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DOW_SHORT = DOW;

export function dayLabel(k, withDow = true) {
  const d = parseDay(k);
  return (withDow ? DOW[d.getDay()] + ' ' : '') + MON[d.getMonth()] + ' ' + d.getDate();
}

export function periodLabel(level, pk) {
  if (level === 'day') return dayLabel(pk);
  if (level === 'week') return 'Week of ' + dayLabel(pk.slice(1), false);
  if (level === 'quarter') return pk.replace(/^(\d+)-Q(\d)$/, 'Q$2 $1');
  if (level === 'month') { const [y, m] = pk.split('-').map(Number); return MON_LONG[m - 1] + ' ' + y; }
  return pk;
}

// "6:42am"
export function timeLabel(date) {
  let h = date.getHours();
  const m = date.getMinutes();
  const ap = h < 12 ? 'am' : 'pm';
  h = h % 12 || 12;
  return `${h}:${pad(m)}${ap}`;
}

// "HH:MM" -> "6:30am"
export function hhmmLabel(t) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const d = new Date(2000, 0, 1, h, m);
  return timeLabel(d);
}
