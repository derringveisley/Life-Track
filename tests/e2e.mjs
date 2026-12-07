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
await fab();
await fill('#fTitle', 'Dentist');
await page.locator('#sheetBody label.switch', { hasText: 'Schedule on calendar' }).locator('input').check();
await page.locator('#sheetBody input[type=time]').fill('15:00');
await add();
await fab();
await fill('#fTitle', 'Call the bank');
await add();
await fab();
await sheetBtn('Get').click();
await fill('#fTitle', 'Milk');
await add();
await fab();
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
assert.equal(goalTab[2].join('|'), 'Date|Direct|(direct)|Run every day');
assert.match(goalTab[3][1], /^Weigh-in ✓ 182\.4 lb 8:00am$/);
assert.match(goalTab[3][3], /^15-min run ✓ 8:00am$/);
const goalsCal = Object.values(gas.cals).find(c => c.name === 'Goals');
assert.ok(goalsCal, 'Goals calendar created');
assert.deepEqual(Object.values(goalsCal.events).map(e => e.title), ['Dentist']);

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
await page.locator('.fig').scrollIntoViewIfNeeded();
await page.evaluate(() => window.scrollBy(0, 120));
await shot('06b-chart');
const pct = await page.locator('.card .pct strong').textContent();
console.log('goal progress:', pct);

// gets waiting countdown
await page.goto('http://localhost:8765/index.html#gets');
await page.getByRole('button', { name: 'Waiting' }).click();
await page.waitForSelector('text=3D printer');
await shot('07-gets-waiting');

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
