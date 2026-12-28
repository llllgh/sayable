package com.jerryl20.sayable;

import android.Manifest;
import android.os.Build;
import android.util.AtomicFile;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;

@CapacitorPlugin(name="NarrationPrepare",permissions={@Permission(alias="notifications",strings={Manifest.permission.POST_NOTIFICATIONS})})
public class NarrationPreparePlugin extends Plugin {
    @PluginMethod public void start(PluginCall call){
        if(!call.getBoolean("automatic",false) && Build.VERSION.SDK_INT>=33 && getPermissionState("notifications")==PermissionState.PROMPT)
            requestPermissionForAlias("notifications",call,"notificationPermission");
        else launch(call);
    }
    @PermissionCallback private void notificationPermission(PluginCall call){ launch(call); }

    private void launch(PluginCall call){
        try {
            call.resolve(JSObject.fromJSONObject(NarrationPrepareService.start(getContext(),call.getString("article",""),
                call.getArray("rows"),call.getString("region",""),call.getString("model",""),
                call.getString("arkKey",""),call.getString("speechKey",""))));
        } catch(Exception e){ call.reject(e instanceof java.io.IOException?e.getMessage():"无法开始旁白准备"); }
    }

    @PluginMethod public void status(PluginCall call){
        try{call.resolve(JSObject.fromJSONObject(NarrationPrepareService.status(getContext())));}
        catch(Exception e){call.reject("无法读取后台准备状态");}
    }

    @PluginMethod public void pause(PluginCall call){
        NarrationPrepareService.pause(getContext(),call.getString("id",""));
        call.resolve();
    }

    @PluginMethod public void pending(PluginCall call){
        String id=call.getString("id","");
        if(!id.matches("[a-f0-9]{64}")){call.reject("无效的段落");return;}
        call.resolve(new JSObject().put("pending",NarrationPrepareService.hasUnfinished(getContext(),id)));
    }

    @PluginMethod public void resetPending(PluginCall call){
        String id=call.getString("id","");
        if(!id.matches("[a-f0-9]{64}")||NarrationPrepareService.running()){call.reject("无法重置旁白记录");return;}
        new AtomicFile(new java.io.File(getContext().getFilesDir(),"narration-pending/"+id+".json")).delete();
        call.resolve();
    }
}
