export function csvCell(value){
 const raw=String(value??'');
 // Prevent spreadsheet formula injection even if values come from free-form names.
 const safe=typeof value!=='number'&&/^(?:[\t\r\n]|[\s\uFEFF]*[=+@\-])/.test(raw)?`'${raw}`:raw;
 return `"${safe.replaceAll('"','""')}"`;
}
export function toCsv(rows,headers,delimiter=','){
 return '\ufeff'+[headers.map(csvCell).join(delimiter),...rows.map(row=>headers.map(k=>csvCell(row[k])).join(delimiter))].join('\r\n');
}

export async function uploadMaxFile(api,content,filename,mime,type='file'){
 const {url,token:uploadToken}=await api.raw.uploads.getUploadUrl({type});
 if(!url||new URL(url).protocol!=='https:')throw new Error('MAX не вернул HTTPS-адрес для загрузки файла.');
 const form=new FormData();
 form.append('data',new Blob([content],{type:mime}),filename);
 const response=await fetch(url,{method:'POST',body:form,signal:AbortSignal.timeout(45000)});
 if(!response.ok)throw new Error(`MAX отклонил загрузку файла (HTTP ${response.status}).`);
 const result=await response.json();
 if(type==='image'&&result.photos)return {type,payload:{photos:result.photos}};
 const token=result.token||result.payload?.token||uploadToken;
 if(!token)throw new Error('MAX не вернул токен файла.');
 return {type,payload:{token}};
}


export const uploadMaxCsv=(api,csv,filename)=>uploadMaxFile(api,csv,filename,'text/csv; charset=utf-8');

export async function sendMaxAttachment(send,attachment,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
 const delays=[700,1400,2800,5600];
 for(const delay of delays){
  try{return await send(attachment);}
  catch(error){
   if(error?.code!=='attachment.not.ready')throw error;
   await wait(delay);
  }
 }
 return send(attachment);
}
