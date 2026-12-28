import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {parseEnv} from 'node:util';

export function weeklyDevProfile(root=process.cwd()){
  let file;
  try{file=readFileSync(join(root,'.env'),'utf8');}
  catch(e){if(e.code!=='ENOENT')throw e;file=readFileSync(join(root,'.env.example'),'utf8');}
  return selectDevProfile(parseEnv(file));
}

export function selectDevProfile(settings){
  const account=settings.LOCUE_REGION;
  if(!['byteplus','volcengine'].includes(account))
    throw Error('请在 .env 设置 LOCUE_REGION=byteplus 或 volcengine。旧配置请先运行 npm run config:migrate。');
  const cn=account==='volcengine',prefix=account.toUpperCase()+'_';
  const value=k=>settings[prefix+k]||'';
  const ark=cn?'https://ark.cn-beijing.volces.com/api/v3':'https://ark.ap-southeast.bytepluses.com/api/v3';
  const host=cn?'voice.cn-beijing.volces.com':'voice.ap-southeast-1.bytepluses.com';
  const voice=cn?'multi_male_jamie_v3_uranus_bigtts':'multi_male_ryan_v3_uranus_bigtts';
  const asr='wss://'+(cn?'openspeech.bytedance.com':host)+'/api/v3/sauc/bigmodel_async';
  const extras=cn?{}:Object.fromEntries(Object.entries(settings).filter(([k])=>/^(GEMINI_|GOOGLE_|AZURE_)/.test(k)));
  return {...extras,account,region:cn?'cn':'global',ark, ARK_BASE_URL:ark,
    ARK_API_KEY:value('ARK_API_KEY'),ARK_MODEL_ID:value('ARK_MODEL_ID'),AUDIO_MODEL_ID:value('AUDIO_MODEL_ID'),
    SPEECH_API_KEY:value('SPEECH_API_KEY'),TTS_VOICE_API_KEY:value('SPEECH_API_KEY'),
    ASR_API_KEY:value('ASR_API_KEY')||value('SPEECH_API_KEY'),ASR_BASE_URL:asr,cnAsrUrl:cn?asr:null,
    WEEKLY_TUTOR_PROVIDER:cn?'ark':value('TUTOR_PROVIDER')||'gemini',
    ttsUrl:'https://'+host+'/api/v3/text-to-speech/'+voice+'/streaming',ttsModel:(cn?'doubao':'dola')+'-seed-tts-3.0'};
}
