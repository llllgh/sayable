// One-time local migration. Do not log, evaluate or pass credentials as arguments.
import {readFileSync,writeFileSync,renameSync,unlinkSync,existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {parseEnv} from 'node:util';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function migrateRegionalEnv(root){
  const file=join(root,'.env'),cn=join(root,'.env.cn.local'),template=readFileSync(join(root,'.env.example'),'utf8');
  const old=existsSync(file)?readFileSync(file,'utf8'):'',other=existsSync(cn)?readFileSync(cn,'utf8'):'';
  const global=parseEnv(old),mainland=parseEnv(other);
  if('LOCUE_REGION' in global){
    if(existsSync(cn))throw Error('已有新版 .env，但旧大陆文件仍存在；请先核对，不自动覆盖。');
    return false;
  }
  const values=new Map(),extra=[],known=parseEnv(template),seen=new Set();
  const map={ARK_API_KEY:'ARK_API_KEY',ARK_MODEL_ID:'ARK_MODEL_ID',AUDIO_MODEL_ID:'AUDIO_MODEL_ID',
    TTS_VOICE_API_KEY:'SPEECH_API_KEY',SPEECH_API_KEY:'SPEECH_API_KEY',ASR_API_KEY:'ASR_API_KEY',WEEKLY_TUTOR_PROVIDER:'TUTOR_PROVIDER'};
  function collect(raw,parsed,prefix){
    for(const line of raw.split(/\r?\n/)){
      const m=line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=(.*)$/);
      if(!m){
        if(/^\s*#\s*[A-Z][A-Z0-9_]*\s*=/.test(line))extra.push(line); // disabled settings stay disabled
        continue;
      }
      const [,key,rhs]=m;
      const dest=Object.hasOwn(map,key)?prefix+map[key]:prefix==='BYTEPLUS_'&&Object.hasOwn(known,key)?key:null;
      if(!dest){
        // Keep legacy addresses / ancillary fields verbatim as inactive reference,
        // rather than silently discarding a user's custom value or activating it.
        extra.push('# '+prefix+key+'='+rhs);seen.add(prefix+key);continue;
      }
      if(values.has(dest))throw Error('重复配置项：'+dest);
      values.set(dest,{raw:rhs,value:parsed[key]});seen.add(prefix+key);
    }
    for(const k of Object.keys(parsed))if(!seen.has(prefix+k))throw Error('无法安全迁移配置项：'+k);
  }
  collect(old,global,'BYTEPLUS_');collect(other,mainland,'VOLCENGINE_');
  const fields=new Set();
  let result=template.replace(/^([A-Z][A-Z0-9_]*)=(.*)$/gm,(line,key)=>{
    fields.add(key);return values.has(key)?key+'='+values.get(key).raw:line;
  });
  for(const [k,v] of values)if(!fields.has(k))result+='\n'+k+'='+v.raw+'\n';
  if(extra.length)result+='\n# 迁移保留 · 旧地址和停用项，不参与地区选择\n'+extra.join('\n')+'\n';
  const verify=content=>{const next=parseEnv(content);for(const [k,v] of values)if(next[k]!==v.value)throw Error('配置值复核未通过：'+k);};
  verify(result);
  const tmp=join(root,'.env.migrate-'+randomUUID());
  try{
    writeFileSync(tmp,result,{flag:'wx',mode:0o600});verify(readFileSync(tmp,'utf8'));
    if((existsSync(file)?readFileSync(file,'utf8'):'')!==old||(existsSync(cn)?readFileSync(cn,'utf8'):'')!==other)throw Error('配置在迁移期间发生变化，请重试。');
    renameSync(tmp,file);verify(readFileSync(file,'utf8'));
    if(existsSync(cn))unlinkSync(cn);
  }finally{if(existsSync(tmp))unlinkSync(tmp);}
  return true;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  console.log(migrateRegionalEnv(process.cwd())?'本机配置已合并到 .env；当前地区：byteplus。':'已是统一配置，无需迁移。');
}
