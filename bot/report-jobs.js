
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {complaintsCsv,complaintsPdfParts,statisticsCsv} from './reports.js';
import {moscowDateTime} from './pure.js';

export const reportTypes={
 'summary-pdf':{title:'Сводный PDF',slug:'summary',format:'pdf'},
 'detail-pdf':{title:'Подробный PDF',slug:'detail',format:'pdf',detail:true},
 'summary-csv':{title:'Сводный CSV реестра',slug:'registry-summary',format:'csv'},
 'detail-csv':{title:'Подробный CSV реестра',slug:'registry-detail',format:'csv',detail:true},
 'statistics':{title:'CSV статистики',slug:'statistics',format:'csv',stats:true}
};
export function reportFilename(type,{formedAt,reportId},index=0,total=1){
 const meta=reportTypes[type];
 const suffix=total>1?`-part-${index+1}-of-${total}`:'';
 return `slyshim-zemlyakov-${meta.slug}-${moscowDateTime(formedAt).slice(0,10)}-${reportId}${suffix}.${meta.format}`;
}
function pdfWorker(report,metadata){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{report,metadata},execArgv:[]});
  worker.once('error',reject);
  worker.once('exit',code=>{if(code!==0)reject(new Error('Обработка PDF прервана.'));});
  worker.once('message',result=>result.error?reject(new Error(result.error)):resolve(result));
 });
}
if(!isMainThread&&workerData?.report){
 const missing=[];
 try{
  const parts=await complaintsPdfParts(workerData.report,{...workerData.metadata,
   onUnavailable:(row,file)=>missing.push({complaintId:row.id,attachmentId:file.id})});
  parentPort.postMessage({parts,missing});
 }catch(error){parentPort.postMessage({error:error.message});}
}
let pdfTail=Promise.resolve();
export async function buildReportFiles(report,type,context,onMissing=()=>{}){
 const meta=reportTypes[type];
 const metadata={...context,detail:!!meta.detail,photos:!!meta.detail&&context.photos!==false};
 if(meta.format==='csv')return [Buffer.from(meta.stats?statisticsCsv(report,metadata):complaintsCsv(report,meta.detail,metadata))];
 const running=pdfTail.catch(()=>{}).then(()=>pdfWorker(report,metadata));
 pdfTail=running.then(()=>{},()=>{});
 const result=await running;
 for(const missing of result.missing)await onMissing(missing);
 return result.parts.map(part=>Buffer.from(part));
}
export async function runReportBatch({items,build,deliver,onProgress=()=>{},onError=()=>{}}){
 const completed=[],failed=[];
 let delivered=0;
 for(const item of items){
  let next=item.next||0, stage='generation';
  try{
   await onProgress(item.type);
   const files=await build(item.type);
   stage='delivery';
   for(;next<files.length;next++){
    await deliver(item.type,files[next],next,files.length);
    delivered++;
   }
   completed.push(item.type);
  }catch(error){
   failed.push({type:item.type,next,stage});
   await onError(item.type,stage,error);
  }
 }
 return {completed,failed,delivered};
}

