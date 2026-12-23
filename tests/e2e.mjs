// End-to-end: real app in Chromium (iPhone), Apps Script backend simulated by the real Code.gs on a mock.
// Run: node tests/e2e.mjs  (expects a static server on :8765)
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)(process.env.PW || 'playwright');
import { loadGas } from './gas-mock.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const OUT = process.env.SHOTS || '/tmp/claude-0/s/377093806745/scratchpad/shots';
fs.mkdirSync(OUT, { recursive: true });
const gas = loadGas();
const errors = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], timezoneId: 'America/Chicago', locale: 'en-US' });
const page = await ctx.newPage();
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
await page.route('https://script.google.com/**', async route => {
  const body = JSON.parse(route.request().postData() || '{}');
  const res = gas.post(body);
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(res), headers: { 'access-control-allow-origin': '*' } });
});
const T = s => new Date(s);
await page.clock.setFixedTime(T('2026-01-05T08:00:00-06:00')); // Monday
await page.goto('http://localhost:8765/index.html#plan');
await page.waitForSelector('#view .sec');

const shot = async (name, full = false) => { await page.waitForTimeout(350); return page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); };
const fab = () => page.click('#fab');
const sheetBtn0 = name => page.locator('#sheetBody').getByRole('button', { name, exact: true });
const fabToday = fab;
const sheetBtn = name => page.locator('#sheetBody').getByRole('button', { name, exact: true });
const fill = (sel, v) => page.locator('#sheetBody ' + sel).fill(v);
const add = () => sheetBtn('Add').click();
const toastWait = async text => { await page.waitForFunction(t => document.querySelector('#toast').textContent.includes(t), text); };

await shot('01-empty-today');

// connect
await page.goto('http://localhost:8765/index.html#settings');
await page.fill('#scriptUrl', 'https://script.google.com/macros/s/FAKE/exec');
await page.getByRole('button', { name: 'Connect', exact: true }).click();
await toastWait('Connected');
await page.waitForFunction(() => document.querySelector('#syncBtn').classList.contains('ok'), null, { timeout: 10000 });

// goal
await page.goto('http://localhost:8765/index.html#goals');
await fab();
await sheetBtn('Goal').click();
await fill('#fTitle', 'Lose 20 lb');
await fill('input[aria-label="Starting number"]', '200');
await fill('input[aria-label="Target number"]', '180');
await fill('input[aria-label="Unit"]', 'lb');
await add();
await page.click('a.card');
await page.getByRole('button', { name: '+ Sub-goal' }).click();
await fill('#fTitle', 'Run a 7-minute mile');
await add();
await page.getByRole('button', { name: '+ Weekly sub-goal' }).click();
await fill('#fTitle', 'Run every day');
await add();
// task under weekly sub-goal: the weekly node's "+ Task" (second one)
await page.locator('.node .node .adds').getByRole('button', { name: '+ Task' }).click();
await fill('#fTitle', '15-min run');
await sheetBtn('Days of week').click();
for (const d of ['Su', 'Tu', 'We', 'Th', 'Fr', 'Sa']) await sheetBtn(d).click(); // Monday preselected
await add();
// weigh-in under goal with metric
await page.getByRole('button', { name: '+ Task' }).first().click();
await fill('#fTitle', 'Weigh-in');
await page.locator('#sheetBody label.switch', { hasText: 'Record a number' }).locator('input').check();
await fill('input[aria-label="Metric name"]', 'Weight');
await fill('input[aria-label="Unit"]', 'lb');
await fill('input[aria-label="Target"]', '160');
await add();
await shot('02-goal');

// trait + linked task
await page.goto('http://localhost:8765/index.html#traits');
await page.getByRole('button', { name: 'Add trait' }).click();
await fill('#fTitle', 'Charitable');
await add();
await page.locator('.card.trait').getByRole('button', { name: '+ Task' }).click();
await fill('#fTitle', "Take out grandma's trash");
await add();

