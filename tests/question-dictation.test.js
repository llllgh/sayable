import { afterEach, expect, it, vi } from 'vitest';
import { bindQuestionVoice } from '../js/question-dictation.js';

function setup() {
  let changed, callbacks;
  vi.useFakeTimers();
  vi.stubGlobal('document',{body:{}});
  vi.stubGlobal('MutationObserver',class { constructor(fn){changed=fn} observe(){} disconnect(){} });
  const field={value:'草稿'},mic={setAttribute:vi.fn()},status={},submit={},revise={};
  const controls={textarea:field,'[data-dictate]':mic,'[data-voice-status]':status};
  const form={isConnected:true,closest:()=>null,querySelector:s=>controls[s],querySelectorAll:()=>[submit,revise]};
  const session={stop:vi.fn(),dispose:vi.fn()},view={draft:field.value};
  bindQuestionVoice(form,view,cb=>{callbacks=cb;return session},500);
  mic.onclick();
  return {callbacks,changed,session,form,view,field,mic,submit,status};
}
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});
it('replaces interim hypotheses, receives final words after stop and leaves an editable unsent draft',()=>{
  const {callbacks,session,view,field,mic,submit}=setup();
  callbacks.onText('为什么');callbacks.onText('为什么不');
  expect(view.draft).toBe('草稿 为什么不');
  mic.onclick();expect(session.stop).toHaveBeenCalledOnce();expect(submit.disabled).toBe(true);
  callbacks.onText('为什么不用冠词？');callbacks.onEnd();
  expect(field.value).toBe('草稿 为什么不用冠词？');expect(field.readOnly).toBe(false);expect(submit.disabled).toBe(false);
});
it('releases the recognizer on navigation and ignores late transcriptions',()=>{
  const {callbacks,session,form,view,changed}=setup();
  callbacks.onText('已有');form.isConnected=false;changed();callbacks.onText('别的词条');
  expect(session.dispose).toHaveBeenCalledOnce();expect(view.draft).toBe('草稿 已有');
});
it('preserves text and permits retry when microphone access fails',()=>{
  const {callbacks,field,mic,status}=setup();
  callbacks.onError(new Error('麦克风权限被拒绝'));
  expect(status.textContent).toContain('权限');expect(field.value).toBe('草稿');expect(mic.disabled).toBe(false);
});
