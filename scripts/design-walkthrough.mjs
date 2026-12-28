// Both Chromium and the installed Android WebView exercise these actual UI paths.
// Synthetic content only. No account setup, model requests or file deletion.
export async function walkthrough(page, record, { native = false, gallery = false, extended = true } = {}) {
  const at = s => page.locator(s).first();
  const click = s => at(s).click();
  const route = async (hash, ready) => {
    await page.evaluate(hash => { location.hash = hash; }, hash);
    await at(ready).waitFor();
  };
  const shot = async (name, ready) => {
    await at(ready).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(280); // finish sheet entrance and draft preview debounce
    await record(name, page);
  };
  const close = () => click('#sheet .x');
  await route('home', '#sample-read');
  await shot('home-empty', '#sample-read');
  await click('a[href="#import"]');
  await shot('import', '#weekly-source');
  if(extended){
    await at('#weekly-source').fill('没有英文正文');
    await click('.weekly-import .btn-pri');
    await shot('import-error','.ds-feedback[data-state=error]');
  }
  const raw = '# Reading between meetings\n\nA short reading break gives the team time to think. Each person writes down one question before the next meeting.\n短暂的阅读间隙给团队留出了思考的时间。\n\nA useful question is often more valuable than a quick answer.';
  await at('#weekly-source').fill(raw);
  await at('#import-preview details').first().waitFor();
  await click('#import-preview summary');
  await shot('import-preview', '#import-preview details[open]');
  if (await at('#auto-on-import').isChecked().catch(() => false)) await at('#auto-on-import').uncheck();
  await click('.weekly-import button[type=submit], .weekly-import .btn-pri');
  await shot('entry', '[data-entry=paragraph]');
  await at('#entry-remember').uncheck();
  await click('[data-entry=paragraph]');
  await shot('paragraph', '#weekly-passage');
  await click('#reader-contents');
  await shot('contents', '.reader-toc');
  await close();
  if(extended){
    await click('[popovertarget=paragraph-menu]:visible');
    await click('#weekly-explain');
    await shot('word-drawer','#weekly-lesson[open]');
    await click('.drawer-grip');
    await shot('drawer-expanded','#weekly-lesson.expanded');
    await click('#weekly-lesson-close');
  }
  await click('[popovertarget=paragraph-menu]:visible');
  await shot('tools', '#paragraph-menu:popover-open');
  await click('#weekly-write');
  await shot('retell', '#weekly-sentence');
  await at('.reader-mode-select').selectOption('read');
  await shot('full', '.weekly-reader-en');
  await at('.reader-mode-select').selectOption('listen');
  await shot('listen', '.play-settings');
  await click('.play-settings summary');
  await click('#weekly-speed');
  await shot('speed', '#weekly-speed-slider');
  await click('#reader-options');
  await at('#sheet-body button').filter({hasText:'准备文章'}).click();
  await shot('prepare', '#offline-start');
  if(extended) {
    await click('[data-select=none]');
    await shot('prepare-empty','#offline-start:disabled');
    await click('#nav-back');
    await at('.reader-mode-select').waitFor();
  }
  const more=extended?'.bookshelf .ds-more':'[data-manage]';
  const menu='.ds-menu:popover-open';
  await route('home', more);
  await shot('home', more);
  await click(more);
  if(extended){
    await shot('manage',menu);
    await click(`${menu} [data-command=downloads]`);
    await at('[data-tier=study]').waitFor();
    await close();
    await click(more);
    await click(`${menu} [data-command=delete]`);
    await click('[data-cancel]');
    await click(more);
    await click(`${menu} [data-command=rename]`);
  }
  await shot(extended?'rename':'manage', '#book-title');
  await close();
  await route('me', '#reader-prefs');
  await shot('account', '#reader-prefs');
  await click('#reader-prefs');
  await shot('preferences', '.reader-prefs');
  await close();
  await click('#service');
  await shot('service', '#setup-save');
  await close();
  await click('#edit-profile');
  await shot('profile', '[name=goal]');
  await route('usage', '#app[data-route=usage] section');
  await shot('usage', '#app[data-route=usage] section');
  if (native) {
    await click('#app details summary');
    await shot('usage-detail', '#app details[open]');
  }
  await route('storage', '[data-multi]');
  await shot('storage', '[data-multi]');
  await click('[data-multi]');
  await shot('selection-empty', '[data-all]');
  if(extended){
    await click('#nav-back');
    await click('[data-multi]');
  }
  await at('[data-all]').check();
  await shot('selection', '[data-action]:enabled');
  await click('[data-action]');
  await click('[data-tier=article]');
  await shot('confirm', '[data-cancel]');
  await click('[data-cancel]');
  await route('home', more);
  await click(more);
  await click(extended?`${menu} [data-command=archive]`:'#archive-book');
  await route('archive', more);
  await shot('archive', more);
  if (gallery) {
    await route('design', '[data-gallery]');
    await shot('gallery', '[data-gallery]');
  }
}
