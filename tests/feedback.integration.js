
import test from 'node:test';
import assert from 'node:assert/strict';
import db from '../db/index.js';
import * as service from '../bot/service.js';
import {findSettlements} from '../bot/settlements.js';
import {periodReport} from '../bot/queries.js';
import {saveLocalFile} from '../local/files.js';
import {assignmentVersion} from '../bot/pure.js';

const enabled=process.env.FEEDBACK_TEST_POSTGRES==='1';
test('отзывы, напоминание и уточнения на отдельной PostgreSQL', {skip:!enabled},async()=>{
 const base=process.env.FEEDBACK_TEST_URL||'';
 assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base),'Укажите localhost отдельного стенда');
 assert.notEqual(process.env.FEEDBACK_TEST_CONFIRM,'demo');
 assert.equal(process.env.FEEDBACK_TEST_CONFIRM,'isolated');
 const request=async(path,data)=>{
  const response=await fetch(base+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:undefined);
  assert.ok(response.ok,`${path}: ${response.status}`);
  return response.json();
 };
 const messages=async(user,after=0)=>(await request(`/api/messages?id=${user}&after=${after}`)).messages;
 async function send(user,value,action='button'){
  const last=(await messages(user)).at(-1)?.id||0;
  await request('/api/send',{id:user,action,[action==='button'?'payload':'text']:value});
  return (await messages(user,last)).filter(row=>!row.mine);
 }
 const find=(rows,expression)=>rows.find(row=>expression.test(row.text));
 const btn=(rows,expression)=>rows.flatMap(row=>row.buttons).find(button=>expression.test(button.text)).payload;
 try{
  const owner='10002',reviewer='20001';
  const user=await service.findUser(owner),moderator=await service.findUser(reviewer),admin=await service.findUser('90001');
  const category=(await service.categories()).find(row=>row.name==='Дороги и транспорт');
  const subcategory=(await service.categories(category.id))[0];
  const settlement=findSettlements('Кострома')[0];
  const tag='Проверка оценок '+Date.now();
  const cases={};
  for(const name of ['positive','comment','skip','declined','waiting','expired']){
   const created=await service.createComplaint(user,{category_id:category.id,subcategory_id:subcategory.id,
    settlement_id:settlement.id,landmark:'ул. Учебная, д. 1',incident_at:new Date(Date.now()-60000),description:tag+' '+name});
   const assigned=await service.approveComplaint(created.id,moderator);
   const executor=await db.one('SELECT * FROM users WHERE id=$1',[assigned.executor_id]);
   if(name==='positive'){
    const cursor=(await messages(executor.max_id)).at(-1)?.id||0;
    await service.requestInfo(created.id,executor,'Укажите ближайший объект.');
    const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5UAAAAASUVORK5CYII=','base64');
    const key=await saveLocalFile(bytes,'png');
    await service.submitClarification(created.id,user,'Ориентир рядом с учебной остановкой.',[{key,kind:'image',mime:'image/png',name:'clarifying.png'}]);
    await send(executor.max_id,'/menu','text');
    const clarification=find(await messages(executor.max_id,cursor),/Ориентир рядом с учебной остановкой/);
    assert.deepEqual(clarification.attachments.map(a=>a.payload.key),[key]);
    assert.match(clarification.text,/Уточнение гражданина/);
   }
   assert.equal(await service.acceptComplaint(created.id,executor,assignmentVersion(assigned)),true);
   const answer=await service.submitAnswer(created.id,executor,'Результат учебного рассмотрения.');
   await service.approveAnswer(created.id,moderator,answer.id);
   await send(owner,'/menu','text');
   assert.equal((await service.complaint(created.id)).status,'answered');
   cases[name]=created;
  }
  const action=(name,rating)=>`cit:rate:${cases[name].id}:${rating}`;
  assert.ok(find(await send(owner,action('positive','satisfied')),/оценка сохранена/i));
  const pending=await send(owner,action('comment','unsatisfied'));
  await send(owner,btn(pending,/^Назад$/));
  assert.equal((await service.complaint(cases.comment.id)).rating,null);
  await send(owner,action('comment','unsatisfied'));
  assert.ok(find(await send(owner,'Исправление ещё не завершено.','text'),/оценка сохранена/i));
  const skip=await send(owner,action('skip','unsatisfied'));
  assert.ok(find(await send(owner,btn(skip,/Пропустить/)),/оценка сохранена/i));
  assert.ok(find(await send(owner,action('declined','declined')),/Отказ от оценки/));
  assert.ok(find(await send(owner,action('positive','unsatisfied')),/уже сохранена/));
  const reviewed=await messages(reviewer);
  assert.ok(find(reviewed,/Исправление ещё не завершено/));
  assert.ok(find(reviewed,/Комментарий не предоставлен/));
  for(const [name,days] of [['waiting',4],['expired',8],['declined',4]]){
   await db.query("UPDATE status_history SET created_at=now()-($2::int*interval '1 day') WHERE complaint_id=$1 AND new_status='answered'",[cases[name].id,days]);
  }
  await service.runPeriodic();
  await service.runPeriodic();
  await send(owner,'/menu','text');
  const roster=await db.many(`SELECT c.id,c.status,c.rating,c.rating_comment,c.rated_at,c.rating_declined_at,
   (SELECT count(*)::int FROM notifications n WHERE n.complaint_id=c.id AND n.kind='rating_reminder') AS reminders
   FROM complaints c WHERE id=ANY($1)`,[Object.values(cases).map(x=>x.id)]);
  const row=name=>roster.find(record=>record.id===cases[name].id);
  assert.equal(row('positive').rating,'satisfied');
  assert.equal(row('comment').rating,'unsatisfied');
  assert.ok(row('comment').rated_at);
  assert.equal(row('comment').status,'closed');
  assert.equal(row('skip').rating_comment,null);
  assert.ok(row('declined').rating_declined_at);
  assert.equal(row('declined').reminders,0);
  assert.equal(row('waiting').status,'answered');
  assert.equal(row('waiting').reminders,1);
  assert.equal(row('expired').status,'closed');
  assert.equal(row('expired').rating,null);
  const filters=async rating=>(await periodReport(admin,{filters:{rating}})).rows.filter(r=>r.description?.startsWith(tag));
  assert.equal((await filters('unsatisfied')).length,2);
  assert.equal((await filters('waiting')).length,1);
  assert.equal((await filters('unrated')).length,3);
  assert.equal((await filters('expired')).length,1);
  assert.equal((await filters('declined')).length,1);
 }finally{
  await db.end();
 }
});

