import {it,expect} from 'vitest';
import {mkdtempSync,copyFileSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {gzipSync,gunzipSync} from 'node:zlib';
import {WebSocketServer} from 'ws';
import {weeklyDevProfile,selectDevProfile} from '../scripts/weekly-dev-profile.js';
import {migrateRegionalEnv} from '../scripts/migrate-regional-env.mjs';
import {verifyRegionalPcm} from '../scripts/weekly-dev-asr.js';

it('merges both accounts without crossing regions or changing signing, including on repeated migration',()=>{
  const root=mkdtempSync(join(tmpdir(),'locue-profile-'));
  try{
    copyFileSync('.env.example',join(root,'.env.example'));
    const file=join(root,'.env'),other=join(root,'.env.cn.local');
    writeFileSync(file,'ARK_API_KEY=first\nTTS_VOICE_API_KEY=speak\nASR_API_KEY=listen\nGEMINI_API_KEY=other\nANDROID_RELEASE_KEY_PASSWORD="signed # value"\n# GEMINI_API_KEY=disabled\n');
    writeFileSync(other,'ARK_API_KEY=second\nSPEECH_API_KEY=\n');
    expect(migrateRegionalEnv(root)).toBe(true);expect(existsSync(other)).toBe(false);
    expect(weeklyDevProfile(root)).toMatchObject({region:'global',ARK_API_KEY:'first',ASR_API_KEY:'listen',TTS_VOICE_API_KEY:'speak',GEMINI_API_KEY:'other'});
    const saved=readFileSync(file,'utf8');expect(parseEnv(saved).ANDROID_RELEASE_KEY_PASSWORD).toBe('signed # value');
    expect(migrateRegionalEnv(root)).toBe(false);expect(readFileSync(file,'utf8')).toBe(saved);
    writeFileSync(file,saved.replace('LOCUE_REGION=byteplus','LOCUE_REGION=volcengine'));
    const cn=weeklyDevProfile(root);expect(cn).toMatchObject({region:'cn',ARK_API_KEY:'second',ASR_API_KEY:'',TTS_VOICE_API_KEY:''});
    expect(cn.GEMINI_API_KEY).toBeUndefined();expect(cn.ark).toContain('cn-beijing');expect(cn.cnAsrUrl).toContain('openspeech.bytedance.com');
    expect(()=>selectDevProfile({LOCUE_REGION:'typo'})).toThrow('LOCUE_REGION');
  }finally{rmSync(root,{recursive:true,force:true});}
});

it('streams the PCM and only accepts a terminal transcript from regional speech',async()=>{
  const server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');
  const frames=[];let headers;
  server.on('connection',(ws,req)=>{headers=req.headers;ws.on('message',data=>{
    frames.push(data);
    if(data[1]!==0x22)return;
    const result={text:'test',utterances:[]},body=gzipSync(JSON.stringify({result}));
    const head=Buffer.from([0x11,0x93,0x11,0,255,255,255,255,0,0,0,0]);head.writeUInt32BE(body.length,8);
    ws.send(Buffer.concat([head,body]));
  });});
  try{
    const pcm=Buffer.alloc(7500,17);
    const response=await verifyRegionalPcm('ws://127.0.0.1:'+server.address().port,'testing',pcm);
    expect(response.text).toBe('test');expect(headers['x-api-key']).toBe('testing');
    expect(frames.map(f=>f[1])).toEqual([0x10,0x20,0x22]);expect(Buffer.concat(frames.slice(1).map(f=>gunzipSync(f.subarray(8))))).toEqual(pcm);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
