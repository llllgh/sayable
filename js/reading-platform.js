import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Keyboard, KeyboardResize } from '@capacitor/keyboard';
import { consumeSharedText } from '../src/platform/share-inbox';
import { rescheduleRecallNotifications } from '../src/platform/notifications';
import { addArticle,readingState,persistReading } from './reading-library.js';
import { sourceURL } from './reading-source.js';
import { closeSheet, toast } from './ui.js';
import {enrollPreparation,autoEnabled} from './reading-preparation.js';
import {articleById} from './reading-library.js';
import {weeklyHash} from './weekly-source.js';

export async function initializeReadingPlatform() {
  if (Capacitor.getPlatform() !== 'android') return;
  await Keyboard.setResizeMode({mode: KeyboardResize.Body}).catch(() => {});
  await Keyboard.addListener('keyboardWillShow', () => document.body.classList.add('keyboard-open'));
  await Keyboard.addListener('keyboardDidHide', () => document.body.classList.remove('keyboard-open'));
  await App.addListener('backButton', () => {
    if (document.body.classList.contains('keyboard-open')) { void Keyboard.hide(); return; }
    if(window.getSelection()?.toString()){window.getSelection().removeAllRanges();return}
    const drawerClose=document.querySelector('#weekly-lesson[open] #weekly-lesson-close');
    if(drawerClose){drawerClose.click();return;}
    const menu=document.querySelector('[popover]:popover-open');
    if(menu){menu.hidePopover();return;}
    if (document.querySelector('#sheet')?.getAttribute('aria-hidden') === 'false') { closeSheet(); return; }
    const back=document.querySelector('#nav-back:not([hidden])');
    if (back) { back.click(); return; }
    if (location.hash && location.hash !== '#home') location.hash = 'home';
    else App.exitApp();
  });
  const shortcut = url => { if (url === 'sayable://capture') location.hash = 'import'; };
  await App.addListener('appUrlOpen', ({url}) => shortcut(url));
  shortcut((await App.getLaunchUrl())?.url);
  async function shares() {
    let count = 0;
    for (const item of await consumeSharedText()) {
      const link=(item.text.match(/https:\/\/[^\s<>]+/g)||[]).map(sourceURL).find(Boolean);
      if(link){readingState().importDraft=link;persistReading();if(location.hash==='#import')window.dispatchEvent(new Event('hashchange'));else location.hash='import';continue;}
      try {
        if(autoEnabled()&&!readingState().preparationNotice){readingState().importDraft=item.text;persistReading();if(location.hash==='#import')window.dispatchEvent(new Event('hashchange'));else location.hash='import';continue;}
        const prior=await articleById(await weeklyHash(item.text)),article=await addArticle(item.text);
        if(!prior)enrollPreparation(article);count++;
      }
      catch(e) { if(/^https?:\/\/\S+$/i.test(item.text.trim())) location.hash='import'; toast('分享内容未导入：' + e.message); }
    }
    if (count) {
      if (location.hash === '#home' || !location.hash) window.dispatchEvent(new Event('hashchange'));
      toast('已将 ' + count + ' 篇文章加入书架');
    }
  }
  await App.addListener('appStateChange', ({isActive}) => { if (isActive) void shares(); });
  await rescheduleRecallNotifications([], { notificationsEnabled: false, remindAt: '' });
  await shares();
}