// scheduled one-off + standalone task + gets
await page.goto('http://localhost:8765/index.html#plan');
await fabToday();
await fill('#fTitle', 'Dentist');
await page.locator('#sheetBody label.switch', { hasText: 'Schedule on calendar' }).locator('input').check();
await page.locator('#sheetBody input[type=time]').fill('15:00');
await add();
await fabToday();
await fill('#fTitle', 'Call the bank');
await add();
await fabToday();
await sheetBtn('Get').click();
await fill('#fTitle', 'Milk');
await add();
await fabToday();
await sheetBtn('Get').click();
await fill('#fTitle', '3D printer');
await sheetBtn('Wait…').click();
await sheetBtn('2 weeks').click();
await add();

// check off: run, weigh-in (metric), trash, milk
await page.getByRole('button', { name: 'Complete 15-min run' }).click();
await page.getByRole('button', { name: 'Complete Weigh-in' }).click();
await page.fill('#mv', '182.4');
await sheetBtn('Save & check off').click();
await page.getByRole('button', { name: "Complete Take out grandma's trash" }).click();
await page.getByRole('button', { name: 'Got Milk' }).click();
await shot('03-today-monday');

// sync and check the sheet
await page.click('#syncBtn');
await page.waitForFunction(() => document.querySelector('#syncBtn').classList.contains('ok'));
await page.waitForTimeout(300);
const names = gas.ss.getSheets().map(s => s.name);
assert.deepEqual(names, ['Lose 20 lb', 'Traits', 'Tasks', 'Gets', '_backup']);
const goalTab = gas.ss.getSheetByName('Lose 20 lb').grid;
assert.equal(goalTab[2].join('|'), 'Date|Progress|Direct|(direct)|Run every day');
assert.match(goalTab[3][2], /^Weigh-in ✓ 182\.4 lb 8:00am$/);
assert.match(goalTab[3][4], /^15-min run ✓ 8:00am$/);
const goalsCal = Object.values(gas.cals).find(c => c.name === 'Goals');
assert.ok(goalsCal, 'Goals calendar created');
assert.deepEqual(Object.values(goalsCal.events).map(e => e.title), ['Dentist']);

// evening check-in: no card in the morning, card after 8 PM
assert.equal(await page.locator('.checkin').count(), 0);
await page.clock.setFixedTime(T('2026-01-05T20:30:00-06:00'));
await page.goto('http://localhost:8765/index.html#plan');
await page.waitForSelector('.checkin');
await page.locator('.checkin input').fill('198');
await shot('03b-checkin');
await page.locator('.checkin').getByRole('button', { name: 'Save' }).click();
await toastWait('Progress saved');
assert.equal(await page.locator('.checkin').count(), 0);
await page.click('#syncBtn');
await page.waitForFunction(() => document.querySelector('#syncBtn').classList.contains('ok'));
await page.waitForTimeout(300);
assert.equal(gas.ss.getSheetByName('Lose 20 lb').grid[3][1], '198 lb · 10%');
// tab order
assert.deepEqual(await page.locator('.tabs a').allTextContents(), ['Goals', 'Plan', 'Lists']);

// next day (Tuesday): review for Dentist + Call the bank (Milk was got)
await page.clock.setFixedTime(T('2026-01-06T07:30:00-06:00'));
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForSelector('#sheet:not([hidden]) .rv');
await shot('04-review-tuesday');
const cards = page.locator('#sheetBody .rv');
assert.equal(await cards.count(), 2);
await cards.filter({ hasText: 'Call the bank' }).getByRole('button', { name: 'This week' }).click();
await cards.filter({ hasText: 'Dentist' }).getByRole('button', { name: 'Today' }).click();
await toastWait('All caught up');
// past day locked: today's list shows run (not done) and Dentist moved
await page.waitForSelector('text=Dentist');

