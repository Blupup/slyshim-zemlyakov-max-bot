import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import db from '../db/index.js';
import {runSeed} from '../db/seed.js';
import {demoPeople,ensureDemoPeople,seedDemo} from '../db/demo.js';
import {canViewComplaint,complaint,deliveredResponse,findUser,responseHistory,getSession,runPeriodic,executorSpecializations,audit} from '../bot/service.js';
import {ensureHistory,history} from './history.js';
import {fileMime,identifyMedia,localFileAttachment,MAX_IMAGE_BYTES,readLocalFile,saveLocalFile,validLocalKey} from './files.js';

process.env.LOCAL_SIMULATOR='1';
const {default:bot,flushNotifications}=await import('../bot/bot.js');
const people=new Map(demoPeople.map(person=>[person.id,person]));
const messages=new Map();
await runSeed({bootstrapAdmins:false});
await ensureDemoPeople();
await ensureHistory();
bot.history=history;
if(process.env.DEMO_SEED==='1')await seedDemo();

const index=await readFile(new URL('./index.html',import.meta.url));
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const json=(res,status,data)=>{
 res.writeHead(status,{...headers,'Content-Type':'application/json; charset=utf-8','Content-Security-Policy':"default-src 'none'"});
 res.end(JSON.stringify(data));
};
async function readBody(req,limit){
 const length=Number(req.headers['content-length']||0);
 if(length>limit){req.resume();throw Object.assign(new Error('Файл или сообщение превышает допустимый размер.'),{status:413});}
 const chunks=[];
 let bytes=0;
 for await(const chunk of req){
  bytes+=chunk.length;
  if(bytes<=limit)chunks.push(chunk);
 }
 if(bytes>limit)throw Object.assign(new Error('Файл или сообщение превышает допустимый размер.'),{status:413});
 return Buffer.concat(chunks);
}
function chatId(raw){
 const id=String(raw||'');
 return people.has(id)?id:null;
}
async function queue(id,action){
 const pending=(messages.get(id)||Promise.resolve()).catch(()=>{}).then(action);
 messages.set(id,pending);
 try {return await pending;}
 finally {if(messages.get(id)===pending)messages.delete(id);}
}
const fileSteps=new Set(['c_files','c_more_files','e_files','cit_info_files']);
async function sendAttachment(req,res,id,name){
 const person=people.get(id);
 const user=await findUser(id);
 if(!user?.is_active)return json(res,403,{error:'Доступ заблокирован.'});
 const state=await getSession(user);
 if(!fileSteps.has(state?.step))return json(res,409,{error:'Сначала выберите добавление вложений в чате.'});
 if((state.data.attachments||[]).length+(state.data.pending||[]).length>=5)return json(res,409,{error:'К сообщению можно прикрепить до 5 файлов.'});
 const body=await readBody(req,MAX_IMAGE_BYTES);
 const extension=identifyMedia(body);
 if(!extension||(state.step==='c_more_files'||state.data.fileMode==='extra')&&extension==='mp4'){
  return json(res,415,{error:'Выберите фотографию JPEG, PNG, GIF или WebP. Видео MP4 можно добавить на основном этапе вложений.'});
 }
 const key=await saveLocalFile(body,extension);
 const type=extension==='mp4'?'video':'image';
 await bot.dispatch(person,'',undefined,[localFileAttachment(key,type,type==='image'?'Фотография':'Видео',name)]);
 return json(res,200,{ok:true});
}
async function serveFile(res,id,key){
 if(!id||!validLocalKey(key))return json(res,404,{error:'Файл не найден.'});
 const user=await findUser(id);
 if(!user?.is_active)return json(res,404,{error:'Файл не найден.'});
 const mime=fileMime(key);
 const report=/\.(?:csv|pdf)$/.test(key);
 let attached;
 if(report){
  if(user.role==='admin')attached=await history.attachment(id,key);
 }else{
  const stored=await db.one('SELECT complaint_id,response_id,source FROM attachments WHERE object_key=$1 LIMIT 1',[key]);
  if(stored){
   const record=await complaint(stored.complaint_id);
   if(canViewComplaint(user,record)){
    const visible=user.role!=='citizen'||(!stored.response_id&&stored.source!=='executor')||
     String(deliveredResponse(record,await responseHistory(record.id))?.id)===String(stored.response_id);
    if(visible)attached={payload:{title:'Вложение'}};
   }
  }else attached=await history.attachment(id,key);
 }
 if(!attached)return json(res,404,{error:'Файл не найден.'});
 const content=await readLocalFile(key);
 if(report)await audit(user,'report_download','complaints',null,{format:key.split('.').at(-1),local:true});
 const disposition=report?`attachment; filename="${attached.payload.title.replace(/[^\w.-]/g,'-')}"`:'inline';
 res.writeHead(200,{...headers,'Content-Type':mime,'Content-Length':content.length,'Content-Disposition':disposition});
 return res.end(content);
}

