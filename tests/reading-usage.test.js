import {afterEach,expect,it,vi} from 'vitest';
import {beginReadingCall,usageSummary,trackReadingCall} from '../js/reading-usage.js';
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
it('keeps unclassified history, and attributes a delayed failure only to its original attempt',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date(2026,11,20,23,59));
  const store=new Map([['locue-reading-usage-v1',JSON.stringify({days:{'2026-12-20':{analysis:3}},limit:0})]]);
  vi.stubGlobal('localStorage',{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)});
  const fail=beginReadingCall('dictate');
  await expect(trackReadingCall('focus','test',async()=>{throw Error('bad response');})).rejects.toThrow('bad response');
  vi.setSystemTime(new Date(2026,11,21,0,1));fail();fail();
  await trackReadingCall('lesson','learning',async()=>true);
  expect(usageSummary()).toMatchObject({today:1,learning:2,tests:1,legacy:3,failed:2,lastFailure:{day:'2026-12-20',kind:'dictate',purpose:'learning'},totals:{lesson:1,focus:1,analysis:3,dictate:1}});
});
