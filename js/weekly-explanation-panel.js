import { esc } from './ui.js';
import { startQuestionDictation } from './speech.js';
import { bindQuestionVoice } from './question-dictation.js';
import { saveEntry,checkedExplanation, maxQuestion, maxTurns, wantsExplanationRevision } from './weekly-explanation.js';

// Display both earlier Markdown-like replies and newer plain text without interpreting HTML.
export function prose(value) {
  const inline = line => esc(line).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<span lang="en" class="detail-term">$1</span>');
  const lines = String(value).trim().split(/\n+/).map(s=>s.trim()).filter(Boolean);
  return lines.map((line,i) => {
    const match = /^(?:#{1,4}\s*|\*\*)?(逐部分看|逐部分分析|逐词解析|词组拆解|词组结构|结构拆解|搭配关系是|句中作用|注意区分|注意|辨析|小结|用法|例如|例句)(?:\*\*)?[：:]\s*(?:\*\*)?\s*(.*)$/.exec(line);
    if (!line) return '';
    if (!match) return `<p>${inline(line.trim())}</p>`;
    const [,label,body] = match;
    const title = (/^(逐部分|逐词|词组结构|结构拆解)/.test(label) ? '词组拆解' : ({搭配关系是:'句中作用',注意:'辨析',注意区分:'辨析'})[label]) || label;
    const parts = title === '词组拆解' ? body.split(/[；;]/).map(s=>s.trim()).filter(Boolean) : [];
    if(title==='词组拆解') for(let j=i+1;j<lines.length && /^(?:[-•*]\s+|\d+[.)、]\s*)?(?:\*\*|[“"`])?[A-Za-z][A-Za-z ’'-]*?(?:\*\*|[”"`])?\s*(?:[：:]|是|为|作|修饰|表示|意为)/.test(lines[j]);j++){
      parts.push(lines[j].replace(/^(?:[-•*]\s+|\d+[.)、]\s*)/,'')); lines[j]='';
    }
    if (parts.length) {
      const items = parts.map(part=>{
        const pair = /^(?:\*\*|[“"`])?([A-Za-z][A-Za-z ’'-]*?)(?:\*\*|[”"`])?\s*(?:[：:]\s*|(?=是|为|作|修饰|表示|意为))(.+)$/.exec(part);
        return pair ? `<li><span lang="en" class="detail-word">${inline(pair[1].trim())}</span><span>${inline(pair[2])}</span></li>` : `<li class="detail-unsplit">${inline(part)}</li>`;
      });
      return `<section class="detail-block"><h4>${title}</h4><ul class="detail-parts">${items.join('')}</ul></section>`;
    }
    return `<section class="detail-block"><h4>${title}</h4>${body ? '<p>'+inline(body)+'</p>' : ''}</section>`;
  }).join('');
}

