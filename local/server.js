// Демонстрационный чат только на loopback-порту localhost:3080.
// Реальная бизнес-логика подключена из bot/bot.js. MAX API НЕ вызывается.
process.env.LOCAL_SIMULATOR='1';
process.env.ADMIN_MAX_IDS='90001';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import db from '../db/index.js';
import {runSeed} from '../db/seed.js';
const {default:bot,flushNotifications}=await import('../bot/bot.js');
const people={
 '10001':{id:'10001',name:'Тестовый гражданин',username:'citizen_test',role:'citizen'},
 '20001':{id:'20001',name:'Модератор',username:'moderator_test',role:'moderator'},
 '30001':{id:'30001',name:'Исполнитель',username:'executor_test',role:'executor'},
 '90001':{id:'90001',name:'Администратор',username:'admin_test',role:'admin'}
};
await runSeed();
for(const person of Object.values(people)) {
 await db.query(`INSERT INTO users(max_id,display_name,username,role,role_assigned_at)
 VALUES($1,$2,$3,$4,now()) ON CONFLICT(max_id)
 DO UPDATE SET display_name=EXCLUDED.display_name,username=EXCLUDED.username,
 role=EXCLUDED.role,role_assigned_at=now(),is_active=true`,
 [person.id,person.name,person.username,person.role]);
}
const index=await readFile(fileURLToPath(new URL('./index.html',import.meta.url)));
const send=(res,status,data)=>{
 const body=JSON.stringify(data);
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
 'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'"});
 res.end(body);
};
async function readJson(req){
 let data='';for await(const chunk of req){data+=chunk;if(data.length>12000)throw new Error('Слишком большой запрос');}
 try{return JSON.parse(data||'{}');}catch{throw new Error('Некорректный JSON');}
}
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET'&&url.pathname==='/'){
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'"});
   return res.end(index);
  }
  if(req.method==='GET'&&url.pathname==='/api/people')return send(res,200,{people:Object.values(people)});
  if(req.method==='GET'&&url.pathname==='/api/messages'){
   const person=people[url.searchParams.get('id')];if(!person)return send(res,400,{error:'Неизвестный тестовый пользователь'});
   const after=Number(url.searchParams.get('after')||'0');
   return send(res,200,{messages:bot.getMessages(person.id,Number.isFinite(after)?after:0)});
  }
  if(req.method==='POST'&&url.pathname==='/api/send'){
   const payload=await readJson(req);
   const person=people[String(payload.id)];if(!person)return send(res,400,{error:'Неизвестный тестовый пользователь'});
   if(payload.action!=='text'&&payload.action!=='button')return send(res,400,{error:'Недопустимое действие'});
   if(payload.action==='text'){
    const input=String(payload.text||'');if(!input.trim()||input.length>4000)return send(res,400,{error:'Введите сообщение длиной до 4000 символов'});
    await bot.dispatch(person,input);
   } else {
    const button=String(payload.payload||'');if(!button||button.length>256)return send(res,400,{error:'Неверная кнопка'});
    await bot.dispatch(person,'',button);
   }
   await flushNotifications();
   return send(res,200,{ok:true});
  }
  send(res,404,{error:'Не найдено'});
 }catch(error){console.error('Local simulator:',error);send(res,500,{error:error?.message||'Внутренняя ошибка'});}
});
server.listen(3080,'0.0.0.0',()=>console.log('✅ Локальный чат: http://localhost:3080 (без токена MAX)'));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.close();db.end();});
