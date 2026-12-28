import {describe,it,expect} from 'vitest';
import {preparationWindows as windows,wantedWindows} from '../js/preparation-plan.js';
const rows=(n,w,section='')=>Array.from({length:n},()=>({section,text:Array(w).fill('word').join(' ')}));
describe('automatic preparation limits',()=>{
  it('prepares an ordinary week’s entire article, even if it has several sections',()=>{
    expect(windows([...rows(10,100,'Intro'),...rows(10,100,'Details')])).toEqual([[0,20]]);
  });
  it('caps an oversized chapter and an unstructured article without skipping text',()=>{
    for(const section of ['','Chapter 1']){
      const w=windows(rows(38,100,section));expect(w).toEqual([[0,9],[9,18],[18,27],[27,36],[36,38]]);
      expect(wantedWindows(w,0)).toEqual([0]);expect(wantedWindows(w,5)).toEqual([0,1]);
      expect(wantedWindows(w,28)).toEqual([3]);expect(wantedWindows(w,37)).toEqual([4]);
    }
  });
  it('limits many tiny billable requests and keeps chapter boundaries',()=>{
    const w=windows([...rows(8,2,'A'),...rows(120,1,'B')]);expect(w[0]).toEqual([0,8]);
    expect(w[1]).toEqual([8,40]);expect(w.at(-1)[1]).toBe(128);expect(wantedWindows(w,2)).toEqual([0]);
  });
});
