package com.jerryl20.sayable;

import android.app.*;
import android.content.*;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.*;
import android.util.AtomicFile;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;
import okhttp3.*;
import org.json.*;

public class NarrationPrepareService extends Service {
    private static final String CHANNEL="reading-preparation", PAUSE="locue.narration.pause";
    private static final int NOTIFICATION=429;
    private static final ExecutorService WORK=Executors.newSingleThreadExecutor();
    private static final OkHttpClient GENERATOR=new OkHttpClient.Builder()
        .connectTimeout(10,TimeUnit.SECONDS).readTimeout(150,TimeUnit.SECONDS).callTimeout(165,TimeUnit.SECONDS)
        .retryOnConnectionFailure(false).followRedirects(false).followSslRedirects(false).build();
    private static volatile Job job;
    private PowerManager.WakeLock wake;

    static final class Job {
        final JSONArray rows;
        final String article, region, model, arkKey, speechKey;
        volatile boolean pause;
        final JSONObject state;
        Job(String article, JSONArray rows, String region, String model, String arkKey, String speechKey) throws JSONException {
            this.article=article;this.rows=rows;this.region=region;this.model=model;this.arkKey=arkKey;this.speechKey=speechKey;
            JSONArray indices=new JSONArray();
            for(int i=0;i<rows.length();i++) indices.put(rows.getJSONObject(i).getInt("index"));
            state=new JSONObject().put("article",article).put("total",rows.length()).put("done",0).put("failed",0)
                .put("indices",indices).put("accent",rows.getJSONObject(0).optString("accent","us"))
                .put("voice",rows.getJSONObject(0).optString("voice",""))
                .put("narration",0).put("verify",0).put("id",java.util.UUID.randomUUID().toString())
                .put("phase","running").put("message","正在准备旁白");
        }
    }

    static synchronized JSONObject start(Context c, String article, JSONArray rows, String region, String model, String ark, String speech) throws Exception {
        if(job!=null)throw new IOException("已有旁白准备任务在运行");
        if(!article.matches("[a-f0-9]{64}") || rows==null || rows.length()==0 || rows.length()>2000 || speech.isEmpty()
            || model.isEmpty() || !("cn".equals(region)||"global".equals(region))) throw new IOException("请检查所选段落和模型与语音配置");
        String firstAccent=rows.getJSONObject(0).optString("accent","us");
        String firstVoice=rows.getJSONObject(0).optString("voice","");
        for(int i=0;i<rows.length();i++){
            JSONObject row=rows.getJSONObject(i);
            String text=row.getString("text");
            String accent=row.optString("accent","us");
            String voice=row.optString("voice","");
            boolean voiceValid="in".equals(accent) ? voice.matches("in|in2|in3") : voice.isEmpty();
            if(!accent.matches("us|gb|au|sg|ja|ko|in") || !accent.equals(firstAccent)
                || !voice.equals(firstVoice) || !voiceValid)
                throw new IOException("旁白口音不一致");
            String prompt=row.getString("prompt");
            if(prompt.length()>text.length()+600 || !prompt.endsWith("\n\n"+text))throw new IOException("旁白内容与原文不一致");
            String voiceSuffix="in".equals(accent) && !"in".equals(voice) && !voice.isEmpty() ? ":"+voice : "";
            String identity="us".equals(accent)?text:"locue-narration-v1:"+accent+voiceSuffix+"\n"+text;
            byte[] digest=MessageDigest.getInstance("SHA-256").digest(identity.getBytes(StandardCharsets.UTF_8));
            StringBuilder id=new StringBuilder();
            for(byte b:digest) id.append(Character.forDigit((b&255)>>4,16)).append(Character.forDigit(b&15,16));
            if(!id.toString().equals(row.getString("id")) || text.trim().isEmpty() || text.length()>1200 || text.trim().split("\\s+").length>115
                || row.getJSONArray("sentences").length()==0 || row.getInt("index")<0) throw new IOException("选中的段落无法准备");
        }
        Job next=new Job(article,rows,region,model,ark,speech);
        write(stateFile(c), next.state);
        job=next;
        try { ContextCompat.startForegroundService(c,new Intent(c,NarrationPrepareService.class)); }
        catch(Exception e){ job=null; update(c,next,"paused","请在应用打开时启动旁白准备"); throw new IOException("请在应用打开时启动旁白准备"); }
        return new JSONObject(next.state.toString());
    }

