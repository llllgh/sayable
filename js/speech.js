/* speech.js — 语音输入/朗读。
   为什么重要：目标能力是「会议里被点到时能一口气说出来」，
   打字练出来的是写作检索，不是口语检索。所以答题默认用嘴。 */

import { Capacitor } from '@capacitor/core';
import { beginReadingCall } from './reading-usage.js';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import {
  activeServiceProfile,
  isCloudSpeechReady,
  state,
} from './store.js';
import {
  canUseCloudRecognition,
  cancelCloudRecognition,
  probeCloudRecognition,
  startCloudRecognition,
  synthesizeCloudSpeech,
} from '../src/speech/cloud.ts';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const canListen = () => (
  (isCloudSpeechReady() && canUseCloudRecognition(state.settings.speechApiKey))
  || !!SR
);
export const canSpeak = () => isCloudSpeechReady() || 'speechSynthesis' in window;

// A dictation session owns its recognizer. Finishing allows the final transcript
// to arrive; disposing drops callbacks when the reader closes or changes phrase.
export function startQuestionDictation({onText,onEnd,onError,lang='zh-CN'}) {
  let active=true, ending=false, finish=null;
  const end=()=>{ if(active){ active=false; onEnd(); } };
  const error=e=>{ if(active){ active=false; onError(e); } };
  if(isCloudSpeechReady() && canUseCloudRecognition(state.settings.speechApiKey)){
    let failed;const cloudError=e=>{failed?.();error(e);};
    startCloudRecognition({profile:activeServiceProfile(),apiKey:state.settings.speechApiKey,
      onRequest:()=>{failed=beginReadingCall('dictate');},onResult:r=>{if(active)onText(r.text);},onEnd:end,onError:cloudError
    }).then(stop=>{finish=stop;if(ending||!active)stop();}).catch(cloudError);
  } else if(SR) {
    const sr=new SR();
    sr.lang=lang; sr.continuous=true; sr.interimResults=true;
    sr.onresult=e=>{if(active)onText(Array.from(e.results,r=>r[0].transcript).join(' ').trim());};
    sr.onerror=e=>error(new Error(({'not-allowed':'麦克风权限被拒绝','audio-capture':'未找到可用的麦克风','no-speech':'没有听到声音，请再试一次','network':'语音识别服务连接失败'})[e.error] || '语音识别未完成，请重试'));
    sr.onend=end;
    finish=()=>sr.stop();
    try{sr.start();}catch(e){error(e);}
  } else error(new Error('当前环境不支持语音输入，可以直接打字'));
  return { stop(){ending=true;finish?.();}, dispose(){active=false;ending=true;finish?.();} };
}

let rec = null;
let cloudStop = null;
let cloudGeneration = 0;

function listenWithSystem({ lang = 'en-US', onText, onEnd, onError }) {
  if (!SR) { onError?.(new Error('当前浏览器不支持语音输入，请用键盘输入')); return () => {}; }
  rec = new SR();
  rec.lang = lang; rec.continuous = true; rec.interimResults = true;
  let finalText = '';
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    onText?.((finalText + interim).trim(), finalText.trim());
  };
  rec.onerror = e => onError?.(new Error(e.error === 'not-allowed' ? '麦克风权限被拒绝' : ('语音识别出错：' + e.error)));
  rec.onend = () => { onEnd?.(finalText.trim()); rec = null; };
  try { rec.start(); } catch (e) { onError?.(e); }
  return stop;
}

export function listen(options) {
  stop();
  const generation = cloudGeneration;
  if (
    isCloudSpeechReady()
    && canUseCloudRecognition(state.settings.speechApiKey)
  ) {
    let latest = null;
    startCloudRecognition({
      profile: activeServiceProfile(),
      apiKey: state.settings.speechApiKey,
      onResult: (result) => {
        if (generation !== cloudGeneration) return;
        latest = result;
        options.onText?.(result.text, result.final ? result.text : '');
      },
      onEnd: () => {
        if (generation !== cloudGeneration) return;
        cloudStop = null;
        options.onEnd?.(latest?.text || '');
      },
      onError: (error) => {
        if (generation !== cloudGeneration) return;
        cloudStop = null;
        options.onError?.(error);
      },
    }).then((stopCloud) => {
      if (generation !== cloudGeneration) {
        stopCloud();
        return;
      }
      cloudStop = stopCloud;
    }).catch((error) => {
      if (generation !== cloudGeneration) return;
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    });
    return () => {
      if (generation === cloudGeneration) stop();
    };
  }
  return listenWithSystem(options);
}

export function stop() {
  cloudGeneration += 1;
  try { rec?.stop(); } catch (e) {}
  rec = null;
  if (cloudStop) {
    cloudStop();
    cloudStop = null;
  }
}

export async function testCloudSpeech(profile, apiKey) {
  const normalizedKey = String(apiKey || '').trim();
  if (!normalizedKey) throw new Error('请填写语音 API Key');
  await probeCloudRecognition({ profile, apiKey: normalizedKey });
  await synthesizeCloudSpeech({
    profile,
    apiKey: normalizedKey,
    text: 'Your voice practice is ready.',
    voice: profile.speech.defaultVoice,
    rate: 0.94,
  });
}

export async function say(text, { rate = 0.94, cloudRequired = false } = {}) {
  if (isCloudSpeechReady() && text) {
    try {
      await synthesizeCloudSpeech({
        profile: activeServiceProfile(),
        apiKey: state.settings.speechApiKey,
        text: text.replace(/\b([XYZ])\b/g, 'something'),
        voice: state.settings.ttsVoice,
        rate,
      });
      return;
    } catch (error) {
      if (cloudRequired) throw error;
      // Cloud speech is an enhancement; the system voice remains the fallback.
    }
  }
  if (Capacitor.isNativePlatform() && text) {
    try {
      await TextToSpeech.stop();
      await TextToSpeech.speak({
        text: text.replace(/\b([XYZ])\b/g, 'something'),
        lang: 'en-US',
        rate,
        pitch: 1,
        volume: 1,
        queueStrategy: 1,
      });
      return;
    } catch (e) {
      // Fall through to Web Speech if the device has no configured TTS engine.
    }
  }
  if (!canSpeak() || !text) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/\b([XYZ])\b/g, 'something'));
    u.lang = 'en-US'; u.rate = rate;
    const v = speechSynthesis.getVoices().find(v => /en-US/i.test(v.lang) && /natural|google|samantha|alloy/i.test(v.name))
           || speechSynthesis.getVoices().find(v => /^en/i.test(v.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) {}
}

export async function cancel() {
  stop();
  await cancelCloudRecognition();
}
