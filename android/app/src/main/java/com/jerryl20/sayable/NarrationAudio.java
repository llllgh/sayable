package com.jerryl20.sayable;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.List;
import java.util.Arrays;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class NarrationAudio {
    final byte[] pcm;
    final double duration;
    private NarrationAudio(byte[] pcm, double duration) { this.pcm = pcm; this.duration = duration; }

    // ModelArk returns PCM16 WAV. Read RIFF chunks (including padded metadata)
    // rather than assuming a fixed 44-byte header.
    static NarrationAudio read(File wav) throws IOException {
        if (!NarrationNetwork.validWave(wav)) throw new IOException("本机旁白文件不完整");
        try (RandomAccessFile f = new RandomAccessFile(wav,"r")) {
            int rate=0, channels=0, bytes=0;
            long start=0;
            f.seek(12);
            while (f.getFilePointer()+8<=f.length()) {
                int kind=f.readInt(), length=Integer.reverseBytes(f.readInt());
                long offset=f.getFilePointer();
                if(length<0 || offset+length>f.length()) throw new IOException("旁白音频块不完整");
                if(kind==0x666d7420 && length>=16) {
                    int type=Short.toUnsignedInt(Short.reverseBytes(f.readShort()));
                    channels=Short.toUnsignedInt(Short.reverseBytes(f.readShort()));
                    rate=Integer.reverseBytes(f.readInt());
                    f.skipBytes(6);
                    int bits=Short.toUnsignedInt(Short.reverseBytes(f.readShort()));
                    if(type!=1 || bits!=16 || channels<1 || channels>2 || rate<8000 || rate>96000)
                        throw new IOException("旁白不是支持的 PCM 音频");
                } else if(kind==0x64617461) { start=offset; bytes=length; break; }
                f.seek(offset+length+(length&1));
            }
            if(rate==0 || start==0 || bytes%(channels*2)!=0) throw new IOException("旁白音频格式不完整");
            int frames=bytes/(channels*2);
            double duration=(double)frames/rate;
            if(duration<.1 || duration>59) throw new IOException("这一段超出旁白复核长度，请拆短");
            f.seek(start);
            byte[] source = new byte[bytes];
            f.readFully(source);
            byte[] pcm=new byte[(int)(duration*16000)*2];
            for(int i=0;i<pcm.length/2;i++) {
                // Average a sample window when downsampling and mix both channels.
                int first=(int)((long)i*rate/16000), end=Math.min(frames,Math.max(first+1,(int)((long)(i+1)*rate/16000)));
                int sum=0;
                for(int j=first*channels;j<end*channels;j++) sum+=(short)((source[j*2]&255)|(source[j*2+1]<<8));
                int sample=sum/((end-first)*channels);
                pcm[i*2]=(byte)sample;pcm[i*2+1]=(byte)(sample>>8);
            }
            return new NarrationAudio(pcm,duration);
        }
    }

    private static final List<String> SMALL=Arrays.asList("zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen");
    private static final List<String> TENS=Arrays.asList("twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety");
    private static final Pattern TOKEN=Pattern.compile("\\d+(?:\\.\\d+)?|[a-z]+(?:['’][a-z]+)?|[<>=$€£+%±≤≥-]");
    private static List<String> tokens(String text){
        Matcher m=TOKEN.matcher(text.toLowerCase(Locale.ROOT).replace("%"," percent ").replace('−','-').replaceAll("\\b(?:minus|negative)\\b","-"));
        List<String> result=new ArrayList<>();
        while(m.find()){
            String token=m.group().replace('’','\'');
            int index=SMALL.indexOf(token);
            result.add(index>=0?String.valueOf(index):token);
        }
        return result;
    }

    private static String at(List<String> words,int i){return i<words.size()?words.get(i):"";}
    // Keep in sync with compareNarration in weekly-source.js.
    private static int[] match(List<String> expected,List<String> actual) {
        int[] ends=new int[expected.size()];
        int i=0;
        for(int k=0;k<ends.length;k++){
            String word=expected.get(k), got=at(actual,i);
            if(word.equals(got) || word.equals("favourable")&&got.equals("favorable") || word.equals("favorable")&&got.equals("favourable")) { ends[k]=++i;continue; }
            if(!word.matches("(1[0-9]|20)\\d{2}") || !got.equals(word.substring(0,2))) return null;
            int tail=Integer.parseInt(word.substring(2)), dec=TENS.indexOf(at(actual,i+1));
            if(tail>=10 && at(actual,i+1).equals(String.valueOf(tail))) i+=2;
            else if(tail%10>0 && dec>=0 && dec+2==tail/10){
                int digit=at(actual,i+2).equals("-")?i+3:i+2;
                if(!at(actual,digit).equals(String.valueOf(tail%10)))return null;
                i=digit+1;
            }else if(tail>0 && tail<10 && at(actual,i+1).equals("oh") && at(actual,i+2).equals(String.valueOf(tail))) i+=3;
            else if(tail==0 && at(actual,i+1).equals("hundred")) i+=2;
            else if(tail>=20 && dec>=0 && (dec+2)*10==tail) i+=2;
            else return null;
            ends[k]=i;
        }
        return i==actual.size()?ends:null;
    }

    // null = content mismatch; empty cuts = matched recording with no safe sentence boundaries.
    static JSONArray cuts(String text, JSONArray sentences, double duration, JSONObject result) throws JSONException {
        List<String> expected=tokens(text);
        if(expected.isEmpty() || match(expected,tokens(result.optString("text")))==null) return null;
        List<String> words=new ArrayList<>();
        List<JSONObject> times=new ArrayList<>();
        JSONArray utterances=result.optJSONArray("utterances");
        for(int i=0;utterances!=null && i<utterances.length();i++){
            JSONObject u=utterances.optJSONObject(i);
            JSONArray items=u==null?null:u.optJSONArray("words");
            for(int j=0;items!=null && j<items.length();j++){
                JSONObject item=items.optJSONObject(j);
                if(item==null)continue;
                String value=item.optString("text");
                for(String word:tokens(value.isEmpty()?item.optString("word"):value)){words.add(word);times.add(item);}
            }
        }
        int[] ends=match(expected,words);
        if(ends==null || sentences.length()==0)return new JSONArray();
        JSONArray cuts=new JSONArray().put(0);
        int offset=0;double last=0;
        for(int i=0;i<sentences.length();i++){
            int count=tokens(sentences.getString(i)).size();
            if(count==0 || offset+count>ends.length)return new JSONArray();
            double start=i==0?0:times.get(ends[offset-1]).optDouble("start_time")/1000;
            offset+=count;
            double end=times.get(ends[offset-1]-1).optDouble("end_time")/1000;
            if(!Double.isFinite(start) || !Double.isFinite(end) || start<last || end<=start || end>duration+.1)return new JSONArray();
            if(i>0)cuts.put((start+last)/2);
            last=end;
        }
        return offset==ends.length && cuts.optDouble(cuts.length()-1)<duration ? cuts.put(duration) : new JSONArray();
    }
}
