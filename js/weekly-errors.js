export function weeklyFailure(stage, settings, { status, reason } = {}) {
  const ark = ['narration', 'focus', 'lesson','analysis','explanation','segmentation'].includes(stage);
  const gemini = ark && stage !== 'narration' && settings.tutorProvider === 'gemini';
  const service = gemini ? 'Google Gemini' : ark ? settings.provider.label : stage === 'verify' ? '语音转写' : 'TTS 3.0';
  const step = { segmentation:'复核精读分段',narration: '生成旁白', analysis:'准备文章解析', focus: '提取重点', lesson: '生成词组练习', explanation:'生成详细讲解', verify: '核对旁白', speak: '朗读' }[stage];
  const keyField = gemini ? 'gemini' : ark ? 'ark' : 'speech';
  const modelField = stage === 'narration' ? 'model' : 'tutor-model';
  const keyName = gemini ? 'Gemini API Key' : ark ? '方舟 API Key' : '语音 API Key';
  const model = stage === 'narration' ? settings.model : ark ? settings.textModel : '';
  const region = gemini ? 'Google AI Studio' : settings.region === 'cn' ? '中国站' : '国际站';
  const statusLabel = Number.isInteger(status) ? `（HTTP ${status}）` : '';
  let message, field;

  if (reason === 'unsupported_region') {
    message = 'Google Gemini 不支持当前网络位置。可以在精读导师中选择方舟。';
    field = 'tutor-provider';
  } else if (reason === 'missing') {
    message = `请填写${region}的${keyName}。`;
    field = keyField;
  } else if (status === 401) {
    message = `当前${keyName} 未通过验证。请换成${region}的有效 Key，再重试。`;
    field = keyField;
  } else if (status === 403) {
    message = model ? `服务拒绝访问 ${model}。请确认已开通模型，且当前 Key 有使用权限。`
      : `请确认${region}账号已开通${service}，且当前语音 Key 有使用权限。`;
    field = ark ? modelField : keyField;
  } else if (ark && status === 404) {
    message = `找不到 ${model}，或当前账号无权使用。请核对模型是否在${region}开通。`;
    field = modelField;
  } else if (status === 402) {
    message = '请到对应服务的控制台检查余额和计费状态。';
  } else if (status === 429) {
    message = '请求过于频繁或已达用量限制。请稍后重试；若持续出现，请检查服务配额。';
  } else if (reason === 'network') {
    message = '未收到服务响应。请检查网络连接，稍后重试。';
  } else if (status >= 500) {
    message = '服务暂时不可用，请稍后重试。';
  } else if (ark && status === 400) {
    message = stage === 'narration'
      ? '请求未被接受。请确认填写的是当前地区的 Seed Audio 1.5 模型 ID 或接入点 ID。'
      : gemini ? '请确认当前网络地区和模型支持 Gemini API。' : '请求未被接受。请确认精读辅导模型是当前地区支持 Responses API 的方舟文本模型或接入点。';
    field = modelField;
  } else if (reason === 'response') {
    message = '服务已响应，但返回的内容无法使用，请重试。';
  } else if (reason === 'incomplete') {
    message = '服务已响应，但内容未生成完，请重试。';
  } else {
    message = '请求未完成，请重试。';
  }

  return Object.assign(new Error(`${step}失败：${service}${statusLabel}。${message}`), { status, field, stage, kind: reason });
}
