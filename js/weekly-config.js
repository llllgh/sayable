import { Capacitor } from '@capacitor/core';
import { defaultTextProviderId, getTextProviderProfile } from '../src/llm/profiles';
import { getTextProviderApiKey, getSpeechApiKey } from '../src/platform/secure';
import * as S from './store.js';

export const nativeWeeklyReading = Capacitor.getPlatform() === 'android';
export const weeklyReadingEnabled = nativeWeeklyReading || import.meta.env.DEV;
const modelIds = {
  cn: 'doubao-seed-audio-1-5-261128',
  global: 'dola-seed-audio-1-5-261128',
};

export const weeklyDefaultModel = region => modelIds[region];
export const sharesArkKey = (text, provider) => text.providerMode === 'custom'
  ? (text.baseUrl || '').trim().replace(/\/+$/, '') === provider.baseUrl
  : text.textProviderId === provider.id;

export async function weeklyConfig() {
  const settings = S.state.settings;
  const region = settings.serviceRegion;
  const provider = getTextProviderProfile(defaultTextProviderId(region), region);
  const custom = settings.providerMode === 'custom'
    && (settings.baseUrl || '').trim().replace(/\/+$/, '') === provider.baseUrl;
  const usingArk = sharesArkKey(settings, provider);
  const arkApiKey = (usingArk && settings.apiKey) || await getTextProviderApiKey(provider.id);
  const speechApiKey = await getSpeechApiKey(region);
  return {
    region, provider, usingArk, custom, arkApiKey, speechApiKey,
    model: settings.weeklyAudioModels?.[region] || modelIds[region],
    defaultModel: modelIds[region],
    textModel: custom ? settings.model || provider.defaultModel : provider.defaultModel,
  };
}
