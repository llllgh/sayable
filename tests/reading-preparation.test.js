// @vitest-environment happy-dom
import {beforeEach,afterEach,describe,expect,it,vi} from 'vitest';
const env=vi.hoisted(()=>({state:{},texts:new Map(),previews:new Map(),snapshot:{},start:vi.fn(),analysis:vi.fn(),preview:vi.fn(),inspect:vi.fn(),pause:vi.fn()}));
vi.mock('../js/reading-library.js',()=>({
  readingState:()=>env.state,persistReading:()=>{},articleById:async()=>({raw:'# Practice\n\nA metronome keeps time.',layout:{titles:[]}}),
  readAnalysis:k=>env.texts.get(k),storeAnalysis:(k,v)=>env.texts.set(k,v),readPreview:k=>env.previews.get(k),savePreview:(k,v)=>env.previews.set(k,v)
}));
vi.mock('../js/weekly-config.js',()=>({nativeWeeklyReading:true,weeklyReadingEnabled:true,weeklyConfig:async()=>({arkApiKey:true,speechApiKey:true})}));
vi.mock('../js/weekly-native.js',()=>({nativeWeeklyAnalysis:env.analysis,nativePrelisten:env.preview,inspectWeeklyAudio:env.inspect}));
vi.mock('../js/store.js',()=>({state:{profile:{}}}));
vi.mock('../js/reading-usage.js',()=>({mergeBackgroundUsage:()=>{}}));
vi.mock('../js/reading-space.js',()=>({withAudioWrite:f=>f()}));
vi.mock('../js/narration-background.js',()=>({backgroundStatus:async()=>env.snapshot,backgroundActive:s=>s.phase==='running',startBackground:env.start,pauseBackground:env.pause}));
import {enrollPreparation,retryPreparation,wakePreparation,onReadingPosition} from '../js/reading-preparation.js';
const id='a'.repeat(64);
const wait=async fn=>{await vi.waitFor(fn,{timeout:1200,interval:15});};
beforeEach(()=>{
  env.state={preparationNotice:true};env.texts.clear();env.previews.clear();env.snapshot={};vi.clearAllMocks();
  env.start.mockImplementation(async()=>env.snapshot={id:'job1',phase:'running',done:0});
  env.inspect.mockResolvedValue({status:'missing'});env.analysis.mockResolvedValue({incomplete:false});env.preview.mockResolvedValue([]);
});
afterEach(()=>{env.state.readerPreferences={autoPrepare:false};});
describe('automatic preparation billing boundaries',()=>{
  it('does not enroll on preview, before notice, or while disabled',async()=>{
    env.state.preparationNotice=false;enrollPreparation({id});
    env.state.preparationNotice=true;env.state.readerPreferences={autoPrepare:false};enrollPreparation({id});
    wakePreparation();expect(env.state.preparations?.[id]).toBeUndefined();expect(env.start).not.toHaveBeenCalled();
  });
  it('starts text without waiting for narration; reopens and repeat imports do not resubmit',async()=>{
    enrollPreparation({id});enrollPreparation({id});
    await wait(()=>expect(env.state.preparations[id].text[0]).toBe(true));
    expect(env.start).toHaveBeenCalledTimes(1);expect(env.preview).toHaveBeenCalledTimes(1);
    env.snapshot={...env.snapshot,phase:'done',done:1};wakePreparation();
    await wait(()=>expect(env.state.preparations[id].audio[0]).toBe(true));
    enrollPreparation({id});onReadingPosition(id,0);wakePreparation();
    await new Promise(r=>setTimeout(r,45));expect(env.start).toHaveBeenCalledTimes(1);expect(env.analysis).toHaveBeenCalledTimes(1);
  });
  it('keeps text on audio failure and requires explicit recovery; verified WAV skips generation',async()=>{
    env.start.mockRejectedValueOnce(Error('credential missing'));enrollPreparation({id});
    await wait(()=>expect(env.state.preparations[id].text[0]).toBe(true));
    expect(env.state.preparations[id].audioError).toBe('credential missing');
    wakePreparation();await new Promise(r=>setTimeout(r,45));expect(env.start).toHaveBeenCalledTimes(1);
    env.inspect.mockResolvedValue({status:'ready'});retryPreparation(id);
    await wait(()=>expect(env.state.preparations[id].audio[0]).toBe(true));expect(env.start).toHaveBeenCalledTimes(1);
  });
});
