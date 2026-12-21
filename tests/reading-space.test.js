import { it, expect } from 'vitest';
import { classifyMedia, planClear, totalSize, bytesOf, withAudioCleanup, withAudioWrite } from '../js/reading-space.js';
const a = '1'.repeat(64), b = '2'.repeat(64), c = '3'.repeat(64);
it('counts files once and only removes exclusive segments for a single article',()=>{
  const file = (name,size) => ({name,size,type:'file'});
  const files=classifyMedia([file(a+'.wav',100),file(a+'.json',1),file(b+'.wav',400),file(c+'.wav',70),
    file('unrelated.json',200),{...file(b+'.json',1),type:'directory'}],[
      {id:'book',hashes:[a,a,b]}, {id:'archived',hashes:[b]}]);
  expect(totalSize(files)).toBe(571);
  expect(totalSize(planClear(files,'book'))).toBe(101);
  expect(totalSize(planClear(files,'book','audio'))).toBe(100);
  expect(planClear(files,'all','audio').map(f=>f.ext)).toEqual(['wav','wav','wav']);
  expect(()=>planClear(files,'all','article')).toThrow();
  expect(planClear(files,'archived')).toHaveLength(0);
  expect(totalSize(planClear(files,['book','archived']))).toBe(501);
  expect(totalSize(planClear(files,['book','archived'],'audio'))).toBe(500);
  expect(totalSize(planClear(files,[]))).toBe(0);
  expect(totalSize(planClear(files,'all'))).toBe(571);
  expect(bytesOf('中A')).toBe(4);
});
it('prevents cleaning partially written WAV files and releases the guard on failure',async()=>{
  await withAudioWrite(()=>expect(withAudioCleanup(()=>{})).rejects.toThrow('任务尚未结束'));
  await expect(withAudioCleanup(async()=>{
    await expect(withAudioWrite(()=>{})).rejects.toThrow('正在清理');
    throw Error('disk');
  })).rejects.toThrow('disk');
  expect(await withAudioWrite(()=>42)).toBe(42);
});
