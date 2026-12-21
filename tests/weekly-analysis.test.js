import {describe,it,expect,vi,beforeEach} from 'vitest';
import {checkedAnalysis,studyClips,studyWork} from '../js/weekly-analysis.js';
import {classifyMedia,planClear} from '../js/reading-space.js';
const mock=vi.hoisted(()=>({native:true,read:vi.fn(),write:vi.fn(),clip:vi.fn()}));
vi.mock('../js/weekly-config.js',()=>({nativeWeeklyReading:true}));
vi.mock('../js/weekly-native.js',()=>({weeklyNativeFolder:'weekly-reading'}));
vi.mock('../js/reading-library.js',()=>({readAnalysis:mock.read,storeAnalysis:mock.write}));
vi.mock('@capacitor/core',()=>({Capacitor:{},registerPlugin:()=>({renderClip:mock.clip})}));
import {prepareStudy,studyState} from '../js/weekly-study.js';
const p={text:'Trains stop here. Delays disrupt plans.',sentences:['Trains stop here.','Delays disrupt plans.']};
const id='c'.repeat(64);
const reply={en:'Delays affect planning.',zh:'列车延误影响计划。',translations:['列车在这里停靠。','延误会打乱计划。'],terms:[{quote:'disrupt',ipa:'/dɪsˈrʌpt/',meaning:'扰乱',example:'Delays disrupt travel.',exampleZh:'延误会扰乱行程。'}]};
const value=checkedAnalysis(reply,p);
beforeEach(()=>{vi.resetAllMocks();vi.unstubAllGlobals();vi.stubGlobal('navigator',{onLine:true});});
describe('two offline preparation options',()=>{
  it('does not accept a summary or cards for unrelated words as a complete translation',()=>{
    expect(()=>checkedAnalysis({...reply,translations:[reply.zh]},p)).toThrow();
    expect(checkedAnalysis({...reply,terms:[{...reply.terms[0],quote:'plan'}]},p)).toMatchObject({translations:reply.translations,terms:[],incomplete:true});
    expect(value.translations).toHaveLength(2);
  });
  it('plans only selected paragraphs, deduplicates, and never schedules the disabled service',()=>{
    const rows=[{id,index:0,status:'missing',textReady:false},{id,index:1,status:'missing',textReady:false},{id:'b',index:2,status:'ready',textReady:false}];
    const ops=(audio,text)=>studyWork(rows,new Set([0,1]),{audio,text}).map(j=>[j.audio,j.text]);
    expect(ops(true,false)).toEqual([[true,false]]);expect(ops(false,true)).toEqual([[false,true]]);
    expect(ops(false,false)).toEqual([]);expect(ops(true,true)).toEqual([[true,true]]);
  });
  it('saves text before speech, resumes missing clips offline without another model call, and becomes incomplete after media cleanup',async()=>{
    let stored; mock.read.mockImplementation(async()=>stored);mock.write.mockImplementation(async(_id,v)=>{stored=v;});
    const generate=vi.fn(async()=>value),row={id,p},files=new Map();
    mock.clip.mockResolvedValueOnce({size:1234}).mockRejectedValueOnce(Error('voice data missing')).mockResolvedValue({size:1234});
    await expect(prepareStudy(row,generate,files,()=>true)).rejects.toThrow('voice data missing');
    expect((await studyState(id,files)).textReady).toBe(false);
    vi.stubGlobal('navigator',{onLine:false});
    await prepareStudy(row,generate,files,()=>true);
    expect(generate).toHaveBeenCalledTimes(1);expect(mock.clip.mock.calls.map(([c])=>c.text)).toEqual(['disrupt','Delays disrupt travel.','Delays disrupt travel.']);
    expect((await studyState(id,files)).textReady).toBe(true);
    files.set([...files.keys()][1],120);expect((await studyState(id,files)).textReady).toBe(false);files.clear();
    expect((await studyState(id,files)).analysis.translations).toEqual(reply.translations);
    expect((await studyState(id,files)).textReady).toBe(false);
  });
  it('counts study clips as audio and protects other articles that use the same paragraph',async()=>{
    const clips=await studyClips(id,value);
    const files=classifyMedia(clips.map(c=>({...c,type:'file',size:1234})),[{id:'a',hashes:[id]},{id:'b',hashes:[id]}]);
    expect(files).toHaveLength(2);expect(files.every(f=>f.study)).toBe(true);
    expect(planClear(files,'a','audio')).toHaveLength(0);expect(planClear(files,['a','b'],'audio')).toHaveLength(2);
  });
});
