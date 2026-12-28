import { defaultTextProviderId, getTextProviderProfile, textProvidersForRegion } from '../src/llm/profiles';
import { getServiceProfile } from '../src/speech/profiles';
import { probeCloudRecognition, probeCloudSynthesis } from '../src/speech/cloud';
import { setTextProviderApiKey } from '../src/platform/secure';
import { $, $$, closeSheet, esc, openSheet, toast } from './ui.js';
import * as S from './store.js';
import { testProvider } from './llm.js';
import { nativeWeeklyReading, resolveWeeklyModels, sharesArkKey } from './weekly-config.js';
import { nativeWeeklySpeak, probeWeeklyNarration, probeWeeklyText } from './weekly-native.js';
import { serviceFailure, validateServiceDraft } from './service-checks.js';
import { bindSecretVisibility, secretInputHTML } from './secret-input.js';
import { trackReadingCall } from './reading-usage.js';
import { sharesGeminiKey } from './weekly-gemini.js';

const sample = 'Your voice practice is ready.';
const regionLabel = r => r === 'cn' ? '中国大陆' : '海外';
const inputAttrs = 'autocomplete="off" autocapitalize="off" spellcheck="false"';
const keyInput = (id, label, help) => '<label class="fld"><span id="setup-label-' + id + '">' + esc(label) +
  '</span>' + secretInputHTML('setup-' + id, '') + '<small id="setup-help-' + id + '">' + esc(help) + '</small></label>';
const fieldLabel = {
  text: '修改文本 Key', ark: '修改方舟 Key', gemini: '修改 Gemini Key', speech: '修改语音 Key',
  model: '检查旁白模型', 'tutor-model': '检查精读辅导模型', provider: '选择文本服务',
  url: '检查服务地址', 'text-model': '检查文本模型', 'tutor-provider':'选择精读导师',
};
const checks = [
  ['text', '文本模型', '分析、精简、判卷'],
  ['asr', '语音识别', '检查转写连接，不使用麦克风'],
  ['tts', '练习朗读', '用当前音色生成一句测试语音'],
  ['weekly-text', '精读辅导', '用固定短句试做提取重点'],
  ['weekly-tts', '精读即时朗读', '检查 TTS 3.0 是否返回音频'],
  ['narration', '精读旁白', '生成并读取短旁白，可能需要一两分钟'],
];
const tags = { pending: '待测试', blocked: '待配置', running: '测试中', pass: '通过', fail: '未通过', unavailable: '需 Android' };
const row = ([id, title, hint]) => '<div class="setup-check" data-check="' + id + '">' +
  '<div class="setup-check-main"><div><b>' + title + '</b><small>' + hint + '</small></div>' +
  '<span class="setup-tag" data-status></span><button type="button" class="btn btn-sm btn-ghost" data-test="' + id + '">测试</button></div>' +
  '<div class="setup-check-result" aria-live="polite" data-result></div></div>';

