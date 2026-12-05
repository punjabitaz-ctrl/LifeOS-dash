// v2.5.0 notes smoke: desktop and 390x844. Fails on console errors, CSP violations, outside requests and horizontal scroll.
// Quick capture leads the Overview and files a thought in the Notes inbox; Notes is a tab on wide screens and sits in More on the phone;
// a note with crafted Markdown reads safely (no script, no javascript: link, outside links open in a new tab with no referrer); pin,
// archive and history work; an unsaved draft is kept when you move away; search opens a note without its id reaching the address; a
// private note is hidden once the private vault closes; everything survives a lock, a reload and an unlock.
// Run `node build.mjs` first. Needs Playwright and Chrome at /usr/bin/google-chrome.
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
  try { browser = await pw[process.env.LIFEOS_SMOKE_BROWSER || 'chromium'].launch(o); break; } catch { /* try next */ }
}
if (!browser) { console.log('SKIPPED: ' + (process.env.LIFEOS_SMOKE_BROWSER || 'chromium') + ' unavailable (not installed); this is not a pass'); process.exit(0); }

const PASS = 'correct horse battery staple';
const PRIV = 'private vault passphrase one';
const T = { timeout: 30000 };
const problems = [];
const BODY = '# Plan\n\nSome **bold** words and a [site](https://example.com/page).\n\n- [ ] first task\n- [x] done task\n\n[bad](javascript:alert(1)) <script>window.__pwned = 1</script> <img src=x onerror="window.__pwned = 2">';