// jump to Sunday: trait rating + weekly sub-goal rolls
await page.clock.setFixedTime(T('2026-01-11T09:00:00-06:00'));
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForSelector('#sheet:not([hidden]) .rv');
await shot('05-review-sunday');
await page.locator('#sheetBody .rv', { hasText: 'How charitable' }).getByRole('button', { name: 'Rate 4 of 5' }).click();
// remaining prompts (moved tasks unfinished) → drop all
while (await page.locator('#sheetBody .rv').count()) {
  await page.locator('#sheetBody .rv').first().getByRole('button', { name: 'Drop' }).click();
}
await page.click('#syncBtn');
await page.waitForFunction(() => document.querySelector('#syncBtn').classList.contains('ok'));
await page.waitForTimeout(300);
const traits = gas.ss.getSheetByName('Traits').grid;
assert.equal(traits[1][2], 'Charitable');
assert.equal(traits[1][3], '4');
const tasksTab = gas.ss.getSheetByName('Tasks').grid;
assert.ok(tasksTab.some(r => /Call the bank — Moved → Week \(carried 1\)/.test(r[1] || '')), 'moved recorded');
assert.ok(tasksTab.some(r => /Call the bank — Dropped/.test(r[2] || '')), 'dropped weekly recorded');

// goal page progress & metric chart
await page.goto('http://localhost:8765/index.html#goals');
await page.click('a.card');
await page.waitForSelector('.fig svg circle');
await shot('06-goal-after-week');
await page.locator('.fig').first().scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, 120));
await shot('06b-chart');
const pct = await page.locator('.card .pct strong').textContent();
console.log('goal progress:', pct);
assert.equal(pct, '10%');

// gets waiting countdown
await page.goto('http://localhost:8765/index.html#gets');
await page.waitForSelector('.sec:has-text("Waiting") >> text=3D printer');
await shot('07-gets-waiting');