// The persisted entry and the follow-up conversation are deliberately separate.
export function mountExplanation(panel, { id, quote, sentence, context, gloss, onRevision, records, views, save, send, busy, showError, embedded=false }) {
  const view = views.get(id) || { open:false, draft:'', error:null };
  views.set(id, view);
  if(embedded)view.open=true;
  function render() {
    const entry = records[id];
    const pending = busy.has(id);
    panel.innerHTML = `
      <button type="button" data-toggle class="detail-toggle" ${embedded?'hidden':''} aria-controls="weekly-detail-body" aria-expanded="${view.open}">
        详细讲解<span aria-hidden="true" class="detail-chevron"></span>
      </button>
      <div id="weekly-detail-body" ${view.open ? '' : 'hidden'}>
        ${entry ? `
          ${entry.history[0]?.answer===entry.text?'':`<div class="weekly-detail-text" aria-label="已保存的详细讲解">${prose(entry.text.split('\n')[0])}${entry.text.includes('\n')?'<details><summary>展开讲解</summary>'+prose(entry.text.split('\n').slice(1).join('\n'))+'</details>':''}</div>`}
          ${entry.history.length ? `<details class="weekly-detail-history" ${view.historyOpen?'open':''}>
            <summary>追问记录 · ${entry.history.length}</summary>
            ${entry.history.map(turn => `<div class="detail-turn"><p class="detail-question">${esc(turn.question)}</p><div class="weekly-detail-text">${prose(turn.answer)}</div></div>`).join('')}
          </details>` : ''}
          ${view.proposal?`<section class="revision-preview"><h4>确认更新短释义</h4><p>原：${esc(entry.revision?.meaning||gloss||'未保存')}</p><p>新：${esc(view.proposal.reply.meaning)}</p><blockquote>${esc(view.proposal.reply.evidence)}</blockquote><button class="btn btn-pri" data-confirm-revision>采用新版</button><button class="btn-text" data-drop-revision>保留旧版</button></section>`:''}
          ` : `<button type="button" data-retry class="btn-text" ${pending?'disabled':''}>解释所选原文</button>`}
          <form class="weekly-detail-form" ${view.proposal?'hidden':''}>
            <label for="weekly-detail-question">${entry?'继续追问':'针对原文提问'}</label>
            <textarea id="weekly-detail-question" rows="2" maxlength="${maxQuestion}" placeholder="例如：这里为什么不用 the？" ${pending?'disabled':''}>${esc(view.draft)}</textarea>
            <div class="weekly-actions">
              <button type="button" data-dictate aria-pressed="false" class="btn-text" ${pending?'disabled':''}>语音输入</button>
              <button type="submit" class="btn btn-pri" ${pending?'disabled':''}>发送</button>
            </div>
            <p data-voice-status class="weekly-note" role="status"></p>
            ${entry?.revision?'<button type="button" data-undo class="btn-text">撤销上次修订</button>':''}
            ${entry?.history.length ? `<button type="button" data-revise class="btn-text revise-entry" ${pending?'disabled':''}>将追问内容更新到释义</button>` : ''}
          </form>
        <p id="weekly-detail-status" class="weekly-note" role="status">${esc(pending ? view.waiting || '正在生成…' : view.notice || '')}</p>
      </div>`;
    panel.querySelector('[data-toggle]').onclick = () => {
      view.open = !view.open;
      if (view.open && !entry && !pending && !view.error) void run('explain');
      else render();
    };
    if (view.open && !pending && view.error) showError(view.error);
    const history = panel.querySelector('.weekly-detail-history');
    if (history) history.ontoggle = () => { if (history.isConnected) view.historyOpen = history.open; };
    panel.querySelector('[data-retry]')?.addEventListener('click', () => void run('explain'));
    panel.querySelector('[data-confirm-revision]')?.addEventListener('click',()=>{
      const {reply,before}=view.proposal;
      const next={text:reply.text,history:before.history,revision:{...reply,version:(before.revision?.version||0)+1},previous:{revision:before.revision||null,text:before.text}};
      try{if(!saveEntry(records,id,before,next,save))throw Error('释义已变化，请重新检查。');view.draft='';view.proposal=null;view.notice='已采用新版';onRevision?.()}catch(e){view.error=e}render()
    });
    panel.querySelector('[data-drop-revision]')?.addEventListener('click',()=>{view.proposal=null;render()});
    panel.querySelector('[data-undo]')?.addEventListener('click',()=>{const prev=records[id];records[id]={...prev,...prev.previous,previous:null};if(!save())records[id]=prev;else onRevision?.();render()});
    panel.querySelector('[data-revise]')?.addEventListener('click', () => void run('revise',view.draft.trim()));
    const form = panel.querySelector('form'), field = form?.querySelector('textarea');
    if (form && field) {
      bindQuestionVoice(form, view, startQuestionDictation, maxQuestion);
      field.oninput = () => { view.draft = field.value; };
      form.onsubmit = event => {
        event.preventDefault();
        if (field.readOnly) return;
        const question = field.value.trim();
        if (question) void run(entry && wantsExplanationRevision(question) ? 'revise' : 'ask',question);
        else field.focus();
      };
    }
  }
  async function run(mode, question = '') {
    if (busy.has(id)) return;
    const before = records[id];
    view.error = null;
    view.notice = '';
    if (navigator.onLine === false) { view.error = '需要联网才能生成讲解；已保存的内容仍可查看。'; render(); return; }
    busy.add(id);
    view.waiting = { explain:'正在生成详细讲解…', ask:'正在回答…', revise:'正在更新释义…' }[mode];
    render();
    try {
      const input={...context,mode,quote,sentence,current:before?.text,question,history:(before?.history||[]).slice(-maxTurns)};
      const reply=checkedExplanation(await send(input),input),{text}=reply;
      if(records[id]!==before)return;
      if(mode==='revise'){if(panel.isConnected)view.proposal={before,reply};return}
      const next = mode === 'ask'
        ? { text:before?.text||text, ...before, history:[...(before?.history||[]),{question, answer:text}] }
        : {text,history:before?.history||[]};
      if(!saveEntry(records,id,before,next,save))return;

      view.draft = '';
      view.historyOpen = mode === 'ask';
      view.notice = mode === 'revise' ? '已更新并保存释义' : '';
    } catch (error) {
      view.error = error?.message ? error : '请求未完成，请重试。';
    } finally {
      busy.delete(id);
      if (panel.isConnected) render();
      else view.refresh?.();
    }
  }
  view.refresh = () => { if (panel.isConnected) render(); };
  render();
}
