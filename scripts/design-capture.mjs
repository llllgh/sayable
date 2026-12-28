import {chromium, _android} from 'playwright';
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {walkthrough} from './design-walkthrough.mjs';
import {verifyUnitImport} from './design-reading-units.mjs';
import {verifySelection} from './design-reading-selection.mjs';

const native = process.argv.includes('--android'), before = process.argv.includes('--before');
const width = Number(process.env.DESIGN_WIDTH || 390);
const smallAndroid=native&&process.argv.includes('--compact');
const out = resolve('artifacts/design', before ? 'before' : 'after', native ? (smallAndroid?'android-360':'android') : String(width));
await mkdir(out,{recursive:true});
let device,browser,page,restoreSize,restoreKeyboard;
try {
  if (native) {
    const pkg = 'com.jerryl20.sayable.designqa';
    const serial=execFileSync('adb',['-e','get-serialno'],{encoding:'utf8'}).trim();
    const adb = (...args)=>execFileSync('adb',['-s',serial,'shell',...args],{encoding:'utf8'});
    if(smallAndroid){
      const old=adb('wm','size').match(/Override size: (\d+x\d+)/)?.[1]||'reset';
      const density=Number(adb('wm','density').match(/(\d+)\s*$/)[1])/160;
      adb('wm','size',`${Math.round(360*density)}x${Math.round(740*density)}`);
      restoreSize=()=>adb('wm','size',old);
    }
    // Reset only the disposable design fixture package, never preview or production data.
    adb('pm','clear',pkg);
    adb('am','start','-W','-n',pkg+'/com.jerryl20.sayable.MainActivity');
    adb('input','keyevent','KEYCODE_WAKEUP'); adb('wm','dismiss-keyguard');
    [device] = (await _android.devices({omitDriverInstall:true})).filter(d=>d.serial()===serial);
    page = await (await device.webView({pkg},{timeout:20000})).page();
  } else {
    browser = await chromium.launch(process.env.DESIGN_CHROME ? {executablePath:process.env.DESIGN_CHROME} : {});
    page = await browser.newPage({viewport:{width,height:width<=360?680:844},deviceScaleFactor:1,isMobile:true,hasTouch:true,locale:'zh-CN',reducedMotion:'reduce'});
    await page.route('**/__weekly/**', route=>route.fulfill({status:404,contentType:'application/json',body:'{}'}));
    await page.goto(process.env.DESIGN_URL || 'http://127.0.0.1:5173');
  }
  page.setDefaultTimeout(6000);
  await walkthrough(page, async(name,p)=>{
    console.log(name);
    if(native) await writeFile(`${out}/${name}.png`,await device.screenshot());
    else await p.screenshot({path:`${out}/${name}.png`,animations:'disabled',caret:'hide'});
    if(native&&!before&&name==='manage'){
      await device.shell('input keyevent KEYCODE_BACK');
      await p.locator('.ds-menu:popover-open').waitFor({state:'hidden'});
      await p.locator('.shelf-current .ds-more').click();
    }
  },{native,gallery:!before&&!native,extended:!before});
  if(native&&!before){
    const prior=(await device.shell('settings get secure show_ime_with_hard_keyboard')).toString().trim();
    restoreKeyboard=()=>device.shell(prior==='null'?'settings delete secure show_ime_with_hard_keyboard':`settings put secure show_ime_with_hard_keyboard ${Number(prior)}`);
    await device.shell('settings put secure show_ime_with_hard_keyboard 1');
    await page.evaluate(()=>{location.hash='profile';});
    await page.locator('[name=goal]').click();
    await page.waitForSelector('body.keyboard-open',{timeout:4500});
    // keyboardWillShow precedes the Android IME's slide-in animation.
    await page.waitForTimeout(550);
    if(!/mInputShown=true/.test((await device.shell('dumpsys input_method')).toString()))
      throw Error('Android did not report a visible input method');
    if(await page.locator('#tabbar').isVisible())throw Error('Keyboard covers a visible tab bar');
    await writeFile(`${out}/keyboard.png`,await device.screenshot());
    await device.shell('input keyevent KEYCODE_BACK');
    await page.waitForSelector('body.keyboard-open',{state:'detached'});
    await device.shell('input keyevent KEYCODE_BACK');
    await page.locator('#reader-prefs').waitFor();
    await verifyUnitImport(page,{native:true});
    console.log('semantic import, offline fallback and saved original-text selection passed');
    await verifySelection(page,{device,record:async name=>writeFile(`${out}/${name}.png`,await device.screenshot())});
    console.log('native heading long press, nearby toolbar and full-paragraph explanation passed');
  }
} finally {
  await restoreKeyboard?.();restoreSize?.();
  await device?.close(); await browser?.close();
}
