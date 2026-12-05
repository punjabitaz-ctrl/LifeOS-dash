// Navigation helper for the browser smokes. v2.6.0: the areas sit in three groups, Live, Work and People. On a phone a group is its
// bar button, then the area in the group sheet; Notes and the tools are More, then the area. On a wide screen every area is one tab
// in the labelled groups bar; the Private vault is the header button.
export async function navTo(page, name) {
  const t = await page.evaluate((n) => {
    const N = globalThis.LifeOS.nav, key = N.find(n);
    return key ? { key, group: N.groupOf(key), narrow: window.innerWidth < 820 } : null;
  }, name);
  if (!t) throw new Error('no area named ' + name);
  const sel = (list) => list + ' button[data-key="' + t.key + '"]';
  if (t.key === 'dashboard') { await page.click(sel('.nav')); return; }
  if (t.group && t.narrow) {
    await page.click('#nav-' + t.group);
    await page.click(sel('#group-list'));
    return;
  }
  if (t.narrow) { await page.click('#nav-more'); await page.click(sel('#more-list')); return; }
  if (t.key === 'private') { await page.click('#nav-private'); return; }
  await page.click(sel('.nav'));
}
