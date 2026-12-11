import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const directory=process.env.DEMO_FILES_DIR||'demo-files';
export const MAX_IMAGE_BYTES=10*1024*1024;
const keyPattern=/^demo\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpg|png|gif|webp|mp4|csv|pdf)$/;
const mimeTypes={jpg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',mp4:'video/mp4',csv:'text/csv; charset=utf-8',pdf:'application/pdf'};
export const validLocalKey=key=>typeof key==='string'&&keyPattern.test(key);
export const fileMime=key=>mimeTypes[key.split('.').at(-1)];
export const readLocalFile=key=>readFile(join(directory,key));

export function identifyMedia(body) {
 if(body.length>MAX_IMAGE_BYTES)return null;
 if(body.length>=4&&body.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))return 'jpg';
 if(body.length>=24&&body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
 if(body.length>=13&&/^GIF8[79]a$/.test(body.toString('ascii',0,6)))return 'gif';
 if(body.length>=16&&body.toString('ascii',0,4)==='RIFF'&&body.toString('ascii',8,12)==='WEBP')return 'webp';
 if(body.length>=16&&body.toString('ascii',4,8)==='ftyp')return 'mp4';
 return null;
}

export async function saveLocalFile(body,extension) {
 const key=`demo/${randomUUID()}.${extension}`;
 await mkdir(join(directory,'demo'),{recursive:true});
 await writeFile(join(directory,key),body,{flag:'wx'});
 return key;
}

export function localFileAttachment(key,kind,title,name) {
 return {type:kind,payload:{key,title,...(name?{name}:{})}};
}


