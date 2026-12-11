import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import sharp from 'sharp';
import {dateExample} from '../bot/pure.js';

const origin=process.env.DEMO_TEST_URL;
const citizen='10001', other='10003', moderator='20001', roadExecutor='30001',secondExecutor='30002',admin='90001';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5UAAAAASUVORK5CYII=','base64');

async function request(path,options){
 const response=await fetch(new URL(path,origin),options);
 assert.ok(response.ok,`${response.status} ${path} ${response.ok?'':await response.text()}`);
 return response;
}
async function history(id,after=0){
 return (await (await request(`/api/messages?id=${id}&after=${after}`)).json()).messages;
}
async function send(id,value,action,messageId){
 const last=(await history(id)).at(-1)?.id||0;
 await request('/api/send',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({id,action,messageId,[action==='button'?'payload':'text']:value})});
 return (await history(id,last)).filter(message=>!message.mine);
}
const text=(id,value)=>send(id,value,'text');
const click=(id,value,messageId)=>send(id,value,'button',messageId);
async function executorAction(user,id,action){
 const rows=await click(user,'view:'+id);
 const selected=rows.flatMap(row=>row.buttons).find(item=>item.payload.startsWith(`ex:${action}:${id}:`));
 assert.ok(selected,`Нет действия ${action} для обращения ${id}`);
 return click(user,selected.payload);
}
async function choosePlaceType(user,rows,label){
 rows=await choose(user,rows,/^Изменить место$/);
 rows=await choose(user,rows,/Выбрать улицу, парк или другое место/);
 return choose(user,rows,label);
}
function matching(messages,pattern){
 const actual=messages.find(item=>pattern.test(item.text));
 assert.ok(actual,`Ожидалось ${pattern}; получено ${messages.map(message=>message.text).join(' | ')}`);
 return actual;
}
function button(messages,pattern){
 const actual=messages.flatMap(message=>message.buttons).find(item=>pattern.test(item.text));
 assert.ok(actual,`Кнопка ${pattern} не найдена в ${JSON.stringify(messages)}`);
 return actual.payload;
}
const choose=(user,messages,label)=>click(user,button(messages,label));
async function startPlace(user,category,subcategory,description){
 let messages=await click(user,'new');
 while(!messages.flatMap(m=>m.buttons).some(b=>category.test(b.text))){
  messages=await choose(user,messages,/Следующая страница/);
 }
 messages=await choose(user,messages,category);
 messages=await choose(user,messages,subcategory);
 matching(messages,/опишите проблему/i);
 return text(user,description);
}
async function draft(user,category,subcategory,description){
 await startPlace(user,category,subcategory,description);
 matching(await text(user,'Москва'),/Населённый пункт не найден/);
 let messages=await text(user,'д Ефимово');
 matching(messages,/Найдено несколько/);
 const candidates=messages.flatMap(m=>m.buttons).filter(b=>b.payload.startsWith('c:candidate:'));
 assert.ok(candidates.length>1);
 messages=await click(user,candidates[0].payload);
 matching(messages,/Вы имели в виду/);
 await choose(user,messages,/Нет, выбрать другой/);
 messages=await text(user,'Г. КОЛОГРИВ');
 matching(messages,/Найден населённый пункт/);
 messages=await choose(user,messages,/Да, всё верно/);
 matching(messages,/Населённый пункт: Кологрив/);
 await choose(user,messages,/Улица или двор/);
 matching(await text(user,'Войкова'),/Укажите номер ближайшего дома/);
 messages=await text(user,'возле дома 15');
 matching(messages,/Войкова.*дома № 15/);
 await choose(user,messages,/Да, всё верно/);
 matching(await text(user,'30.02.2026 01:00'),/существующую дату/);
 matching(await text(user,dateExample(new Date(Date.now()+3600000))),/не могут быть позже/);
 messages=await text(user,dateExample(new Date(Date.now()-60000)));
 return choose(user,messages,/^Готово$/);
}
async function upload(user,name,bytes=png,contentType='image/png'){
 const before=(await history(user)).at(-1)?.id||0;
 await request('/api/attach?'+new URLSearchParams({id:user,name}),{method:'POST',headers:{'Content-Type':contentType},body:bytes});
 return (await history(user,before)).filter(m=>!m.mine);
}
async function testPhoto(width,height,background){
 return sharp({create:{width,height,channels:3,background}}).png().toBuffer();
}
async function resetFilters(user){
 return choose(user,await click(user,'list:reset'),/Да, сбросить всё/);
}
async function viewByNumber(user,number){
 await text(user,'/status');
 await click(user,'list:filters');
 await click(user,'list:number');
 await text(user,number);
 const list=await click(user,'list:page:0');
 return click(user,button(list,new RegExp(number)));
}