    static synchronized JSONObject status(Context c) throws Exception {
        if(job!=null)return new JSONObject(job.state.toString());
        JSONObject s=read(stateFile(c));
        if("running".equals(s.optString("phase")) || "pausing".equals(s.optString("phase")))
            s.put("phase","paused").put("message","后台任务已中断。继续时会跳过已完成的段落。");
        return s;
    }

    static synchronized boolean running(){return job!=null;}
    static synchronized void pause(Context c, String id) {
        if(job==null || !id.equals(job.state.optString("id")))return;
        job.pause=true;update(c,job,"pausing","正在完成当前段，随后暂停");
    }

    static boolean hasUnfinished(Context c,String id) {
        return pendingFile(c,id).isFile();
    }

    private static File stateFile(Context c){return new File(c.getFilesDir(),"narration-preparation.json");}
    private static File pendingFile(Context c,String id){return new File(c.getFilesDir(),"narration-pending/"+id+".json");}
    static JSONObject read(File f) throws IOException, JSONException {
        AtomicFile a=new AtomicFile(f);
        try{return new JSONObject(new String(a.readFully(),StandardCharsets.UTF_8));}
        catch(FileNotFoundException e){if(!f.exists())return new JSONObject();throw e;}
    }
    static void write(File f,JSONObject value) throws IOException {
        AtomicFile a=new AtomicFile(f);FileOutputStream out=a.startWrite();
        try{out.write(value.toString().getBytes(StandardCharsets.UTF_8));a.finishWrite(out);}
        catch(IOException e){a.failWrite(out);throw e;}
    }
    private static synchronized void update(Context c,Job j,String phase,String message){
        if(j.pause&&"running".equals(phase))return;
        try{j.state.put("phase",phase).put("message",message);write(stateFile(c),j.state);}
        catch(Exception e){ /* Per-recording files remain authoritative. */ }
    }
    private static synchronized void count(Context c,Job j,String key) throws Exception {
        j.state.put(key,j.state.optInt(key)+1); write(stateFile(c),j.state);
    }

