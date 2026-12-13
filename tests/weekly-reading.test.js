import { afterEach, describe, expect, it, vi } from 'vitest';

const { settings, getTextProviderApiKey, getSpeechApiKey } = vi.hoisted(() => ({
  settings: {},
  getTextProviderApiKey: vi.fn(),
  getSpeechApiKey: vi.fn(),
}));
vi.mock('../js/store.js', () => ({ state: { settings } }));
vi.mock('../src/platform/secure', () => ({ getTextProviderApiKey, getSpeechApiKey, setTextProviderApiKey: vi.fn() }));
import { weeklyConfig } from '../js/weekly-config.js';
import { alignWeeklyNarration } from '../js/weekly-source.js';

afterEach(() => {
  for (const key of Object.keys(settings)) delete settings[key];
  vi.resetAllMocks();
});

describe('weekly reading credentials', () => {
  it('retains the installed ModelArk and Speech credentials from their original slots', async () => {
    Object.assign(settings, { serviceRegion: 'global', providerMode: 'profile', textProviderId: 'byteplus-global', apiKey: 'stored-modelark' });
    getSpeechApiKey.mockResolvedValue('stored-speech');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: 'stored-modelark', speechApiKey: 'stored-speech' });
    expect(getSpeechApiKey).toHaveBeenCalledWith('global');
    expect(getTextProviderApiKey).not.toHaveBeenCalled();
  });

  it('uses the saved regional ModelArk credential when Gemini is the active text provider', async () => {
    Object.assign(settings, { serviceRegion: 'global', providerMode: 'profile', textProviderId: 'google-gemini', apiKey: 'stored-gemini' });
    getTextProviderApiKey.mockResolvedValue('stored-modelark');
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: 'stored-modelark', speechApiKey: '', usingArk: false });
    expect(getTextProviderApiKey).toHaveBeenCalledWith('byteplus-global');
  });

  it('never borrows a custom proxy credential for the public Ark endpoint', async () => {
    Object.assign(settings, { serviceRegion: 'cn', providerMode: 'custom', baseUrl: 'https://example.com/api/v3', apiKey: 'stored-proxy' });
    getTextProviderApiKey.mockResolvedValue('');
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: '', speechApiKey: '', usingArk: false });
    expect(getTextProviderApiKey).toHaveBeenCalledWith('modelark-cn');
  });
});

describe('weekly narration alignment', () => {
  const text = 'Try again. It worked.';
  const sentences = ['Try again.', 'It worked.'];
  it('cuts the original track between checked sentences', () => {
    const words = ['Try', 'again', 'It', 'worked'].map((text, i) => ({
      text, start_time: i === 0 ? undefined : i * 800, end_time: i * 800 + 400,
    }));
    expect(alignWeeklyNarration({ text, sentences, duration: 3, result: { text, utterances: [{ words }] } })).toEqual([0, 1.4, 3]);
  });
  it('keeps an exact transcript with missing timings playable as a paragraph', () => {
    expect(alignWeeklyNarration({ text, sentences, duration: 3, result: { text } })).toEqual([]);
  });
  it('does not archive a different recording under the article text', () => {
    expect(() => alignWeeklyNarration({ text, sentences, duration: 3, result: { text: 'Try it.' } })).toThrow('未对上');
  });
});
