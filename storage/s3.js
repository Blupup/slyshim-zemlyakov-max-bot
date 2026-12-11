// Minimal AWS Signature V4 client for S3-compatible MinIO / Object Storage.
// No additional dependencies, no public bucket permissions.
import crypto from 'node:crypto';
const BOT_TOKEN=(process.env.BOT_TOKEN || "").trim();
const sha = x => crypto.createHash('sha256').update(x).digest('hex');
const hmac=(key,x)=>crypto.createHmac('sha256',key).update(x).digest();
const cfg=()=>({ endpoint:process.env.S3_ENDPOINT,region:process.env.S3_REGION||'us-east-1',
 bucket:process.env.S3_BUCKET,access:process.env.S3_ACCESS_KEY,secret:process.env.S3_SECRET_KEY });
export function storageConfigured() { const c=cfg();return Boolean(c.endpoint&&c.bucket&&c.access&&c.secret); }
function signedRequest(method,key,payload=Buffer.alloc(0),ctype='application/octet-stream') {
 const c=cfg();if(!storageConfigured()) throw new Error('S3 не настроен');
 const base=new URL(c.endpoint); if(!['http:','https:'].includes(base.protocol)) throw new Error('Invalid S3 endpoint');
 const path=`/${encodeURIComponent(c.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
 const url=new URL(base.origin+(base.pathname.replace(/\/$/,'')+path));
 const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,''); const day=date.slice(0,8);
 const hash=sha(payload);const host=url.host;
 const headers={'host':host,'x-amz-content-sha256':hash,'x-amz-date':date,'content-type':ctype};
 const signed='content-type;host;x-amz-content-sha256;x-amz-date';
 const canonical=[method,url.pathname,'',`content-type:${ctype}\nhost:${host}\nx-amz-content-sha256:${hash}\nx-amz-date:${date}\n`,signed,hash].join('\n');
 const scope=`${day}/${c.region}/s3/aws4_request`;
 const signkey=hmac(hmac(hmac(hmac('AWS4'+c.secret,day),c.region),'s3'),'aws4_request');
 const sig=hmac(signkey,`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha(canonical)}`).toString('hex');
 headers.Authorization=`AWS4-HMAC-SHA256 Credential=${c.access}/${scope}, SignedHeaders=${signed}, Signature=${sig}`;
 return {url:url.toString(),headers};
}
export async function storeFile(key,content,mime) {
 const {url,headers}=signedRequest('PUT',key,content,mime);
 const r=await fetch(url,{method:'PUT',headers,body:content,signal:AbortSignal.timeout(60000)});
 if(!r.ok) throw new Error(`S3 PUT: HTTP ${r.status}`);
 return key;
}
export async function retrieveFile(key,limit=50*1024*1024) {
 const {url,headers}=signedRequest('GET',key,Buffer.alloc(0),'application/octet-stream');
 const r=await fetch(url,{headers,signal:AbortSignal.timeout(20000)});
 if(!r.ok) throw new Error(`S3 GET: HTTP ${r.status}`);
 if(Number(r.headers.get('content-length'))>limit){await r.body?.cancel();throw new Error('S3: превышен размер вложения');}
 const parts=[];let total=0;
 for await(const part of r.body){
  total+=part.length;
  if(total>limit)throw new Error('S3: превышен размер вложения');
  parts.push(part);
 }
 return {body:Buffer.concat(parts,total),contentType:r.headers.get('content-type')||'application/octet-stream'};
}
// Only download authenticated MAX CDN attachment URLs; do not fetch arbitrary user-supplied URLs.
export function safeMaxUrl(value) {
 try {const u=new URL(value);return u.protocol==='https:' && ['max.ru','oneme.ru','okcdn.ru','mycdn.me'].some(s=>u.hostname===s||u.hostname.endsWith('.'+s)) ? u.toString():null;} catch {return null;}
}
export async function archiveMaxAttachment(attachment,complaintId) {
 if (!storageConfigured()) throw new Error('Хранилище вложений не настроено');
 const type=attachment.type==='image'?'image':attachment.type==='video'?'video':null;
 if (!type) throw new Error('Разрешены только фото и видео');
 const p=attachment.payload||{};
 // SDK/MAX variants for source URLs.
 let uri=[p.url,p.photo_url,p.video_url,p.photos?.[0]?.url,p.photos?.[0]?.image_url,p.urls?.[0],p.link].find(safeMaxUrl);
 if(!uri && type==='video' && p.token && BOT_TOKEN) {
  const info=await fetch(`https://platform-api2.max.ru/videos/${encodeURIComponent(p.token)}`,
   {headers:{Authorization:BOT_TOKEN},signal:AbortSignal.timeout(15000)});
  if(info.ok){const meta=await info.json();const candidates=Object.values(meta.urls||{}).flatMap(v=>typeof v==='string'?[v]:Object.values(v||{}));
   uri=candidates.find(safeMaxUrl);
  }
 }
 if (!uri) throw new Error('MAX не предоставил доступную ссылку на вложение');
 let response,download=uri;
 for(let i=0;i<4;i++){
  response=await fetch(download,{redirect:'manual',signal:AbortSignal.timeout(25000)});
  if([301,302,303,307,308].includes(response.status)){
   download=safeMaxUrl(new URL(response.headers.get('location')||'',download).toString());
   if(!download)throw new Error('Недоверенный редирект CDN');
   continue;
  }
  break;
 }
 if(!response.ok) throw new Error(`Файл MAX недоступен (${response.status})`);
 const limit=type==='image'?50*1024*1024:250*1024*1024;
 const length=Number(response.headers.get('content-length')||0);
 if(length>limit) {await response.body?.cancel();throw new Error('Размер вложения превышает ограничение MAX');}
 const parts=[]; let total=0;
 for await(const chunk of response.body) {total+=chunk.length;if(total>limit) {await response.body.cancel();throw new Error('Слишком большой файл');}parts.push(chunk);}
 const body=Buffer.concat(parts);const mime=(response.headers.get('content-type')||'application/octet-stream').split(';')[0];
 const extension=type==='video'?'mp4':'jpg';
 const key=`complaints/${complaintId}/${crypto.randomUUID()}.${extension}`;
 await storeFile(key,body,mime);
 return {key,kind:type,mime,name:p.filename||p.file_name||p.name};
}
export function presignedFileUrl(key,ttlSeconds=900) {
 const c=cfg();if(!storageConfigured())throw new Error('S3 не настроен');
 const base=new URL(process.env.S3_PUBLIC_ENDPOINT || c.endpoint);
 const path=`/${encodeURIComponent(c.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
 const url=new URL(base.origin+base.pathname.replace(/\/$/,'')+path);
 const date=new Date().toISOString().replace(/[:-]|\.\d{3}/g,'');const day=date.slice(0,8), scope=`${day}/${c.region}/s3/aws4_request`;
 const query=new URLSearchParams({'X-Amz-Algorithm':'AWS4-HMAC-SHA256','X-Amz-Credential':`${c.access}/${scope}`,
  'X-Amz-Date':date,'X-Amz-Expires':String(ttlSeconds),'X-Amz-SignedHeaders':'host'});
 const sorted=[...query].sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
 const canonical=['GET',url.pathname,sorted,`host:${url.host}\n`,'host','UNSIGNED-PAYLOAD'].join('\n');
 const keyBytes=hmac(hmac(hmac(hmac('AWS4'+c.secret,day),c.region),'s3'),'aws4_request');
 const sign=hmac(keyBytes,`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha(canonical)}`).toString('hex');
 return `${url.toString()}?${sorted}&X-Amz-Signature=${sign}`;
}