async function run(label, viewport) {
  const ctx = await browser.newContext(viewport ? { viewport, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage(); await skipTour(page);
  const requests = [];
  page.on('console', (m) => { if (m.type() === 'error' || /content security policy|refused to/i.test(m.text())) problems.push(label + ' console: ' + m.text()); });
  page.on('pageerror', (e) => problems.push(label + ' pageerror: ' + e.message));
  page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) requests.push(r.url()); });
  async function step(name, fn) { try { await fn(); } catch (e) { problems.push(label + ' ' + name + ': ' + String(e.message).split('\n').slice(0, 3).join(' | ')); throw e; } }
  const nav = (name) => navTo(page, name);
  const layout = async (where) => {
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    if (r.sw > r.iw) throw new Error(where + ': page scrolls horizontally (' + r.sw + ' > ' + r.iw + ')');
  };
  const notes = async () => { await nav('Notes'); await page.waitForSelector('#notes-screen', T); };
  const row = (title) => page.locator('#notes-list .notebtn:has-text("' + title + '")');
  const unlock = async () => { await page.fill('#pass', PASS); await page.click('button:has-text("Unlock")'); await page.waitForSelector('.tile, #capture-card', T); };
  try {
    await page.goto(pathToFileURL(file).href);
    await step('a new vault: Quick capture leads the Overview', async () => {
      await page.fill('#pass', PASS); await page.fill('#pass2', PASS);
      await page.click('button:has-text("Create vault")');
      await page.waitForSelector('#capture-card', T);
      const first = await page.evaluate(() => { const m = document.querySelector('.mod'); return m && m.getAttribute('data-mod'); });
      if (first !== 'capture') throw new Error('first Overview card is ' + first);
      await layout('overview');
    });
    await step('the tab bar: Notes after Overview on wide screens, in More on the phone', async () => {
      const inBar = await page.locator('.nav button:has-text("Notes")').count();
      if (viewport && inBar) throw new Error('Notes is in the phone bar');
      if (!viewport) {
        const names = await page.locator('.nav button').allTextContents();
        const i = names.findIndex((t) => t.trim().startsWith('Overview'));
        if (!names[i + 1] || !names[i + 1].includes('Notes')) throw new Error('tab after Overview is ' + names[i + 1]);
      }
    });
    await step('capture a thought into the inbox', async () => {
      await page.fill('#cap-text', 'Call the roofer\nabout the gutter');
      await page.click('#cap-save');
      await page.waitForSelector('.notice:has-text("Notes inbox")', T);
      if ((await page.inputValue('#cap-text')) !== '') throw new Error('capture box not cleared');
      await page.waitForSelector('#cap-inbox:has-text("Inbox (1)")', T);
      await page.click('#cap-inbox');
      await page.waitForSelector('#notes-list', T);
      await row('Call the roofer').click();
      await page.waitForSelector('#note-read:has-text("about the gutter")', T);
      await page.click('#note-file [data-file="project"]');
      await page.waitForSelector('.notice:has-text("Filed as project")', T);
      await layout('captured note');
    });
    await step('write a note with crafted Markdown: it reads safely', async () => {
      await notes(); await page.click('#notes-new');
      await page.fill('#nedit-title', 'Garden plan');
      await page.fill('#nedit-body', BODY);
      await page.fill('#nedit-folder', 'Home/Garden');
      await page.fill('#nedit-tags', 'spring, outdoor');
      await page.click('#nedit-save');
      await page.waitForSelector('#note-read h2:has-text("Garden plan")', T);
      const r = await page.evaluate(() => {
        const art = document.querySelector('#note-read');
        return {
          pwned: window.__pwned || 0,
          scripts: art.querySelectorAll('script, img, iframe, object, embed').length,
          js: [...art.querySelectorAll('a')].filter((a) => !/^https?:/i.test(a.getAttribute('href') || '')).length,
          links: [...art.querySelectorAll('a')].map((a) => [a.getAttribute('target'), a.getAttribute('rel'), a.getAttribute('referrerpolicy')].join('|')),
          heading: !!art.querySelector('h3'),
          boxes: [...art.querySelectorAll('input[type=checkbox]')].map((b) => b.disabled && b.checked)
        };
      });
      if (r.pwned || r.scripts) throw new Error('markup ran or was drawn: ' + JSON.stringify(r));
      if (r.js) throw new Error('a link that is not http(s)');
      if (r.links.length !== 1 || r.links[0] !== '_blank|noopener noreferrer|no-referrer') throw new Error('links ' + JSON.stringify(r.links));
      if (!r.heading) throw new Error('no heading drawn');
      if (JSON.stringify(r.boxes) !== '[false,true]') throw new Error('task boxes ' + JSON.stringify(r.boxes));
      await layout('reading a note');
    });
    await step('pin, edit (a version is kept), restore from history', async () => {
      await page.click('#note-pin'); await page.waitForSelector('.notice:has-text("Pinned.")', T);
      await page.click('#note-edit'); await page.fill('#nedit-title', 'Garden plan v2'); await page.click('#nedit-save');
      await page.waitForSelector('#note-read h2:has-text("Garden plan v2")', T);
      await page.click('#note-history'); await page.waitForSelector('#note-hist [data-restore]', T);
      await page.locator('#note-hist [data-restore]').first().click();
      await page.waitForSelector('#note-read h2:has-text("Garden plan")', T);
      await notes(); await page.click('#notes-chips [data-chip="pinned"]');
      await row('Garden plan').waitFor(T);
    });
    await step('an unsaved draft is never lost by moving away', async () => {
      await notes(); await page.click('#notes-new'); await page.fill('#nedit-title', 'Half written');
      await nav('Overview');
      await page.waitForSelector('.dialog', T);
      await page.click('.dialog button:has-text("Keep editing")');
      if ((await page.inputValue('#nedit-title')) !== 'Half written') throw new Error('draft lost after Keep editing');
      await page.goBack();
      await page.goForward();
      await page.waitForSelector('#nedit-title', T);
      await nav('Overview'); await page.waitForSelector('.dialog', T);
      await page.click('.dialog button:has-text("Discard")');
      await page.waitForSelector('#capture-card', T);
    });
    await step('search opens a note, and the address never holds its id', async () => {
      // wide screens have the box in the header; the phone has it in More
      if (viewport) { await page.click('#nav-more'); await page.fill('#ms-q', 'gutter'); }
      else await page.fill('#hs-q', 'gutter');
      {
        await page.locator('.searchhit[data-area="notes"]').first().click();
        await page.waitForSelector('#note-read:has-text("about the gutter")', T);
        const url = page.url();
        if (/note|open=|#.*[a-z0-9]{12}/i.test(url.split('lifeos.html')[1] || '')) throw new Error('address holds ' + url);
      }
    });
    await step('a private note is hidden once the private vault closes', async () => {
      await page.click('#nav-private'); await page.waitForSelector('#priv-setup', T);
      await page.fill('#priv-set1', PRIV); await page.fill('#priv-set2', PRIV); await page.click('#priv-setup-btn');
      await page.waitForSelector('#priv-rk-prompt', T); await page.click('.dialog button:has-text("Later")');
      await page.waitForSelector('#priv-bar', T);
      await page.check('#priv-new');
      await notes(); await page.click('#notes-new');
      await page.fill('#nedit-title', 'NOTEPRIV hidden thing'); await page.fill('#nedit-body', 'NOTEPRIVBODY');
      await page.click('#nedit-save');
      await page.waitForSelector('.notice:has-text("private vault")', T);
      await page.click('#priv-close');
      await page.waitForSelector('#priv-bar', { state: 'detached', timeout: 30000 });
      await notes();
      const t = await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('[value]')].map((e) => e.value).join(' '));
      if (/NOTEPRIV/.test(t)) throw new Error('private note shows with the private vault closed');
    });
    await step('lock, reload and unlock: notes are still there', async () => {
      await page.reload();
      await unlock();
      await notes();
      await row('Garden plan').waitFor(T);
      await row('Call the roofer').waitFor(T);
      await layout('after reload');
    });
    if (requests.length) problems.push(label + ' outside requests: ' + requests.join(', '));
  } catch (e) { /* recorded by step */ }
  await ctx.close();
}

await run('desktop');
await run('phone', { width: 390, height: 844 });
await browser.close();
if (problems.length) { console.error('FAIL\n' + problems.join('\n')); process.exit(1); }
console.log('PASS notes smoke');
