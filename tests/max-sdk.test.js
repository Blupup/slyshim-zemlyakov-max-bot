import test from 'node:test';
import assert from 'node:assert/strict';
import {Keyboard} from '@maxhub/max-bot-api';
import {callbackRows} from '../bot/keyboards.js';
import {uploadMaxCsv,uploadMaxFile,sendMaxAttachment} from '../bot/export.js';

test('MAX SDK использует актуальный API, callback-клавиатуру и вложение файла',async t=>{
 process.env.BOT_TOKEN='token-for-offline-test';
 process.env.LOCAL_SIMULATOR='0';
 const {default:bot}=await import('../bot/bot.js');
 const requests=[];
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  requests.push({url,options});
  const parsed=new URL(url);
  if(parsed.pathname==='/uploads')return Response.json({url:'https://upload.example.invalid/test'});
  if(parsed.hostname==='upload.example.invalid')return Response.json({id:42,token:'file-token'});
  return Response.json({message:{body:{mid:'test-id',text:'Отчёт'}}});
 });
 const csv='\ufeff"Категория","Число"\r\n"Дороги","2"';
 const attachment=await uploadMaxCsv(bot.api,csv,'report.csv');
 await bot.api.sendMessageToUser(101,'Отчёт',{
  attachments:[attachment,Keyboard.inlineKeyboard([[Keyboard.button.callback('Открыть','view:5')]])]
 });
 assert.equal(requests[0].url,'https://platform-api2.max.ru/uploads?type=file');
 assert.equal(requests[0].options.headers.Authorization,'token-for-offline-test');
 const file=requests[1].options.body.get('data');
 assert.equal(file.name,'report.csv');
 assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.from(csv));
 assert.equal(requests[2].url,'https://platform-api2.max.ru/messages?user_id=101');
 const body=JSON.parse(requests[2].options.body);
 assert.deepEqual(body.attachments[0],{type:'file',payload:{token:'file-token'}});
 assert.equal(body.attachments[1].payload.buttons[0][0].payload,'view:5');
});


test('MAX PDF: multipart, file token and bounded retry for processing delay',async t=>{
 const bytes=Buffer.from('%PDF-1.7');
 const api={raw:{uploads:{getUploadUrl:async options=>{
  assert.deepEqual(options,{type:'file'});
  return {url:'https://upload.example.invalid/test'};
 }}}};
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  const file=options.body.get('data');
  assert.equal(file.name,'report.pdf');
  assert.equal(file.type,'application/pdf');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  return Response.json({token:'pdf-token'});
 });
 const attachment=await uploadMaxFile(api,bytes,'report.pdf','application/pdf');
 const delays=[];
 let calls=0;
 await sendMaxAttachment(async value=>{
  assert.deepEqual(value,{type:'file',payload:{token:'pdf-token'}});
  if(++calls<3)throw Object.assign(new Error('processing'),{code:'attachment.not.ready'});
 },attachment,async ms=>delays.push(ms));
 assert.deepEqual(delays,[700,1400]);
 await assert.rejects(sendMaxAttachment(async()=>{throw new Error('other error');},attachment),/other error/);
});

test('MAX принимает изображение с токенами photos и текстом того же блока',async t=>{
 const api={raw:{uploads:{getUploadUrl:async options=>{
  assert.deepEqual(options,{type:'image'});
  return {url:'https://upload.example.invalid/test'};
 }}}};
 t.mock.method(globalThis,'fetch',async (url,options)=>{
  assert.equal(options.body.get('data').name,'photo.png');
  return Response.json({photos:{'42':{token:'photo-token'}}});
 });
 const attachment=await uploadMaxFile(api,Buffer.from('test'),'photo.png','image/png','image');
 assert.deepEqual(attachment,{type:'image',payload:{photos:{'42':{token:'photo-token'}}}});
 const {splitBlock}=await import('../bot/case-blocks.js');
 const lines=['кириллица '.repeat(430)];
 const body=splitBlock({heading:'Ответ по обращению №2026-0042',lines,files:[attachment],label:'Вложения'});
 assert.equal(body.length,2);
 assert.ok(body.every(message=>message.length<4000&&message.includes('2026-0042')));
 assert.match(body[1],/Вложения: 1/);
});


test('MAX SDK редактирует сообщение со списком и заменяет клавиатуру',async t=>{
 const {default:bot}=await import('../bot/bot.js');
 const rows=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{
  rows.push({url,method:options.method,body:JSON.parse(options.body)});
  return Response.json({success:true});
 });
 const layout=callbackRows([
  ['Главное меню','menu'],['Применить','list:back'],
  [['Статус','list:status'],['Период','list:period']],
  ['Назад','list:filters']
 ]).map(row=>row.map(([text,payload])=>Keyboard.button.callback(text,payload)));
 const edit=await bot.api.editMessage('list-mid',{
  text:'Страница 2 из 4',format:'markdown',attachments:[Keyboard.inlineKeyboard(layout)]
 });
 assert.equal(edit.success,true);
 assert.match(rows[0].url,/\/messages\?message_id=list-mid$/);
 assert.equal(rows[0].method,'PUT');
 assert.equal(rows[0].body.text,'Страница 2 из 4');
 const keypad=rows[0].body.attachments[0].payload.buttons;
 assert.deepEqual(keypad.map(row=>row.map(button=>button.payload)),
  [['list:back'],['list:status','list:period'],['list:filters','menu']]);
});