// ----- Plan: backlog, week strip, timeline, drag, month (it's Sunday Jan 11) -----
await page.goto('http://localhost:8765/index.html#plan');
assert.equal(await page.locator('#title').textContent(), 'January 2026');
assert.equal(await page.locator('.ws-day[aria-pressed="true"] .ws-num').textContent(), '11');
// a weekly task goes to the Backlog
await fab();
await sheetBtn('Weekly').click();
await fill('#fTitle', 'Call grandma');
await add();
await page.locator('.drawer-h').click();
await page.waitForSelector('#drawer .row:has-text("Call grandma")');
assert.ok(await page.locator('#drawer').getByText('Run every day').count(), 'weekly sub-goal in backlog');
await shot('09a-backlog');
await page.locator('.drawer-h').click();
// week strip: tap Monday, then swipe left → Tuesday
await page.locator('.ws-day').nth(1).click();
assert.match(await page.locator('.ws-foot .muted').textContent(), /Tomorrow · Mon Jan 12/);
await page.evaluate(() => {
  const v = document.querySelector('#view .tl') || document.querySelector('#view');
  const t = (x) => new Touch({ identifier: 1, target: v, clientX: x, clientY: 600 });
  v.dispatchEvent(new TouchEvent('touchstart', { touches: [t(300)], changedTouches: [t(300)], bubbles: true }));
  v.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(150)], bubbles: true }));
});
assert.equal(await page.locator('.ws-foot .muted').textContent(), 'Tue Jan 13');
await page.waitForSelector('#view .anytime >> text=15-min run'); // repeating daily shows ahead
// plan Call grandma for Tuesday from the backlog
await page.locator('.drawer-h').click();
await page.getByRole('button', { name: 'Plan Call grandma for Tue Jan 13' }).click();
await toastWait('Planned for Tue Jan 13');
await page.locator('.drawer-h').click();
await page.waitForSelector('#view .anytime .chip-any:has-text("Call grandma")');
await shot('09-plan-tuesday');
// new task for that future day
await fab();
await fill('#fTitle', 'Pick up suit');
await add();
await page.waitForSelector('#view .anytime .chip-any:has-text("Pick up suit")');
// back to today
await page.locator('.ws-foot').getByRole('button', { name: 'Today' }).click();
assert.match(await page.locator('.ws-foot .muted').textContent(), /^Today/);
for (const t of ['Mail letter', 'Water plants', 'Pay rent']) { await fab(); await fill('#fTitle', t); await add(); }
// hold-and-drag helper (synthetic touches)
const dragTo = (srcText, targetSel, dy) => page.evaluate(async ({ srcText, targetSel, dy }) => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const li = [...document.querySelectorAll('[data-drag][data-id]')].find(x => x.querySelector('.t, .tl-t, .chip-t').textContent === srcText);
  (dy === null ? (document.querySelector(targetSel) || li) : li).scrollIntoView({ block: 'center' }); await sleep(30);
  const tt = li.querySelector('.t, .tl-t, .chip-t'); const r = tt.getBoundingClientRect();
  const mk = (x, y) => new Touch({ identifier: 7, target: tt, clientX: x, clientY: y });
  let x = r.left + 20, y = r.top + 8;
  tt.dispatchEvent(new TouchEvent('touchstart', { touches: [mk(x, y)], changedTouches: [mk(x, y)], bubbles: true }));
  await sleep(450);
  const el = document.querySelector(targetSel);
  if (dy !== null) window.scrollTo(0, el.getBoundingClientRect().top + scrollY + dy - 300);
  await sleep(30);
  const tr = el.getBoundingClientRect(), chips = el.classList.contains('chips'), gx = chips ? tr.left + 8 : tr.left + Math.min(120, tr.width / 2), gy = chips ? tr.top + 12 : el.classList.contains('drop-next') ? tr.top + tr.height / 2 : tr.top + (dy ?? 4);
  for (let i = 1; i <= 12; i++) { document.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(x + (gx - x) * i / 12, y + (gy - y) * i / 12)], changedTouches: [mk(gx, gy)], bubbles: true, cancelable: true })); await sleep(10); }
  document.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(gx, gy)], bubbles: true }));
}, { srcText, targetSel, dy });
// drag "Pay rent" (last) to the top of Anytime
const order = async () => page.locator('#view .anytime > [data-id] .chip-t').allTextContents();
const before = await order();
assert.equal(before[before.length - 1], 'Pay rent');
await dragTo('Pay rent', '#view .anytime', null);
await page.waitForTimeout(500);
assert.equal((await order())[0], 'Pay rent');
// drag "Water plants" onto the timeline → it gets a time and leaves Anytime
// hour-by-hour plan; Anytime sits at the end of the upcoming hour (it's 9:00 → after the 9am row)
assert.equal(await page.locator('.any-strip').evaluate(e => e.previousElementSibling.dataset.to), '10');
assert.equal(await page.locator('.slot.now').getAttribute('data-hour'), '9');
await dragTo('Water plants', '.slot[data-hour="17"]', 4);
await toastWait('Water plants · 5:00pm');
await page.waitForSelector('.tl-ev[data-start="17:00"]:has-text("Water plants")');
// a second item in the same hour stacks in that row
await page.waitForTimeout(500);
await page.locator('.slot[data-hour="17"] .slot-add').click({ position: { x: 10, y: 52 } });
assert.equal(await page.locator('#sheetBody input[type=time]').inputValue(), '17:00');
await fill('#fTitle', 'Feed the dog');
await page.locator('#sheetBody input[type=time]').fill('17:15');
await add();
assert.deepEqual(await page.locator('.tl-ev[data-start^="17:"] .tl-t').allTextContents(), ['Water plants', 'Feed the dog']);
// two at exactly 5:00 share one line, side by side
await page.waitForTimeout(500);
await page.locator('.slot[data-hour="17"] .slot-add').click({ position: { x: 10, y: 52 } });
await fill('#fTitle', 'Take out trash');
await add();
const same = await page.locator('.tl-ev[data-start="17:00"]').evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return [e.querySelector('.tl-t').textContent, Math.round(r.top), Math.round(r.left)]; }));
assert.deepEqual(same.map(x => x[0]), ['Take out trash', 'Water plants']);
assert.equal(same[0][1], same[1][1]); assert.ok(same[0][2] < same[1][2]); // same line, side by side
// block heights follow length: 30 min = half an hour row
const hh = await page.locator('.tl-ev[data-start="17:00"]').first().evaluate(e => e.getBoundingClientRect().height);
assert.ok(hh > 23 && hh < 29, 'height ' + hh);
// Anytime chips sit right after the current hour's row
assert.equal(await page.locator('.any-strip').evaluate(e => e.previousElementSibling.dataset.to), '10');
assert.deepEqual(await page.locator('.anytime.chips .chip-t').allTextContents(), ['Pay rent', '15-min run', 'Mail letter']);
await shot('09c-chips');

