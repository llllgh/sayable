import {Capacitor,registerPlugin} from '@capacitor/core';
import {Filesystem,Directory} from '@capacitor/filesystem';
import {nativeWeeklyReading as native} from './weekly-config.js';
import {weeklyNativeFolder} from './weekly-native.js';
import {studyClips} from './weekly-analysis.js';
import {readAnalysis,storeAnalysis} from './reading-library.js';
import {withAudioWrite} from './reading-space.js';
const tools=registerPlugin('StudyTools');
const directory=Directory.Data;
const clipPath=name=>({directory,path:weeklyNativeFolder+'/'+name});
export const dictionary=(text='')=>native?tools.dictionary({text}).then(x=>x.available).catch(()=>false):Promise.resolve(false);
export async function localClipURL(name){
  const file=await Filesystem.stat(clipPath(name));
  if(file.size<=44)throw Error('发音文件不完整');
  return Capacitor.convertFileSrc(file.uri);
}
export async function studyInventory(){
  if(!native)return new Map();
  try {return new Map((await Filesystem.readdir({directory,path:weeklyNativeFolder})).files.filter(f=>f.type==='file'&&f.size>44&&f.name.includes('.study-')).map(f=>[f.name,f.size]));}
  catch(e){if(e.code==='OS-PLUG-FILE-0008'||/not exist|not found/i.test(e.message))return new Map();throw e;}
}
export async function studyState(id,files){
  const analysis=await readAnalysis(id);
  const clips=analysis?await studyClips(id,analysis):[];
  return {analysis,clips,clipsReady:!!analysis&&clips.every(c=>files.has(c.name)),textReady:!!analysis&&!analysis.incomplete&&(!native||clips.every(c=>files.has(c.name)&&(!analysis.clipSizes?.[c.name]||files.get(c.name)===analysis.clipSizes[c.name])))};
}
export async function prepareStudy(row,generate,files,active,types={text:true,clips:native}){
  return withAudioWrite(async()=>{
    let saved=await readAnalysis(row.id);
    if(types.text&&(!saved||saved.incomplete)){
      if(!active())return;
      if(navigator.onLine===false)throw Error('尚无本段解析，联网后可继续准备。');
      saved=await generate(row.p);
      await storeAnalysis(row.id,saved);
    }
    if(!native||!types.clips||!saved)return;
    const sizes={...saved.clipSizes};
    for(const clip of await studyClips(row.id,saved)){
      if(!active())return;
      if(!files.has(clip.name) || (sizes[clip.name] && sizes[clip.name]!==files.get(clip.name))){
        const {size}=await tools.renderClip(clip);
        files.set(clip.name,size);
      }
      sizes[clip.name]=files.get(clip.name);
    }
    await storeAnalysis(row.id,{...saved,clipSizes:sizes});
  },{narration:false});
}
