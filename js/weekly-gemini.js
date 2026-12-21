export const weeklyGeminiModel = 'gemini-4-neon';
export const weeklyGeminiBase = 'https://generativelanguage.googleapis.com/v1beta';

export function sharesGeminiKey(settings) {
  if (settings.providerMode !== 'custom') return settings.textProviderId === 'google-gemini';
  return settings.protocol === 'gemini' && [weeklyGeminiBase, new URL(weeklyGeminiBase).origin]
    .includes((settings.baseUrl || '').trim().replace(/\/+$/, ''));
}

export function geminiTutorRequest(model, key, instructions, input) {
  return {
    url: weeklyGeminiBase + '/models/' + encodeURIComponent(model) + ':generateContent',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    data: { systemInstruction: { parts: [{ text: instructions }] },
      contents: [{ role: 'user', parts: [{ text: input }] }],
      generationConfig: { responseMimeType: 'application/json' } },
    responseType: 'json', disableRedirects: true, connectTimeout: 10000, readTimeout: 60000,
  };
}

export function geminiTutorAnswer(payload) {
  const candidate = payload?.candidates?.[0];
  if (candidate?.finishReason === 'MAX_TOKENS') throw Error('incomplete');
  if (candidate?.finishReason !== 'STOP') throw Error('response');
  return (candidate.content?.parts || []).filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
}
