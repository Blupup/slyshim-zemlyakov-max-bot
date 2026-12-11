
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import db from '../db/index.js';
import * as service from '../bot/service.js';
import {listComplaints,periodReport} from '../bot/queries.js';

const enabled=process.env.NAVIGATION_QA==='isolated';
const origin=process.env.FEEDBACK_TEST_URL;

test('навигация, правка сообщений, исходные очереди, пакеты и административные справочники',{skip:!enabled},async()=>{
 assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/u);
 const ids={admin:'90001',moderator:'20001',executor:'30001',citizen:'10003'};
 const call=(path,body)=>fetch(origin+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined);
 async function read(user,query=''){
  const response=await call('/api/messages?id='+user+query);
  assert.equal(response.status,200);
  return response.json();
 }
 async function push(user,data){
  const before=(await read(user)).messages.at(-1)?.id||0;
  const response=await call('/api/send',{id:user,...data});
  assert.equal(response.status,200,await response.text());
  return (await read(user,'&after='+before)).messages.filter(row=>!row.mine);
 }
 const send=(user,text)=>push(user,{action:'text',text});
 const press=(user,payload,messageId)=>push(user,{action:'button',payload,messageId});
 const button=(rows,pattern)=>{
  const found=rows.flatMap(row=>row.buttons.map(b=>({...b,messageId:row.id}))).find(b=>pattern.test(b.text));
  assert.ok(found,`Нет кнопки ${pattern}: ${rows.map(m=>m.text).join(' | ').slice(0,1000)}`);
  return found;
 };
 const find=(rows,pattern)=>{
  const found=rows.find(m=>pattern.test(m.text));
  assert.ok(found,`Нет ${pattern}: ${rows.map(m=>m.text).join(' | ').slice(0,1000)}`);
  return found;
 };
 const choose=(user,rows,pattern,fromMessage=false)=>{
  const selected=button(rows,pattern);
  return press(user,selected.payload,fromMessage?selected.messageId:undefined);
 };
 async function filesAfter(cursor,count){
  for(let turn=0;turn<70;turn++){
   const {messages}=await read(ids.admin,'&after='+cursor);
   if(messages.some(message=>/Формирование завершено/.test(message.text))){
    const files=messages.flatMap(message=>message.attachments).filter(file=>file.type==='file');
    assert.equal(files.length,count);
    return files;
   }
   await delay(80);
  }
  assert.fail('Пакет отчётов не завершился');
 }
 async function download(file){
  const result=await call('/api/file?'+new URLSearchParams({id:ids.admin,key:file.payload.key}));
  assert.equal(result.status,200);
  return Buffer.from(await result.arrayBuffer());
 }
 try{
  const actor=await service.findUser(ids.admin);
  const a=ids.admin;
  for(const [role,id] of Object.entries(ids)){
   const page=await send(id,'/menu');
   assert.ok(page.some(row=>row.buttons.length),role);
  }
  await press(a,'adm:queue:all');
  let rows=await press(a,'list:page:0');
  const first=find(rows,/Страница 1 из/);
  assert.equal(first.buttons.filter(b=>b.payload.startsWith('view:')).length,3);
  assert.ok(first.buttons.some(b=>b.payload==='menu'));
  const next=button([first],/Следующая страница/);
  assert.deepEqual(await press(a,next.payload,first.id),[]);
  let changed=(await read(a,'&editAfter=0&visibleFrom='+first.id)).edits.find(row=>row.id===first.id);
  assert.match(changed.text,/Страница 2 из/);
  let pageCursor=(await read(a,'&editAfter=0&visibleFrom='+first.id)).editCursor;
  const nextAgain=button([changed],/Следующая страница/);
  assert.deepEqual(await press(a,nextAgain.payload,first.id),[]);
  changed=(await read(a,'&editAfter='+pageCursor+'&visibleFrom='+first.id)).edits.find(row=>row.id===first.id);
  assert.match(changed.text,/Страница 3 из/);
  const stale=await call('/api/send',{id:a,action:'button',payload:next.payload,messageId:first.id});
  assert.equal(stale.status,409);
  const onThird=await choose(a,[changed],/Открыть №/,true);
  rows=await choose(a,onThird,/Назад к списку/,true);
  find(rows,/Страница 3 из/);
  const search=button(rows,/Поиск по номеру/);
  assert.deepEqual(await press(a,search.payload,search.messageId),[]);
  find((await read(a)).messages.filter(row=>row.id===search.messageId),/Введите регистрационный номер/);
  find(await send(a,'№2026-0001'),/Обращение №2026-0001/);
  const dummy=await press(a,'adm:queue:all');
  const missing=button(dummy,/Предыдущая|Следующая страница/);
  // A missing source message invokes the normal reply fallback.
  const rescue=await press(a,missing.payload,99999999999);
  find(rescue,/Страница/);

  await db.query(`INSERT INTO users(max_id,full_name,display_name)
   SELECT (9900500000+i)::text,'Тест Навигация '||i,'Тест Навигация '||i FROM generate_series(1,32) i ON CONFLICT DO NOTHING`);
  rows=await press(a,'adm:users');
  rows=await choose(a,rows,/Граждане/);
  assert.ok(Number(find(rows,/Найдено: \d+/).text.match(/Найдено: (\d+)/)[1])>25);
  rows=await choose(a,rows,/Следующая страница/);
  find(rows,/Страница 2 из/);
  const userCard=await choose(a,rows,/Тест Навигация/);
  rows=await choose(a,userCard,/Назад к списку/);
  find(rows,/Страница 2 из/);
  await press(a,'manage:search');
  rows=await send(a,'Тест Навигация');
  find(rows,/Найдено: 32/);
  await press(a,'manage:search');
  rows=await send(a,'9900500001');
  find(rows,/Найдено: 1/);
  rows=await choose(a,rows,/Тест Навигация 1/);
  const changedUser=await service.findUser('9900500001');
  let dialog=await choose(a,rows,/Изменить роль/);
  dialog=await choose(a,dialog,/Модератор/);
  rows=await choose(a,dialog,/Нет, отменить/);
  assert.equal((await service.findUser(changedUser.max_id)).role,'citizen');
  dialog=await choose(a,rows,/Изменить роль/);
  dialog=await choose(a,dialog,/Модератор/);
  rows=await choose(a,dialog,/Да, подтвердить/);
  assert.equal((await service.findUser(changedUser.max_id)).role,'moderator');
  dialog=await choose(a,rows,/Заблокировать/);
  rows=await choose(a,dialog,/Да, подтвердить/);
  assert.equal((await service.findUser(changedUser.max_id)).is_active,false);
  dialog=await choose(a,rows,/Восстановить доступ/);
  await choose(a,dialog,/Да, подтвердить/);
  assert.equal((await service.findUser(changedUser.max_id)).is_active,true);
  await assert.rejects(service.roleChange(actor,actor,'citizen'),/Последний активный/);
  await assert.rejects(service.accountBlock(actor,actor.id,false),/Последний активный/);
  const executor=await service.findUser(ids.executor);
  if(await service.accountAssignments(executor.id))
   await assert.rejects(service.roleChange(actor,executor,'citizen'),/активные обращения/);

  let parent=await db.one("SELECT id FROM categories WHERE name='Навигация QA — масштаб'");
  if(!parent)parent=await db.one("INSERT INTO categories(name,sort_order) VALUES('Навигация QA — масштаб',-1) RETURNING id");
  await db.query(`INSERT INTO categories(name,parent_id,sort_order) SELECT 'Подкатегория QA '||i,$1,i
   FROM generate_series(1,105) i ON CONFLICT DO NOTHING`,[parent.id]);
  rows=await press(a,'adm:categories');
  rows=await choose(a,rows,/Навигация QA — масштаб/);
  find(rows,/Подкатегорий: 105/);
  rows=await choose(a,rows,/Следующая страница/);
  find(rows,/Страница 2 из 21/);
  dialog=await choose(a,rows,/Добавить подкатегорию/);
  rows=await send(a,'Дополнительная подкатегория QA');
  find(rows,/Подкатегорий: 106/);
  const category=await choose(a,rows,/Подкатегория QA \d+/);
  find(category,/Ответственный исполнитель не назначен/);
  dialog=await choose(a,category,/Изменить название/);
  rows=await send(a,'Новое название QA');
  find(rows,/Новое название QA/);
  dialog=await choose(a,rows,/^Скрыть$/);
  rows=await choose(a,dialog,/Да, подтвердить/);
  find(rows,/Видимость: скрыта/);
  dialog=await choose(a,rows,/Восстановить видимость/);
  rows=await choose(a,dialog,/Да, подтвердить/);
  find(rows,/Видимость: показывается/);
  find(await choose(a,rows,/Настроить маршрутизацию/),/Не закреплены/);

  for(const scope of ['all','moderation','active','completed','answers','overdue','waiting','no_executor']){
   rows=await press(a,'adm:queue:'+scope);
   dialog=await press(a,'list:reset');
   await choose(a,dialog,/Да, сбросить всё/);
   rows=await press(a,'list:page:0');
   const total=Number(find(rows,/Найдено обращений:/).text.match(/Найдено обращений: (\d+)/)[1]);
   rows=await choose(a,rows,/Сформировать отчёт/);
   assert.equal(Number(find(rows,/Источник выборки/).text.match(/Найдено обращений: (\d+)/)[1]),total);
   const report=await periodReport(actor,{scope});
   const list=await listComplaints(actor,scope,{},0,200);
   assert.equal(report.total,total);
   assert.deepEqual(report.rows.map(item=>item.reg_number).sort(),list.rows.map(item=>item.reg_number).sort());
   const sent=await press(a,'report:file:csv');
   const file=sent.flatMap(m=>m.attachments).find(x=>x.type==='file');
   const data=(await download(file)).toString();
   assert.deepEqual([...data.matchAll(/^"(\d{4}-\d+)";/gm)].map(item=>item[1]).sort(),report.rows.map(item=>item.reg_number).sort());
  }
  await press(a,'adm:queue:all');
  await press(a,'list:report');
  for(const [select,count] of [[['Сводный PDF','Подробный PDF'],2],[['Сводный PDF','CSV статистики'],2],[['Выбрать все'],5]]){
   let picker=await press(a,'report:files');
   for(const name of select){
    const option=button(picker,new RegExp(name));
    await press(a,option.payload,option.messageId);
    const edited=(await read(a,'&editAfter=0&visibleFrom='+option.messageId)).edits.find(row=>row.id===option.messageId);
    assert.ok(edited);
    picker=[edited];
   }
   const cursor=(await read(a)).messages.at(-1).id;
   const generate=button(picker,/Сформировать выбранные/);
   rows=await press(a,generate.payload);
   const launch=count===5?button(rows,/Подтвердить формирование/):generate;
   if(count===5)await press(a,launch.payload);
   await press(a,launch.payload);
   const files=await filesAfter(cursor,count);
   const matchingId=new Set(files.map(item=>item.payload.title.match(/(\d{4}-\d{2}-\d{2}-[0-9a-f]{8})\./)?.[1]));
   assert.equal(matchingId.size,1);
   assert.ok(!matchingId.has(undefined));
   for(const file of files)assert.ok((await download(file)).byteLength>10);
  }

  const c=ids.citizen;
  await send(c,'/menu');
  rows=await press(c,'new');
  rows=await choose(c,rows,/Дороги и транспорт/);
  rows=await choose(c,rows,/Ямы, выбоины/);
  rows=await send(c,'Черновик для проверки безопасной навигации.');
  const old=button(rows,/Главное меню/);
  rows=await press(c,old.payload);
  rows=await choose(c,rows,/Сохранить черновик/);
  assert.equal((await service.listDrafts(await service.findUser(c))).length,1);
  rows=await choose(c,rows,/Продолжить создание обращения/);
  find(rows,/Укажите населённый пункт/);
  rows=await press(c,'menu');
  rows=await choose(c,rows,/Отменить создание обращения/);
  await choose(c,rows,/Да, отменить и выйти/);
  const d=ids.executor;
  const active=await db.one("SELECT id FROM complaints WHERE executor_id=$1 AND status='in_work' ORDER BY id LIMIT 1",[executor.id]);
  assert.ok(active);
  rows=await press(d,'view:'+active.id);
  if(rows.some(row=>row.buttons.some(item=>item.payload.startsWith('ex:accept:'))))
   rows=await choose(d,rows,/Принять в работу/);
  await choose(d,rows,/Подготовить ответ|Доработать ответ/);
  await send(d,'Черновик ответа исполнителя.');
  rows=await send(d,'/menu');
  rows=await choose(d,rows,/Сохранить черновик/);
  rows=await choose(d,rows,/Продолжить подготовку ответа/);
  rows=await choose(d,rows,/Обращение №/);
  find(rows,/Черновик ответа исполнителя/);
  rows=await choose(d,rows,/Отменить подготовку ответа/);
  await choose(d,rows,/Да, отменить подготовку/);
 }finally{
  await db.end();
 }
});

