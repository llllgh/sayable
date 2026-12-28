import {backgroundActive,backgroundStatus} from './narration-background.js';
// File lengths are exact. UTF-8 text sizes exclude IndexedDB/WebView overhead.
const mediaName = /^([a-f0-9]{64})(\.study-[a-f0-9]{64})?\.(wav|json)$/;
export const bytesOf = value => new TextEncoder().encode(value).length;
export function sizeLabel(n) {
  if (n < 1024) return n + ' B';
  const unit = n < 1024 ** 2 ? 1024 : 1024 ** 2;
  return (n / unit).toLocaleString('zh-CN',{maximumFractionDigits:2}) + (unit === 1024 ? ' KiB' : ' MiB');
}
export function classifyMedia(files, articles) {
  const owners = new Map();
  for (const article of articles) for (const id of new Set([...article.hashes,...(article.recordings||[])])) {
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push(article.id);
  }
  return files.flatMap(f => {
    const m = mediaName.exec(f.name);
    if (!m || (m[2]&&m[3]!=='wav') || f.type !== 'file' || !Number.isSafeInteger(f.size) || f.size < 0) return [];
    return [{name:f.name, size:f.size, id:m[1], ext:m[3], study:!!m[2], owners: owners.get(m[1]) || [], mtime:f.mtime}];
  });
}
export function planClear(files, scope, tier = 'media') {
  if (!['audio','media','article'].includes(tier) || scope === 'all' && tier === 'article') throw Error('无效的清理范围');
  const selection = new Set(Array.isArray(scope) ? scope : [scope]);
  return files.filter(f => (tier !== 'audio' || f.ext === 'wav') &&
    (scope === 'all' || (f.owners.length > 0 && f.owners.every(id=>selection.has(id)))));
}
export const totalSize = files => files.reduce((total,f) => total + f.size, 0);
let writing = 0, clearing = false;
export async function withAudioWrite(job,{narration=true}={}) {
  if (clearing) throw new Error('正在清理旁白，请稍后重试。');
  writing++;
  try {
    if(narration&&backgroundActive(await backgroundStatus()))throw new Error('后台正在准备旁白，请等待完成或暂停。');
    return await job();
  } finally { writing--; }
}
export async function withAudioCleanup(job) {
  if (writing || clearing) throw new Error('旁白任务尚未结束，请稍后重试。');
  clearing = true;
  try {
    if(backgroundActive(await backgroundStatus()))throw new Error('后台正在准备旁白，请等待完成或暂停。');
    return await job();
  } finally { clearing = false; }
}