assert.ok(!(await order()).includes('Water plants'));
await shot('09b-timeline');
// reschedule box: Mail letter → this week (back to the Backlog)
await page.getByRole('button', { name: 'Mail letter, anytime. Options' }).click();
await sheetBtn0('Reschedule…').click();
await page.waitForSelector('#sheet:not([hidden])');
await shot('13-resched');
await sheetBtn0('This week').click();
await page.locator('.drawer-h').click();
await page.waitForSelector('#drawer .row:has-text("Mail letter")');
await page.locator('.drawer-h').click();
// week view; swipe the strip back to last week
await page.locator('#view .seg').getByRole('button', { name: 'Week', exact: true }).click();
await page.waitForSelector('.day-sec:has-text("Tue Jan 13") >> text=Call grandma');
await page.waitForSelector('.day-sec:has-text("Tue Jan 13") >> text=Pick up suit');
await shot('10-plan-week');
await page.evaluate(() => {
  const s = document.querySelector('.wstrip'); const r = s.getBoundingClientRect();
  const t = (x) => new Touch({ identifier: 2, target: s, clientX: x, clientY: r.top + 20 });
  s.dispatchEvent(new TouchEvent('touchstart', { touches: [t(100)], changedTouches: [t(100)], bubbles: true }));
  s.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(300)], bubbles: true }));
});
await page.waitForSelector('.day-sec:has-text("Mon Jan 5") >> text=Done · 8:00am · 182.4 lb');
await page.waitForSelector('.day-sec:has-text("Tue Jan 6") >> .row.rec.bad:has-text("15-min run")'); // missed (Tuesday)
await shot('11-plan-last-week');
// month view
await page.locator('#view .seg').getByRole('button', { name: 'Month', exact: true }).click();
assert.equal(await page.locator('.mv-day.today .mv-num').textContent(), '11');
await shot('12-plan-month');
await page.locator('.mv-day', { has: page.locator('.mv-num', { hasText: /^5$/ }) }).first().click();
await page.waitForSelector('.past-plan .tl-ev.done:has-text("Weigh-in")');
assert.equal(await page.locator('.past-plan .check, .past-plan [data-drag], .past-plan .slot-add').count(), 0); // read-only
await shot('12b-past-day');
// Tuesday arrives: planned weekly task is on today; checking it off completes it and hides it
await page.clock.setFixedTime(T('2026-01-13T07:00:00-06:00'));
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForTimeout(400);
if (await page.locator('#sheet:not([hidden])').count()) await page.click('#sheet [data-close].icon-btn');
await page.locator('.ws-foot').getByRole('button', { name: 'Today' }).click().catch(() => {});
await page.waitForSelector('#view .anytime >> text=Call grandma');
await page.getByRole('button', { name: 'Complete Call grandma' }).click();
await page.waitForTimeout(300);
// completed Anytime task: leaves the chips and shows in the plan at the time it was checked off (7:00), grayed
await page.waitForSelector('.tl-ev.done[data-start="07:00"]:has-text("Call grandma") >> text=Done 7:00am');
assert.equal(await page.locator('#view .anytime .chip-t', { hasText: 'Call grandma' }).count(), 0);
// undo puts it back in Anytime
await page.getByRole('button', { name: 'Undo Call grandma' }).click();
await page.waitForSelector('#view .anytime .chip-any:not(.done):has-text("Call grandma")');
await page.getByRole('button', { name: 'Complete Call grandma' }).click();
await page.waitForSelector('.tl-ev.done:has-text("Call grandma")');
assert.equal(await page.locator('.done-toggle').count(), 0);
// Set a time… from the options sheet (no drag)
await fab(); await fill('#fTitle', 'Return library book'); await add();
await page.getByRole('button', { name: 'Return library book, anytime. Options' }).click();
await sheetBtn0('Set a time…').click();
await page.locator('#sheetBody input[type=time]').fill('08:00');
await sheetBtn0('Save').click();
await page.waitForSelector('.tl-ev[data-start="08:00"]:has-text("Return library book")');
// its time passes without a check-off → it drops into Anytime, marked with its old time
await page.clock.setFixedTime(T('2026-01-13T09:00:00-06:00'));
await page.locator('.ws-foot').getByRole('button', { name: 'Today' }).click().catch(() => {});
await page.evaluate(() => { location.hash = '#goals'; }); await page.evaluate(() => { location.hash = '#plan'; });
// it stays in its hour, red
await page.waitForSelector('.tl-ev.late[data-start="08:00"]:has-text("Return library book")');
// … and also as a red chip in Anytime, marked with its time
await page.waitForSelector('#view .anytime .chip-any.late:has-text("Return library book") >> text=8:00am');
// drag the late task to a later hour (bottom of the 10am row → 10:45) …
await page.evaluate(() => scrollTo(0, 0));
await dragTo('Return library book', '.slot[data-hour="10"]', 47);
await page.waitForSelector('.tl-ev:not(.late)[data-start="10:45"]:has-text("Return library book")');
assert.equal(await page.locator('#view .anytime .chip-t', { hasText: 'Return library book' }).count(), 0);
// … then move it within that hour block (top of the row → 10:00), keeping its length
await page.waitForTimeout(500);
await dragTo('Return library book', '.slot[data-hour="10"]', 3);
await page.waitForSelector('.tl-ev[data-start="10:00"]:has-text("Return library book")');
// … and into an earlier hour today (it's 9:00 → 7:00 is allowed; it then shows as not done)
await page.waitForTimeout(500);
await page.evaluate(() => scrollTo(0, 0));
await dragTo('Return library book', '.slot[data-hour="7"]', 3);
await page.waitForSelector('.tl-ev.late[data-start="07:00"]:has-text("Return library book")');
// drag it onto the "Tomorrow" spot that appears while dragging → tomorrow's Anytime, time removed
await page.waitForTimeout(500);
await dragTo('Return library book', '.drop-next', null);
await toastWait('Moved to tomorrow · Anytime');
assert.equal(await page.locator('.drop-next').count(), 0);
assert.equal(await page.locator('#view .tl-t, #view .chip-t', { hasText: 'Return library book' }).count(), 0);
await page.waitForTimeout(500);
await page.locator('.ws-day').nth(3).click();
await page.waitForSelector('#view .anytime .chip-any:not(.late):has-text("Return library book")');
await page.locator('.ws-foot').getByRole('button', { name: 'Today' }).click();

