package com.jerryl20.sayable;

import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import okhttp3.*;

@CapacitorPlugin(name="ReadingSource")
public class ReadingSourcePlugin extends Plugin {
    private final ExecutorService pool=Executors.newFixedThreadPool(3);
    private final OkHttpClient http=new OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .connectTimeout(15,TimeUnit.SECONDS).readTimeout(40,TimeUnit.SECONDS).callTimeout(3,TimeUnit.MINUTES).build();
    private static boolean allowed(HttpUrl u,boolean page){
        if(u==null||!u.isHttps()||u.port()!=443||!u.username().isEmpty()||!u.password().isEmpty())return false;
        String h=u.host(), p=u.encodedPath();
        if(page)return h.equals("developers.openai.com")&&p.startsWith("/cookbook/examples/")||h.equals("www.anthropic.com")&&p.startsWith("/research/");
        return h.equals("assets.claude.com")||h.equals("developers.openai.com")&&p.startsWith("/cookbook/assets/")||h.equals("www.anthropic.com")&&p.startsWith("/images/");
    }
    @PluginMethod public void fetch(PluginCall call){pool.execute(()->{
        boolean page=call.getBoolean("page",false);
        File tmp=null;
        try {
            HttpUrl url=HttpUrl.parse(call.getString("url",""));
            for(int i=0;i<4;i++){
                if(!allowed(url,page))throw new IOException("不支持这个来源");
                Request req=new Request.Builder().url(url).header("User-Agent","Mozilla/5.0 (Linux; Android) AppleWebKit/537.36 Chrome/132.0 Mobile Safari/537.36").build();
                try(Response res=http.newCall(req).execute()){
                    if(res.isRedirect()){String loc=res.header("Location");url=loc==null?null:url.resolve(loc);continue;}
                    if(!res.isSuccessful()||res.body()==null)throw new IOException("原站返回 HTTP "+res.code());
                    String type=res.header("Content-Type","").split(";")[0].trim().toLowerCase(java.util.Locale.ROOT);
                    long limit=page?6_000_000L:Math.min(64_000_000L,call.getInt("limit",0));
                    if(res.body().contentLength()>limit)throw new IOException("资源超过下载上限");
                    String kind=call.getString("kind","");
                    if(page?!type.equals("text/html"):!(type.startsWith(kind+"/")&&kind.matches("image|audio|video")&&!type.contains("svg")||type.equals("application/octet-stream")&&kind.matches("audio|video")))throw new IOException("原站返回了不支持的内容类型");
                    File dest=null; ByteArrayOutputStream html=new ByteArrayOutputStream();
                    if(!page){
                        String book=call.getString("book",""),name=call.getString("name","");
                        if(!book.matches("[a-f0-9]{64}")||!name.matches("[a-f0-9]{64}\\.(png|jpe?g|webp|gif|avif|wav|mp3|m4a|ogg|mp4|webm)"))throw new IOException("无效的资源标识");
                        File dir=new File(getContext().getFilesDir(),"reading-original/"+book);
                        if(!dir.isDirectory()&&!dir.mkdirs()&&!dir.isDirectory())throw new IOException("无法创建存储目录");
                        dest=new File(dir,name);
                        if(dest.isFile()&&dest.length()>0){call.resolve(new JSObject().put("bytes",dest.length()));return;}
                        tmp=File.createTempFile("asset-", ".part",dir);
                    }
                    long count=0;
                    try(OutputStream out=page?html:new FileOutputStream(tmp);InputStream in=res.body().byteStream()){
                        byte[] buf=new byte[32768];int n;
                        while((n=in.read(buf))!=-1){count+=n;if(count>limit)throw new IOException("资源超过下载上限");out.write(buf,0,n);}
                    }
                    if(count==0)throw new IOException("原站返回空内容");
                    if(page)call.resolve(new JSObject().put("html",html.toString("UTF-8")));
                    else{if(!tmp.renameTo(dest))throw new IOException("保存文件失败");call.resolve(new JSObject().put("bytes",count));}
                    return;
                }
            }
            throw new IOException("原站重定向过多");
        }catch(Exception e){call.reject("读取失败："+(e instanceof IOException?e.getMessage():"地址或资源无效"));}
        finally{if(tmp!=null)tmp.delete();}
    });}
    @Override protected void handleOnDestroy(){http.dispatcher().cancelAll();pool.shutdown();super.handleOnDestroy();}
}