export function serviceSetup(onSave, { field, message, check, back } = {}) {
  const settings = { ...S.state.settings };
  const session = new Map();
  let active = settings.serviceRegion;
  let closed = false;
  let revision = 0;
  let busy = false;
  let batch = null;
  let saving = false;
  let results = {};
  let current;

  openSheet('模型与语音配置', '<div class="service-setup"><p role="status" id="setup-summary">正在读取本机配置…</p><div id="setup-content"></div></div>', root => {
    root.scrollTop = 0;
    const summary = $('#setup-summary', root);
    const content = $('#setup-content', root);
    const get = id => $('#setup-' + id, root);
    const live = () => !closed && summary.isConnected;
    async function openRegion(region) {
      const sequence = ++revision;
      active = region;
      results = {};
      busy = false;
      batch = null;
      current = null;
      summary.textContent = '正在读取' + regionLabel(region) + '的本机配置…';
      content.innerHTML = '';
      const arkId = defaultTextProviderId(region);
      const providers = textProvidersForRegion(region);
      const ark = getTextProviderProfile(arkId, region);
      const profile = getServiceProfile(region);
      const sameRegion = settings.serviceRegion === region;
      try {
        const [providerKeys, customKey, speechKey] = await Promise.all([
          Promise.all([...new Set([...providers.map(p => p.id), 'google-gemini'])].map(async id =>
            [id, await S.savedTextProviderApiKey(id, id === 'google-gemini' ? 'global' : region)])),
          sameRegion && settings.providerMode === 'custom' ? S.savedCustomProviderApiKey(region) : '',
          S.savedSpeechApiKey(region),
        ]);
        if (!live() || sequence !== revision) return;
        const saved = { keys: Object.fromEntries(providerKeys), customKey, speechKey };
        let form = session.get(region);
        if (!form) {
          form = {
            providerId: sameRegion && settings.providerMode === 'custom' ? 'custom'
              : getTextProviderProfile(sameRegion ? settings.textProviderId : arkId, region).id,
            protocol: (sameRegion && settings.providerMode === 'custom' && settings.protocol) || 'chat_completions',
            url: sameRegion ? settings.baseUrl : '',
            textModel: sameRegion ? settings.model : '',
            voiceMode: settings.voiceMode === 'cloud' ? 'cloud' : 'system',
            tutorModel: settings.weeklyTutorModels?.[region] || '',
            tutorProvider: settings.weeklyTutorProvider === 'ark' ? 'ark' : 'gemini',
            geminiModel: settings.weeklyGeminiModel || '',
            audioModel: settings.weeklyAudioModels?.[region] || '',
            textKeys: {}, arkKey: '', speechKey: '',
          };
          session.set(region, form);
        }
        current = { region, ark, profile, saved, form, voice: sameRegion ? settings.ttsVoice : '' };
        render();
        if (region === settings.serviceRegion && field) focusField(field);
      } catch {
        if (!live() || sequence !== revision) return;
        summary.textContent = '无法读取本机凭据。请重新打开配置页再试。';
      }
    }

    function draft() {
      const { region, form, ark, profile, saved, voice } = current;
      const custom = form.providerId === 'custom';
      const provider = getTextProviderProfile(form.providerId, region);
      const normalizeUrl = url => (url || '').trim().replace(/\/+$/, '');
      // A saved custom secret can only go back to its previous address.
      const oldKey = custom
        ? normalizeUrl(form.url) === normalizeUrl(settings.baseUrl) ? saved.customKey : ''
        : saved.keys[provider.id];
      const text = {
        serviceRegion: region, providerMode: custom ? 'custom' : 'profile', textProviderId: provider.id,
        baseUrl: custom ? form.url.trim() : provider.baseUrl,
        protocol: custom ? form.protocol : provider.protocol,
        model: custom ? form.textModel.trim() : provider.defaultModel,
        apiKey: (form.textKeys[form.providerId] || '').trim() || oldKey || '',
        keyField: 'text',
      };
      const shared = sharesArkKey(text, ark);
      const gemShared = sharesGeminiKey(text);
      const weekly = {
        region, provider: ark,
        arkApiKey: (shared ? text.apiKey : form.arkKey.trim()) || saved.keys[ark.id],
        keyField: shared ? 'text' : 'ark',
        ...resolveWeeklyModels(region, ark, text, form),
      };
      weekly.tutorKeyField = weekly.tutorProvider === 'ark' ? weekly.keyField : gemShared ? 'text' : 'gemini';
      weekly.tutorApiKey = weekly.tutorProvider === 'ark' ? weekly.arkApiKey :
        (gemShared && text.apiKey) || form.textKeys['google-gemini']?.trim() || saved.keys['google-gemini'] || '';
      const speech = {
        keyField: 'speech', serviceRegion: region, voiceMode: form.voiceMode,
        apiKey: form.speechKey.trim() || saved.speechKey,
        ttsVoice: voice || profile.speech.defaultVoice,
      };
      weekly.speechApiKey = speech.apiKey;
      return { region, profile, text, speech, weekly, provider, shared, oldKey };
    }

    function focusField(id) {
      if (!current) return;
      if (id === 'ark' && draft().shared) id = 'text';
      if (id === 'gemini') id = draft().weekly.tutorKeyField;
      if (id === 'url' || id === 'text-model') get('custom').open = true;
      const input = get(id);
      for(let el=input;el&&el!==root;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: 'center' });
    }

    function render() {
      const { form, region, ark, profile } = current;
      const opt = (value, selected, label) => '<option value="' + esc(value) + '"' +
        (value === selected ? ' selected' : '') + '>' + esc(label) + '</option>';
      content.innerHTML = (message ? '<div class="setup-context"><p>' + esc(message) + '</p>' +
        (check ? '<button type="button" class="btn btn-sm btn-ghost" id="setup-recheck">验证此项</button>' : '') + '</div>' : '') +
        '<button type="button" class="link setup-jump" id="setup-jump">直接去测试 ↓</button>' +
        '<label class="fld"><span>1. 选择使用哪个地区的账号</span><select id="setup-region">' +
        opt('cn', region, '中国大陆 · 火山引擎') + opt('global', region, '海外 · BytePlus') +
        '</select><small id="setup-region-note"></small></label>' +
        '<section class="setup-section"><h4>服务凭据</h4>' +
        '<label class="fld"><span>文本服务</span><select id="setup-provider">' +
        textProvidersForRegion(region).map(p => opt(p.id, form.providerId, p.label)).join('') +
        opt('custom', form.providerId, '自定义接入点') + '</select></label>' +
        keyInput('text', '', '') +
        '<details class="advanced" id="setup-custom"><summary>接入点详情</summary>' +
        '<label class="fld"><span>协议</span><select id="setup-protocol">' +
        [['chat_completions','Chat Completions'], ['responses','Responses API'], ['anthropic_messages','Anthropic Messages'], ['gemini','Google Gemini']]
          .map(([id, label]) => opt(id, form.protocol, label)).join('') +
        '</select></label><label class="fld"><span>服务地址</span><input id="setup-url" type="url" ' + inputAttrs + '></label>' +
        '<label class="fld"><span>文本模型名 / 接入点 ID</span><input type="text" id="setup-text-model" ' + inputAttrs + '></label></details>' +
        keyInput('speech', profile.speech.label + ' API Key', '用于语音识别和朗读，同一个 Key 只填一次。') +
        (nativeWeeklyReading?'<label class="fld"><span>复述与追问的语音输入</span><select id="setup-voice-mode">'+opt('system',form.voiceMode,'系统语音')+opt('cloud',form.voiceMode,'云端识别 · 使用语音 Key')+'</select></label>':'') +
        (nativeWeeklyReading ? '<div class="setup-section" id="setup-weekly-models"><h4>讲解与旁白</h4><small>两个地区均可选择 Gemini 导师。</small>' +
          '<label class="fld"><span>精读导师</span><select id="setup-tutor-provider">' +
          opt('gemini', form.tutorProvider, 'Google Gemini') + opt('ark', form.tutorProvider, ark.label) + '</select></label>' +
          '<div id="setup-separate-gemini">' + keyInput('gemini','Gemini API Key','用于精读导师。') + '</div>' +
          '<div id="setup-separate-ark">' + keyInput('ark', ark.label + ' API Key（精读）', '用于 Seed 旁白，选择方舟导师时也用于辅导。') + '</div>' +
          '<details class="advanced"><summary>高级：模型与接入点</summary><label class="fld"><span>精读辅导 · 模型 ID / 接入点 ID</span><input type="text" id="setup-tutor-model" maxlength="128" ' + inputAttrs + '>' +
          '<small id="setup-help-tutor-model"></small></label>' +
          '<label class="fld"><span>精读旁白 · 模型 ID / 接入点 ID</span><input type="text" id="setup-model" maxlength="128" ' + inputAttrs + '>' +
          '<small>留空使用当前地区默认的 Seed Audio 1.5，账号须已开通。</small></label></details></div>' : '') +
        '</section><section class="setup-section" id="setup-checks"><div class="setup-section-head"><h4>测试服务</h4>' +
        '<button type="button" class="btn btn-sm btn-ghost" id="setup-test-all">全部测试</button></div>' +
        '<p class="tiny">用固定短句验证，不发送学习内容、不修改配置。测试可能产生少量用量。</p>' +
        checks.filter(([id]) => nativeWeeklyReading ? !['text','tts'].includes(id) : id === 'text').map(row).join('') +
        '</section><div class="ds-actions setup-actions">' +
        (back ? '<button type="button" class="btn btn-ghost" id="setup-back">返回设置</button>' : '') +
        '<button type="button" class="btn btn-pri grow" id="setup-save">保存配置</button></div>';
      get('url').value = form.url;
      get('text-model').value = form.textModel;
      get('custom').open = form.providerId === 'custom';
      const tutorField = () => form.tutorProvider === 'ark' ? 'tutorModel' : 'geminiModel';
      if (get('tutor-model')) get('tutor-model').value = form[tutorField()];
      if (get('gemini')) get('gemini').value = form.textKeys['google-gemini'] || '';
      if (get('model')) get('model').value = form.audioModel;
      get('text').value = form.textKeys[form.providerId] || '';
      if (get('ark')) get('ark').value = form.arkKey;
      get('speech').value = form.speechKey;
      bindSecretVisibility(content);
      const showChecks = el => el?.scrollIntoView({ block: 'start' });
      get('jump').onclick = () => showChecks(get('checks'));
      if (check && get('recheck')) get('recheck').onclick = () => {
        showChecks($('[data-check="' + check + '"]', content));
        void run([check]);
      };
      get('region').onchange = event => { void openRegion(event.target.value); };
      get('provider').onchange = event => {
        const next = event.target.value;
        if (next === form.providerId) return;
        form.providerId = next;
        get('text').value = form.textKeys[next] || '';
        get('custom').open = next === 'custom';
        invalidate();
      };
      const edit = (id, change) => get(id)?.addEventListener('input', event => {
        change(event.target.value);
        invalidate();
      });
      edit('text', v => { form.textKeys[form.providerId] = v; if(form.providerId === 'google-gemini' && get('gemini')) get('gemini').value=v; });
      edit('gemini', v => { form.textKeys['google-gemini'] = v; });
      if(get('tutor-provider')) get('tutor-provider').onchange = e => {
        form.tutorProvider=e.target.value;
        get('tutor-model').value=form[tutorField()];
        invalidate();
      };
      edit('ark', v => { form.arkKey = v; });
      edit('speech', v => { form.speechKey = v; });
      edit('url', v => { form.url = v; });
      edit('text-model', v => { form.textModel = v; });
      edit('protocol', v => { form.protocol = v; });
      edit('tutor-model', v => { form[tutorField()] = v; });
      edit('model', v => { form.audioModel = v; });
      edit('voice-mode', v => { form.voiceMode = v; });
      get('back')?.addEventListener('click', back);
      get('test-all').onclick = () => void run($$('[data-check]', content).map(el => el.dataset.check));
      $$('[data-test]', content).forEach(button => { button.onclick = () => void run([button.dataset.test]); });
      get('save').onclick = () => void save();
      update();
    }

    function invalidate() {
      ++revision;
      results = {};
      update();
    }

    function update(note = '') {
      if (!live() || !current) return;
      const d = draft();
      const keyPlaceholder = key => key ? '已保存，留空沿用' : '尚未填写 API Key';
      get('region-note').textContent = '已保存：' + regionLabel(S.state.settings.serviceRegion) + '。切换地区后需保存才会生效。';
      get('custom').hidden = d.text.providerMode !== 'custom';
      if (get('separate-ark')) get('separate-ark').hidden = d.shared;
      if (get('separate-gemini')) {
        get('separate-gemini').hidden = d.weekly.tutorKeyField !== 'gemini';
        get('gemini').placeholder = keyPlaceholder(current.saved.keys['google-gemini']);
      }
      if (get('tutor-model')) {
        get('tutor-model').placeholder = d.weekly.defaultTutor;
        get('help-tutor-model').textContent = '用于段落解析和词组练习。留空使用 ' + d.weekly.defaultTutor + '。';
        get('model').placeholder = d.weekly.defaultAudio;
      }
      get('text').placeholder = keyPlaceholder(d.oldKey);
      get('label-text').textContent = (d.text.providerMode === 'custom' ? '自定义服务' : d.provider.label) + ' API Key';
      get('help-text').textContent = (d.shared && nativeWeeklyReading ? '精读旁白也使用此 Key。' :
        d.text.providerMode === 'custom' ? '使用该服务地址对应的 Key。' : d.provider.keyHelp);
      if (get('ark')) get('ark').placeholder = keyPlaceholder(current.saved.keys[current.ark.id]);
      get('speech').placeholder = keyPlaceholder(current.saved.speechKey);
      const rows = $$('[data-check]', content);
      for (const el of rows) {
        const id = el.dataset.check;
        const available = nativeWeeklyReading || id === 'text';
        const invalid = validateServiceDraft(d, id);
        const value = results[id] || (!available ? { state: 'unavailable' }
          : invalid ? { ...invalid, state: 'blocked' } : { state: 'pending' });
        const tag = $('[data-status]', el);
        tag.textContent = tags[value.state];
        tag.dataset.state = value.state;
        $('[data-test]', el).disabled = busy || saving || !available;
        const result = $('[data-result]', el);
        result.textContent = value.message || '';
        if (value.field && fieldLabel[value.field]) {
          const fix = document.createElement('button');
          fix.type = 'button';
          fix.className = 'link setup-fix';
          fix.textContent = fieldLabel[value.field];
          fix.onclick = () => focusField(value.field);
          result.append(fix);
        }
      }
      get('test-all').disabled = busy || saving;
      if (get('recheck')) get('recheck').disabled = busy || saving;
      get('save').disabled = saving;
      for (const input of $$('input, select', content)) input.disabled = saving;
      const count = Object.values(results).filter(v => v.state === 'pass').length;
      const failed = Object.values(results).filter(v => v.state === 'fail').length;
      const configured = nativeWeeklyReading ? [d.weekly.arkApiKey, d.speech.apiKey, ...(d.weekly.tutorProvider === 'gemini' ? [d.weekly.tutorApiKey] : [])] : [d.text.apiKey];
      const missing = configured.filter(k => !k).length;
      summary.textContent = note || (busy ? '正在测试当前配置…' :
        count || failed ? '已通过 ' + count + ' 项' + (failed ? '，' + failed + ' 项未通过' : '') +
          (missing ? ' · 还有 ' + missing + ' 个 Key 待填写' : '') :
          nativeWeeklyReading ? ['讲解'+(d.weekly.tutorApiKey?'已配置':'待配置'),'语音'+(d.speech.apiKey?'已配置':'待配置'),'旁白'+(d.weekly.arkApiKey&&d.speech.apiKey?'已配置':'待配置')].join(' · ') :
          missing ? '还有 ' + missing + ' 个 Key 待填写。' : '凭据已填写。点测试可确认各服务是否可用。');
    }

    async function run(ids) {
      if (busy || saving || !current) return;
      const d = draft();
      const version = revision;
      const stillCurrent = () => live() && version === revision && !saving;
      const running = batch = {};
      busy = true;
      try {
        const pending = ids.map(async id => {
          if (!nativeWeeklyReading && id !== 'text') return;
          const invalid = validateServiceDraft(d, id);
          if (invalid) { results[id] = { ...invalid, state: 'blocked' }; return; }
          results[id] = { state: 'running' };
          let result;
          try {
            let jsonMode;
            let detail;
            switch (id) {
              case 'text':
                jsonMode = (await testProvider({ ...d.text, timeoutMs: 15_000 })).supportsJsonMode;
                detail = '文本模型已返回测试结果。';
                break;
              case 'asr':
                await trackReadingCall('dictate','test',()=>probeCloudRecognition({ profile: d.profile, apiKey: d.speech.apiKey }));
                detail = '转写连接已通过，未测试录音内容。';
                break;
              case 'tts':
                await probeCloudSynthesis({ profile: d.profile, apiKey: d.speech.apiKey, text: sample, voice: d.speech.ttsVoice });
                detail = '当前练习音色已返回音频。';
                break;
              case 'weekly-text':
                await probeWeeklyText(d.weekly);
                detail = '已成功提取测试短句的重点。';
                break;
              case 'weekly-tts': {
                let bytes = 0;
                await nativeWeeklySpeak(sample, new AbortController().signal, audio => { bytes += audio.length; }, d.weekly);
                if (!bytes) throw new Error('No audio');
                detail = '即时朗读已返回音频。';
                break;
              }
              case 'narration':
                await probeWeeklyNarration(d.weekly);
                detail = '旁白已成功生成并解码。';
                break;
            }
            result = { state: 'pass', message: detail, jsonMode };
          } catch (error) { result = { ...serviceFailure(id, error, d), state: 'fail' }; }
          if (stillCurrent()) {
            results[id] = result;
            update();
          }
        });
        update();
        await Promise.all(pending);
      } finally {
        if (live() && batch === running) {
          busy = false;
          batch = null;
          if (!saving) update();
        }
      }
    }

    async function save() {
      if (saving || !current) return;
      const d = draft();
      const invalid = d.text.providerMode === 'custom' ? validateServiceDraft(d, 'text') : null;
      if (invalid) { update(invalid.message); focusField(invalid.field); return; }
      if (nativeWeeklyReading) {
        for (const id of ['weekly-text', 'narration']) {
          const issue = validateServiceDraft(d, id, { modelOnly: true });
          if (issue) { update(issue.message); focusField(issue.field); return; }
        }
      }
      const verifiedText = results.text?.state === 'pass' ? results.text : null;
      ++revision;
      saving = true;
      update('正在保存配置…');
      const textChanged = d.region !== S.state.settings.serviceRegion ||
        d.text.providerMode !== S.state.settings.providerMode ||
        d.text.apiKey !== S.state.settings.apiKey ||
        ['protocol', 'model', 'baseUrl'].some(key => d.text[key] !== S.activeProviderConfig()[key]);
      try {
        if (nativeWeeklyReading && d.weekly.tutorProvider === 'gemini' && d.weekly.tutorApiKey &&
            (current.form.textKeys['google-gemini']?.trim() || sharesGeminiKey(d.text))) {
          await setTextProviderApiKey('google-gemini', d.weekly.tutorApiKey);
        }
        if (nativeWeeklyReading && !d.shared && current.form.arkKey.trim()) {
          await setTextProviderApiKey(current.ark.id, d.weekly.arkApiKey);
        }
        if (verifiedText) S.state.settings.supportsJsonMode = verifiedText.jsonMode;
        else if (textChanged) S.state.settings.supportsJsonMode = null;
        if (nativeWeeklyReading) {
          const { tutorModel, audioModel } = current.form;
          const s = S.state.settings;
          s.weeklyTutorProvider = current.form.tutorProvider;
          s.weeklyGeminiModel = current.form.geminiModel.trim();
          s.weeklyTutorModels = { ...s.weeklyTutorModels, [d.region]: tutorModel.trim() };
          s.weeklyAudioModels = { ...s.weeklyAudioModels, [d.region]: audioModel.trim() };
        }
        await S.setProviderConfig(d.text);
        await S.setSpeechConfig(d.speech);
        if (S.storageError()) throw new Error('Storage write failed');
        if (live()) closeSheet();
        onSave?.();
        window.dispatchEvent(new Event('reading-services-saved'));
        toast('配置已保存');
      } catch {
        if (live()) {
          results = Object.fromEntries(Object.entries(results).filter(([, result]) => result.state !== 'running'));
          saving = false;
          update('无法保存全部配置，请重试。');
        }
      } finally {
        saving = false;
      }
    }

    void openRegion(active);
  }, { onClose: () => { closed = true; } });
}
