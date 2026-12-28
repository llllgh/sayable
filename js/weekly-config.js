import { Capacitor } from '@capacitor/core';
import { defaultTextProviderId, getTextProviderProfile } from '../src/llm/profiles';
import { getTextProviderApiKey, getSpeechApiKey } from '../src/platform/secure';
import * as S from './store.js';
import { sharesGeminiKey, weeklyGeminiModel } from './weekly-gemini.js';

export const nativeWeeklyReading = Capacitor.getPlatform() === 'android';
export const weeklyReadingEnabled = nativeWeeklyReading || import.meta.env.DEV;
const modelIds = {
  cn: 'doubao-seed-audio-1-5-261128',
  global: 'dola-seed-audio-1-5-261128',
};

export const sharesArkKey = (text, provider) => text.providerMode === 'custom'
  ? (text.baseUrl || '').trim().replace(/\/+$/, '') === provider.baseUrl
  : text.textProviderId === provider.id;

export function resolveWeeklyModels(region, provider, text, { tutorModel = '', audioModel = '', tutorProvider = 'gemini', geminiModel = '' } = {}) {
  const usesCustomArk = text.providerMode === 'custom' && sharesArkKey(text, provider);
  const defaultTutor = tutorProvider === 'ark' ? (usesCustomArk && text.model?.trim()) || provider.defaultModel : weeklyGeminiModel;
  const defaultAudio = modelIds[region];
  return {
    model: String(audioModel).trim() || defaultAudio,
    tutorProvider, textModel: String(tutorProvider === 'ark' ? tutorModel : geminiModel).trim() || defaultTutor,
    defaultAudio, defaultTutor, usesCustomArk,
  };
}

export async function weeklyConfig(tutorOverride) {
  const settings = S.state.settings;
  const region = settings.serviceRegion;
  const provider = getTextProviderProfile(defaultTextProviderId(region), region);
  const usingArk = sharesArkKey(settings, provider);
  const arkApiKey = (usingArk && settings.apiKey) || await getTextProviderApiKey(provider.id);
  const speechApiKey = await getSpeechApiKey(region);
  const tutorProvider = (tutorOverride||settings.weeklyTutorProvider) === 'ark' ? 'ark' : 'gemini';
  const tutorApiKey = tutorProvider === 'gemini'
    ? (sharesGeminiKey(settings) && settings.apiKey) || await getTextProviderApiKey('google-gemini') : arkApiKey;
  return {
    region, provider, usingArk, arkApiKey, speechApiKey, tutorApiKey,
    ...resolveWeeklyModels(region, provider, settings, {
      tutorModel: settings.weeklyTutorModels?.[region],
      tutorProvider, geminiModel: settings.weeklyGeminiModel,
      audioModel: settings.weeklyAudioModels?.[region],
    }),
  };
}
