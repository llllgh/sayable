// A stop request waits for final ASR; navigating away keeps the latest draft.
export function bindQuestionVoice(form, view, start, maxLength, options={}) {
  const field=form.querySelector('textarea'), mic=form.querySelector('[data-dictate]');
  const status=form.querySelector('[data-voice-status]');
  let session, active=false, timer, observer, limit;
  function done(message) {
    if(!active) return;
    active=false;
    clearInterval(timer);clearTimeout(limit);observer?.disconnect();
    field.readOnly=false; mic.disabled=false;mic.textContent=options.label||'语音输入';mic.setAttribute('aria-pressed','false');
    for(const b of form.querySelectorAll('[type=submit],[data-revise]')) b.disabled=false;
    status.textContent=message;
  }
  function cancel() {
    if(!active)return;
    done('');session?.dispose();
  }
  mic.onclick=()=>{
    if(active){
      clearInterval(timer);mic.disabled=true;status.textContent='正在完成转写…';
      limit=setTimeout(()=>{done(options.onDraft?'已保留当前转写，可继续修改':'已保留当前转写，可编辑后发送');session?.dispose();},5500);
      session?.stop();return;
    }
    active=true;
    options.onStart?.();
    const prefix=field.value,started=Date.now();
    field.readOnly=true;mic.textContent='结束录音';mic.setAttribute('aria-pressed','true');
    for(const b of form.querySelectorAll('[type=submit],[data-revise]')) b.disabled=true;
    const tick=()=>{status.textContent='正在听写 · '+Math.floor((Date.now()-started)/1000)+' 秒';};
    tick();timer=setInterval(tick,1000);
    observer=new MutationObserver(()=>{if(!form.isConnected||form.closest('[hidden]')||options.isHidden?.())cancel();});
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','open']});
    let heard=false;
    try {
      session=start({
        lang:options.lang||'zh-CN',
        onText(text){if(!active||!text)return;heard=true;
          view.draft=field.value=(prefix+(prefix&&!/\s$/.test(prefix)?' ':'')+text).slice(0,maxLength);
          options.onDraft?.(field.value);
          field.scrollTop=field.scrollHeight;
        },
        onEnd(){done(heard?(options.done||'已转写，可编辑后发送'):'没有听到声音，请重试');},
        onError(e){done(e.message||'语音输入失败，可继续打字');}
      });
    } catch(e){done(e.message||'无法打开麦克风');}
  };
  return cancel;
}