await shot('09d-late-and-done');
await page.locator('.drawer-h').click();
assert.equal(await page.locator('#drawer .row', { hasText: 'Call grandma' }).count(), 0);
await page.locator('.drawer-h').click();

// drag an open Anytime task onto the "Yesterday · Done" spot → asks the time → done on yesterday's grid
const yTitle = await page.evaluate(async () => {
  const S = await import('/js/store.js'); const st = await S.loadState();
  const ids = [...document.querySelectorAll('#view .anytime .chip-any:not(.done):not(.late)')].map(e => e.dataset.id);
  const it = ids.map(id => st.items[id]).find(x => x && x.kind === 'task' && !x.recur && !x.metric);
  return it.title;
});
await dragTo(yTitle, '.drop-prev', null);
await page.waitForSelector('#sheetTitle:has-text("Done yesterday")');
await page.waitForTimeout(500);
await page.fill('input[aria-label="Time it was done"]', '19:00');
await page.getByRole('button', { name: 'Mark done', exact: true }).click();
await toastWait(`${yTitle} · done yesterday 7:00pm`);
assert.equal(await page.locator('#view .chip-t', { hasText: yTitle }).count(), 0);
await page.locator('.ws-day.past').last().click();
await page.waitForSelector(`.past-plan .tl-ev.done:has-text("${yTitle}") >> text=Done 7:00pm`);
await shot('09e-yesterday');
await page.locator('.ws-foot').getByRole('button', { name: 'Today' }).click();

// dark mode render
await page.emulateMedia({ colorScheme: 'dark' });
await page.goto('http://localhost:8765/index.html#plan');
await shot('08-plan-dark');

// reload persists
await page.reload();
await page.goto('http://localhost:8765/index.html#goals');
assert.equal(await page.locator('a.card').count(), 1);

await browser.close();
if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
console.log('E2E OK');
