import test from 'node:test';
import assert from 'node:assert/strict';
import db from '../db/index.js';
import * as service from '../bot/service.js';
import {assignmentVersion,complaintStatus,dateExample} from '../bot/pure.js';
import {findSettlements} from '../bot/settlements.js';

const enabled=process.env.NAVIGATION_QA==='isolated';
const origin=process.env.FEEDBACK_TEST_URL;
const citizen='10002',moderator='20001',executor='30001',secondExecutor='30002',admin='90001';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5UAAAAASUVORK5CYII=','base64');

async function request(path,data){
 const result=await fetch(origin+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:undefined);
 assert.ok(result.ok,`${result.status} ${result.ok?'':await result.text()}`);
 return result.json();
}
const history=(id,query='')=>request('/api/messages?id='+id+query);
async function send(id,data){
 const before=(await history(id)).messages.at(-1)?.id||0;
 await request('/api/send',{id,...data});
 const {messages,edits=[]}=await history(id,'&after='+before+
  (data.messageId?'&editAfter=0&visibleFrom='+data.messageId:''));
 return [...messages.filter(row=>!row.mine),
  ...edits.filter(row=>row.id===data.messageId)];
}
const text=(id,value)=>send(id,{action:'text',text:value});
function find(rows,pattern){
 const row=rows.find(item=>pattern.test(item.text));
 assert.ok(row,`Нет сообщения ${pattern}: ${rows.map(m=>m.text).join(' | ')}`);
 return row;
}
function action(rows,pattern){
 for(const row of rows){
  const found=row.buttons.find(item=>pattern.test(item.text));
  if(found)return {action:'button',payload:found.payload,messageId:row.id};
 }
 assert.fail(`Нет кнопки ${pattern}: ${rows.flatMap(row=>row.buttons.map(item=>item.text)).join(', ')}`);
}
const choose=(id,rows,pattern)=>send(id,action(rows,pattern));
const latest=async(id,pattern)=>find((await history(id)).messages.toReversed(),pattern);
async function upload(id){
 const response=await fetch(origin+'/api/attach?'+new URLSearchParams({id,name:'retained.png'}),
  {method:'POST',headers:{'Content-Type':'image/png'},body:png});
 assert.equal(response.status,200,await response.text());
}