test('полный цикл обращения, фотографии, фильтры, отчёт и отсутствие маршрута',{skip:!origin},async()=>{
 let messages=await text(citizen,'/start');
 if(messages.some(item=>item.buttons.some(b=>b.payload==='consent:yes')))await click(citizen,'consent:yes');
 else {
  await click(citizen,'profile');
  await click(citizen,'p:reset');
 }
 matching(await text(citizen,'Иванов Ааааа2'),/Проверьте правильность/);
 await text(citizen,'О’Нил Жан-Люк');
 await choose(citizen,await text(citizen,'Ярославская область'),/Да, всё верно/);
 await choose(citizen,await text(citizen,'Ярославль'),/Да, всё верно/);
 await click(citizen,'p:skip_street');
 matching(await text(citizen,'+7999а'),/Неверный номер/);
 await text(citizen,'8 (999) 123-45-67');
 matching(await text(citizen,'scenario@example.invalid'),/Анкета заполнена/);
 const profile=matching(await click(citizen,'profile'),/Ярославская область, г\. Ярославль/);
 assert.match(profile.text,/\+79991234567/);
 assert.match(profile.text,/О’Нил Жан-Люк/);
 await click(citizen,'p:reset');
 const profileEdit=await text(citizen,'Полянин Алексей');
 const profileCancel=await choose(citizen,profileEdit,/Отменить заполнение анкеты/);
 const profileCancelYes=button(profileCancel,/Да, отменить/);
 await choose(citizen,profileCancel,/Нет, продолжить/);
 matching(await click(citizen,profileCancelYes),/устарел/);
 const activeProfilePrompt=(await history(citizen)).filter(item=>!item.mine&&item.buttons.some(b=>/Отменить заполнение анкеты/.test(b.text))).slice(-1);
 const endProfile=await choose(citizen,activeProfilePrompt,/Отменить заполнение анкеты/);
 await choose(citizen,endProfile,/Да, отменить/);
 matching(await click(citizen,'profile'),/О’Нил Жан-Люк/);
 const roleDraft=await click(admin,'adm:role');
 const roleConfirm=await choose(admin,roleDraft,/Отменить/);
 await choose(admin,roleConfirm,/Да, отменить/);
 const routes=await click(admin,'adm:routes');
 const subcategories=await choose(admin,routes,/Дороги и транспорт/);
 const route=await choose(admin,subcategories,/Ямы, выбоины/);
 const editing=await choose(admin,route,/Назначить исполнителя/);
 const routeConfirm=await choose(admin,editing,/Отменить/);
 await choose(admin,routeConfirm,/Да, отменить/);

 let current=await draft(citizen,/Дороги и транспорт/,/Ямы, выбоины/, 'Учебная проверка автоматической маршрутизации и фотографии.');
 await choose(citizen,current,/Добавить фото/);
 await upload(citizen,'citizen-horizontal.png',await testPhoto(480,240,'#5e8b3c'));
 current=await upload(citizen,'citizen-vertical.png',await testPhoto(240,480,'#88be5d'));
 current=await choose(citizen,current,/Готово/);
 matching(current,/Вложений: 2/);
 current=await choose(citizen,current,/Добавить фото/);
 await upload(citizen,'discarded.png',await testPhoto(300,220,'#2fd257'));
 current=(await history(citizen)).slice(-1);
 const cancelPhoto=await choose(citizen,current,/Отменить добавление фотографий/);
 current=await choose(citizen,cancelPhoto,/Нет, продолжить загрузку/);
 matching(current,/Новых: 1/);
 current=await choose(citizen,current,/Отменить добавление фотографий/);
 current=await choose(citizen,current,/Да, отменить добавление/);
 matching(current,/Вложений: 2/);
 current=await choose(citizen,current,/Управление вложениями/);
 current=await choose(citizen,current,/Фото № 2/);
 const deletion=await choose(citizen,current,/Удалить вложение/);
 current=await choose(citizen,deletion,/Нет, оставить/);
 current=await choose(citizen,current,/Назад к вложениям/);
 current=await choose(citizen,current,/К проверке/);
 const staleSend=button(current,/Отправить обращение/);
 current=await choose(citizen,current,/Изменить описание/);
 const invalidDescription=await text(citizen,'мало');
 current=await choose(citizen,invalidDescription,/Оставить прежнее описание/);
 assert.match(matching(current,/Вложений: 2/).text,/Учебная проверка автоматической маршрутизации/);
 current=await choose(citizen,current,/Изменить место/);
 current=await choose(citizen,current,/Выбрать улицу, парк или другое место/);
 current=await choose(citizen,current,/Изменить населённый пункт/);
 current=await text(citizen,'кострома');
 current=await choose(citizen,current,/Да, всё верно/);
 current=await choose(citizen,current,/Парк или сквер/);
 current=await text(citizen,'Парк Победы');
 current=await choose(citizen,current,/Оставить прежнее место/);
 assert.match(matching(current,/Вложений: 2/).text,/Населённый пункт: Кологрив/);
 current=await choose(citizen,current,/Изменить дату и время/);
 current=await choose(citizen,current,/Оставить прежнюю дату и время/);
 const sendCurrent=button(current,/Отправить обращение/);
 matching(await click(citizen,staleSend),/Кнопка устарела/);
 const created=matching(await click(citizen,sendCurrent),/Обращение №\d{4}-\d{4,} принято/);
 const number=created.text.match(/№(\d{4}-\d{4,})/)[1];

 const modCard=await viewByNumber(moderator,number);
 assert.equal(matching(modCard,/Учебная проверка автоматической маршрутизации/).attachments.length,2);
 const approve=button(modCard,/Одобрить/);
 const id=approve.split('~')[0].split(':').at(-1);
 const assigned=await click(moderator,approve);
 matching(assigned,/Ожидает принятия в работу/);
 matching(assigned,/Назначенный исполнитель: Илья Луговой/);
 matching(await history(citizen),/передано исполнителю для рассмотрения/);
 const execCard=await viewByNumber(roadExecutor,number);
 const attachment=execCard.flatMap(message=>message.attachments)[0];
 assert.ok(attachment);
 const query=new URLSearchParams({id:roadExecutor,key:attachment.payload.key});
 const image=await request('/api/file?'+query);
 assert.equal(image.headers.get('content-type'),'image/png');
 assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).width,480);
 query.set('id',other);
 assert.equal((await fetch(new URL('/api/file?'+query,origin))).status,404);
 matching(await click(other,'view:'+id),/недоступно/);

 await click(roadExecutor,button(execCard,/Принять в работу/));
 let answerDraft=await executorAction(roadExecutor,id,'answer');
 const emptyAnswerCancel=await choose(roadExecutor,answerDraft,/Отменить подготовку/);
 matching(await choose(roadExecutor,emptyAnswerCancel,/Да, отменить подготовку/),/В работе/);
 await executorAction(roadExecutor,id,'answer');
 answerDraft=await text(roadExecutor,'Ответ будет отменён и не отправится.');
 await request('/api/attach?id='+roadExecutor,{method:'POST',headers:{'Content-Type':'image/png'},body:png});
 matching(await click(roadExecutor,button(answerDraft,/Изменить текст/)),/Ответ будет отменён/);
 answerDraft=await text(roadExecutor,'Ответ с сохранённым вложением.');
 const cancel=await click(roadExecutor,button(answerDraft,/Отменить подготовку/));
 matching(cancel,/Черновик ответа будет удалён/);
 matching(await choose(roadExecutor,cancel,/Да, отменить подготовку/),/В работе/);
 await executorAction(roadExecutor,id,'answer');
 answerDraft=await text(roadExecutor,'Учебный ответ для проверки согласования.');
 answerDraft=await upload(roadExecutor,'revision-only.png',await testPhoto(300,220,'#823870'));
 assert.equal(matching(answerDraft,/Проверьте ответ/).attachments.length,1);
 await choose(roadExecutor,answerDraft,/на согласование/i);
 const reviewing=await click(moderator,'view:'+id);
 const firstResponse=matching(reviewing,/Учебный ответ для проверки согласования/);
 assert.equal(firstResponse.attachments.length,1);
 const firstButton=button([firstResponse],/Согласовать ответ/);
 assert.equal(matching(reviewing,/Учебная проверка автоматической маршрутизации/).attachments.length,2);
 await choose(moderator,reviewing,/Вернуть на доработку/);
 matching(await text(moderator,'Укажите срок работ по обращению.'),/возвращён исполнителю/);
 const revision=await executorAction(roadExecutor,id,'answer');
 assert.equal(matching(revision,/Причина возврата: Укажите срок/).attachments.length,1);
 await text(roadExecutor,'Учебный ответ: проверка назначена на ближайший рабочий день.');
 await upload(roadExecutor,'executor-horizontal.png',await testPhoto(540,230,'#416c9b'));
 const rotated=await sharp({create:{width:540,height:230,channels:3,background:'#2f426d'}})
  .withMetadata({orientation:6}).jpeg().toBuffer();
 answerDraft=await upload(roadExecutor,'executor-vertical.jpg',rotated,'image/jpeg');
 assert.equal(matching(answerDraft,/Проверьте ответ/).attachments.length,2);
 await choose(roadExecutor,answerDraft,/на согласование/i);
 matching(await click(moderator,firstButton),/действие уже недоступно/);
 const latest=await click(moderator,'view:'+id);
 const latestBlock=matching(latest,/проверка назначена/);
 assert.equal(latestBlock.attachments.length,2);
 assert.ok(latestBlock.attachments.every(a=>a.payload.title.startsWith('executor-')));
 const photoKeys=latestBlock.attachments.map(a=>a.payload.key);
 const legacyKey=firstResponse.attachments[0].payload.key;
 matching(await choose(moderator,latest,/Согласовать ответ/),/Ответ согласован/);
 const receipt=matching(await history(citizen),/проверка назначена/);
 assert.deepEqual(receipt.attachments.map(a=>a.payload.key),photoKeys);
 assert.ok(receipt.buttons.some(b=>b.text==='Не хочу оценивать'));
 assert.equal((await fetch(new URL('/api/file?'+new URLSearchParams({id:citizen,key:legacyKey}),origin))).status,404);
 matching(await click(citizen,`cit:rate:${id}:satisfied`),/Спасибо за отзыв/);
 matching(await click(citizen,`cit:rate:${id}:satisfied`),/Оценка уже сохранена/);
 const adminCard=await click(admin,'view:'+id);
 matching(adminCard,/Исполнитель: Илья Луговой/);
 let versions=await choose(admin,adminCard,/История версий ответа/);
 versions=await choose(admin,versions,/Более ранняя версия/);
 assert.equal(matching(versions,/Учебный ответ для проверки согласования/).attachments[0].payload.key,legacyKey);
 matching(await click(admin,'adm:history:'+id),/Ожидает принятия в работу · Илья Луговой/);

 current=await draft(citizen,/Экология и зелёные/,/Несанкционированные свалки/, 'Учебная проверка статуса без исполнителя.');
 const second=matching(await choose(citizen,current,/Отправить обращение/),/Обращение №\d{4}-\d{4,} принято/).text.match(/№(\d{4}-\d{4,})/)[1];
 const approval=button(await viewByNumber(moderator,second),/Одобрить/);
 const secondId=approval.split('~')[0].split(':').at(-1);
 const requestDraft=await click(moderator,'mod:info:'+secondId);
 const cancelRequest=await choose(moderator,requestDraft,/Отменить запрос уточнения/);
 matching(await choose(moderator,cancelRequest,/Да, отменить/),/Новое/);
 await click(moderator,'mod:info:'+secondId);
 matching(await text(moderator,'Укажите ближайший ориентир к участку.'),/Запрос отправлен/);
 await click(citizen,'cit:info:'+secondId);
 const unsentClarification=await text(citizen,'Это уточнение требуется отменить.');
 const removeClarification=await choose(citizen,unsentClarification,/Отменить/);
 await choose(citizen,removeClarification,/Да, отменить/);
 await click(citizen,'cit:info:'+secondId);
 await text(citizen,'Рядом с учебной остановкой.');
 const clarification=await upload(citizen,'clarification.png',await testPhoto(360,280,'#e3a931'));
 matching(await choose(citizen,clarification,/Отправить уточнение/),/Уточнение передано/);
 const approvalAfterInfo=button(await viewByNumber(moderator,second),/Одобрить/);
 matching(await click(moderator,approvalAfterInfo),/Ожидает назначения исполнителя/);
 matching(await history(citizen),new RegExp(`№${second}.*ожидает назначения`));
 matching(await click(admin,'view:'+secondId),/Исполнитель: Не назначен/);
 messages=await click(admin,'adm:reassign:'+secondId);
 matching(messages,/ЖКХ и коммунальные сети/);
 matching(await click(admin,button(messages,/Вера Ясенева/)),/Исполнитель: Вера Ясенева/);
 matching(await viewByNumber(secondExecutor,second),/Ожидает принятия в работу/);
 messages=await click(admin,'adm:reassign:'+secondId);
 matching(await click(admin,button(messages,/Илья Луговой/)),/Исполнитель: Илья Луговой/);
 matching(await click(admin,'adm:history:'+secondId),/Вера Ясенева → Илья Луговой/);
 matching(await click(secondExecutor,'view:'+secondId),/недоступно/);
 await executorAction(roadExecutor,secondId,'decline');
 matching(await text(roadExecutor,'Учебный вопрос другого направления.'),/возвращено администратору/);
 matching(await click(admin,'view:'+secondId),/Ожидает переназначения/);

 current=await draft(other,/Дороги и транспорт/,/Ямы, выбоины/, 'Проверка отклонения учебного обращения.');
 const third=matching(await choose(other,current,/Отправить обращение/),/Обращение №\d{4}-\d{4,} принято/).text.match(/№(\d{4}-\d{4,})/)[1];
 const rejectedCard=await viewByNumber(moderator,third);
 const rejectButton=button(rejectedCard,/Отклонить/);
 const rejectDraft=await click(moderator,rejectButton);
 const rejectConfirm=await choose(moderator,rejectDraft,/Отменить отклонение/);
 matching(await choose(moderator,rejectConfirm,/Да, отменить/),/Новое/);
 await click(moderator,rejectButton);
 matching(await text(moderator,'Дублирует ранее поданное учебное обращение.'),/Обращение отклонено/);
 matching(await history(other),new RegExp(`№${third} отклонено`));

 await text(admin,'/status');
 await resetFilters(admin);
 const all=await click(admin,'list:page:0');
 matching(await click(admin,button(all,/Следующая страница/)),/Обращения/);
 await click(admin,'list:filters');
 const category=await click(admin,'list:category');
 await click(admin,button(category,/Дороги и транспорт/));
 await click(admin,'list:place_input');
 await text(admin,'г. Кологрив');
 await click(admin,'list:order');
 await click(admin,'list:sort:old');
 messages=await click(admin,'list:page:0');
 matching(messages,/Фильтры: Категория: Дороги и транспорт · Населённый пункт: г. Кологрив/);
 matching(messages,/Сначала старые/);
 await click(admin,'list:filters');
 await click(admin,'list:start');
 const listEnd=await text(admin,'01.01.2000');
 const listDateCancel=await choose(admin,listEnd,/Отменить ввод периода/);
 matching(await choose(admin,listDateCancel,/Да, отменить/),/Период: За всё время/);
 messages=await click(admin,'list:back');
 matching(messages,/Категория: Дороги и транспорт · Населённый пункт: г. Кологрив/);
 matching(await click(admin,'list:report'),/Активные фильтры: Категория: Дороги и транспорт/);
 const filtered=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(filtered,new RegExp(number));
 assert.doesNotMatch(filtered,new RegExp(second));
 await click(admin,'report:list');
 await click(admin,'list:clear:place');
 await click(admin,'list:period_pick:month');
 const selectedGroup=await click(admin,'list:status:active');
 matching(selectedGroup,/Статус: Актуальные/);
 assert.ok(selectedGroup.some(message=>message.buttons.some(b=>b.text==='✓ Статус')));
 matching(await click(admin,'list:clear:period'),/Статус: Актуальные/);
 await click(admin,'list:sort:due');
 matching(await click(admin,'list:page:0'),/По ближайшему сроку ответа/);
 await click(admin,'list:executor:none');
 const without=await click(admin,'list:page:0');
 matching(without,/Исполнитель: Не назначен/);
 await click(admin,'list:number');
 await text(admin,'9999-999999');
 matching(await click(admin,'list:page:0'),/Найдено обращений: 0/);
 await resetFilters(admin);
 const first=await click(admin,'list:page:0');
 const pageTwo=await click(admin,button(first,/Следующая страница/));
 const caseCard=await click(admin,button(pageTwo,/Открыть №/));
 matching(await click(admin,button(caseCard,/Назад к списку/)),/Страница 2 из/);
 await text(admin,'/stats');
 await click(admin,'report:custom');
 await text(admin,'01.01.2000');
 matching(await text(admin,'31.12.1999'),/не раньше/);
 matching(await text(admin,dateExample().slice(0,10)),/Найдено обращений/);
 matching(await click(admin,'report:statistics'),/Среднее время ответа/);
 messages=await click(admin,'report:csv');
 const report=messages.flatMap(message=>message.attachments).find(item=>item.type==='file');
 assert.ok(report);
 const reportPath='/api/file?'+new URLSearchParams({id:admin,key:report.payload.key});
 const csv=await request(reportPath);
 assert.match(csv.headers.get('content-disposition'),/attachment; filename=.*\.csv/);
 assert.match(await csv.text(),/Период отчёта.*Положительных оценок/s);
 assert.equal((await fetch(new URL(reportPath.replace(`id=${admin}`,`id=${citizen}`),origin))).status,404);

 await text(admin,'/stats');
 await click(admin,'report:custom');
 await text(admin,'01.01.2000');
 matching(await text(admin,'02.01.2000'),/Найдено обращений: 0/);
 await click(admin,'report:custom');
 const reportEnd=await text(admin,'01.01.2001');
 const reportCancel=await choose(admin,reportEnd,/Отменить ввод дат отчёта/);
 matching(await choose(admin,reportCancel,/Да, отменить/),/01.01.2000–02.01.2000/);
 const empty=await download(admin,'report:file:csv','csv');
 assert.equal((await empty.text()).split('\r\n').length,1);
 const emptyPdf=Buffer.from(await (await download(admin,'report:file:pdf','pdf')).arrayBuffer());
 assert.equal(emptyPdf.subarray(0,5).toString(),'%PDF-');

 await text(admin,'/stats');
 await click(admin,'report:pick:all');
 await click(admin,'report:filters');
 await resetFilters(admin);
 await click(admin,'report:summary');
 await click(admin,'report:basis:received');
 await click(admin,'report:type:summary');
 const summaryCsv=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(summaryCsv,new RegExp(number));
 assert.doesNotMatch(summaryCsv,/Предоставленный ответ/);
 assert.ok(summaryCsv.startsWith('"Номер обращения";"Группа";'));
 const summaryPdf=Buffer.from(await (await download(admin,'report:file:pdf','pdf')).arrayBuffer());
 await click(admin,'report:type:detail');
 const detailedCsv=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(detailedCsv,/Учебный ответ: проверка назначена/);
 assert.match(detailedCsv,/Дублирует ранее поданное учебное обращение/);
 assert.doesNotMatch(detailedCsv,/Учебный ответ для проверки согласования|scenario@example\.invalid|Это уточнение требуется отменить|Ответ с сохранённым вложением|discarded.png|revision-only.png/);
 for(const name of ['citizen-horizontal.png','citizen-vertical.png','executor-horizontal.png','executor-vertical.jpg','clarification.png'])assert.ok(detailedCsv.includes(name),name);
 const detailedPdf=Buffer.from(await (await download(admin,'report:file:pdf','pdf')).arrayBuffer());
 assert.equal(detailedPdf.subarray(0,5).toString(),'%PDF-');
 const picker=await click(admin,'report:files');
 const photoPicker=await choose(admin,picker,/Подробный PDF/);
 const photoToggle=photoPicker.some(message=>message.buttons.some(b=>/Фотографии/.test(b.text)))?photoPicker:(await history(admin)).slice(-1);
 const switched=await choose(admin,photoToggle,/Фотографии/);
 assert.ok(switched.some(message=>message.buttons.some(b=>b.text==='Фотографии: выключены')));
 const noPhotosPdf=Buffer.from(await (await download(admin,'report:file:pdf','pdf')).arrayBuffer());
 if(process.env.DEMO_ARTIFACT_DIR){
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-summary.pdf'),summaryPdf);
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-detail.pdf'),detailedPdf);
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-empty.pdf'),emptyPdf);
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-no-photos.pdf'),noPhotosPdf);
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-stats.csv'),await (await download(admin,'report:csv','csv')).text().then(value=>'\ufeff'+value));
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-summary.csv'),'\ufeff'+summaryCsv);
  await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-detail.csv'),'\ufeff'+detailedCsv);
 }
 const savedReport=await text(admin,'/stats');
 assert.ok(savedReport.some(m=>m.buttons.some(b=>b.text==='Настроить фильтры')));
 await click(admin,'report:filters');
 const byCategory=await click(admin,'list:category');
 await choose(admin,byCategory,/Дороги и транспорт/);
 const bySubcategory=await click(admin,'list:subcategory');
 await choose(admin,bySubcategory,/Ямы, выбоины/);
 await click(admin,'list:group:completed');
 await click(admin,'list:status:closed');
 await click(admin,'list:rating:satisfied');
 await click(admin,'list:place_input');
 await text(admin,'г. Кологрив');
 const executives=await click(admin,'list:executors');
 await choose(admin,executives,/Илья Луговой/);
 let ready=await click(admin,'report:summary');
 matching(ready,/Удовлетворённость: Удовлетворён/);
 const selectedCsv=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(selectedCsv,new RegExp(number));
 assert.doesNotMatch(selectedCsv,new RegExp(second+'|'+third));
 ready=await text(admin,'/stats');
 matching(ready,/Населённый пункт: г. Кологрив/);
 await click(admin,'report:filters');
 await click(admin,'list:deadline:current');
 matching(await click(admin,'report:summary'),/Найдено обращений: 0/);
 await click(admin,'report:filters');
 await click(admin,'list:clear:deadline');
 matching(await click(admin,'report:summary'),/Категория: Дороги и транспорт/);
 await click(admin,'report:filters');
 await resetFilters(admin);
 await click(admin,'report:summary');
 await click(admin,'report:basis:answered');
 const answered=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(answered,new RegExp(number));
 assert.doesNotMatch(answered,new RegExp(third));
 await click(admin,'report:basis:closed');
 const closed=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(closed,new RegExp(number));
 assert.doesNotMatch(closed,new RegExp(third));
 const people=(await (await request('/api/people')).json()).people;
 assert.equal(people.find(p=>p.id===citizen).name,'Тестовый пользователь');
 assert.ok(people.find(p=>p.id===roadExecutor).specialty.includes('Дороги и транспорт'));
});

