package com.jerryl20.sayable;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONObject;

// No Activity or WebView ownership; usable by both the plugin and the service.
final class NarrationNetwork {
    static final int MAX_WAV_BYTES = 12_000_000;
    static final int MAX_PCM_BYTES = 59 * 32_000;
    static final java.util.concurrent.ExecutorService DOWNLOAD_WORK = java.util.concurrent.Executors.newSingleThreadExecutor();
    private static final int ASR_PACKET = 6400;
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(10, TimeUnit.SECONDS).readTimeout(35, TimeUnit.SECONDS).build();
    private static final OkHttpClient DOWNLOADS = HTTP.newBuilder().callTimeout(10, TimeUnit.MINUTES).build();
    static final class Failure extends IOException {
        final String code;
        Failure(String message, String code) { super(message); this.code = code; }
    }

    static boolean validWave(File wav) {
        if (!wav.isFile()) return false;
        try (RandomAccessFile file = new RandomAccessFile(wav, "r")) {
            long size = file.length();
            return size >= 44 && size <= MAX_WAV_BYTES && file.readInt()==0x52494646
                && Integer.toUnsignedLong(Integer.reverseBytes(file.readInt()))+8 == size && file.readInt()==0x57415645;
        } catch (IOException e) { return false; }
    }

    static HttpUrl audioUrl(String value) {
        HttpUrl url = HttpUrl.parse(value);
        return url != null && url.isHttps() && url.port() == 443 && url.username().isEmpty() && url.password().isEmpty()
            && url.host().matches(".+\\.(bytepluses\\.com|volces\\.com|byteplus\\.com|doubaocdn\\.com)") ? url : null;
    }

    static File download(Context context, String id, HttpUrl url) throws IOException {
        File directory = new File(context.getFilesDir(), "weekly-reading");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("无法保存旁白");
        File target = File.createTempFile("download-", ".part", context.getCacheDir());
        try (Response reply = DOWNLOADS.newCall(new Request.Builder().url(url).build()).execute()) {
            if (!reply.isSuccessful()) throw new Failure("旁白下载失败：HTTP " + reply.code(), "HTTP_" + reply.code());
            if (reply.body() == null || reply.body().contentLength() > MAX_WAV_BYTES) throw new IOException("旁白下载或文件校验失败");
            try (FileOutputStream file = new FileOutputStream(target)) {
                byte[] buffer = new byte[8192];
                int read, length = 0;
                while ((read = reply.body().source().read(buffer)) != -1) {
                    length += read;
                    if (length > MAX_WAV_BYTES) throw new IOException("旁白文件过大");
                    file.write(buffer, 0, read);
                }
            }
            File dest = new File(directory, id+".wav");
            if (!validWave(target) || !target.renameTo(dest)) throw new IOException("旁白下载或文件校验失败");
            return dest;
        } finally { target.delete(); }
    }

    static CompletableFuture<JSONObject> verify(String key, boolean overseas, byte[] pcm) {
        CompletableFuture<JSONObject> future = new CompletableFuture<>();
        String host = overseas ? "voice.ap-southeast-1.bytepluses.com" : "openspeech.bytedance.com";
        Request request = new Request.Builder().url("wss://" + host + "/api/v3/sauc/bigmodel_async")
            .header("X-Api-Key", key)
            .header("X-Api-Resource-Id", "volc.seedasr.sauc.duration")
            .header("X-Api-Request-Id", UUID.randomUUID().toString())
            .header("X-Api-Sequence", "-1")
            .header("X-Api-Connect-Id", UUID.randomUUID().toString()).build();
        AtomicBoolean settled = new AtomicBoolean(false);
        WebSocket socket = HTTP.newWebSocket(request, new WebSocketListener() {
            private JSONObject latest;

            private void fail(WebSocket ws, String reason) {
                fail(ws, reason, null);
            }

            private void fail(WebSocket ws, String reason, String code) {
                if (!settled.compareAndSet(false, true)) return;
                ws.cancel();
                future.completeExceptionally(new Failure(reason, code));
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
                        future.complete(latest);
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
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (!settled.compareAndSet(false, true)) return;
            socket.cancel();
            future.completeExceptionally(new Failure("旁白复核超时，请重试", null));
        }, 35_000);
        return future;
    }
}