test('редактирование места, активные панели, назначение и незавершённый ответ',{skip:!enabled},async()=>{
 assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/u);
 const citizenUser=await service.findUser(citizen);
 const adminUser=await service.findUser(admin);
 const moderatorUser=await service.findUser(moderator);
 const executorUser=await service.findUser(executor);
 try{
  const category=(await service.categories()).find(row=>row.name==='Дороги и транспорт');
  const subcategory=(await service.categories(category.id))[0];
  const createCase=description=>service.createComplaint(citizenUser,{category_id:category.id,subcategory_id:subcategory.id,
   description,incident_at:new Date(Date.now()-60000),settlement_id:findSettlements('Кострома')[0].id,landmark:'ул. Ленина, д. 7'});
  const makeCase=async description=>{
   const created=await createCase(description);
   await service.approveComplaint(created.id,moderatorUser);
   await text(admin,'/menu');
   return created;
  };
  for(const [id,button,screen] of [
   [citizen,/Мои обращения/,/Найдено обращений/],[moderator,/Очередь модерации/,/Очередь модерации/],
   [executor,/Мои задачи/,/Мои задачи/],[admin,/Администрирование/,/Управление сервисом/]
  ]){
   const home=find(await text(id,'/menu'),/Выберите действие/);
   const cursor=(await history(id)).messages.at(-1).id;
   const opened=find(await choose(id,[home],button),screen);
   assert.equal(opened.id,home.id);
   assert.deepEqual((await history(id,'&after='+cursor)).messages,[]);
   const back=find(await choose(id,[opened],/Главное меню/),/Выберите действие/);
   assert.equal(back.id,home.id);
   assert.deepEqual((await history(id)).messages.find(row=>row.id===home.id),back);
  }
  const report=find(await text(admin,'/stats'),/Отчётность/);
  let rows=await choose(admin,[report],/Выбрать период/);
  rows=await choose(admin,rows,/Последние 7 дней/);
  const saved=find(rows,/Период: \d/).text.match(/^Период: (.+)/m)[1];
  rows=await choose(admin,rows,/Выбрать период/);
  rows=await choose(admin,rows,/Произвольный период/);
  rows=await text(admin,'01.01.2026');
  rows=await choose(admin,rows,/^Назад$/);
  find(rows,/Ранее введено: 01.01.2026/);
  rows=await choose(admin,rows,/^Назад$/);
  assert.ok(find(rows,/^Период:/).text.includes(saved));
  const available=action(rows,/Назад к отчёту/);
  await db.query('DELETE FROM demo_messages WHERE max_id=$1 AND id=$2',[admin,available.messageId]);
  const fallback=find(await send(admin,available),/Отчётность/);
  assert.notEqual(fallback.id,available.messageId);
  find(await send(admin,available),/кнопка устарела/);
  assert.equal((await service.getSession(adminUser)).data.filters.period,saved);

  rows=await choose(citizen,[await latest(citizen,/Выберите действие/)],/Подать обращение/);
  rows=await choose(citizen,rows,/Дороги и транспорт/);
  rows=await choose(citizen,rows,/Ямы, выбоины/);
  await text(citizen,'Дорожка в парке повреждена рядом со входом.');
  rows=await text(citizen,'Кострома');
  rows=await choose(citizen,rows,/Да, всё верно/);
  rows=await choose(citizen,rows,/Парк или сквер/);
  rows=await choose(citizen,rows,/^Назад$/);
  find(rows,/Где возникла проблема/);
  await choose(citizen,rows,/Парк или сквер/);
  rows=await text(citizen,'Парк Победы, возле главного входа');
  const review=find(rows,/Проверьте место происшествия/);
  assert.deepEqual(review.buttonRows.map(row=>row.map(button=>button.text)),[
   ['✅ Да, всё верно'],['Изменить место','Изменить населённый пункт'],['🏠 Главное меню']
  ]);
  const reviewing=await createCase('Обращение, которое модератор рассматривает сейчас.');
  const moderatorCard=await send(moderator,{action:'button',payload:'view:'+reviewing.id});
  const moderationPrompt=await choose(moderator,moderatorCard,/Запросить дополнение/);
  const moderatorState=await service.getSession(moderatorUser);
  const locationState=await service.getSession(citizenUser);
  const previous=await makeCase('Предыдущее обращение гражданина.');
  const assigned=await service.complaint(previous.id);
  assert.equal(await service.acceptComplaint(previous.id,executorUser,assignmentVersion(assigned)),true);
  const officialText='Официальный ответ по предыдущему обращению.';
  const response=await service.submitAnswer(previous.id,executorUser,officialText);
  await text(admin,'/menu');
  assert.deepEqual(await service.getSession(moderatorUser),moderatorState);
  const responseNotice=await latest(moderator,/Официальный ответ по предыдущему обращению/);
  action([responseNotice],/Согласовать ответ/);
  await service.approveAnswer(previous.id,moderatorUser,response.id);
  await text(admin,'/menu');
  const official=await latest(citizen,/Официальный ответ по предыдущему обращению/);
  assert.deepEqual(await service.getSession(citizenUser),locationState);
  const cancel=await choose(moderator,moderationPrompt,/Отменить запрос уточнения/);
  await choose(moderator,cancel,/Да, отменить/);
  rows=await choose(citizen,rows,/^Изменить место$/);
  assert.equal(find(rows,/Сейчас указано: Парк Победы, возле главного входа/).id,review.id);
  rows=await choose(citizen,rows,/Оставить прежнее место/);
  find(rows,/Место: Парк Победы, возле главного входа/);
  await choose(citizen,rows,/^Изменить место$/);
  rows=await text(citizen,'Парк Победы, возле детской площадки');
  find(rows,/Место: Парк Победы, возле детской площадки/);
  rows=await choose(citizen,rows,/Изменить населённый пункт/);
  await text(citizen,'Кологрив');
  rows=await choose(citizen,[await latest(citizen,/Найден населённый пункт/)],/Да, всё верно/);
  rows=await choose(citizen,rows,/Парк или сквер/);
  rows=await text(citizen,'Парк культуры');
  rows=await choose(citizen,rows,/Оставить прежний населённый пункт/);
  find(rows,/Населённый пункт: Кострома[\s\S]*Парк Победы, возле детской площадки/);
  await choose(citizen,rows,/Да, всё верно/);
  rows=await text(citizen,dateExample(new Date(Date.now()-60000)));
  rows=await choose(citizen,rows,/^Готово$/);
  rows=await choose(citizen,rows,/^Изменить место$/);
  rows=await choose(citizen,rows,/Выбрать улицу, парк или другое место/);
  await choose(citizen,rows,/Улица или двор/);
  rows=await text(citizen,'ул. Войкова, д. 15А');
  rows=await choose(citizen,rows,/Оставить прежнее место/);
  find(rows,/Проверьте обращение[\s\S]*Парк Победы, возле детской площадки/);
  assert.ok((await history(citizen)).messages.some(row=>row.mine&&row.text==='ул. Войкова, д. 15А'));
  rows=await choose(citizen,rows,/Отменить создание обращения/);
  await choose(citizen,rows,/Да, удалить черновик/);
  assert.deepEqual((await history(citizen)).messages.find(row=>row.id===official.id),official);

  const first=await makeCase('Первое обращение для проверки входящего уведомления.');
  const notice=await latest(executor,/Первое обращение для проверки/);
  assert.match(notice.text,/Ожидает принятия в работу/);
  assert.deepEqual(notice.buttonRows.map(row=>row.map(button=>button.text)),[
   ['✅ Принять в работу'],['Запросить уточнение','Не моя компетенция'],['История обращения'],['🏠 Главное меню']
  ]);
  const originalAccept=action([notice],/Принять в работу/);
  rows=await send(executor,originalAccept);
  find(rows,/Статус: В работе/);
  await choose(executor,rows,/Подготовить ответ/);
  await text(executor,'Ответ по первому обращению с фотографией.');
  await upload(executor);
  const answer=await service.getSession(executorUser);
  assert.equal(answer.data.attachments.length,1);
  const second=await makeCase('Второе обращение для проверки входящего уведомления.');
  const next=await latest(executor,/Второе обращение для проверки/);
  assert.deepEqual(await service.getSession(executorUser),answer);
  rows=await choose(executor,[next],/Принять в работу/);
  rows=await choose(executor,rows,/Продолжить подготовку/);
  find(rows,/Ответ по первому обращению/);
  assert.equal((await service.complaint(second.id)).executor_accepted_at,null);
  rows=await choose(executor,[next],/Принять в работу/);
  rows=await choose(executor,rows,/Сохранить черновик и перейти/);
  find(rows,/Второе обращение для проверки/);
  assert.equal(complaintStatus(await service.complaint(second.id)),'В работе');
  const paused=(await service.listDrafts(executorUser)).find(draft=>draft.draft_key==='e-'+first.id);
  assert.equal(paused.data.attachments.length,1);
  assert.deepEqual((await history(executor)).messages.find(row=>row.id===notice.id),notice);
  assert.deepEqual((await history(executor)).messages.find(row=>row.id===next.id),next);
  await service.assignComplaint(first.id,await service.findUser(secondExecutor),adminUser);
  await service.assignComplaint(first.id,executorUser,adminUser);
  assert.equal((await service.complaint(first.id)).executor_accepted_at,null);
  find(await send(executor,originalAccept),/действие уже недоступно/);
  assert.equal((await service.complaint(first.id)).executor_accepted_at,null);
  await text(admin,'/menu');
  const updated=await latest(executor,/Первое обращение для проверки/);
  const fresh=action([updated],/Принять в работу/);
  assert.notEqual(fresh.payload,originalAccept.payload);
  await Promise.all([send(executor,fresh),send(executor,fresh)]);
  const audit=await service.assignmentHistory(first.id);
  assert.equal(audit.filter(event=>event.action==='executor_accepted').length,2);
 }finally{
  await db.end();
 }
});
