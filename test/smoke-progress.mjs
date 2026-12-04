// v2.6.0 Progress smoke: desktop light and 390x844 dark. A project is added by hand and moved forward with its meter; a progress code
// pasted on the screen is shown as ticked proposals and nothing changes until Apply selected; an unticked stage move is held; the result
// survives a reload; the Overview shows the Project progress card. Fails on console errors, CSP violations, horizontal scroll.
// Run `node build.mjs` first. Needs Playwright (`npm i --no-save playwright`) and Chrome at /usr/bin/google-chrome.
import path from 'node:path';
import { navTo } from './_nav.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { skipTour } from './_tour.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.resolve(here, '..', 'dist', 'lifeos.html');
let pw;
try { pw = await import('playwright'); } catch { console.log('SKIPPED: playwright not available'); process.exit(0); }
let browser;
for (const o of [{ executablePath: '/usr/bin/google-chrome' }, { channel: 'chrome' }, {}]) {
  try { browser = await pw.chromium.launch(o); break; } catch { /* try next */ }
}
if (!browser) { console.log('SKIPPED: chromium unavailable'); process.exit(0); }

const PASS = 'correct horse battery staple';
const T = { timeout: 30000 };
const problems = [];

async function run(label, viewport, scheme) {
  const ctx = await browser.newContext(Object.assign({ colorScheme: scheme }, viewport ? { viewport, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } }));
  const page = await ctx.newPage(); await skipTour(page);
  page.on('console', (m) => { if (m.type() === 'error' || /content security policy|refused to/i.test(m.text())) problems.push(label + ' console: ' + m.text()); });
  page.on('pageerror', (e) => problems.push(label + ' pageerror: ' + e.message));
  async function step(name, fn) { try { await fn(); } catch (e) { problems.push(label + ' ' + name + ': ' + String(e.message).split('\n').slice(0, 3).join(' | ')); throw e; } }
  const noHScroll = async (where) => {
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (r.sw > r.iw) throw new Error(where + ': page scrolls horizontally (' + r.sw + ' > ' + r.iw + ')');
  };
  const ok = (msg) => page.waitForSelector('.notice:has-text("' + msg + '")', T);
  const card = (name) => page.locator('#pg-list .pg-card', { has: page.locator('h2', { hasText: name }) });
  const stageOf = (name) => card(name).locator('.pg-meter').getAttribute('data-at');
  const expectStage = async (name, want) => { const got = await stageOf(name); if (got !== want) throw new Error(name + ' is at ' + got + ', expected ' + want); };
  const unlock = async () => { await page.fill('#pass', PASS); await page.click('button:has-text("Unlock")'); await page.waitForSelector('#ov-kpis', T); };

  try {
    await page.clock.install({ time: new Date(2026, 11, 4, 10, 0, 0) });
    await page.goto(pathToFileURL(file).href);
    await step('a new vault, then the Progress screen from the nav, empty with the add form open', async () => {
      await page.fill('#pass', PASS); await page.fill('#pass2', PASS);
      await page.click('button:has-text("Create vault")');
      await page.waitForSelector('#ov-kpis', T);
      await navTo(page, 'Progress');
      await page.waitForSelector('#progress #pg-none', T);
      await noHScroll('empty progress');
    });
    await step('add two projects by hand; each shows a meter at its stage; Forward moves one a stage', async () => {
      await page.fill('#pga-name', 'Channel tool'); await page.selectOption('#pga-kind', 'app'); await page.selectOption('#pga-stage', 'built');
      await page.selectOption('#pga-wait', 'you'); await page.fill('#pga-next', 'Run it on the PC');
      await page.click('#pga-add'); await ok('Project added.');
      await page.click('#pg-new > summary');
      await page.fill('#pga-name', 'Advisor site'); await page.selectOption('#pga-kind', 'website'); await page.selectOption('#pga-stage', 'building');
      await page.click('#pga-add'); await ok('Project added.');
      await expectStage('Channel tool', 'built'); await expectStage('Advisor site', 'building');
      const label = await card('Channel tool').locator('.pg-meter').getAttribute('aria-label');
      if (label !== 'Stage 4 of 7: Built') throw new Error('meter label ' + label);
      await card('Channel tool').locator('.pg-fwd').click();
      await page.waitForFunction(() => { const c = [...document.querySelectorAll('#pg-list .pg-card')].find((x) => /Channel tool/.test(x.textContent)); return c && c.querySelector('.pg-meter').getAttribute('data-at') === 'test'; }, null, T);
      await noHScroll('two projects');
    });
    await step('a pasted progress code shows ticked proposals; nothing changes until Apply; an unticked move is held', async () => {
      const code = await page.evaluate(() => globalThis.LifeOS.progress.encode({ v: 1, on: '2026-12-04', projects: [
        { key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'fixes', waitingOn: 'claude', next: 'Fix two bugs' },
        { key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'launched' },
        { key: 'podcast-tool', name: 'Podcast tool', kind: 'app', stage: 'built' }] }));
      await page.click('#pg-upd > summary');
      await page.fill('#pg-code', 'Progress for Friday\n' + code);
      await page.click('#pg-read');
      await page.waitForSelector('#pg-plan', T);
      for (const id of ['#pg-a-0', '#pg-m-0', '#pg-m-1', '#pg-notes']) if (!(await page.isChecked(id))) throw new Error(id + ' is not ticked');
      await expectStage('Channel tool', 'test'); // still as it was
      if (await card('Podcast tool').count()) throw new Error('a proposal was saved before Apply');
      await noHScroll('plan');
      // untick the Advisor site move
      const moves = await page.$$eval('#pg-plan label.pg-pick', (els) => els.map((e) => e.textContent));
      const i = moves.filter((t) => / to /.test(t)).findIndex((t) => /Advisor site/.test(t));
      await page.uncheck('#pg-m-' + i);
      await page.click('#pg-apply'); await ok('Update applied: 1 added, 1 moved, 1 refreshed.');
      await page.waitForSelector('#pg-plan', { state: 'detached', timeout: 30000 });
      await expectStage('Channel tool', 'fixes'); await expectStage('Advisor site', 'building'); await expectStage('Podcast tool', 'built');
      if (!/You kept it here when an update suggested Launched\./.test(await card('Advisor site').textContent())) throw new Error('the held move is not shown');
      if (!/Next: Fix two bugs/.test(await card('Channel tool').textContent())) throw new Error('the next step was not refreshed');
    });
    await step('the same code again asks about nothing new; Discard leaves everything', async () => {
      const code = await page.evaluate(() => globalThis.LifeOS.progress.encode({ v: 1, on: '2026-12-04', projects: [{ key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'launched' }] }));
      await page.click('#pg-upd > summary');
      await page.fill('#pg-code', code); await page.click('#pg-read');
      await page.waitForSelector('#pg-plan #pg-same', T);
      await page.click('#pg-discard'); await ok('Update discarded. Nothing changed.');
    });
    await step('a damaged code is refused with a plain message', async () => {
      await page.click('#pg-upd > summary');
      await page.fill('#pg-code', 'LIFEOS-PROGRESS-1:AAAA'); await page.click('#pg-read');
      await page.waitForSelector('.notice:has-text("The progress code is damaged")', T);
    });
    await step('everything survives a reload; the Overview shows the Project progress card', async () => {
      await page.reload(); await unlock();
      await page.waitForSelector('#ov-progress', T);
      const t = await page.textContent('#ov-progress');
      if (!/0 of 3 launched/.test(t)) throw new Error('overview card: ' + t);
      await page.click('#ov-progress-open');
      await page.waitForSelector('#progress #pg-list', T);
      await expectStage('Channel tool', 'fixes'); await expectStage('Podcast tool', 'built');
      await noHScroll('after reload');
    });
  } catch { /* recorded in problems */ }
  await ctx.close();
}

await run('desktop light', null, 'light');
await run('mobile dark', { width: 390, height: 844 }, 'dark');
await browser.close();
if (problems.length) { console.log('SMOKE-PROGRESS FAILED\n' + problems.join('\n')); process.exit(1); }
console.log('SMOKE-PROGRESS PASSED');
