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
await page.goto('http://localhost:8765/index.html#today');
await page.waitForSelector('#view .sec');

const shot = async (name, full = false) => { await page.waitForTimeout(350); return page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full }); };
const fab = () => page.click('#fab');
const sheetBtn0 = name => page.locator('#sheetBody').getByRole('button', { name, exact: true });
const fabToday = async () => { await fab(); await sheetBtn0('New task or get').click(); };
const sheetBtn = name => page.locator('#sheetBody').getByRole('button', { name, exact: true });
const fill = (sel, v) => page.locator('#sheetBody ' + sel).fill(v);
const add = () => sheetBtn('Add').click();
const toastWait = async text => { await page.waitForFunction(t => document.querySelector('#toast').textContent.includes(t), text); };

await shot('01-empty-today');

// connect
await page.goto('http://localhost:8765/index.html#settings');
await page.fill('#scriptUrl', 'https://script.google.com/macros/s/FAKE/exec');
await page.getByRole('button', { name: 'Connect' }).click();
await toastWait('Connected');
await page.waitForFunction(() => document.querySelector('#syncBtn').textContent === 'Synced', null, { timeout: 10000 });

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
await fab();
await fill('#fTitle', 'Charitable');
await add();
await page.locator('.card.trait').getByRole('button', { name: '+ Task' }).click();
await fill('#fTitle', "Take out grandma's trash");
await add();

// scheduled one-off + standalone task + gets
await page.goto('http://localhost:8765/index.html#today');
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
await page.waitForFunction(() => document.querySelector('#syncBtn').textContent === 'Synced');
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
await page.goto('http://localhost:8765/index.html#today');
await page.waitForSelector('.checkin');
await page.locator('.checkin input').fill('198');
await shot('03b-checkin');
await page.locator('.checkin').getByRole('button', { name: 'Save' }).click();
await toastWait('Progress saved');
assert.equal(await page.locator('.checkin').count(), 0);
await page.click('#syncBtn');
await page.waitForFunction(() => document.querySelector('#syncBtn').textContent === 'Synced');
await page.waitForTimeout(300);
assert.equal(gas.ss.getSheetByName('Lose 20 lb').grid[3][1], '198 lb · 10%');
// tab order
assert.deepEqual(await page.locator('.tabs a').allTextContents(), ['◆Goals', '●Schedule', '✓Tasks', '■Gets', '✦Traits']);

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
await page.waitForFunction(() => document.querySelector('#syncBtn').textContent === 'Synced');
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
await page.getByRole('button', { name: 'Waiting' }).click();
await page.waitForSelector('text=3D printer');
await shot('07-gets-waiting');