const port=Number(process.env.LOCAL_PORT||3080);
const host=process.env.LOCAL_HOST||'127.0.0.1';
const server=createServer(async(req,res)=>{
 try{
  const authority=req.headers.host||'';
  if(!/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority))
   return json(res,403,{error:'Демонстрационный чат доступен по адресу localhost.'});
  if(req.method==='POST'&&req.headers.origin&&req.headers.origin!==`http://${authority}`)
   return json(res,403,{error:'Этот источник запросов не разрешён.'});
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/'){
   res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
   return res.end(index);
  }
  if(req.method==='GET'&&url.pathname==='/api/people'){
   const users=await db.many('SELECT id,max_id,role,display_name FROM users WHERE max_id=ANY($1) AND is_active',[[...people.keys()]]);
   const specialties=await executorSpecializations(users.filter(user=>user.role==='executor').map(user=>user.id));
   return json(res,200,{people:demoPeople.flatMap(person=>{
    const user=users.find(user=>user.max_id===person.id);
    return user?[{id:person.id,name:person.id==='10001'?person.name:user.display_name||person.name,
     role:user.role,specialty:specialties.get(user.id)||[]}]:[];
   })});
  }
  if(req.method==='GET'&&url.pathname==='/api/messages'){
   const id=chatId(url.searchParams.get('id'));
   if(!id)return json(res,400,{error:'Неизвестный тестовый пользователь.'});
   if(!(await findUser(id))?.is_active)return json(res,403,{error:'Доступ заблокирован.'});
   const cursor=value=>/^\d{1,15}$/.test(value||'')?Number(value):0;
   const rows=await bot.getMessages(id,cursor(url.searchParams.get('after')),cursor(url.searchParams.get('before'))||null);
   const edits=url.searchParams.has('editAfter')?
    await history.edits(id,cursor(url.searchParams.get('editAfter')),cursor(url.searchParams.get('visibleFrom'))):{};
   return json(res,200,{messages:rows,...edits});
  }
  if(req.method==='GET'&&url.pathname==='/api/file')return await serveFile(res,chatId(url.searchParams.get('id')),url.searchParams.get('key'));
  if(req.method==='POST'&&url.pathname==='/api/attach'){
   const id=chatId(url.searchParams.get('id'));
   if(!id)return json(res,400,{error:'Неизвестный тестовый пользователь.'});
   return await queue(id,()=>sendAttachment(req,res,id,url.searchParams.get('name')));
  }
  if(req.method==='POST'&&url.pathname==='/api/send'){
   let payload;
   try{payload=JSON.parse(await readBody(req,24000));}catch(error){return json(res,400,{error:'Некорректное или слишком длинное сообщение.'});}
   const id=chatId(payload?.id);
   if(!id)return json(res,400,{error:'Неизвестный тестовый пользователь.'});
   const person=people.get(id);
   if(payload.action==='text'){
    const text=payload.text;
    if(typeof text!=='string'||!text.trim()||text.length>4000)return json(res,400,{error:'Введите сообщение длиной до 4000 символов.'});
    await queue(id,()=>bot.dispatch(person,text));
   }else if(payload.action==='button'){
    const value=payload.payload;
    if(typeof value!=='string'||!value||value.length>256)return json(res,400,{error:'Неверная кнопка.'});
    const source=/^\d{1,15}$/.test(String(payload.messageId||''))?String(payload.messageId):null;
    await queue(id,async()=>{
     const original=source?await history.get(id,source):null;
     const pressed=original?.buttons?.find(button=>button.payload===value);
     if(original&&!pressed)throw Object.assign(new Error('Эта кнопка устарела. Используйте обновлённое сообщение.'),{status:409});
     await bot.dispatch(person,'',value,[],source);
    });
   }else return json(res,400,{error:'Недопустимое действие.'});
   return json(res,200,{ok:true});
  }
  return json(res,404,{error:'Не найдено.'});
 }catch(error){
  if(error.code==='ENOENT')return json(res,404,{error:'Файл не найден.'});
  if([409,413].includes(error.status))return json(res,error.status,{error:error.message});
  console.error('Локальный симулятор:',error);
  return json(res,500,{error:error.message||'Ошибка сервера.'});
 }
});
const tick=async()=>{
 try{await runPeriodic();await flushNotifications();}
 catch(error){console.error('Локальная обработка уведомлений:',error);}
};
await tick();
setInterval(tick,30000).unref();
server.listen(port,host,()=>console.log(`Слышим земляков · http://localhost:${port} · без токена MAX`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>db.end()));


