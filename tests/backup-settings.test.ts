import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/storage/database.ts', () => ({
  savePersistedState: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../src/storage/backup.ts', () => ({}));
vi.mock('../src/platform/secure.ts', () => ({
  getTextProviderApiKey: vi.fn(),
  getSpeechApiKey: vi.fn(),
  setTextProviderApiKey: vi.fn(),
  setSpeechApiKey: vi.fn(),
}));

import { exportJSON, importJSON, state } from '../js/store.js';
import { savePersistedState } from '../src/storage/database.ts';
import * as secure from '../src/platform/secure.ts';

describe('learning backup isolation', () => {
  it('restores a legacy backup without letting it rebind the saved keys to another address', async () => {
    const localSettings = {
      ...state.settings,
      providerMode: 'custom',
      baseUrl: 'https://local-model.example.test',
      apiKey: 'test-model-value',
      speechApiKey: 'test-speech-value',
      model: 'local-model',
      onboardingValidationVersion: 1,
      onboarded: true,
    };
    Object.assign(state.settings, localSettings);

    await importJSON(JSON.stringify({
      items: [],
      drafts: { quickCapture: 'A saved learning draft' },
      settings: {
        providerMode: 'custom',
        serviceRegion: localSettings.serviceRegion,
        baseUrl: 'https://other-model.example.test',
        model: 'other-model',
        apiKey: 'imported-model-value',
        speechApiKey: 'imported-speech-value',
        notificationsEnabled: true,
      },
    }));

    expect(state.drafts.quickCapture).toBe('A saved learning draft');
    expect(state.settings).toEqual(localSettings);
    expect(secure.getTextProviderApiKey).not.toHaveBeenCalled();
    expect(secure.getSpeechApiKey).not.toHaveBeenCalled();
    expect(secure.setTextProviderApiKey).not.toHaveBeenCalled();
    expect(secure.setSpeechApiKey).not.toHaveBeenCalled();

    const { apiKey, speechApiKey, ...persistedSettings } = localSettings;
    expect(savePersistedState).toHaveBeenLastCalledWith(expect.objectContaining({
      settings: persistedSettings,
    }));
    const exported = JSON.parse(exportJSON());
    expect(exported.drafts.quickCapture).toBe('A saved learning draft');
    expect(exported).not.toHaveProperty('settings');
  });
});