// ----- Schedule: plan, move, look ahead and back (it's Sunday Jan 11) -----
await page.goto('http://localhost:8765/index.html#today');
assert.equal(await page.locator('#title').textContent(), 'Today');
// weekly task from the Week view
await page.locator('#view .seg').getByRole('button', { name: 'Week', exact: true }).click();
await fab();
await fill('#fTitle', 'Call grandma');
await add();
await page.waitForSelector('text=This week, any day');
assert.ok(await page.locator('.sec', { hasText: 'This week, any day' }).getByText('Call grandma').count());
// Day view → forward to Tuesday with the arrow, then plan Call grandma there
await page.locator('#view .seg').getByRole('button', { name: 'Day', exact: true }).click();
await page.getByRole('button', { name: 'Next' }).click();
assert.equal(await page.locator('#title').textContent(), 'Tomorrow');
// swipe left → Tuesday
await page.evaluate(() => {
  const v = document.querySelector('#view');
  const t = (x) => new Touch({ identifier: 1, target: v, clientX: x, clientY: 300 });
  v.dispatchEvent(new TouchEvent('touchstart', { touches: [t(300)], changedTouches: [t(300)], bubbles: true }));
  v.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [t(150)], bubbles: true }));
});
assert.equal(await page.locator('#title').textContent(), 'Tue Jan 13');
await page.waitForSelector('text=15-min run'); // repeating daily shows ahead
await fab();
assert.ok(await page.locator('#sheetBody').getByText('Run every day').count(), 'weekly sub-goal offered');
await page.locator('#sheetBody .row', { hasText: 'Call grandma' }).click();
await toastWait('Planned for Tue Jan 13');
await page.waitForSelector('#view .row.peek:has-text("Call grandma")');
await shot('09-schedule-tuesday');
// new task for that future day
await fab();
await sheetBtn0('New task for this day').click();
await fill('#fTitle', 'Pick up suit');
await add();
await page.waitForSelector('#view .row.peek:has-text("Pick up suit")');
// back to today; move a task to "this week"
await page.getByRole('button', { name: 'Back to today' }).click();
await fabToday();
await fill('#fTitle', 'Mail letter');
await add();
await fabToday();
await fill('#fTitle', 'Water plants');
await add();
await fabToday();
await fill('#fTitle', 'Pay rent');
await add();
// drag "Pay rent" (last) to the top of today's tasks: hold, then move up
const order = async () => page.locator('#view ul.reorder > li .t').allTextContents();
const before = await order();
assert.equal(before[before.length - 1], 'Pay rent');
await page.evaluate(async () => {
  const ul = document.querySelector('#view ul.reorder');
  const li = [...ul.children].find(x => x.textContent.includes('Pay rent'));
  const r = li.getBoundingClientRect(), top = ul.getBoundingClientRect().top;
  const mk = y => new Touch({ identifier: 7, target: li.querySelector('.t'), clientX: r.left + 120, clientY: y });
  li.querySelector('.t').dispatchEvent(new TouchEvent('touchstart', { touches: [mk(r.top + 20)], changedTouches: [mk(r.top + 20)], bubbles: true }));
  await new Promise(res => setTimeout(res, 450));
  for (let y = r.top + 20; y > top - 10; y -= 12) document.dispatchEvent(new TouchEvent('touchmove', { touches: [mk(y)], changedTouches: [mk(y)], bubbles: true, cancelable: true }));
  document.dispatchEvent(new TouchEvent('touchend', { touches: [], changedTouches: [mk(top)], bubbles: true }));
});
await page.waitForTimeout(500);
assert.equal((await order())[0], 'Pay rent');
// reschedule box: Mail letter → this week
await page.getByRole('button', { name: 'Reschedule Mail letter' }).click();
await page.waitForSelector('#sheet:not([hidden])');
await shot('13-resched');
await sheetBtn0('This week').click();
await page.waitForSelector('.sec:has-text("Still this week") >> text=Mail letter');
// week view shows the week; last week shows what happened
await page.locator('#view .seg').getByRole('button', { name: 'Week', exact: true }).click();
await page.waitForSelector('.day-sec:has-text("Tue Jan 13") >> text=Call grandma');
await page.waitForSelector('.day-sec:has-text("Tue Jan 13") >> text=Pick up suit');
await shot('10-schedule-week');
await page.getByRole('button', { name: 'Previous' }).click();
assert.equal(await page.locator('#title').textContent(), 'Last week');
await page.waitForSelector('.day-sec:has-text("Mon Jan 5") >> text=Done · 8:00am · 182.4 lb');
await page.waitForSelector('.day-sec:has-text("Tue Jan 6") >> .row.rec.bad:has-text("15-min run")'); // missed (Tuesday)
await shot('11-schedule-last-week');
// quarter view
await page.locator('#view .seg').getByRole('button', { name: 'Quarter', exact: true }).click();
assert.equal(await page.locator('#title').textContent(), 'This quarter');
await page.waitForSelector('.row:has-text("Week of Jan 11 (this week)")');
await shot('12-schedule-quarter');
await page.locator('.row', { hasText: 'Week of Jan 4' }).click();
assert.equal(await page.locator('#title').textContent(), 'Last week');
await page.locator('#view .seg').getByRole('button', { name: 'Day', exact: true }).click();
// Tuesday arrives: planned weekly task is on today; checking it off completes the weekly task
await page.clock.setFixedTime(T('2026-01-13T07:00:00-06:00'));
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await page.waitForTimeout(400);
if (await page.locator('#sheet:not([hidden])').count()) await page.click('#sheet [data-close].icon-btn');
await page.getByRole('button', { name: 'Back to today' }).click().catch(() => {});
await page.waitForSelector('.sec:has-text("Tasks") ul.reorder >> text=Call grandma');
await page.getByRole('button', { name: 'Complete Call grandma' }).click();
await page.locator('#view .seg').getByRole('button', { name: 'Week', exact: true }).click();
await page.waitForSelector('.sec:has-text("This week, any day") .row.done:has-text("Call grandma")');
await page.locator('#view .seg').getByRole('button', { name: 'Day', exact: true }).click();

// dark mode render
await page.emulateMedia({ colorScheme: 'dark' });
await page.goto('http://localhost:8765/index.html#today');
await shot('08-today-dark');

// reload persists
await page.reload();
await page.goto('http://localhost:8765/index.html#goals');
assert.equal(await page.locator('a.card').count(), 1);

await browser.close();
if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
console.log('E2E OK');
