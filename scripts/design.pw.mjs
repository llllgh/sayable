import {test,expect} from '@playwright/test';
import {walkthrough} from './design-walkthrough.mjs';
import {verifyUnitImport} from './design-reading-units.mjs';
import {verifySelection} from './design-reading-selection.mjs';
import {mkdir} from 'node:fs/promises';

const approved=new Set(['import','home','profile','paragraph','preferences','confirm','service']);
test('旧版只打开过的选区不再画线，已学词与手动重点仍保留',async({page})=>{
  await page.goto('/');
  await page.evaluate(async()=>{
    const {addArticle,readingState,persistReading}=await import('/js/reading-library.js');
    const text='Compare each map and keep the marked route open.';
    const {weeklyHash}=await import('/js/weekly-source.js');
    const book=await addArticle('# Field notes\n\n'+text),id=await weeklyHash(text),state=readingState();
    const mark=q=>({quote:q,start:text.indexOf(q)});
    state.entryMethod='read';(state.progress??={})[book.id]={index:0,selected:'each map',selectedAt:8,
      studied:{[id]:[mark('each map'),mark('route')]},personalMarks:{[id]:[mark('marked')]}};
    (state.explanations??={})['v1:'+id+':route']={text:'路线。',history:[]};persistReading();
    location.hash='read/'+book.id;
  });
  const body=page.locator('.weekly-reader-en[data-study-index]').first();
  await expect(body.locator('[data-phrase]')).toHaveText(['marked','route']);
  await page.reload();
  await expect(body.locator('.personal-mark')).toHaveText('marked');
  await expect(body.locator('[data-phrase]')).toHaveText(['marked','route']);
});
test('标题、整段与拖选共用贴近选区的讲解入口',async({page})=>{
  await page.goto('/');await verifySelection(page);
});
test('语义分段保留全文排版、第二个原段中的重点和重开进度',async({page})=>{
  await page.route('**/__weekly/segmentation',r=>{
    const [{allowed}]=r.request().postDataJSON().units;
    return r.fulfill({json:{cuts:[allowed.at(-1)]}});
  });
  await page.goto('/');
  await verifyUnitImport(page);
});
test('阅读与管理：页面、弹层、选择及确认',async({page},info)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/__weekly/**',r=>r.fulfill({status:404,contentType:'application/json',body:'{}'}));
  await page.goto('/');
  await walkthrough(page, async(name)=>{
    await test.step(name,async()=>{
      const issues=await page.evaluate(()=>{
        const issues=[],vw=document.documentElement.clientWidth;
        if(document.documentElement.scrollWidth>vw+1)issues.push('页面横向溢出');
        const visible=e=>e.checkVisibility({visibilityProperty:true})&&e.getClientRects().length;
        const pageHeads=[...document.querySelectorAll('h1')].filter(visible);
        if(pageHeads.length!==1)issues.push('可见页面标题数：'+pageHeads.length);
        const root=document.querySelector('#sheet[aria-hidden=false]')||document;
        const controls=[...root.querySelectorAll('a[href],button,select,summary,textarea,input')].filter(visible);
        for(const el of controls){
          const b=el.getBoundingClientRect();
          if(b.left< -1||b.right>vw+1)issues.push('控件横向越界：'+(el.id||el.textContent.slice(0,18)));
          if(el.matches('.btn,.btn-text,.nav-back,.account-row,.reader-control,select,.x') && b.height<47.9)
            issues.push(`触控高度 ${b.height}：${el.id||el.textContent.slice(0,18)}`);
        }
        for(const row of root.querySelectorAll('.ds-actions,.reader-dock')){
          const items=[...row.children].filter(visible).map(e=>e.getBoundingClientRect());
          if(items.some((a,i)=>items.slice(i+1).some(b=>Math.abs(a.top-b.top)<1&&Math.abs(a.height-b.height)>1)))issues.push('同排按钮不等高');
        }
        const panel=document.querySelector('#sheet[aria-hidden=false] .sheet-panel');
        if(panel&&!panel.contains(document.activeElement))issues.push('焦点离开弹层：'+document.activeElement.tagName);
        if(panel&&panel.getBoundingClientRect().top< -1)issues.push('弹层超出顶部：'+panel.getBoundingClientRect().top);
        return issues;
      });
      expect(issues,name).toEqual([]);
      if(process.env.DESIGN_EVIDENCE==='1'){
        const dir=`artifacts/design/sizes/${info.project.name}`;
        await mkdir(dir,{recursive:true});
        await page.screenshot({path:`${dir}/${name}.png`,caret:'hide'});
      }
      if(process.env.DESIGN_PIXELS==='1'&&info.project.name==='390'&&approved.has(name))
        await expect(page).toHaveScreenshot(name+'.png');
    });
  },{gallery:true});
  expect(errors).toEqual([]);
});

test('导入：错误可恢复、草稿保留、导航一致',async({page})=>{
  await page.goto('/#import');
  const input=page.locator('#weekly-source'), submit=page.getByRole('button',{name:'加入书架'});
  await input.fill('没有英文正文');
  await submit.click();
  await expect(page.locator('.ds-feedback')).toHaveText(/英文/);
  await expect(submit).toBeEnabled();
  await page.getByRole('link',{name:'返回书架'}).click();
  await page.getByRole('link',{name:'导入文章'}).click();
  await expect(input).toHaveValue('没有英文正文');
  await expect(input).toHaveAccessibleName('文章链接或原文');
});

test('行末菜单只操作对应文章，可取消删除或重命名',async({page})=>{
  await page.goto('/');
  // Seed two synthetic rows; all commands below use the actual shelf UI.
  await page.evaluate(async()=>{
    const {addArticle}=await import('/js/reading-library.js');
    for(const title of ['First notebook','Second notebook']){
      await addArticle(`# ${title}\n\nThe team wrote down its questions before the meeting and reviewed them together.`);
    }
    window.dispatchEvent(new Event('hashchange'));
  });
  const row=page.locator('.shelf-row').filter({hasText:'First notebook'});
  const trigger=row.getByRole('button',{name:'更多操作：First notebook'});
  const menu=page.getByRole('menu',{name:'更多操作：First notebook'});
  await trigger.click();
  await menu.getByRole('menuitem',{name:'删除文章'}).click();
  await expect(page.getByRole('dialog')).toContainText('First notebook');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await trigger.click();
  await menu.getByRole('menuitem',{name:'修改标题'}).click();
  await page.getByLabel('文章标题',{exact:true}).fill('Updated notebook');
  await page.getByRole('button',{name:'保存标题'}).click();
  await expect(page.locator('.shelf-row')).toContainText('Updated notebook');
  await expect(page.locator('.shelf-current h2')).toHaveText('Second notebook');
});
