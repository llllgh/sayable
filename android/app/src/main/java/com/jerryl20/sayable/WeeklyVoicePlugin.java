package com.jerryl20.sayable;

import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Arrays;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.Call;
import okhttp3.Callback;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONObject;

@CapacitorPlugin(name = "WeeklyVoice")
public class WeeklyVoicePlugin extends Plugin {
    private static final int MAX_WAV_BYTES = 12_000_000;
    private static final int ASR_PACKET = 6400;
    private static final int MAX_PCM_BYTES = 59 * 32_000;
    private final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(35, TimeUnit.SECONDS)
        .callTimeout(45, TimeUnit.SECONDS).build();
    private final Map<String, Call> streams = new ConcurrentHashMap<>();
    // WAV downloads can stay healthy for minutes on a mobile connection.
    // Retain the idle read timeout and the byte limit, independently of streaming calls.
    private final OkHttpClient downloads = http.newBuilder().callTimeout(10, TimeUnit.MINUTES).build();
    private final Handler main = new Handler(Looper.getMainLooper());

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
        if (!wav.isFile()) { call.resolve(out); return; }
        try (java.io.RandomAccessFile file = new java.io.RandomAccessFile(wav,"r")) {
            long size = file.length();
            if (size >= 44 && size <= MAX_WAV_BYTES && file.readInt()==0x52494646
                && Integer.toUnsignedLong(Integer.reverseBytes(file.readInt()))+8 == size && file.readInt()==0x57415645)
                out.put("valid",true).put("size",size).put("uri",android.net.Uri.fromFile(wav).toString());
            call.resolve(out);
        } catch (IOException e) { call.reject("无法检查本机旁白"); }
    }

    @PluginMethod
    public void downloadNarration(PluginCall call) {
        String id = call.getString("id", "");
        HttpUrl url = HttpUrl.parse(call.getString("url", ""));
        if (!id.matches("[a-f0-9]{64}") || url == null || !url.isHttps() || url.port() != 443
            || !url.username().isEmpty() || !url.password().isEmpty()
            || !url.host().matches(".+\\.(bytepluses\\.com|volces\\.com|byteplus\\.com|doubaocdn\\.com)")) {
            call.reject("旁白服务没有提供有效的音频链接");
            return;
        }
        downloads.newCall(new Request.Builder().url(url).build()).enqueue(new Callback() {
            @Override
            public void onFailure(Call download, IOException error) {
                call.reject("旁白下载失败：" + error.getClass().getSimpleName());
            }

            @Override
            public void onResponse(Call download, Response response) {
                File target = null;
                try (Response reply = response) {
                    if (!reply.isSuccessful()) { call.reject("旁白下载失败：HTTP " + reply.code()); return; }
                    if (reply.body() == null) throw new IOException();
                    if (reply.body().contentLength() > MAX_WAV_BYTES) throw new IOException();
                    File directory = new File(getContext().getFilesDir(), "weekly-reading");
                    if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
                    target = File.createTempFile("download-", ".part", getContext().getCacheDir());
                    try (FileOutputStream file = new FileOutputStream(target)) {
                        byte[] header = reply.body().source().readByteArray(12);
                        if (header[0] != 'R' || header[1] != 'I' || header[2] != 'F' || header[3] != 'F'
                            || header[8] != 'W' || header[9] != 'A' || header[10] != 'V' || header[11] != 'E') throw new IOException();
                        file.write(header);
                        byte[] bytes = new byte[8192];
                        int length = header.length, read;
                        while ((read = reply.body().source().read(bytes)) != -1) {
                            length += read;
                            if (length > MAX_WAV_BYTES) throw new IOException();
                            file.write(bytes, 0, read);
                        }
                    }
                    File dest = new File(directory,id+".wav");
                    if (!target.renameTo(dest)) throw new IOException();
                    call.resolve(new JSObject().put("uri", android.net.Uri.fromFile(dest).toString()));
                } catch (Exception error) {
                    if (target != null) target.delete();
                    call.reject("旁白下载或音频解码失败，请重试");
                }
            }
        });
    }

    @PluginMethod
    public void verifyNarration(PluginCall call) {
        String key = call.getString("apiKey", "").trim();
        String encoded = call.getString("pcm", "");
        if (key.isEmpty() || encoded.isEmpty() || encoded.length() > MAX_PCM_BYTES * 4 / 3) {
            call.reject("缺少语音 Key 或旁白长度超出复核上限");
            return;
        }
        try {
            byte[] pcm = Base64.decode(encoded, Base64.DEFAULT);
            String host = global(call) ? "voice.ap-southeast-1.bytepluses.com" : "openspeech.bytedance.com";
            Request request = new Request.Builder().url("wss://" + host + "/api/v3/sauc/bigmodel_async")
                .header("X-Api-Key", key)
                .header("X-Api-Resource-Id", "volc.seedasr.sauc.duration")
                .header("X-Api-Request-Id", UUID.randomUUID().toString())
                .header("X-Api-Sequence", "-1")
                .header("X-Api-Connect-Id", UUID.randomUUID().toString()).build();
            AtomicBoolean settled = new AtomicBoolean(false);
            WebSocket socket = http.newWebSocket(request, new WebSocketListener() {
                private JSONObject latest;

                private void fail(WebSocket ws, String reason) {
                    fail(ws, reason, null);
                }

                private void fail(WebSocket ws, String reason, String code) {
                    if (!settled.compareAndSet(false, true)) return;
                    ws.cancel();
                    call.reject(reason, code);
                }

                @Override
                public void onOpen(WebSocket ws, Response response) {
                    try {
                        if (!ws.send(ByteString.of(CloudSpeechPlugin.buildFullRequest(true)))) throw new IOException();
                        for (int i = 0; i < pcm.length; i += ASR_PACKET) {
                            int end = Math.min(pcm.length, i + ASR_PACKET);
                            if (!ws.send(ByteString.of(CloudSpeechPlugin.buildAudioRequest(
                                Arrays.copyOfRange(pcm, i, end), end == pcm.length)))) throw new IOException();
                        }
                    } catch (Exception error) {
                        fail(ws, "旁白复核未能发送音频");
                    }
                }

                @Override
                public void onMessage(WebSocket ws, ByteString bytes) {
                    try {
                        CloudSpeechPlugin.SpeechFrame frame = CloudSpeechPlugin.decodeServerFrame(bytes.toByteArray());
                        if (frame.code != 0) { fail(ws, "旁白复核失败（" + frame.code + "）"); return; }
                        JSONObject result = frame.result == null ? null : frame.result.optJSONObject("result");
                        if (result != null && !result.optString("text", "").isEmpty()) latest = result;
                        if (!frame.last) return;
                        if (latest == null) { fail(ws, "旁白复核未返回转写"); return; }
                        if (settled.compareAndSet(false, true)) {
                            ws.close(1000, "complete");
                            call.resolve(JSObject.fromJSONObject(latest));
                        }
                    } catch (Exception error) {
                        fail(ws, "旁白复核结果无法读取");
                    }
                }

                @Override
                public void onFailure(WebSocket ws, Throwable error, Response response) {
                    if (response == null) fail(ws, "无法连接语音转写服务。请检查网络，再重试。");
                    else fail(ws, "无法连接语音转写服务", "HTTP_" + response.code());
                }

                @Override
                public void onClosed(WebSocket ws, int code, String reason) {
                    fail(ws, "旁白复核连接已关闭");
                }
            });
            main.postDelayed(() -> {
                if (!settled.compareAndSet(false, true)) return;
                socket.cancel();
                call.reject("旁白复核超时，请重试");
            }, 35_000);
        } catch (Exception error) {
            call.reject("无法开始旁白复核");
        }
    }

    @Override
    protected void handleOnDestroy() {
        streams.values().forEach(Call::cancel);
        http.dispatcher().cancelAll();
        super.handleOnDestroy();
    }
}
