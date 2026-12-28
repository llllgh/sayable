// Exercise import → semantic preview → persisted grouping → original-layout reader.
// The emulator runs this in a separate, empty-credential QA package.
export async function verifyUnitImport(page,{native=false}={}){
  await page.evaluate(()=>{location.hash='import';});
  const texts=[
    'During the morning walk our group stopped by the old railway bridge to compare the maps that each person had brought.',
    'The surveyor marked a different turning point after comparing the same maps with the stone markers along the road.',
    'After lunch the group discussed how to describe the route to a visitor who would arrive after the ticket office closed.',
  ];
  await page.locator('#weekly-source').fill('# Route notes\n\n'+texts.join('\n\n'));
  await page.locator('#preview-units').click();
  await page.locator('#review-units').click();
  await page.waitForFunction(()=>Boolean(document.querySelector('[data-unit-status]')?.textContent)&&!document.querySelector('[data-unit-status]').textContent.includes('正在复核'),{},{timeout:90000});
  const status=await page.locator('[data-unit-status]').textContent();
  if(native?!status.includes('保留本地分段'):!status.includes('已按 AI 建议'))throw Error('Unexpected semantic review status: '+status);
  await page.locator('#apply-units').click();
  const auto=page.locator('#auto-on-import');
  if(await auto.isVisible())await auto.uncheck();
  await page.locator('.weekly-import [type=submit]').click();
  await page.locator('#entry-remember').uncheck();
  await page.locator('[data-entry=read]').click();
  const body=page.locator('.weekly-reader-en[data-study-index]');
  await body.first().waitFor();
  if(JSON.stringify(await body.allTextContents())!==JSON.stringify(texts))throw Error('Source paragraphs changed');
  const ids=await body.evaluateAll(els=>els.map(el=>+el.dataset.studyIndex));
  if(new Set(ids).size!==(native?1:2))throw Error('Semantic grouping was not persisted');
  const piece=body.nth(1);
  await piece.evaluate(el=>{
    const start=el.textContent.indexOf('turning point'),range=new Range();
    range.setStart(el.firstChild,start);range.setEnd(el.firstChild,start+'turning point'.length);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
  });
  await page.locator('[data-selection=pin]').click();
  await page.locator('.weekly-reader-en .personal-mark').filter({hasText:'turning point'}).waitFor();
  await page.reload();
  await page.locator('[data-entry=read]').click();
  await page.locator('.weekly-reader-en .personal-mark').filter({hasText:'turning point'}).waitFor();
}
