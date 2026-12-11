import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import db from '../db/index.js';
import {dateExample} from '../bot/pure.js';
import {findUser,getSession,updatePersonal} from '../bot/service.js';

const enabled=process.env.PROFILE_QA==='isolated';
const port=process.env.PROFILE_QA_PORT;
const origin='http://127.0.0.1:'+port;
const citizen='10001';

test('регистрация, ошибки региона и почты, правка анкеты и перезапуск',{skip:!enabled,timeout:60000},async()=>{
 assert.match(process.env.PG_DB||'',/^citizens_profile_qa(?:_|$)/);
 assert.match(port||'',/^\d{4,5}$/);
 const env={...process.env,LOCAL_HOST:'127.0.0.1',LOCAL_PORT:port,DEMO_SEED:'0'};
 let child,output='';
 async function start(){
  child=spawn(process.execPath,['local/server.js'],{env,stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',data=>{output+=data;});
  child.stderr.on('data',data=>{output+=data;});
  for(let turn=0;turn<100;turn++){
   if(child.exitCode!==null)break;
   const ready=await fetch(origin+'/api/people').then(r=>r.ok,()=>false);
   if(ready&&output.includes('http://localhost:'+port))return;
   await delay(50);
  }
  assert.fail('Симулятор не запустился: '+output);
 }
 async function stop(){
  if(child&&child.exitCode===null&&child.signalCode===null){
   const exit=once(child,'exit');
   child.kill();
   await exit;
  }
  output='';
 }
 async function call(path,data){
  const response=await fetch(origin+path,data?{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({id:citizen,...data})}:undefined);
  assert.ok(response.ok,`${response.status} ${response.ok?'':await response.text()}`);
  return response.json();
 }
 const latest=async()=>(await call('/api/messages?id='+citizen)).messages.filter(row=>!row.mine).at(-1);
 const send=async value=>{await call('/api/send',{action:'text',text:value});return latest();};
 async function choose(label){
  const row=await latest();
  const button=row.buttons.find(b=>label.test(b.text));
  assert.ok(button,`${label}: ${row.text}`);
  await call('/api/send',{action:'button',payload:button.payload,messageId:row.id});
  return latest();
 }
 const profile=()=>findUser(citizen);
 try{
  await start();
  await send('/start');
  await choose(/Согласен/);
  await send('Иванов Иван');
  assert.match((await send('абвгд')).text,/Не удалось найти такой регион/);
  assert.match((await send('123456')).text,/Не удалось найти такой регион/);
  const ambiguous=await send('Москов');
  assert.ok(ambiguous.buttons.some(b=>b.text==='Москва'));
  assert.ok(ambiguous.buttons.some(b=>b.text==='Московская область'));
  await choose(/^Москва$/);
  assert.ok((await choose(/^Назад$/)).buttons.some(b=>b.text==='Московская область'));
  await choose(/Указать другой регион/);
  assert.match((await send('татарстн')).text,/Возможное совпадение/);
  await choose(/Указать другой регион/);
  assert.match((await send('ТАТАРСТАН')).text,/Проверьте регион проживания[\s\S]+Республика Татарстан/);
  assert.equal((await profile()).address,null);
  assert.match((await choose(/Да, всё верно/)).text,/Регион: Республика Татарстан/);
  const wrongRegion=await send('Кострома');
  assert.match(wrongRegion.text,/не найдено «Кострома»/);
  assert.ok(wrongRegion.buttons.some(b=>b.text==='Изменить регион проживания'));
  await choose(/Указать другой населённый пункт/);
  const duplicate=await send('Высокая Гора');
  assert.ok(duplicate.buttons.some(b=>b.text.startsWith('с. Высокая Гора')));
  assert.ok(duplicate.buttons.some(b=>b.text.startsWith('п. Высокая Гора')));
  await choose(/Указать другой населённый пункт/);
  await send('г.казань');
  await choose(/Да, всё верно/);
  await choose(/Не указывать улицу/);
  await send('+7 999 123 45 67');
  for(const [bad,message] of [
   ['ыы@фыа.com',/недопустимые символы/],['ivan@маil.ru',/недопустимые символы/],['ivan..petrov@mail.ru',/Проверьте адрес/]
  ])assert.match((await send(bad)).text,message);
  assert.equal((await profile()).email,null);
  await send('  User+work@Example.com  ');
  const saved=await profile();
  assert.equal(saved.email,'User+work@Example.com');
  assert.equal(saved.address,'Республика Татарстан, г. Казань');
  await assert.rejects(updatePersonal(saved,{email:'иван@example.com'}),/Проверьте адрес/);
  await assert.rejects(updatePersonal(saved,{address:'Произвольный регион, Казань'}),/Подтвердите регион/);

  await stop();
  await start();
  assert.match((await send('/start')).text,/Выберите действие/);
  assert.deepEqual(await profile(),saved);
  await choose(/Мои данные/);
  await choose(/Изменить электронную почту/);
  await send('ivan@почта.ru');
  await choose(/Оставить прежний адрес электронной почты/);
  assert.equal((await profile()).email,saved.email);
  await choose(/Изменить электронную почту/);
  await send('ivan.petrov@mail.ru');
  assert.equal((await profile()).email,'ivan.petrov@mail.ru');
  await choose(/Изменить адрес проживания/);
  await send('Подмосковье');
  await choose(/Да, всё верно/);
  await send('Малое Учебное');
  assert.match((await choose(/Указать вручную/)).text,/не подтверждено справочником/);
  await choose(/Оставить прежний адрес проживания/);
  assert.equal((await profile()).address,saved.address);
  await choose(/Изменить адрес проживания/);
  await send('Подмосковье');
  await choose(/Да, всё верно/);
  await send('Малое Учебное');
  await choose(/Указать вручную/);
  await choose(/Да, всё верно/);
  await choose(/Не указывать улицу/);
  assert.equal((await profile()).address,'Московская область, Малое Учебное');

  await choose(/Главное меню/);
  await choose(/Подать обращение/);
  await choose(/Дороги и транспорт/);
  await choose(/Ямы, выбоины/);
  await send('Проверка регистрации жителя другого региона.');
  assert.match((await send('Казань')).text,/Населённый пункт не найден/);
  await send('Кострома');
  await choose(/Да, всё верно/);
  await choose(/Улица или двор/);
  await send('Ленина 7');
  await choose(/Да, всё верно/);
  await send(dateExample(new Date(Date.now()-60000)));
  await choose(/^Готово$/);
  await choose(/Отправить обращение/);
  const complaint=await db.one('SELECT settlement_label FROM complaints WHERE citizen_id=$1',[saved.id]);
  assert.match(complaint.settlement_label,/Кострома/);
  assert.equal(await getSession(saved),null);

  await db.query('UPDATE users SET email=$1,address=$2 WHERE id=$3',['иван@example.com','Ранее введённый регион, Казань',saved.id]);
  await send('/start');
  const legacy=await choose(/Мои данные/);
  assert.match(legacy.text,/Проверьте регион проживания/);
  assert.match(legacy.text,/адрес электронной почты нужно исправить/);
  assert.equal((await profile()).email,'иван@example.com');
  assert.equal((await profile()).address,'Ранее введённый регион, Казань');
  await choose(/Главное меню/);
  assert.match((await choose(/Мои обращения/)).text,/Найдено обращений: 1/);
 }finally{
  await stop();
  await db.end();
 }
});
