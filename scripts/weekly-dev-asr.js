// Same streaming ASR protocol as Android's NarrationNetwork.verify.
import WebSocket from 'ws';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';

function frame(type,flag,json,data){
  const body=gzipSync(data),head=Buffer.from([0x11,(type<<4)|flag,(json<<4)|1,0,0,0,0,0]);
  head.writeUInt32BE(body.length,4);return Buffer.concat([head,body]);
}
export function verifyRegionalPcm(url,key,pcm){
  return new Promise((resolve,reject)=>{
    const socket=new WebSocket(url,{handshakeTimeout:10000,maxPayload:8*1024*1024,headers:{
      'X-Api-Key':key,'X-Api-Resource-Id':'volc.seedasr.sauc.duration','X-Api-Request-Id':randomUUID(),
      'X-Api-Connect-Id':randomUUID(),'X-Api-Sequence':'-1'}});
    let finished=false,lastResult;
    const finish=(message)=>{
      if(finished)return;finished=true;clearTimeout(timer);
      if(message){socket.terminate();reject(Object.assign(new Error('大陆旁白转写：'+message),{status:502}));}
      else{socket.close();resolve(lastResult);}
    };
    const timer=setTimeout(()=>finish('连接超时'),45000);
    socket.on('error',()=>finish('无法连接语音服务，请检查语音 Key 和网络'));
    socket.on('unexpected-response',(_req,res)=>{res.resume();finish('HTTP '+res.statusCode);});
    socket.on('close',()=>finish('未收到完整结果'));
    socket.on('open',()=>{
      const options={user:{uid:randomUUID()},audio:{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1,language:'en-US'},
        request:{model_name:'bigmodel',enable_nonstream:true,enable_itn:false,enable_punc:true,enable_ddc:false,show_utterances:true,result_type:'full'}};
      socket.send(frame(1,0,1,JSON.stringify(options)));
      for(let i=0;i<pcm.length;i+=6400)socket.send(frame(2,i+6400>=pcm.length?2:0,0,pcm.subarray(i,i+6400)));
    });
    socket.on('message',data=>{
      try{
        const kind=data[1]>>4,flag=data[1]&15;let pos=(data[0]&15)*4;
        if(kind===15)return finish('服务错误 '+data.readUInt32BE(pos));
        if(kind!==9)return;
        const seq=flag&1?data.readInt32BE(pos):0;if(flag&1)pos+=4;
        const len=data.readUInt32BE(pos),body=data.subarray(pos+4);
        if(body.length!==len)throw Error();
        const decoded=len?JSON.parse((data[2]&15)===1?gunzipSync(body,{maxOutputLength:8*1024*1024}).toString():body.toString()):{};
        const code=decoded.code??decoded.status_code??0;
        if(![0,1000,20000000].includes(code))return finish('服务错误 '+Number(code));
        if(decoded.result?.text)lastResult=decoded.result;
        if((flag&2)||seq<0)finish(lastResult?null:'未返回转写');
      }catch{finish('响应格式无效');}
    });
  });
}
