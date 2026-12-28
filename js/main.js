/* main.js — 路由与启动 */
import * as S from './store.js';
import { $, $$, closeSheet, toast } from './ui.js';
import { accountView, profileView, usageView } from './reading-account.js';
import { migrateReading, articleById, editArticle, listArticles } from './reading-library.js';
import { bookshelf, importArticle } from './bookshelf.js';
import { storageView } from './reading-storage-view.js';
import { leaveWeeklyReading, viewWeeklyReading } from './weekly-reading.js';
import { initializeReadingPlatform } from './reading-platform.js';
import {chooseEntry,entryPreference} from './study-entry.js';
import { Capacitor } from '@capacitor/core';
import {initializePreparation} from './reading-preparation.js';
import {routeNavigation} from './design-system.js';

async function start() {
  const app = $('#app');
  app.innerHTML = '<p class="ds-note" role="status">正在打开本地数据…</p>';

  try {
    await S.load();
  } catch (error) {
    console.error('startup failed', error);
    app.innerHTML = '<section class="ds-page" role="alert"><h1>本地数据无法打开</h1><p class="ds-note" id="startup-error"></p></section>';
    $('#startup-error').textContent = error instanceof Error ? error.message : String(error);
    throw error;
  }

try { await migrateReading(); } catch (e) { app.textContent = "旧文章未能迁移，请释放本机空间后重试。"; throw e; }
let revision = 0;
async function renderRoute() {
  const ticket = ++revision, active = () => ticket === revision;
  leaveWeeklyReading();
  closeSheet();
  const route = location.hash.slice(1) || 'home';
  const tab = ['me','profile','usage','storage'].includes(route) ? 'me' : 'home';
  for (const link of $$('#tabbar a')) {
    const on = link.dataset.tab === tab;
    link.classList.toggle('on',on);
    if (on) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
  }
  app.dataset.route = route;
  routeNavigation(route);
  window.scrollTo(0, 0);
  if (import.meta.env.DEV && route === 'design') {
    const {gallery}=await import('./design-gallery.js');
    if(active()) gallery(app);
    return;
  }
  if (route === 'import') return importArticle(app, active);
  if (route === 'storage') return storageView(app, active);
  if (route === 'me') return accountView(app);
  if (route === 'profile') return profileView(app);
  if (route === 'usage') return usageView(app);
  if (route === 'home' || route === 'archive') return bookshelf(app, active, route === 'archive');
  if (route === 'weekly') {
    const current = (await listArticles()).find(a => !a.archived);
    if (!active()) return;
    history.replaceState(null, '', current ? '#read/' + current.id : '#home');
    return renderRoute();
  }
  if (route.startsWith('read/')) {
    const article = await articleById(route.slice(5).split('/')[0]);
    if (!active()) return;
    if (article && !article.archived) {
      await editArticle(article.id, {opened: Date.now()});
      if (!active()) return;
      app.dataset.route = 'weekly';
      const anchor=route.split('/').slice(2),review=anchor[0]==='review';
      const open=method=>active()&&viewWeeklyReading(app,article,review,anchor,method);
      if(review||anchor[0]==='at')return open('target');
      const method=entryPreference();
      if(method==='ask')return chooseEntry(app,article.title,m=>Promise.resolve(open(m)).catch(e=>{if(active())app.textContent='无法打开文章：'+e.message}));
      return open(method);
    }
  }
  history.replaceState(null, '', '#home');
  return renderRoute();
}
function showRoute() {
  renderRoute().catch(error => { app.textContent = '无法打开本机书架：' + error.message; });
}
$$('#sheet [data-close]').forEach(el => el.onclick = () => closeSheet());
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeSheet(); return; }
  // Embedded previews can forward ⌘A without the macOS selectAll editing command.
  if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing ||
      e.defaultPrevented || e.key.toLowerCase() !== 'a') return;
  const field = e.target;
  if (field !== document.activeElement || !(field instanceof HTMLTextAreaElement ||
      (field instanceof HTMLInputElement && ['text','search','url','tel','email','password'].includes(field.type)))) return;
  field.select();
  e.preventDefault();
});
window.addEventListener('hashchange', showRoute);
showRoute();
initializePreparation();
await initializeReadingPlatform();
if (!import.meta.env.DEV && !Capacitor.isNativePlatform() && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
}

start().catch(error => console.error('fatal startup error', error));
