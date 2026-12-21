import { beforeEach, describe, expect, it, vi } from 'vitest';

const { post, config, speak } = vi.hoisted(() => ({
  post: vi.fn(), config: vi.fn(), speak: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { convertFileSrc: value => value },
  CapacitorHttp: { post },
  registerPlugin: () => ({ speak, inspectNarration:async()=>({valid:false}), addListener: async () => ({ remove: async () => {} }) }),
}));
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'Data' }, Encoding: { UTF8: 'utf8' },
  Filesystem: { readFile: async () => { throw new Error('No cached narration'); }, stat: async () => ({}) },
}));
vi.mock('../js/weekly-config.js', () => ({ weeklyConfig: config }));

import { nativeWeeklyFocus, nativeWeeklyNarration, nativeWeeklySpeak, probeWeeklyText } from '../js/weekly-native.js';

const text = 'A sentence to check weekly reading errors.';
const paragraph = { text, sentences: [text] };
const settings = {
  region: 'global', provider: { label: 'BytePlus ModelArk', baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3' },
  model: 'test-narration-model', textModel: 'test-tutor-model',
  arkApiKey: 'test-ark-credential', speechApiKey: 'test-voice-credential',
};

const response = (outputText, status = 'completed') => ({
  status: 200,
  data: { status, output: [{ content: [{ type: 'output_text', text: outputText }] }] },
});

beforeEach(() => {
  vi.resetAllMocks();
  config.mockResolvedValue(settings);
});

describe('weekly reading configuration recovery', () => {
  it('attributes Google location refusal to the tutor service rather than the model or key', async () => {
    config.mockResolvedValue({...settings,tutorProvider:'gemini',tutorApiKey:'test-google'});
    post.mockResolvedValue({status:400,data:{error:{status:'FAILED_PRECONDITION',message:'User location is not supported for the API use.'}}});
    await expect(nativeWeeklyFocus(paragraph)).rejects.toMatchObject({field:'tutor-provider',kind:'unsupported_region',status:400});
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('sends Gemini only its own key and ignores thought parts before validating the final JSON', async () => {
    config.mockResolvedValue({...settings,tutorProvider:'gemini',tutorApiKey:'test-google',textModel:'gemini-4-neon',arkApiKey:'',speechApiKey:''});
    post.mockResolvedValue({status:200,data:{candidates:[{finishReason:'STOP',content:{parts:[
      {thought:true,text:'not output'},{text:'{"point":"已理解","phrases":[]}'}
    ]}}]}});
    await expect(nativeWeeklyFocus(paragraph)).resolves.toMatchObject({point:'已理解'});
    expect(post.mock.calls[0][0]).toMatchObject({url:'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent',
      disableRedirects:true,headers:{'x-goog-api-key':'test-google'}});
    expect(post.mock.calls[0][0].headers).not.toHaveProperty('Authorization');
    config.mockResolvedValue({...settings,tutorProvider:'gemini',tutorApiKey:''});
    await expect(nativeWeeklyFocus(paragraph)).rejects.toMatchObject({field:'gemini',kind:'missing'});
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('identifies the actual narration provider and key field without displaying the upstream body', async () => {
    post.mockResolvedValue({ status: 401, data: { error: { message: settings.arkApiKey } } });
    const result = nativeWeeklyNarration(paragraph);
    await expect(result).rejects.toMatchObject({ status: 401, field: 'ark' });
    await expect(result).rejects.toThrow('生成旁白失败：BytePlus ModelArk（HTTP 401）。当前方舟 API Key 未通过验证。请换成国际站的有效 Key，再重试。');
    expect(post).toHaveBeenCalledWith(expect.objectContaining({
      url: `${settings.provider.baseUrl}/contents/generations`,
      headers: expect.objectContaining({ Authorization: `Bearer ${settings.arkApiKey}` }),
      data: expect.objectContaining({ model: settings.model }),
    }));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('opens the model field for a missing narration model instead of asking to replace the key', async () => {
    post.mockResolvedValue({ status: 404 });
    await expect(nativeWeeklyNarration(paragraph)).rejects.toMatchObject({
      status: 404, field: 'model', message: expect.stringContaining(settings.model),
    });
  });

  it('separates a text network failure from a voice key problem', async () => {
    config.mockResolvedValue({ ...settings, speechApiKey: '' });
    post.mockRejectedValue(new Error('Private network details'));
    await expect(nativeWeeklyFocus(paragraph)).rejects.toMatchObject({
      kind: 'network', field: undefined, message: '提取重点失败：BytePlus ModelArk。未收到服务响应。请检查网络连接，稍后重试。',
    });
  });

  it('uses the tutor endpoint for both practice and testing, and routes model failures to that field', async () => {
    post.mockResolvedValue({ status: 404 });
    await expect(nativeWeeklyFocus(paragraph)).rejects.toMatchObject({ field: 'tutor-model', status: 404 });
    await expect(probeWeeklyText({ ...settings, textModel: 'unsaved-tutor' })).rejects.toMatchObject({
      field: 'tutor-model', status: 404,
    });
    expect(post.mock.calls.map(([request]) => [request.url, request.data.model])).toEqual([
      [settings.provider.baseUrl + '/responses', settings.textModel],
      [settings.provider.baseUrl + '/responses', 'unsaved-tutor'],
    ]);
  });

  it('tests with a real reading task and accepts a summary with no phrases', async () => {
    post.mockImplementation(async ({ data }) => data.input.includes('make do')
      ? response('{"point":"团队得靠少量预算完成工作。","phrases":[]}')
      : response('{"ok":#true}'));
    await expect(probeWeeklyText(settings)).resolves.toBeUndefined();
  });

  it.each([
    ['malformed JSON', response('{"ok":#true}'), 'response'],
    ['an unrelated JSON object', response('{"ok":true}'), 'response'],
    ['an incomplete response', response('{"point":"大意","phrases":[]}', 'incomplete'), 'incomplete'],
  ])('reports %s as a content problem after HTTP 200', async (_name, result, kind) => {
    post.mockResolvedValue(result);
    await expect(probeWeeklyText(settings)).rejects.toMatchObject({ kind, field: undefined });
  });

  it('points TTS authentication to the voice key even without an Ark key', async () => {
    config.mockResolvedValue({ ...settings, arkApiKey: '' });
    speak.mockRejectedValue({ code: 'HTTP_401', message: 'TTS 3.0 请求失败' });
    await expect(nativeWeeklySpeak(text, new AbortController().signal, () => {})).rejects.toMatchObject({
      status: 401, field: 'speech', message: expect.stringContaining('朗读失败：TTS 3.0（HTTP 401）'),
    });
  });

  it('requires the verification key before spending on a new narration', async () => {
    config.mockResolvedValue({ ...settings, speechApiKey: '' });
    await expect(nativeWeeklyNarration(paragraph)).rejects.toMatchObject({
      field: 'speech', message: expect.stringContaining('核对旁白失败：语音转写'),
    });
    expect(post).not.toHaveBeenCalled();
  });
});
