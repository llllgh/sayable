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
    static boolean allowed(HttpUrl u){
        if(u==null||!u.isHttps()||u.port()!=443||!u.username().isEmpty()||!u.password().isEmpty())return false;
        return !isPrivateHost(u.host());
    }
    private static boolean isPrivateHost(String h){
        if(h==null||h.isEmpty())return true;
        h=h.toLowerCase(java.util.Locale.ROOT);
        if(h.endsWith("."))h=h.substring(0,h.length()-1);
        if(h.equals("localhost")||h.endsWith(".localhost")||h.endsWith(".local")||h.endsWith(".internal"))return true;
        if(h.contains(":"))return !h.matches("[23][0-9a-f]{3}:.*");
        if(!h.contains("."))return true;
        String[] parts=h.split("\\.");
        if(parts.length!=4)return false;
        int[] octets=new int[4];
        for(int i=0;i<4;i++){
            if(!parts[i].matches("\\d{1,3}"))return false;
            octets[i]=Integer.parseInt(parts[i]);
            if(octets[i]>255)return true;
        }
        int a=octets[0],b=octets[1];
        return a==0||a==10||a==127||a>=224
            ||(a==169&&b==254)||(a==172&&b>=16&&b<=31)||(a==192&&b==168);
    }
    @PluginMethod public void fetch(PluginCall call){pool.execute(()->{
        boolean page=call.getBoolean("page",false);
        File tmp=null;
        try {
            HttpUrl url=HttpUrl.parse(call.getString("url",""));
            for(int i=0;i<4;i++){
                if(!allowed(url))throw new IOException("不支持这个来源");
                Request req=new Request.Builder().url(url)
                    .header("User-Agent","Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Mobile Safari/537.36")
                    .header("Accept","text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
                    .header("Accept-Language","en-US,en;q=0.9").build();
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
                    if(page)call.resolve(new JSObject().put("html",html.toString("UTF-8")).put("url",url.toString()));
                    else{if(!tmp.renameTo(dest))throw new IOException("保存文件失败");call.resolve(new JSObject().put("bytes",count));}
                    return;
                }
            }
            throw new IOException("原站重定向过多");
        }catch(Exception e){call.reject("读取失败："+(e instanceof IOException?e.getMessage():"地址或资源无效"));}
        finally{if(tmp!=null)tmp.delete();}
    });}
    private ArticleWebPage current;
    @PluginMethod public void render(PluginCall call){getActivity().runOnUiThread(()->{
        if(current!=null)current.cancel();
        ArticleWebPage page=new ArticleWebPage(getActivity(),call,()->current=null);
        current=page;
        page.start();
    });}
    @PluginMethod public void cancelRender(PluginCall call){getActivity().runOnUiThread(()->{
        if(current!=null&&current.matches(call.getString("token","")))current.cancel();
        call.resolve();
    });}
    @Override protected void handleOnStop(){if(current!=null)current.cancel();super.handleOnStop();}
    @Override protected void handleOnDestroy(){if(current!=null)current.cancel();http.dispatcher().cancelAll();pool.shutdown();super.handleOnDestroy();}
}
