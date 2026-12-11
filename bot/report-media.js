import sharp from 'sharp';
import {readLocalFile,validLocalKey} from '../local/files.js';
import {retrieveFile} from '../storage/s3.js';

export const pdfPartLimit=12*1024*1024;
const maxInputBytes=50*1024*1024;
export const sourceLabels={
 citizen:'Вложение гражданина',clarification:'Дополнение гражданина',executor:'Вложение исполнителя',unknown:'Источник вложения не определён'
};
export const attachmentSource=file=>Object.hasOwn(sourceLabels,file.source)?file.source:'unknown';
export function attachmentCaption(file) {
 const source=attachmentSource(file);
 return sourceLabels[source]+(source==='executor'&&file.executor?' — '+file.executor:'');
}
export const attachmentTypes={image:'Фото',video:'Видео',file:'Документ'};
async function loadOriginal(file) {
 return validLocalKey(file.key)?readLocalFile(file.key):(await retrieveFile(file.key,maxInputBytes)).body;
}
export async function preparePhotos(report,{detail=false,photos=true,load=loadOriginal,onUnavailable=()=>{}}={}){
 const map=new Map();
 if(!photos)return map;
 for(const row of report.rows||[]){
  for(const file of row.attachments||[]){
   if(file.kind!=='image')continue;
   try {
    const original=await load(file);
    if(original.length>maxInputBytes)throw new Error('Вложение превышает допустимый размер.');
    const {data,info}=await sharp(original,{limitInputPixels:60_000_000})
     .rotate().resize(detail?1320:820,detail?1320:820,{fit:'inside',withoutEnlargement:true})
     .flatten({background:'white'}).jpeg({quality:detail?83:76,mozjpeg:true}).toBuffer({resolveWithObject:true});
    map.set(file.id,{buffer:data,width:info.width,height:info.height});
   }catch(error){
    map.set(file.id,null);
    await onUnavailable(row,file,error);
   }
  }
 }
 return map;
}

