import { Capacitor } from '@capacitor/core';
import { defaultTextProviderId, getTextProviderProfile } from '../src/llm/profiles';
import { getTextProviderApiKey, setTextProviderApiKey, getSpeechApiKey } from '../src/platform/secure';
import { $, esc, openSheet, closeSheet } from './ui.js';
import * as S from './store.js';

export const nativeWeeklyReading = Capacitor.getPlatform() === 'android';
export const weeklyReadingEnabled = nativeWeeklyReading || import.meta.env.DEV;
const modelIds = {
  cn: 'doubao-seed-audio-1-5-261128',
  global: 'dola-seed-audio-1-5-261128',
};

export async function weeklyConfig() {
  const settings = S.state.settings;
  const region = settings.serviceRegion;
  const provider = getTextProviderProfile(defaultTextProviderId(region), region);
  const custom = settings.providerMode === 'custom'
    && settings.baseUrl.replace(/\/+$/, '') === provider.baseUrl;
  const usingArk = custom || (settings.providerMode === 'profile' && settings.textProviderId === provider.id);
  const arkApiKey = (usingArk && settings.apiKey) || await getTextProviderApiKey(provider.id);
  const speechApiKey = await getSpeechApiKey(region);
  return {
    region, provider, usingArk, custom, arkApiKey, speechApiKey,
    model: settings.weeklyAudioModels?.[region] || modelIds[region],
    defaultModel: modelIds[region],
    textModel: custom ? settings.model || provider.defaultModel : provider.defaultModel,
  };
}

export function weeklySettings(onSave) {
  const region = S.state.settings.serviceRegion;
  const id = defaultTextProviderId(region);
  const provider = getTextProviderProfile(id, region);
  openSheet('精读语音配置', '<p role="status" id="weekly-config-loading">正在读取本机配置…</p>', async root => {
    const loading = $('#weekly-config-loading', root);
    const current = () => root.contains(loading) && $('#sheet').getAttribute('aria-hidden') === 'false';
    let config;
    try { config = await weeklyConfig(); } catch {
      if (current()) loading.textContent = '无法打开本机凭据，请重试。';
      return;
    }
    if (!current()) return;
    const saved = '已保存（留空则沿用）';
    const speech = S.activeServiceProfile().speech.label;
    root.innerHTML = `<form id="weekly-config-form">
      <label class="fld"><span>${esc(provider.label)} API Key</span>
        <input id="weekly-ark-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${config.arkApiKey ? saved : '输入方舟 API Key'}">
        <small>${config.arkApiKey ? '已沿用本机保存的方舟 Key。' : '尚未填写。'} 用于文章重点和 Seed Audio 1.5 旁白。</small>
      </label>
      <label class="fld"><span>${esc(speech)} API Key</span>
        <input id="weekly-speech-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${config.speechApiKey ? saved : '输入语音 API Key'}">
        <small>${config.speechApiKey ? '已沿用本机保存的语音 Key。' : '尚未填写。'} 用于 TTS 3.0 朗读和旁白转写核对。</small>
      </label>
      <label class="fld"><span>Seed Audio 1.5 模型 ID</span>
        <input id="weekly-audio-model" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="128" value="${esc(config.model)}">
        <small>通常沿用默认值。使用专用接入点时，填写对应模型 ID 或接入点 ID。</small>
      </label>
      <button class="btn btn-pri btn-blk" type="submit">保存精读配置</button>
      <p class="tiny zh" role="status" id="weekly-config-status"></p>
    </form>`;
    const form = $('#weekly-config-form', root);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const ark = $('#weekly-ark-key', form).value.trim() || config.arkApiKey;
      const voice = $('#weekly-speech-key', form).value.trim() || config.speechApiKey;
      const model = $('#weekly-audio-model', form).value.trim() || config.defaultModel;
      const status = $('#weekly-config-status', form);
      if (!ark || !voice) { status.textContent = !ark && !voice ? '请填写方舟和语音 API Key。' : !ark ? '请填写方舟 API Key。' : '请填写语音 API Key。'; return; }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,127}$/.test(model)) {
        status.textContent = '请检查 Seed Audio 模型 ID 的格式。';
        return;
      }
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        const settings = S.state.settings;
        if (region !== settings.serviceRegion) throw new Error();
        if (config.custom) {
          await setTextProviderApiKey(`custom-${region}`, ark);
          settings.apiKey = ark;
        } else {
          await setTextProviderApiKey(id, ark);
          if (config.usingArk) settings.apiKey = ark;
        }
        await S.setSpeechConfig({ serviceRegion: region, apiKey: voice, voiceMode: settings.voiceMode, ttsVoice: settings.ttsVoice });
        settings.weeklyAudioModels = { ...settings.weeklyAudioModels, [region]: model };
        await S.save();
        if (form.isConnected) closeSheet();
        onSave?.();
      } catch {
        status.textContent = '无法保存精读配置，请重试。';
      } finally { button.disabled = false; }
    });
  });
}
