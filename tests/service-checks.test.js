import { describe, expect, it } from 'vitest';
import { serviceFailure, validateServiceDraft } from '../js/service-checks';

const draft = {
  region: 'global',
  text: { providerMode: 'profile', apiKey: 'sample-text', keyField: 'text' },
  weekly: { arkApiKey: 'sample-ark', model: 'seed-audio-1-5', textModel: 'ep-weekly-tutor', keyField: 'ark' },
  speech: { apiKey: 'sample-voice', keyField: 'speech' },
};

describe('service diagnostics', () => {
  it('directs a 401 to the credential used by the failing call without exposing upstream text', () => {
    const error = { status: 401, message: 'upstream key=sample-secret' };
    for (const [id, field] of [['text', 'text'], ['narration', 'ark'], ['asr', 'speech'], ['weekly-tts', 'speech']]) {
      const result = serviceFailure(id, error, draft);
      expect(result.field).toBe(field);
      expect(result.message).toContain('HTTP 401');
      expect(result.message).not.toContain('sample-secret');
    }
    const shared = { ...draft, weekly: { ...draft.weekly, keyField: 'text' } };
    expect(serviceFailure('narration', error, shared).field).toBe('text');
  });

  it('distinguishes a missing config from model permissions and transient failures', () => {
    expect(validateServiceDraft({ ...draft, speech: { ...draft.speech, apiKey: '' } }, 'asr').field).toBe('speech');
    expect(validateServiceDraft(draft, 'narration')).toBeNull();
    expect(serviceFailure('narration', { status: 403 }, draft).field).toBe('model');
    expect(serviceFailure('weekly-text', { status: 404 }, draft).field).toBe('tutor-model');
    expect(serviceFailure('weekly-text', { status: 401 }, draft).field).toBe('ark');
    expect(serviceFailure('asr', { code: 'HTTP_403' }, draft).field).toBe('speech');
    expect(serviceFailure('narration', { status: 429 }, draft).field).toBeUndefined();
    expect(serviceFailure('asr', { code: 'NETWORK' }, draft).message).toContain('网络');
  });

  it('flags an invalid tutor endpoint without blocking a valid narration test', () => {
    const config = { ...draft, weekly: { ...draft.weekly, textModel: 'https://host.test/api/v3' } };
    expect(validateServiceDraft(config, 'weekly-text')).toMatchObject({ field: 'tutor-model' });
    expect(validateServiceDraft(config, 'narration')).toBeNull();
  });

  it('separates tutor connectivity from a completed request with unusable or incomplete content', () => {
    expect(serviceFailure('weekly-text', { kind: 'network' }, draft).message).toContain('连接失败');
    expect(serviceFailure('weekly-text', { kind: 'response' }, draft)).toMatchObject({
      message: expect.stringContaining('已连上方舟'), field: undefined,
    });
    expect(serviceFailure('weekly-text', { kind: 'incomplete' }, draft).message).toContain('没有生成完整');
  });

  it('blocks an invalid custom endpoint before it can receive the key', () => {
    const text = { ...draft.text, providerMode: 'custom', baseUrl: 'https://user:pw@host.test/v1', model: 'endpoint' };
    expect(validateServiceDraft({ ...draft, text }, 'text').field).toBe('url');
    expect(validateServiceDraft({ ...draft, text: { ...text, baseUrl: 'https://host.test/v1' } }, 'text')).toBeNull();
  });
});