async function download(user,callback,ext){
 const messages=await click(user,callback);
 const file=messages.flatMap(message=>message.attachments).find(item=>item.type==='file');
 assert.ok(file,JSON.stringify(messages));
 const params=new URLSearchParams({id:user,key:file.payload.key});
 const response=await request('/api/file?'+params);
 assert.match(response.headers.get('content-disposition'),new RegExp('attachment; filename=.*\\.'+ext));
 if(ext==='pdf')assert.equal(response.headers.get('content-type'),'application/pdf');
 params.set('id',citizen);
 assert.equal((await fetch(new URL('/api/file?'+params,origin))).status,404);
 return response;
}





test('типы места, подтверждение адреса, первоначальные вложения и защита черновика',{skip:!origin},async()=>{
 let page=await startPlace(other,/Дороги и транспорт/,/Ямы, выбоины/,'Сценарий проверки выбора места и отмены.');
 page=await text(other,'кострома');
 matching(page,/г\. Кострома, Костромская область/);
 page=await choose(other,page,/^Назад$/);
 matching(page,/Укажите населённый пункт/);
 page=await text(other,'кострма');
 matching(page,/Точного совпадения нет/);
 page=await choose(other,page,/^г\. Кострома/);
 matching(page,/Вы имели в виду/);
 page=await choose(other,page,/Да, всё верно/);
 page=await choose(other,page,/Парк или сквер/);
 page=await text(other,'Парк Победы');
 matching(page,/Где именно в парке/);
 page=await text(other,'возле главного входа');
 matching(page,/Парк Победы, возле главного входа/);
 page=await choose(other,page,/Изменить место/);
 page=await text(other,'Парк Победы');
 page=await choose(other,page,/Проблема во всём парке/);
 page=await choose(other,page,/Да, ко всей территории/);
 matching(page,/Проблема во всём парке/);
 page=await choosePlaceType(other,page,/Дорога или трасса/);
 page=await text(other,'Трасса Р-243');
 matching(page,/Уточните участок/);
 page=await text(other,'35-й километр');
 matching(page,/Р-243, 35-й километр/);
 assert.ok(!page.flatMap(row=>row.buttons).some(item=>/всём участке/.test(item.text)));
 page=await choose(other,page,/Изменить место/);
 page=await text(other,'Участок между Костромой и Ярославлем');
 matching(page,/Проверьте место происшествия/);
 page=await choosePlaceType(other,page,/Здание или организация/);
 page=await text(other,'магазин');
 matching(page,/Уточните название, адрес или ориентир/);
 page=await text(other,'Магазин «Ласточка», у входа с улицы');
 matching(page,/Магазин «Ласточка»/);
 page=await choosePlaceType(other,page,/Другое место/);
 page=await text(other,'Возле моста со стороны набережной');
 matching(page,/Возле моста со стороны набережной/);
 page=await choosePlaceType(other,page,/Улица или двор/);
 for(const variant of ['ул. Войкова, д. 15','Перекрёсток улиц Войкова и Свердлова','Возле остановки Центральная']){
  page=await text(other,variant);
  matching(page,/Проверьте место происшествия/);
  page=await choose(other,page,/Изменить место/);
 }
 page=await text(other,'Войкова');
 page=await choose(other,page,/Проблема на всей улице/);
 page=await choose(other,page,/Да, ко всей территории/);
 matching(page,/Проблема на всей улице/);
 page=await choose(other,page,/Изменить место/);
 page=await text(other,'Войкова');
 page=await choose(other,page,/Не знаю точное место/);
 page=await text(other,'Возле моста со стороны парка');
 matching(page,/моста со стороны парка/);
 page=await choose(other,page,/Изменить место/);
 page=await text(other,'Войкова');
 page=await choose(other,page,/Не знаю точное место/);
 page=await choose(other,page,/Продолжить без уточнения/);
 matching(page,/исполнителю может быть сложно/);
 page=await choose(other,page,/Да, продолжить/);
 matching(page,/Точное место неизвестно/);
 await choose(other,page,/Да, всё верно/);
 await text(other,dateExample(new Date(Date.now()-60000)));
 page=await upload(other,'initial-cancel.png',await testPhoto(300,220,'#92584e'));
 page=await choose(other,page,/Отменить загрузку/);
 page=await choose(other,page,/Нет, продолжить загрузку/);
 matching(page,/Новых: 1/);
 page=await choose(other,page,/Отменить загрузку/);
 const stale=button(page,/Да, отменить добавление/);
 page=await click(other,stale);
 matching(page,/Вложений: 0/);
 const send=button(page,/Отправить обращение/);
 matching(await click(other,stale),/Кнопка устарела/);
 const created=matching(await click(other,send),/Обращение №\d{4}-\d{4,} принято/);
 const number=created.text.match(/№(\d{4}-\d{4,})/)[1];
 const modCard=await viewByNumber(moderator,number);
 matching(modCard,/Точное местоположение не указано/);
 await choose(moderator,modCard,/Одобрить/);
 matching(await viewByNumber(roadExecutor,number),/Точное местоположение не указано/);
 await text(admin,'/stats');
 await click(admin,'report:basis:received');
 await click(admin,'report:type:detail');
 const csv=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(csv,/Точное место неизвестно/);
 assert.match(csv,/\"Войкова\";\"\";\"\";\"Да\"/);
 assert.doesNotMatch(csv,/initial-cancel\.png/);
 page=await draft(other,/Дороги и транспорт/,/Ямы, выбоины/,'Этот черновик будет удалён только после подтверждения.');
 page=await choose(other,page,/Отменить создание обращения/);
 const discard=button(page,/Да, удалить черновик/);
 page=await choose(other,page,/Нет, продолжить оформление/);
 matching(page,/черновик будет удалён только после подтверждения/);
 matching(await click(other,discard),/Кнопка устарела/);
 page=await choose(other,page,/Отменить создание обращения/);
 matching(await choose(other,page,/Да, удалить черновик/),/Создание обращения отменено/);
});

test('ЖКХ от адреса до оценки, ряды четырёх ролей, отчёт и журнал',{skip:!origin},async()=>{
 await text(other,'/menu');
 await startPlace(other,/ЖКХ и коммунальные сети/,/Качество горячей воды/,
  'Ужасное качество воды. Исходный текст содержит \\\\n как часть сообщения.');
 let panel=await text(other,'Кострома');
 panel=await choose(other,panel,/Да, всё верно/);
 matching(panel,/Укажите адрес дома/);
 assert.ok(button(panel,/Выбрать улицу, парк или другое место/));
 panel=await text(other,'Ленина 7');
 let address=matching(panel,/Проверьте адрес/);
 assert.match(address.text,/Место: ул\. Ленина, д\. 7/);
 assert.equal(address.buttonRows[0].length,1);
 assert.deepEqual(address.buttonRows.at(-1).map(item=>item.text),['🏠 Главное меню']);
 assert.ok(!address.buttons.some(item=>/всём здании|территории/.test(item.text)));
 panel=await choose(other,panel,/Указать квартиру или подъезд/);
 panel=await text(other,'подъезд 2, кв. 15');
 matching(panel,/Ленина, д\. 7, подъезд 2, кв\. 15/);
 await choose(other,panel,/Да, всё верно/);
 await text(other,dateExample(new Date(Date.now()-60000)));
 panel=await upload(other,'utility-citizen.png');
 panel=await choose(other,panel,/Готово/);
 const draftMessage=matching(panel,/Проверьте обращение/);
 assert.match(draftMessage.text,/Вложений: 1/);
 assert.ok(draftMessage.text.includes('\\n'));
 assert.deepEqual(draftMessage.buttonRows.map(row=>row.map(item=>item.text)),[
  ['✅ Отправить обращение'],['Изменить описание проблемы','Изменить место'],
  ['Изменить дату и время','Добавить фото'],['Управление вложениями'],['Отменить создание обращения'],['🏠 Главное меню']
 ]);
 const created=matching(await choose(other,panel,/Отправить обращение/),/Обращение №\d{4}-\d{4,} принято/);
 const number=created.text.match(/№(\d{4}-\d{4,})/)[1];
 const moderation=await viewByNumber(moderator,number);
 const modPanel=matching(moderation,/Ужасное качество воды/);
 assert.deepEqual(modPanel.buttonRows.slice(0,2).flat().map(item=>item.payload.split(':')[1]),
  ['approve','info','reject']);
 const approval=button(moderation,/Одобрить/), id=approval.split('~')[0].split(':').at(-1);
 matching(await click(moderator,approval),/Вера Ясенева/);
 let executor=await click(secondExecutor,'view:'+id);
 const assigned=matching(executor,/Ленина, д\. 7, подъезд 2, кв\. 15/);
 assert.ok(assigned.buttonRows[0][0].payload.startsWith('ex:accept:'+id+':'));
 assert.ok(!assigned.buttons.some(item=>item.payload.startsWith('ex:answer:'+id+':')));
 executor=await choose(secondExecutor,executor,/Принять в работу/);
 assert.ok(matching(executor,/Ужасное качество воды/).buttonRows[0][0].payload.startsWith('ex:answer:'+id+':'));
 await choose(secondExecutor,executor,/Подготовить ответ/);
 await text(secondExecutor,'Проверка горячей воды согласована с управляющей организацией.');
 const preview=await upload(secondExecutor,'utility-executor.png');
 const answer=matching(preview,/Проверьте ответ/);
 assert.deepEqual(answer.buttonRows.slice(0,2).map(row=>row.map(item=>item.text)),
  [['✅ Отправить на согласование'],['Изменить текст','Добавить фото']]);
 await choose(secondExecutor,preview,/Отправить на согласование/);
 const review=await click(moderator,'view:'+id);
 const response=matching(review,/Проверка горячей воды согласована/);
 assert.deepEqual(response.buttonRows.slice(0,2).map(row=>row[0].payload.split(':')[1]),['accept','return']);
 assert.equal(response.attachments[0].payload.title,'utility-executor.png');
 await choose(moderator,review,/Согласовать ответ/);
 const delivered=matching(await history(other),/Проверка горячей воды согласована/);
 assert.equal(delivered.attachments[0].payload.title,'utility-executor.png');
 matching(await choose(other,[delivered],/Да, удовлетворён/),/Спасибо за отзыв/);

 const categories=matching(await click(admin,'adm:categories'),/Управление категориями/);
 assert.match(categories.text,/Управление категориями\*\*\nКатегорий:.+\nСтраница/);
 assert.doesNotMatch(categories.text,/\\n/);
 await text(admin,'/stats');
 await click(admin,'report:basis:received');
 await click(admin,'report:source:all');
 await click(admin,'report:filters');
 await click(admin,'list:number');
 await text(admin,number);
 const report=matching(await click(admin,'report:summary'),/Найдено обращений: 1/);
 assert.deepEqual(report.buttonRows[0].map(item=>item.payload),['report:files']);
 assert.ok(!report.buttons.some(item=>/report:(file:|csv|types)/.test(item.payload)));
 assert.doesNotMatch(report.text,/Медианное время/);
 matching(await click(admin,'report:statistics'),/Медианное время/);
 await click(admin,'report:type:detail');
 const csv=await (await download(admin,'report:file:csv','csv')).text();
 assert.match(csv,/Ленина, д\. 7, подъезд 2, кв\. 15/);

 let audit=matching(await click(admin,'adm:audit:0'),/Страница 1 из/);
 assert.ok(!audit.buttons.some(item=>/Более новые/.test(item.text)));
 const seen=[audit.text];
 while(audit.buttons.some(item=>/Более старые/.test(item.text))){
  const action=button([audit],/Более старые/);
  await click(admin,action,audit.id);
  const updated=await (await request('/api/messages?'+new URLSearchParams({id:admin,editAfter:0,visibleFrom:audit.id}))).json();
  const next=updated.edits.find(item=>item.id===audit.id);
  assert.ok(next);
  assert.notEqual(next.text,audit.text);
  audit=next;
  seen.push(audit.text);
 }
 assert.ok(audit.buttons.some(item=>/Более новые/.test(item.text)));
 await click(admin,button([audit],/Более новые/),audit.id);
 const journal=seen.join('\n');
 assert.ok(journal.includes('Обращение №'+number));
 assert.match(journal,/Ответ отправлен на согласование/);
 assert.match(journal,/Исполнитель: Вера Ясенева/);
 assert.match(journal,/Изменён статус обращения[\s\S]+? → /);
 assert.doesNotMatch(journal,/status_changed|complaints #|responses #/);
 matching(await click(admin,'menu'),/Выберите действие/);
});

