// Only named fields and status codes from providers are used in the UI.
export function serviceFailure(id, error, target) {
  const status = Number(error?.status || /^HTTP_(\d{3})$/.exec(error?.code)?.[1]) || null;
  const settings = id === 'text' ? target.text
    : id === 'weekly-text' || id === 'narration' ? target.weekly
    : target.speech;
  const key = id === 'weekly-text' ? settings.tutorKeyField || settings.keyField : settings.keyField;
  const tutor = settings.tutorProvider === 'gemini' ? 'Gemini' : '方舟';
  const model = id === 'narration' ? 'model' : id === 'weekly-text' ? 'tutor-model'
    : id === 'text' && settings.providerMode === 'custom' ? 'text-model' : key;
  const region = target.region === 'cn' ? '中国大陆' : '海外';
  const withStatus = (message, field) => ({
    message: status ? 'HTTP ' + status + ' · ' + message : message,
    field,
  });
  if (error?.kind === 'unsupported_region') {
    if (id === 'weekly-text') return withStatus('Google Gemini 不支持当前网络位置。可以选择方舟精读导师。', 'tutor-provider');
    return withStatus('当前网络位置不受该服务支持。请检查网络，或选择其他文本服务。', 'provider');
  }
  if (status === 401 || (error?.kind === 'auth' && status !== 403)) {
    return withStatus('当前 Key 未通过验证。请换成此服务在' + region + '配置下使用的有效 Key。', key);
  }
  if (status === 403) {
    return withStatus('访问被拒绝。请到对应控制台确认已开通该能力，并授权给当前 Key。', model);
  }
  if (status === 404 || error?.kind === 'model' || (status === 400 && ['narration', 'weekly-text'].includes(id))) {
    return withStatus('请核对模型或接入点标识，以及账号是否有权限使用。', model);
  }
  if (status === 402) return withStatus('请检查对应服务的余额和计费状态。');
  if (status === 429) return withStatus('请求已达限额。请稍后重试，或检查服务配额。');
  if (status >= 500) return withStatus('服务暂时不可用，请稍后重试。');
  if (error?.kind === 'network' || error?.code === 'NETWORK') {
    return withStatus('连接失败或服务响应超时。请检查当前网络能否访问此服务，再重试。');
  }
  if (id === 'weekly-text' && error?.kind === 'incomplete') {
    return withStatus('已连上' + tutor + '，但模型没有生成完整的精读结果。请重试。');
  }
  if (id === 'weekly-text' && error?.kind === 'response') {
    return withStatus('已连上' + tutor + '，但模型返回的内容无法用于精读。请重试；若持续出现，请更换辅导模型。');
  }
  if (error?.kind === 'audio-link') {
    return withStatus('方舟已响应，但没有返回可用的旁白链接。请确认接入点支持 Seed Audio 音频生成。', 'model');
  }
  if (error?.kind === 'audio-download' || error?.kind === 'audio-file') {
    return withStatus('方舟已返回音频链接，但下载或校验失败。请检查网络和手机存储空间，再重试。');
  }
  if (error?.kind === 'audio-decode') return withStatus('旁白已下载，但手机未能读取音频。请重试。');
  return withStatus(id === 'narration'
    ? '没有得到可用的旁白音频。请核对旁白模型与权限，再重试。'
    : '没有得到可用的响应。请检查控制台中的服务开通状态，再重试。', model);
}

export function validateServiceDraft(target, id, { modelOnly = false } = {}) {
  if (id === 'text') {
    const text = target.text;
    if (text.providerMode === 'custom') {
      let url;
      try { url = new URL(text.baseUrl); } catch { /* Invalid URL. */ }
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
        return { field: 'url', message: '请填写完整的服务地址，不带查询参数或凭据。' };
      }
      if (!text.model) return { field: 'text-model', message: '请填写文本模型名或接入点 ID。' };
    }
    if (!text.apiKey) return { field: 'text', message: '请填写此文本服务的 API Key。' };
  } else if (id === 'weekly-text' || id === 'narration') {
    if (!modelOnly) {
      if (id === 'weekly-text' && target.weekly.tutorProvider === 'gemini') {
        if (!target.weekly.tutorApiKey) return {field:target.weekly.tutorKeyField, message:'请填写 Gemini API Key。'};
      } else if (!target.weekly.arkApiKey) return { field: target.weekly.keyField, message: '请填写当前地区的方舟 API Key。' };
    }
    const narration = id === 'narration';
    if (!validArkModel(narration ? target.weekly.model : target.weekly.textModel)) {
      return {
        field: narration ? 'model' : 'tutor-model',
        message: narration ? '请核对旁白模型 ID 或接入点 ID。' : '请核对精读辅导模型 ID 或接入点 ID。',
      };
    }
  } else if (!target.speech.apiKey) {
    return { field: 'speech', message: '请填写当前地区的语音 API Key。' };
  }
  return null;
}

const validArkModel = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,127}$/.test(value);
