import {beforeEach,expect,it,vi} from 'vitest';
import {checkedRecording,selectedJobs,checkedBriefs} from '../js/weekly-offline-plan.js';
import {parseWeeklySource,weeklyHash} from '../js/weekly-source.js';
const m=vi.hoisted(()=>({post:vi.fn(),inspect:vi.fn(),verify:vi.fn(),read:vi.fn(),write:vi.fn(),remove:vi.fn()}));
vi.mock('@capacitor/core',()=>({Capacitor:{convertFileSrc:u=>u},CapacitorHttp:{post:m.post},registerPlugin:()=>({inspectNarration:m.inspect,verifyNarration:m.verify})}));
vi.mock('@capacitor/filesystem',()=>({Directory:{Data:'Data'},Encoding:{UTF8:'utf8'},Filesystem:{readFile:m.read,writeFile:m.write,deleteFile:m.remove}}));
vi.mock('../js/weekly-config.js',()=>({weeklyConfig:async()=>({arkApiKey:'test',speechApiKey:'test',region:'global'})}));
import {nativeWeeklyNarration} from '../js/weekly-native.js';
beforeEach(()=>{vi.resetAllMocks();vi.unstubAllGlobals();});
it('never claims missing, truncated, or unverified recordings are ready; broken cuts allow only whole playback',()=>{
  const meta={id:'x',duration:4,bytes:88,cuts:[0,2,4]},file={valid:true,size:88};
  expect(checkedRecording('x',{valid:false},meta).status).toBe('missing');
  expect(checkedRecording('x',{...file,size:60},meta).status).toBe('verify');
  expect(checkedRecording('x',file,{}).status).toBe('verify');
  expect(checkedRecording('x',file,{...meta,cuts:[0,3,2,4]}).meta.cuts).toEqual([]);
});
it('whole and noncontiguous selections bill only unique outstanding recordings, in reading order',()=>{
  const rows=['a','b','a','d','e'].map((id,index)=>({id,index,status:['missing','ready','missing','verify','missing'][index]}));
  expect(selectedJobs(rows,new Set([1,2,3])).map(r=>r.index)).toEqual([2,3]);
  expect(selectedJobs(rows,new Set([0,1,2,3,4])).map(r=>r.index)).toEqual([0,3,4]);
});
it('preserves the link to bilingual source paragraphs and rejects a lost summary',()=>{
  const ep=parseWeeklySource('# Example\n\nOne train is late.\n\n一列火车晚点了。');
  expect(ep.reader.blocks[ep.paragraphs[0].blockIndex].translation).toBe('一列火车晚点了。');
  expect(()=>checkedBriefs({items:[{i:1,en:'A train is late.',zh:'火车晚点。'}]},2)).toThrow();
});
it('keeps a paid WAV after ASR disconnects, resumes only verification, and stores cuts through the last sentence',async()=>{
  const p={text:'Go now. Come back.',sentences:['Go now.','Come back.']},id=await weeklyHash(p.text);
  m.inspect.mockResolvedValue({valid:true,size:32044,uri:'local-audio'});
  m.write.mockResolvedValue({});m.remove.mockResolvedValue({});
  m.read.mockRejectedValue(Object.assign(new Error('not found'),{code:'OS-PLUG-FILE-0008'}));
  vi.stubGlobal('fetch',async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(8)}));
  vi.stubGlobal('OfflineAudioContext',class{async decodeAudioData(){return {duration:2,length:32000,numberOfChannels:1,getChannelData:()=>new Float32Array(32000)};}});
  m.verify.mockRejectedValueOnce(new Error('network lost')).mockResolvedValue({text:p.text,utterances:[{words:['go','now','come','back'].map((text,i)=>({text,start_time:i*500,end_time:i*500+400}))}]});
  await expect(nativeWeeklyNarration(p)).rejects.toThrow('network lost');
  expect(m.remove).not.toHaveBeenCalled();expect(m.write).not.toHaveBeenCalled();
  m.read.mockResolvedValue({data:JSON.stringify({id,rejected:true,bytes:32044})});
  await expect(nativeWeeklyNarration({...p,verifyOnly:true})).resolves.toMatchObject({id,cuts:[0,.95,2],bytes:32044});
  expect(m.post).not.toHaveBeenCalled();expect(m.verify).toHaveBeenCalledTimes(2);
});
it('does not generate a new recording when asked to reverify a missing WAV',async()=>{
  m.inspect.mockResolvedValue({valid:false});
  await expect(nativeWeeklyNarration({text:'Read this.',sentences:['Read this.'],verifyOnly:true})).rejects.toThrow('未提交新的生成请求');
  expect(m.post).not.toHaveBeenCalled();expect(m.verify).not.toHaveBeenCalled();
});
