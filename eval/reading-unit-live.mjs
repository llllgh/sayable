// Explicitly opt in to paid calls on a public article. Use an isolated browser
// context, not the user's library. Usage: --live <saved-snapshot.json>, or
// --live <public URL> <saved HTML file>. The original production extractor,
// provider middleware, semantic editor and reader are used.
import {chromium} from 'playwright';
import {readFile} from 'node:fs/promises';
const [flag,input,htmlFile]=process.argv.slice(2);
if(flag!=='--live'||!input)throw Error('Pass --live and an explicitly selected public article.');
const browser=await chromium.launch(),page=await browser.newPage({viewport:{width:390,height:844}});
try{
  await page.goto('http://127.0.0.1:5173');
  const raw=htmlFile?await readFile(htmlFile,'utf8'):null;
  const data=htmlFile?await page.evaluate(async({html,url})=>{
    const {fetchSource}=await import('/js/reading-source.js');
    const a=await fetchSource(url,{client:{fetch:async()=>({html,url})}});
    return {raw:a.raw,title:a.title,url:a.source.url,tables:a.source.extras.filter(x=>x.kind==='table'),extras:a.source.extras};
  },{html:raw,url:input}):JSON.parse(await readFile(input,'utf8'));
  const result=await page.evaluate(async a=>{
    const {parseWeeklySource}=await import('/js/weekly-source.js'),{addSourceArticle,readingState,persistReading}=await import('/js/reading-library.js');
    const {unitPlan}=await import('/js/reading-units.js');
    // Isolate text preparation from segmentation. Do not download or generate media.
    const state=readingState();state.readerPreferences={autoPrepare:false};persistReading();
    const extras=a.extras.map(e=>({after:e.after,kind:e.kind||e.type,value:e.value??a.tables.find(t=>t.after===e.after)?.value})).filter(e=>e.kind!=='asset');
    const p=parseWeeklySource(a.raw,{titles:[]}),plan=unitPlan(p,extras);
    const book=await addSourceArticle({raw:a.raw,source:{url:a.url,assets:[],extras}});
    window.dispatchEvent(new Event('hashchange'));
    return {id:book.id,title:book.title,baseline:book.count,local:plan.ends.length,candidates:plan.candidates.length};
  },data);
  await page.locator('.shelf-current .ds-more').click();
  await page.getByRole('menuitem',{name:'精读分段'}).click();
  await page.locator('[data-count]').waitFor();
  if(result.candidates){
    const calls=[];page.on('response',r=>{if(r.url().endsWith('/__weekly/segmentation'))calls.push(r.status());});
    await page.locator('#review-units').click();
    await page.waitForFunction(()=>!document.querySelector('[data-unit-status]')?.textContent.includes('正在复核'),{},{timeout:100000});
    result.primary=await page.locator('[data-unit-status]').textContent();
    if(await page.locator('#review-ark').isVisible()){
      await page.locator('#review-ark').click();
      await page.waitForFunction(()=>!document.querySelector('[data-unit-status]')?.textContent.includes('正在复核'),{},{timeout:100000});
    }
    result.review=await page.locator('[data-unit-status]').textContent();result.http=calls;
    if(/未完成|不可用|失败|未复核/.test(result.review))throw Error(result.review);
  }
  result.preview=await page.locator('[data-count]').textContent();
  if(await page.locator('#apply-units').isEnabled()){
    await page.locator('#apply-units').click();await page.locator('[data-entry=read]').click();
    await page.locator('.weekly-reader-en').first().waitFor();
    result.saved=await page.evaluate(async id=>{
      const {articleById}=await import('/js/reading-library.js'),{parseWeeklySource}=await import('/js/weekly-source.js');
      const original=await articleById(id),edition=await articleById(location.hash.split('/')[1]);
      const ps=parseWeeklySource(original.raw,original.layout).paragraphs;
      const screen=[...document.querySelectorAll('.weekly-reader-en[data-study-index]')].map(el=>el.textContent);
      if(original.raw!==edition.raw||JSON.stringify(screen)!==JSON.stringify(ps.map(p=>p.text)))throw Error('Full reader text changed');
      return {original:original.count,edition:edition.count,fullReaderPieces:screen.length,tables:document.querySelectorAll('.original-table').length};
    },result.id);
  }
  delete result.id;console.log(JSON.stringify(result,null,2));
}finally{await browser.close();}
