// Explicit bounds also cover articles with no headings, and lists of very short paragraphs.
export function preparationWindows(paragraphs){
  const words=paragraphs.map(p=>p.text.trim().split(/\s+/).length);
  if(!words.length)return [];
  if(words.length<=64 && words.reduce((a,b)=>a+b,0)<=2000)return [[0,words.length]];
  const result=[];let start=0,sum=0;
  for(let i=0;i<words.length;i++){
    if(i>start&&(paragraphs[i].section!==paragraphs[i-1].section||paragraphs[i].sectionNumber!==paragraphs[i-1].sectionNumber
      ||sum+words[i]>900||i-start>=32)){result.push([start,i]);start=i;sum=0;}
    sum+=words[i];
  }
  result.push([start,words.length]);return result;
}
export function wantedWindows(windows,index){
  const k=windows.findIndex(([a,b])=>index>=a&&index<b);
  if(k<0)return [];
  const [a,b]=windows[k];
  return index>=a+Math.floor((b-a)/2)&&index>a&&windows[k+1]?[k,k+1]:[k];
}