    @Override public IBinder onBind(Intent intent){return null;}

    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null && PAUSE.equals(intent.getAction())){
            pause(this,intent.getStringExtra("job"));
            Job current=job;
            if(current!=null)show(current);
            else stopSelf();
            return START_NOT_STICKY;
        }
        Job current=job;
        if(current==null){stopSelf(startId);return START_NOT_STICKY;}
        NotificationManager nm=getSystemService(NotificationManager.class);
        if(Build.VERSION.SDK_INT>=26)nm.createNotificationChannel(new NotificationChannel(CHANNEL,"旁白准备",NotificationManager.IMPORTANCE_LOW));
        startForeground(NOTIFICATION,notification(current));
        wake=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"Locue:Narration");
        // Renew with each segment. Limit held time even if a platform call stalls.
        wake.acquire(TimeUnit.MINUTES.toMillis(15));
        WORK.execute(()->run(current));
        return START_NOT_STICKY;
    }

    private synchronized void renewWake(){
        if(wake==null)return;
        if(wake.isHeld())wake.release();
        wake.acquire(TimeUnit.MINUTES.toMillis(15));
    }

    @Override public void onDestroy(){
        Job current=job;
        if(current!=null)current.pause=true;
        releaseWake();
        super.onDestroy();
    }

    @Override public void onTimeout(int startId,int fgsType){
        if(job!=null)job.pause=true;
        stopSelf();
    }

    private synchronized void releaseWake(){if(wake!=null && wake.isHeld())wake.release();wake=null;}

    private Notification notification(Job j){
        int total=j.rows.length(), done, failed;
        String message,id;
        synchronized(NarrationPrepareService.class){
            done=j.state.optInt("done");failed=j.state.optInt("failed");
            message=j.state.optString("message");id=j.state.optString("id");
        }
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent pause=PendingIntent.getService(this,1,new Intent(this,NarrationPrepareService.class).setAction(PAUSE).putExtra("job",id),
            PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b=new NotificationCompat.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("旁白准备 · "+done+" / "+total+(failed>0?" · 未通过 "+failed:""))
            .setContentText(message).setOngoing(true).setOnlyAlertOnce(true).setProgress(total,done+failed,false)
            .setContentIntent(open).setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        if(!j.pause)b.addAction(0,"暂停",pause);
        return b.build();
    }

    private void show(Job j){getSystemService(NotificationManager.class).notify(NOTIFICATION,notification(j));}

    private void run(Job j){
        String phase="done",message="所选旁白已准备好";
        int index=-1;
        try {
            for(int i=0;i<j.rows.length()&&!j.pause;i++){
                JSONObject row=j.rows.getJSONObject(i);index=row.getInt("index")+1;renewWake();
                update(this,j,"running","正在准备第 "+index+" 段");show(j);
                if(j.pause)break;
                count(this,j,prepare(j,row)?"done":"failed");
            }
            if(j.state.optInt("failed")>0)message="有 "+j.state.optInt("failed")+" 段旁白未通过核对，可在应用中查看";
            if(j.pause){phase="paused";message="旁白准备已暂停，已完成的段落会保留";}
        } catch(NarrationNetwork.Failure e){
            phase="error";message=(index>0?"第 "+index+" 段：":"")+e.getMessage();
            if("REPLACE".equals(e.code)) synchronized(NarrationPrepareService.class){
                try{j.state.put("retryIndex",index-1);}catch(JSONException ignored){}
            }
        }
          catch(Exception e){phase="error";message=(index>0?"第 "+index+" 段：":"")+"准备中断，已保存的录音会保留";}
        final String finalPhase=phase, finalMessage=message;
        new Handler(Looper.getMainLooper()).post(()->{
            releaseWake();
            synchronized(NarrationPrepareService.class){
                update(this,j,finalPhase,finalMessage);if(job==j)job=null;
            }
            stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
        });
    }

    private boolean prepare(Job j,JSONObject row) throws Exception {
        String id=row.getString("id"),text=row.getString("text");
        File directory=new File(getFilesDir(),"weekly-reading"), wav=new File(directory,id+".wav"), meta=new File(directory,id+".json");
        File pending=pendingFile(this,id);
        if(NarrationNetwork.validWave(wav)){
            JSONObject existing=read(meta);
            double duration=existing.optDouble("duration");
            if(id.equals(existing.optString("id")) && !existing.optBoolean("rejected") && duration>0 && duration<=59
                && (!existing.has("bytes")||existing.optLong("bytes")==wav.length()))return true;
            new AtomicFile(pending).delete();
        } else {
            if(row.optBoolean("verifyOnly"))throw failure("本机录音已不可用；未提交新的生成请求");
            JSONObject checkpoint=read(pending);
            HttpUrl url=NarrationNetwork.audioUrl(checkpoint.optString("url"));
            if(url==null){
                if(checkpoint.has("submitted"))throw new NarrationNetwork.Failure("上次生成结果未知，未重复提交。请先核对用量。","REPLACE");
                if(j.arkKey.isEmpty())throw failure("请先在模型与语音配置填写方舟 Key");
                requireNetwork();
                write(pending,new JSONObject().put("submitted",true));
                count(this,j,"narration");
                try{url=generate(j,row.getString("prompt"));}
                catch(NarrationNetwork.Failure e){
                    if(e.code!=null && e.code.matches("HTTP_(400|401|403|404|422|429)"))new AtomicFile(pending).delete();
                    if(e.code==null || !e.code.matches("HTTP_(400|401|403|404|422|429)"))
                        throw new NarrationNetwork.Failure(e.getMessage(),"REPLACE");
                    throw e;
                }
                write(pending,new JSONObject().put("submitted",true).put("url",url.toString()));
            }
            requireNetwork();
            new AtomicFile(meta).delete();
            try{
                try{NarrationNetwork.download(this,id,url);}
                catch(java.net.SocketTimeoutException timeout){
                    requireNetwork();
                    NarrationNetwork.download(this,id,url); // Retry only the same signed download, never generation.
                }
            }
            catch(NarrationNetwork.Failure e){
                if("HTTP_403".equals(e.code)||"HTTP_404".equals(e.code)||"HTTP_410".equals(e.code))
                    throw new NarrationNetwork.Failure("已生成的下载链接不可用，未重新提交生成","REPLACE");
                throw e;
            } catch(IOException e){throw failure("下载未完成（"+e.getClass().getSimpleName()+"），继续准备会尝试同一下载链接");}
            new AtomicFile(pending).delete();
        }
        NarrationAudio audio;
        try{audio=NarrationAudio.read(wav);}
        catch(IOException e){throw failure(e.getMessage());}
        requireNetwork();
        count(this,j,"verify");
        JSONObject result;
        try{result=NarrationNetwork.verify(j.speechKey,"global".equals(j.region),audio.pcm).get(38,TimeUnit.SECONDS);}
        catch(java.util.concurrent.ExecutionException e){
            if(e.getCause() instanceof NarrationNetwork.Failure)throw (NarrationNetwork.Failure)e.getCause();
            throw failure("转写未完成，录音已保留");
        }
        JSONArray cuts=NarrationAudio.cuts(text,row.getJSONArray("sentences"),audio.duration,result);
        JSONObject metadata=new JSONObject().put("id",id).put("bytes",wav.length());
        if(cuts==null)metadata.put("rejected",true);
        else metadata.put("duration",audio.duration).put("cuts",cuts).put("cutVersion",2);
        write(meta,metadata);
        return cuts!=null;
    }

    private void requireNetwork() throws NarrationNetwork.Failure {
        ConnectivityManager manager=getSystemService(ConnectivityManager.class);
        NetworkCapabilities network=manager.getNetworkCapabilities(manager.getActiveNetwork());
        if(network==null || !network.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
            throw failure("当前未联网，恢复网络后可继续准备");
    }

    private static NarrationNetwork.Failure failure(String message){return new NarrationNetwork.Failure(message,null);}
    private static HttpUrl generate(Job j,String prompt) throws Exception {
        String base="global".equals(j.region)?"https://ark.ap-southeast.bytepluses.com":"https://ark.cn-beijing.volces.com";
        JSONObject body=new JSONObject().put("model",j.model).put("content",new JSONArray().put(new JSONObject().put("type","text")
            .put("text",prompt)))
            .put("output_format","wav").put("audio_config",new JSONObject().put("sample_rate",44100));
        Request request=new Request.Builder().url(base+"/api/v3/contents/generations").header("Authorization","Bearer "+j.arkKey)
            .post(RequestBody.create(body.toString(),MediaType.get("application/json"))).build();
        try(Response response=GENERATOR.newCall(request).execute()){
            if(!response.isSuccessful())throw new NarrationNetwork.Failure("方舟生成请求失败（HTTP "+response.code()+"）","HTTP_"+response.code());
            if(response.body()==null)throw failure("方舟没有返回录音，本次不会重复提交");
            HttpUrl url=findUrl(new JSONObject(response.body().string()).opt("content"));
            if(url==null)throw failure("方舟未返回可下载的录音，本次不会重复提交");
            return url;
        } catch(NarrationNetwork.Failure e){throw e;}
          catch(Exception e){throw failure("生成结果未知，未重复提交。请核对用量后再手动重试。");}
    }

    private static HttpUrl findUrl(Object value){
        if(value instanceof String)return NarrationNetwork.audioUrl((String)value);
        if(value instanceof JSONArray){
            JSONArray array=(JSONArray)value;
            for(int i=0;i<array.length();i++){HttpUrl url=findUrl(array.opt(i));if(url!=null)return url;}
        } else if(value instanceof JSONObject){
            JSONObject o=(JSONObject)value;
            for(java.util.Iterator<String> keys=o.keys();keys.hasNext();){HttpUrl url=findUrl(o.opt(keys.next()));if(url!=null)return url;}
        }
        return null;
    }
}
