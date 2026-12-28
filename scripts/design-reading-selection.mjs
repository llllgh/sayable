// Physical touch on the QA emulator, real mouse gestures in Chromium. Only
// the whole-block boundary variants below use Range (native endpoints vary).
export async function verifySelection(page,{device,record=async()=>{}}={}){
  const phrase='The group compared two routes before choosing a crossing. Both routes were open.';
  await page.evaluate(()=>location.hash='import');
  await page.locator('#weekly-source').fill('# Walking notes\n\n## Choosing a crossing\n\n'+phrase+'\n\n## Other routes\n\n'+Array(10).fill('Several people arrived later to review the second route in more detail.').join('\n\n'));
  const auto=page.locator('#auto-on-import');if(await auto.isVisible())await auto.uncheck();
  await page.locator('.weekly-import [type=submit]').click();
  const entry=page.locator('#entry-remember'),mode=page.locator('.reader-mode-select');
  await entry.or(mode).first().waitFor();
  if(await entry.isVisible()){await entry.uncheck();await page.locator('[data-entry=read]').click();}
  else if(await mode.inputValue()!=='read')await mode.selectOption('read');
  const reader=page.locator('.weekly-reader'),scroller=reader.locator('.weekly-reader-scroll');
  const heading=reader.locator('.weekly-reader-heading span[lang=en]').first(),p=reader.locator('[data-study-index]').first();
  const bar=reader.locator('.selection-tools'),detail=bar.locator('[data-selection=detail]');
  await heading.waitFor();await scroller.evaluate(el=>el.scrollTop=0);
  const coords=async(el,offset=1)=>el.evaluate((el,n)=>{
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let node;
    while((node=walker.nextNode())&&n>=node.length)n-=node.length;
    const r=new Range();r.setStart(node,n);r.setEnd(node,n+1);const b=r.getBoundingClientRect();
    return {x:b.left+b.width/2,y:b.top+b.height/2};
  },offset);
  let tapDevice;
  if(device){
    const xml=(await device.shell('uiautomator dump /dev/tty')).toString();
    const box=xml.match(/class="android\.webkit\.WebView"[^>]*?bounds="\[(\d+),(\d+)\]/);
    if(!box)throw Error('Missing native WebView bounds');
    const dpr=await page.evaluate(()=>devicePixelRatio);
    tapDevice=async(pt,long=false,twice=false)=>{
      const x=Math.round(+box[1]+pt.x*dpr),y=Math.round(+box[2]+pt.y*dpr);
      await device.shell(long?`input swipe ${x} ${y} ${x} ${y} 700`:twice?`input tap ${x} ${y}; input tap ${x} ${y}`:`input tap ${x} ${y}`);
    };
    await tapDevice(await coords(heading),true);
  }else{const pt=await coords(heading);await page.mouse.dblclick(pt.x,pt.y);}
  await detail.waitFor();
  const picked=await page.evaluate(()=>getSelection().toString().trim());
  if(!picked||!('Choosing a crossing').includes(picked))throw Error('Heading was not selected');
  await record('heading-selection');
  if(device){
    const b=await detail.boundingBox();await tapDevice({x:b.x+b.width/2,y:b.y+b.height/2});
  }else await detail.click();
  const sheet=page.locator('#sheet[aria-hidden=false]');
  await sheet.locator('#weekly-detail-question').waitFor();
  if(await sheet.locator('[lang=en]').first().textContent()!==picked)throw Error('Heading explanation lost its selection');
  if(!device){
    const calls=[];
    await page.route('**/__weekly/explanation',r=>{calls.push(r.request().postDataJSON());return r.fulfill({json:{text:'这是测试讲解。'}});});
    await sheet.locator('[data-retry]').click();
    await sheet.locator('.weekly-detail-text').first().waitFor();
    await sheet.locator('#weekly-detail-question').fill('这里的词怎么理解？');
    await sheet.locator('form [type=submit]').click();
    await sheet.locator('.detail-turn').waitFor();
    if(calls.length!==2||calls.some(b=>b.sentence!=='Choosing a crossing'||b.sentence.slice(b.offset,b.offset+b.quote.length)!==picked)||calls[1].mode!=='ask')
      throw Error('Heading question used the wrong source');
  }
  await sheet.locator('.x').click();
  if(device){
    await tapDevice(await coords(p,6),false,true);
    await detail.waitFor();
    const quote=await page.evaluate(()=>getSelection().toString().trim());
    if(!quote||!phrase.includes(quote))throw Error('Double tap did not select source text');
    await record('double-tap-selection');
    const b=await detail.boundingBox();await tapDevice({x:b.x+b.width/2,y:b.y+b.height/2});
    const drawer=page.locator('#weekly-lesson[open]');
    await drawer.locator('#weekly-detail-question').waitFor();
    if(await drawer.locator('#weekly-lesson-title').textContent()!==quote)throw Error('Double tap opened a different source');
    await drawer.locator('#weekly-lesson-close').click();await p.waitFor();
  }else{
    const pt=await coords(p,7);await page.mouse.dblclick(pt.x,pt.y);await detail.waitFor();
    await page.evaluate(()=>getSelection().removeAllRanges());await bar.waitFor({state:'hidden'});
    const next=await coords(p,17);await page.mouse.click(next.x,next.y,{clickCount:3});
    await detail.waitFor({timeout:4000});
    if((await page.evaluate(()=>getSelection().toString().trim()))!==phrase)throw Error('Whole-paragraph click selection failed');
  }
  await p.evaluate(el=>{
    const range=new Range();range.setStart(el.firstChild,0);range.setEndAfter(el);
    const s=getSelection();s.removeAllRanges();s.addRange(range);
  });
  await detail.waitFor();
  const fits=()=>page.evaluate(()=>{
    const b=document.querySelector('.selection-tools').getBoundingClientRect(),r=getSelection().getRangeAt(0).getBoundingClientRect();
    return b.left>=0&&b.right<=innerWidth+1&&b.bottom<=innerHeight&&
      (b.bottom<=r.top+1&&r.top-b.bottom<40||b.top>=r.bottom-1&&b.top-r.bottom<40);
  });
  await page.waitForFunction(()=>document.querySelector('[data-selection=meaning]').hidden);
  if(!await fits())throw Error('Toolbar is not adjacent to the highlighted paragraph');
  await record('paragraph-selection');
  await scroller.evaluate(el=>el.scrollTop=el.scrollHeight);
  await bar.waitFor({state:'hidden'});
  await scroller.evaluate(el=>el.scrollTop=0);
  await detail.waitFor();
  await p.evaluate(el=>{const r=new Range();r.selectNode(el);const s=getSelection();s.removeAllRanges();s.addRange(r);});
  await detail.click();const drawer=page.locator('#weekly-lesson[open]');
  await drawer.locator('#weekly-detail-question').waitFor();
  if((await drawer.locator('#weekly-lesson-title').textContent())!==phrase)throw Error('Wrong paragraph context');
  await drawer.locator('#weekly-lesson-close').click();
  await p.waitFor();
  if(await p.locator('[data-phrase]').count())throw Error('Opening and closing an explanation underlined previously plain text');
  const modeSwitch=page.locator('.reader-mode-select');
  await modeSwitch.selectOption('paragraph');
  const passage=page.locator('#weekly-passage');
  await passage.waitFor();
  await passage.evaluate(el=>{const r=new Range();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);});
  await page.locator('.selection-tools [data-selection=detail]').click();
  await drawer.locator('#weekly-lesson-close').click();
  if(await passage.locator('[data-phrase]').count())throw Error('Paragraph mode retained a dismissed selection');
  await modeSwitch.selectOption('read');await p.waitFor();
  if(await p.locator('[data-phrase]').count())throw Error('Returning to the reader restored a dismissed selection');
  if(!device){
    const a=await coords(p,1),b=await coords(p,8);
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:5});await page.mouse.up();
    await detail.waitFor();
    await page.evaluate(()=>getSelection().removeAllRanges());await bar.waitFor({state:'hidden'});
    // Use a real, intentional mark to test existing-highlight gestures.
    const middle=await coords(p,6);await page.mouse.dblclick(middle.x,middle.y);await detail.waitFor();
    await bar.locator('[data-selection=pin]').click();await p.locator('.personal-mark').waitFor();
    await page.mouse.dblclick(middle.x,middle.y);await detail.waitFor();
    if((await page.evaluate(()=>getSelection().toString().trim()))!=='group')throw Error('A second click on an existing mark did not select the word');
  }
}
