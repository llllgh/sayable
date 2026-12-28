import {action,actionRow,field,group,heading,navRow,page,choiceRow,overflowMenu,bindOverflow} from './design-system.js';
import {openSheet} from './ui.js';
import {bindSelection,selectionTools} from './reading-selection.js';

// Dev-only: the router's compile-time DEV check excludes this entire module from APKs.
export function gallery(app) {
  app.innerHTML=page(`<div data-gallery class="ds-page">
    ${heading('组件展示',overflowMenu('demo-menu','更多示例',[['notice','显示状态'],['sheet','打开弹层']]))}
    <section><p class="weekly-eyebrow">分段精读</p><h2 data-selection-heading="sample">Reading between meetings</h2><p class="weekly-text" lang="en">A good question is worth keeping.</p><p class="weekly-reader-zh" lang="zh-CN">一个好问题，值得留下来慢慢想。</p>${selectionTools}</section>
    <section><p class="weekly-eyebrow">阅读全文</p><p class="weekly-reader-en" lang="en">A good question is worth keeping. Write it down before you move on.</p><p class="weekly-reader-zh" lang="zh-CN">一个好问题，值得留下来慢慢想。先把它写下来，再继续往下读。</p><p class="ds-note">选中英文，查看随选区出现的操作。</p></section>
    ${actionRow(action('主要操作',{variant:'primary',id:'show-sheet'})+action('次要操作',{id:'show-status'}))}
    ${field('文章标题','<input id="demo-title" type="text" aria-describedby="demo-title-hint" placeholder="输入标题">',{forId:'demo-title',hint:'字段说明跟随输入框。'})}
    ${choiceRow('自动准备学习内容','可在阅读偏好中修改。','<input type="checkbox" checked>')}
    ${group(navRow('阅读偏好',{id:'demo-prefs',hint:'打开方式、旁白口音与朗读者'}))}
    ${actionRow(action('不可用',{disabled:true})+action('删除文章',{variant:'danger',id:'demo-danger'}))}
    <p id="demo-status" class="ds-feedback" role="status">已保存。</p>
    <p class="ds-feedback" data-state="error">无法保存，请重试。</p></div>`);
  const dialog=()=>openSheet('阅读偏好',field('打开文章时','<select id="demo-mode"><option>每次选择</option><option>逐段精听</option></select>',{forId:'demo-mode'}));
  const controller=new AbortController();
  window.addEventListener('hashchange',()=>controller.abort(),{once:true});
  bindSelection(app.querySelector('[data-gallery]'),'[data-selection-heading],.weekly-text,.weekly-reader-en',{signal:controller.signal,
    action:(_,x)=>{app.querySelector('#demo-status').textContent='所选原文：'+x.quote;}});
  bindOverflow(app.querySelector('.ds-overflow'),key=>key==='sheet'?dialog():app.querySelector('#show-status').click());
  app.querySelector('#show-sheet').onclick=dialog;app.querySelector('#demo-prefs').onclick=dialog;
  app.querySelector('#show-status').onclick=()=>{app.querySelector('#demo-status').textContent='操作已完成。';};
  app.querySelector('#demo-danger').onclick=()=>openSheet('删除文章','<p>这是组件示例，没有文章会被删除。</p>');
}
