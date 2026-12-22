import {afterEach,expect,it,vi} from 'vitest';
import {beginReadingCall,usageSummary,trackReadingCall,mergeBackgroundUsage} from '../js/reading-usage.js';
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
it('counts progress from repeated native snapshots only once',()=>{
  const store=new Map(),date=new Date(2026,11,22);
  vi.stubGlobal('localStorage',{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)});
  const first={id:'one',narration:1,verify:0},later={...first,verify:1};
  expect(mergeBackgroundUsage(first,date)).toBe(true);
  expect(mergeBackgroundUsage(first,date)).toBeUndefined();
  expect(mergeBackgroundUsage(later,date)).toBe(true);
  expect(mergeBackgroundUsage(first,date)).toBeUndefined();
  expect(mergeBackgroundUsage({id:'two',narration:0,verify:1},date)).toBe(true);
  expect(usageSummary(date)).toMatchObject({today:3,learning:3,totals:{narration:1,verify:2}});
});
