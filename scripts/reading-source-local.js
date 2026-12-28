// Only mounted by the loopback Vite dev server. Never return third-party HTML as a document.
import {lookup} from 'node:dns/promises';
import {get} from 'node:https';
import {isIP} from 'node:net';
import {pipeline} from 'node:stream/promises';
import {createGunzip,createInflate,createBrotliDecompress} from 'node:zlib';
import ipaddr from 'ipaddr.js';

const pageLimit=6_000_000, mediaLimit=64_000_000;
const failure=(status,message)=>Object.assign(Error(message),{status});
const forbidden=()=>failure(400,'只支持公开 HTTPS 文章和媒体地址');
function publicIP(address){
  const ip=ipaddr.parse(address);
  return ip.range()==='unicast' && (ip.kind()==='ipv4'||ip.match(ipaddr.parse('2000::'),3));
}
function checkedURL(value,base){
  if(typeof value!=='string'||value.length>8192)throw forbidden();
  let u;try{u=new URL(value,base);}catch{throw forbidden();}
  const host=u.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'');
  if(u.protocol!=='https:'||u.port||u.username||u.password||
    (isIP(host)?!publicIP(host):!host.includes('.')||/\.(?:localhost|local|internal)$/i.test(host)))throw forbidden();
  return u;
}
// Provide the verified addresses directly to the socket instead of resolving a second time.
function publicLookup(host,options,callback){
  lookup(host,{all:true,order:'ipv4first'}).then(rows=>{
    if(!rows.length||rows.some(r=>!publicIP(r.address)))throw forbidden();
    if(options.all)callback(null,rows);else callback(null,rows[0].address,rows[0].family);
  }).catch(callback);
}
const decoders={gzip:createGunzip,deflate:createInflate,br:createBrotliDecompress};
const mediaTypes={
  image:['image/png','image/jpeg','image/webp','image/gif','image/avif'],
  audio:['audio/wav','audio/x-wav','audio/mpeg','audio/mp4','audio/ogg','audio/webm','application/octet-stream'],
  video:['video/mp4','video/webm','application/octet-stream'],
};
async function bounded(stream,limit,encoding,signal){
  if(Number(stream.headers['content-length'])>limit)throw failure(413,'资源超过下载上限');
  if(encoding&&encoding!=='identity'&&!Object.hasOwn(decoders,encoding))throw failure(415,'不支持原站的内容编码');
  const chunks=[];let length=0;
  await pipeline(stream,...(encoding&&encoding!=='identity'?[decoders[encoding]()]:[]),async data=>{
    for await(const chunk of data){length+=chunk.length;if(length>limit)throw failure(413,'资源超过下载上限');chunks.push(chunk);}
  },{signal});
  if(!length)throw failure(422,'原站返回空内容');
  return Buffer.concat(chunks,length);
}
async function readSource(input,signal){
  const page=input?.kind==='page',kind=input?.kind;
  if(!page&&!Object.hasOwn(mediaTypes,kind))throw failure(400,'无效的资源类型');
  const limit=page?pageLimit:Math.min(mediaLimit,input.limit);
  if(!Number.isSafeInteger(limit)||limit<1)throw failure(413,'资源超过下载上限');
  let url=checkedURL(input.url);
  for(let i=0;i<5;i++){
    const remote=await new Promise((resolve,reject)=>get(url,{
      agent:false,lookup:publicLookup,signal,headers:{
        'User-Agent':'Mozilla/5.0 (compatible; Locue Article Reader)',
        Accept:page?'text/html,application/xhtml+xml':`${kind}/*`,'Accept-Encoding':'gzip, br','Accept-Language':'en-US,en;q=0.9',
      },
    },resolve).on('error',reject));
    try{
      if([301,302,303,307,308].includes(remote.statusCode)){url=checkedURL(remote.headers.location,url);continue;}
      if(remote.statusCode!==200)throw failure(502,'原站返回 HTTP '+remote.statusCode);
      const header=remote.headers['content-type']||'',type=header.split(';')[0].trim().toLowerCase();
      if(!(page?['text/html','application/xhtml+xml']:mediaTypes[kind]).includes(type))throw failure(415,'原站返回了不支持的内容类型');
      const bytes=await bounded(remote,limit,remote.headers['content-encoding'],signal);
      if(!page)return {type,data:bytes};
      const charset=header.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]||'utf-8';
      let decoder;try{decoder=new TextDecoder(charset);}catch{decoder=new TextDecoder();}
      return {type:'application/json',data:JSON.stringify({html:decoder.decode(bytes),url:url.href})};
    }finally{remote.destroy();}
  }
  throw failure(422,'原站重定向过多');
}

export function readingSourceLocal(){
  let active=0;
  return {name:'locue-reading-source-local',configureServer(server){
    server.middlewares.use(async(req,res,next)=>{
      if(req.url!=='/__reading-source')return next();
      res.setHeader('Cache-Control','no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
      let counted=false;
      const controller=new AbortController();
      res.once('close',()=>controller.abort());
      try{
        const h=req.headers,host=h.host||'';
        if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress)||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)||h.origin!=='http://'+host||
          (h['sec-fetch-site']&&h['sec-fetch-site']!=='same-origin'))throw failure(403,'仅支持本机预览页访问');
        if(req.method!=='POST'||h['content-type']?.split(';')[0]!=='application/json')throw failure(400,'请求格式不正确');
        if(active>=6)throw failure(429,'正在读取其他文章，请稍后重试');
        active++;counted=true;
        const body=[];let n=0;
        for await(const chunk of req){n+=chunk.length;if(n>16384)throw failure(413,'链接过长');body.push(chunk);}
        let input;try{input=JSON.parse(Buffer.concat(body).toString());}catch{throw failure(400,'请求格式不正确');}
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(60000)]);
        const {type,data}=await readSource(input,signal);
        res.writeHead(200,{'Content-Type':type});res.end(data);
      }catch(e){
        if(!res.destroyed){res.writeHead(e.status||502,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.status?e.message:'无法连接原站或读取超时，请稍后重试'}));}
      }finally{if(counted)active--;}
    });
  }};
}
