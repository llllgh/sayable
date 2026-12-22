package com.jerryl20.sayable;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.json.JSONObject;

@CapacitorPlugin(name = "WeeklyVoice")
public class WeeklyVoicePlugin extends Plugin {
    private final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(35, TimeUnit.SECONDS)
        .callTimeout(45, TimeUnit.SECONDS).build();
    private final Map<String, Call> streams = new ConcurrentHashMap<>();

    private static boolean global(PluginCall call) {
        return "global".equals(call.getString("region"));
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String key = call.getString("apiKey", "").trim();
        String id = call.getString("id", "");
        String text = call.getString("text", "").trim();
        if (key.isEmpty() || id.isEmpty() || text.isEmpty() || text.length() > 550) {
            call.reject("请检查语音 Key 和朗读内容");
            return;
        }
        try {
            boolean overseas = global(call);
            String host = overseas ? "voice.ap-southeast-1.bytepluses.com" : "voice.cn-beijing.volces.com";
            String voice = overseas ? "multi_male_ryan_v3_uranus_bigtts" : "multi_male_jamie_v3_uranus_bigtts";
            JSONObject body = new JSONObject().put("text", text)
                .put("model_id", overseas ? "dola-seed-tts-3.0" : "doubao-seed-tts-3.0")
                .put("language_code", "en")
                .put("output_format", new JSONObject().put("format", "pcm").put("sample_rate", 24_000));
            Request request = new Request.Builder()
                .url("https://" + host + "/api/v3/text-to-speech/" + voice + "/streaming")
                .header("X-Api-Key", key)
                .post(RequestBody.create(body.toString(), MediaType.get("application/json")))
                .build();
            Call stream = http.newCall(request);
            if (streams.putIfAbsent(id, stream) != null) {
                call.reject("朗读请求正在进行");
                return;
            }
            stream.enqueue(new Callback() {
                @Override
                public void onFailure(Call requestCall, IOException error) {
                    streams.remove(id, requestCall);
                    call.reject(requestCall.isCanceled() ? "朗读已停止" : "TTS 3.0 连接失败");
                }

                @Override
                public void onResponse(Call requestCall, Response response) {
                    try (Response reply = response) {
                        if (!reply.isSuccessful() || reply.body() == null) {
                            call.reject("TTS 3.0 请求失败", "HTTP_" + reply.code());
                            return;
                        }
                        boolean finalEvent = false;
                        boolean audio = false;
                        String line;
                        while (!requestCall.isCanceled() && (line = reply.body().source().readUtf8Line()) != null) {
                            if (line.trim().isEmpty()) continue;
                            JSONObject event = new JSONObject(line);
                            switch (event.optString("event")) {
                                case "error": throw new IOException("TTS error");
                                case "final": finalEvent = true; break;
                                case "audio":
                                    String data = event.optString("audio", "");
                                    if (data.isEmpty()) break;
                                    audio = true;
                                    notifyListeners("chunk", new JSObject().put("id", id).put("audio", data));
                                    break;
                                default: break;
                            }
                        }
                        if (!audio || !finalEvent || requestCall.isCanceled()) throw new IOException("TTS incomplete");
                        call.resolve();
                    } catch (Exception error) {
                        call.reject(requestCall.isCanceled() ? "朗读已停止" : "TTS 3.0 音频未完整返回");
                    } finally {
                        streams.remove(id, requestCall);
                    }
                }
            });
        } catch (Exception error) {
            call.reject("无法启动 TTS 3.0");
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Call stream = streams.get(call.getString("id", ""));
        if (stream != null) stream.cancel();
        call.resolve();
    }

    @PluginMethod
    public void inspectNarration(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.matches("[a-f0-9]{64}")) { call.reject("无效的段落"); return; }
        File wav = new File(new File(getContext().getFilesDir(),"weekly-reading"), id+".wav");
        JSObject out = new JSObject().put("valid",false);
        if (NarrationNetwork.validWave(wav))
            out.put("valid",true).put("size",wav.length()).put("uri",android.net.Uri.fromFile(wav).toString());
        call.resolve(out);
    }

    @PluginMethod
    public void downloadNarration(PluginCall call) {
        String id = call.getString("id", "");
        HttpUrl url = NarrationNetwork.audioUrl(call.getString("url", ""));
        if (!id.matches("[a-f0-9]{64}") || url == null) {
            call.reject("旁白服务没有提供有效的音频链接"); return;
        }
        NarrationNetwork.DOWNLOAD_WORK.execute(() -> {
            try {
                File wav = NarrationNetwork.download(getContext(), id, url);
                call.resolve(new JSObject().put("uri", android.net.Uri.fromFile(wav).toString()));
            } catch (NarrationNetwork.Failure e) { call.reject(e.getMessage(), e.code); }
              catch (Exception e) { call.reject("旁白下载失败：" + e.getClass().getSimpleName()); }
        });
    }

    @PluginMethod
    public void verifyNarration(PluginCall call) {
        String key = call.getString("apiKey", "").trim();
        String encoded = call.getString("pcm", "");
        if (key.isEmpty() || encoded.isEmpty() || encoded.length() > (NarrationNetwork.MAX_PCM_BYTES + 2) * 4 / 3) {
            call.reject("缺少语音 Key 或旁白长度超出复核上限"); return;
        }
        try {
            NarrationNetwork.verify(key, global(call), Base64.decode(encoded, Base64.DEFAULT)).whenComplete((result, error) -> {
                if (error instanceof NarrationNetwork.Failure) {
                    NarrationNetwork.Failure failure = (NarrationNetwork.Failure) error;
                    call.reject(failure.getMessage(), failure.code);
                } else if (error != null) call.reject("旁白复核结果无法读取");
                else {
                    try { call.resolve(JSObject.fromJSONObject(result)); }
                    catch (Exception e) { call.reject("旁白复核结果无法读取"); }
                }
            });
        } catch (Exception e) { call.reject("无法开始旁白复核"); }
    }

    @Override
    protected void handleOnDestroy() {
        streams.values().forEach(Call::cancel);
        http.dispatcher().cancelAll();
        super.handleOnDestroy();
    }
}
