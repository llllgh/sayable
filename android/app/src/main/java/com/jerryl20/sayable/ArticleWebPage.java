package com.jerryl20.sayable;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.*;
import android.widget.*;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import okhttp3.HttpUrl;
import org.json.JSONObject;
import java.io.*;

/** One bounded import on the UI thread. No Capacitor bridge, shared app origin or app storage. */
final class ArticleWebPage {
    private final Activity activity;
    private final PluginCall call;
    private final Runnable finished;
    private final Handler handler=new Handler(Looper.getMainLooper());
    private final boolean manual;
    private WebView web;
    private Dialog dialog;
    private TextView origin;
    private String script,lastStamp="";
    private boolean done;

    ArticleWebPage(Activity activity,PluginCall call,Runnable finished){
        this.activity=activity; this.call=call; this.finished=finished;
        manual=call.getBoolean("manual",false);
    }
    boolean matches(String token){return token.equals(call.getString("token"));}
    void cancel(){fail("已取消打开原文","CANCELLED");}
    private static boolean allowed(String url){return url!=null&&ReadingSourcePlugin.allowed(HttpUrl.parse(url));}

    void start(){
        String url=call.getString("url","");
        if(!allowed(url)){fail("只支持公开 HTTPS 文章链接","SOURCE");return;}
        if(!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)){
            fail("系统 WebView 版本较旧，请更新后重试，或粘贴正文。","UNAVAILABLE");return;
        }
        try(BufferedReader reader=new BufferedReader(new InputStreamReader(activity.getAssets().open("article-page.js"),"UTF-8"))){
            StringBuilder js=new StringBuilder(); String line;
            while((line=reader.readLine())!=null)js.append(line).append('\n');
            script=js.toString();
            web=new WebView(activity);
            WebViewCompat.setProfile(web,"LocueArticleWeb");
            WebSettings settings=web.getSettings();
            settings.setAllowFileAccess(false); settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setGeolocationEnabled(false); settings.setJavaScriptCanOpenWindowsAutomatically(false);
            settings.setSupportMultipleWindows(false); settings.setMediaPlaybackRequiresUserGesture(true);
            settings.setDomStorageEnabled(true); settings.setJavaScriptEnabled(true);
            if(Build.VERSION.SDK_INT>=26)web.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            web.setWebViewClient(new WebViewClient(){
                @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){return !allowed(r.getUrl().toString());}
                @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){
                    if(allowed(r.getUrl().toString()))return null;
                    return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",null,new ByteArrayInputStream(new byte[0]));
                }
                @Override public void onPageStarted(WebView v,String page,android.graphics.Bitmap icon){
                    lastStamp="";
                    if(!allowed(page)){fail("不支持这个来源","SOURCE");return;}
                    if(origin!=null)origin.setText(HttpUrl.get(page).host());
                }
                @Override public void onReceivedError(WebView v,WebResourceRequest r,WebResourceError error){
                    if(r.isForMainFrame()&&!done)fail("原网页未能加载，请检查网络或粘贴正文。","NETWORK");
                }
                @Override public void onReceivedHttpError(WebView v,WebResourceRequest r,WebResourceResponse res){
                    if(r.isForMainFrame())fail("原站返回 HTTP "+res.getStatusCode()+"，可直接粘贴正文。","HTTP");
                }
                @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail detail){
                    fail("原网页已关闭，请重试或粘贴正文。","RENDERER");return true;
                }
            });
            if(manual)showDialog(); else{
                ViewGroup content=activity.findViewById(android.R.id.content);
                web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                web.setFocusable(false);
                content.addView(web,0,new ViewGroup.LayoutParams(-1,-1));
            }
            web.loadUrl(url);
            // This deadline also covers a main document that never finishes loading.
            handler.postDelayed(()->fail(manual?"原文打开时间已结束，可重新打开。":"未能自动读取，可打开原文或直接粘贴正文。","OPEN_ORIGINAL"),manual?180000:12000);
            if(!manual)handler.postDelayed(()->sample(false),450);
        }catch(Exception error){fail("无法打开原网页，可直接粘贴正文。","UNAVAILABLE");}
    }
    private void showDialog(){
        dialog=new Dialog(activity);
        dialog.requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        LinearLayout layout=new LinearLayout(activity);layout.setOrientation(LinearLayout.VERTICAL);layout.setBackgroundColor(Color.WHITE);
        LinearLayout bar=new LinearLayout(activity);bar.setGravity(android.view.Gravity.CENTER_VERTICAL);
        Button close=new Button(activity);close.setText("取消");close.setOnClickListener(v->cancel());bar.addView(close);
        origin=new TextView(activity);origin.setSingleLine();origin.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        bar.addView(origin,new LinearLayout.LayoutParams(0,-2,1));
        Button take=new Button(activity);take.setText("导入当前页面");take.setOnClickListener(v->sample(true));bar.addView(take);
        layout.addView(bar);layout.addView(web,new LinearLayout.LayoutParams(-1,0,1));
        dialog.setContentView(layout);dialog.setOnCancelListener(d->cancel());dialog.show();
        dialog.getWindow().setLayout(WindowManager.LayoutParams.MATCH_PARENT,WindowManager.LayoutParams.MATCH_PARENT);
    }
    private void sample(boolean capture){
        if(done)return;
        web.evaluateJavascript("("+script+")("+capture+")",value->{
            if(done)return;
            JSONObject result;
            try{result=new JSONObject(value);}catch(Exception e){result=new JSONObject();}
            if(result.optBoolean("dialog")){
                if(manual){Toast.makeText(activity,"请先处理网页提示，再点导入。",Toast.LENGTH_SHORT).show();return;}
                fail("原网页需要确认，可打开后导入。","OPEN_ORIGINAL");return;
            }
            if(capture){
                String html=result.optString("html"),url=result.optString("url");
                if(result.optBoolean("large")){fail("网页过大，请复制所需正文。","LIMIT");return;}
                if(!html.isEmpty()&&allowed(url)&&url.equals(web.getUrl())){
                    close();call.resolve(new JSObject().put("html",html).put("url",url));return;
                }
                if(manual){Toast.makeText(activity,"请等待正文显示后再导入。",Toast.LENGTH_SHORT).show();return;}
            }else if(result.optBoolean("ready")){
                String stamp=result.optString("stamp");
                if(stamp.equals(lastStamp)){sample(true);return;}
                lastStamp=stamp;
            }else lastStamp="";
            handler.postDelayed(()->sample(false),500);
        });
    }
    private void fail(String message,String code){if(done)return;close();call.reject(message,code);}
    private void close(){
        done=true;handler.removeCallbacksAndMessages(null);
        if(dialog!=null){dialog.setOnCancelListener(null);dialog.dismiss();}
        if(web!=null){
            if(web.getParent() instanceof ViewGroup)((ViewGroup)web.getParent()).removeView(web);
            web.destroy();web=null;
        }
        finished.run();
    }
}
