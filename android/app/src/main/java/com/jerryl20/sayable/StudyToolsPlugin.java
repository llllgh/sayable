package com.jerryl20.sayable;

import android.content.Intent;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

/** Short study clips use installed, non-network English voices only. */
@CapacitorPlugin(name="StudyTools")
public class StudyToolsPlugin extends Plugin {
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private TextToSpeech engine;
    private static final String NO_VOICE="请先在系统文字转语音设置中安装离线英语语音，再继续准备。已保存的译文和词卡仍可阅读。";
    private TextToSpeech engine() throws Exception {
        if(engine==null){
            CountDownLatch init=new CountDownLatch(1);
            AtomicBoolean ok=new AtomicBoolean();
            engine=new TextToSpeech(getContext(),s->{ok.set(s==TextToSpeech.SUCCESS);init.countDown();});
            if(!init.await(8,TimeUnit.SECONDS)||!ok.get()){engine.shutdown();engine=null;throw new IOException(NO_VOICE);}
        }
        Set<Voice> voices=engine.getVoices();
        if(voices==null)throw new IOException(NO_VOICE);
        Voice voice=voices.stream().filter(v->"en".equals(v.getLocale().getLanguage())&&!v.isNetworkConnectionRequired()
            &&(v.getFeatures()==null || !v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)))
            .sorted(Comparator.<Voice>comparingInt(v->"US".equals(v.getLocale().getCountry())?0:1)
            .thenComparing(Comparator.comparingInt(Voice::getQuality).reversed()).thenComparing(Voice::getName)).findFirst().orElse(null);
        if(voice==null||engine.setVoice(voice)!=TextToSpeech.SUCCESS)throw new IOException(NO_VOICE);
        return engine;
    }
    @PluginMethod public void renderClip(PluginCall call){
        String name=call.getString("name",""),text=call.getString("text","");
        if(!name.matches("[a-f0-9]{64}\\.study-[a-f0-9]{64}\\.wav")||text.trim().isEmpty()||text.length()>350){call.reject("无效的发音片段");return;}
        worker.execute(()->{
            File tmp=null;
            try{
                File dir=new File(getContext().getFilesDir(),"weekly-reading");
                if(!dir.isDirectory()&&!dir.mkdirs())throw new IOException("无法创建离线录音目录");
                File target=new File(dir,name);
                if(!playable(target)){
                    TextToSpeech tts=engine();String id=UUID.randomUUID().toString();
                    CountDownLatch done=new CountDownLatch(1);AtomicBoolean success=new AtomicBoolean();
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener(){
                        public void onStart(String n){}
                        public void onDone(String n){if(id.equals(n)){success.set(true);done.countDown();}}
                        public void onError(String n){if(id.equals(n))done.countDown();}
                    });
                    tmp=File.createTempFile("study-", ".part",getContext().getCacheDir());
                    if(tts.synthesizeToFile(text,new Bundle(),tmp,id)!=TextToSpeech.SUCCESS ||
                        !done.await(20,TimeUnit.SECONDS)||!success.get()||!playable(tmp)){tts.stop();throw new IOException(NO_VOICE);}
                    if(!tmp.renameTo(target))throw new IOException("发音录音未能保存，请检查本机空间");
                }
                call.resolve(new JSObject().put("size",target.length()));
            }catch(Exception ex){call.reject(ex.getMessage()==null?"无法准备词句发音":ex.getMessage());}
            finally{if(tmp!=null&&tmp.exists())tmp.delete();}
        });
    }
    private boolean playable(File f){
        if(!f.isFile()||f.length()<=44)return false;
        try(RandomAccessFile r=new RandomAccessFile(f,"r")){return r.readInt()==0x52494646 && Integer.toUnsignedLong(Integer.reverseBytes(r.readInt()))+8==r.length() && r.readInt()==0x57415645;}
        catch(IOException e){return false;}
    }
    private Intent definition(String text){return new Intent("android.intent.action.DEFINE").putExtra(Intent.EXTRA_TEXT,text);}
    @PluginMethod public void dictionary(PluginCall call){
        String text=call.getString("text","");
        if(text.length()>85){call.reject("请选择一个词或短语");return;}
        Intent i=definition(text);
        boolean available=i.resolveActivity(getContext().getPackageManager())!=null;
        if(available && !text.isEmpty()){
            try{getActivity().startActivity(i);}catch(Exception e){available=false;}
        }
        call.resolve(new JSObject().put("available",available));
    }
    protected void handleOnDestroy(){worker.shutdownNow();if(engine!=null)engine.shutdown();super.handleOnDestroy();}
}
