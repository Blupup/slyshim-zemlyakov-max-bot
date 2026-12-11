import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {quickPeriod,groupOf,summarize,feedbackMetrics,durationLabel} from '../bot/queries.js';
import {STATUSES} from '../bot/pure.js';
import {complaintsCsv,complaintsPdf,complaintsPdfParts,statisticsCsv} from '../bot/reports.js';

test('группы охватывают все статусы, просрочка не удваивает итог',()=>{
 const rows=Object.keys(STATUSES).map(status=>({status,category:'Дороги',weekly:'2026-12-07',
  overdue:status==='approved',waiting:['awaiting_assignment','redirected'].includes(status),
  created_at:new Date('2026-12-05'),answered_at:status==='closed'?new Date('2026-12-07'):null,
  rating:status==='closed'?'satisfied':status==='answered'?'unsatisfied':null}));
 assert.ok(rows.every(row=>groupOf(row.status)));
 const report=summarize(rows);
 assert.equal(report.total,rows.length);
 assert.deepEqual(Object.values(report.buckets).map(bucket=>bucket.length),[1,6,3]);
 const metrics=new Map(report.metrics);
 assert.equal(metrics.get('Текущие просроченные'),1);
 assert.equal(metrics.get('Ожидают назначения / переназначения'),2);
 assert.equal(metrics.get('Среднее время ответа'),'2 д.');
 assert.equal(metrics.get('Удовлетворённость среди оценивших'),'50%');
 assert.deepEqual(quickPeriod('today',new Date('2026-11-30T21:00:00Z')),['01.12.2026','01.12.2026']);
 assert.deepEqual(quickPeriod('previous',new Date('2026-11-30T21:00:00Z')),['01.11.2026','30.11.2026']);
});

test('подробный отчёт сохраняет все записи, длинные ответы и кириллицу',async()=>{
 const rows=Array.from({length:18},(_,i)=>({status:'closed',reg_number:'2026-'+String(i+1).padStart(4,'0'),
  created_at:new Date('2026-12-01'),answered_at:new Date('2026-12-02'),closed_at:new Date('2026-12-03'),
  due_at:new Date('2026-12-31'),incident_at:new Date('2026-12-01'),settlement_label:'Кострома',
  incident_address:'Улица Учебная',category:'Дороги и транспорт',subcategory:'Ремонт',weekly:'2026-11-30',
  rating:'unsatisfied',rating_comment:'Комментарий гражданина',files:1,
  description:'Описание контрольного обращения. '.repeat(58)+' Конец описания.',
  answer:'Подробный ответ по обращению со сроками и результатами. '.repeat(60)+' Конец ответа '+(i+1)+'.'}));
 const report=summarize(rows);
 const csv=complaintsCsv(report,true);
 assert.match(csv,/^\ufeff/);
 assert.equal((csv.match(/Конец ответа/g)||[]).length,18);
 const pdf=await complaintsPdf(report,{detail:true,period:'01.12.2026–31.12.2026',basis:'answered'});
 assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
 if(process.env.DEMO_ARTIFACT_DIR)await writeFile(join(process.env.DEMO_ARTIFACT_DIR,'slyshim-long.pdf'),pdf);
});


test('PDF с фотографиями сохраняет все записи при разбивке и обрабатывает недоступный оригинал',async()=>{
 const raw=randomBytes(215*220*3);
 const png=await sharp(raw,{raw:{width:215,height:220,channels:3}}).png().toBuffer();
 const rows=Array.from({length:8},(_,i)=>({status:'new',reg_number:'2026-'+String(i+1).padStart(4,'0'),category:'Дороги',
  weekly:'2026-12-07',created_at:new Date('2026-12-10'),attachments:[{
   id:i+1,key:'fixture-'+i,kind:'image',source:i===7?null:'citizen',name:'test.png'
  }]}));
 const report=summarize(rows);
 const missing=[];
 const load=async file=>file.id===8?Buffer.from('повреждённое изображение'):png;
 const parts=await complaintsPdfParts(report,{detail:true,load,limit:160*1024,
  onUnavailable:(row,file)=>missing.push([row.reg_number,file.id])});
 assert.ok(parts.length>1);
 assert.ok(parts.every(part=>part.length<=160*1024));
 assert.deepEqual(missing,[['2026-0008',8]]);
 const noPhotos=await complaintsPdf(report,{detail:true,photos:false,load:()=>assert.fail('При отключении фото читать файл не нужно')});
 assert.ok(!noPhotos.includes(Buffer.from('/Subtype /Image')));
 if(process.env.DEMO_ARTIFACT_DIR){
  for(const [index,part] of parts.entries())await writeFile(join(process.env.DEMO_ARTIFACT_DIR,`slyshim-photo-part-${index+1}.pdf`),part);
 }
});

test('оценки, охват и сроки используют отдельные основания и числовой CSV',()=>{
 const rows=[
  {status:'closed',rating:'satisfied'},{status:'closed',rating:'unsatisfied'},
  {status:'answered',delivered:true},{status:'closed',delivered:true,rating_declined_at:new Date()},
  {status:'closed',delivered:true},{status:'rejected'},{status:'in_work'}
 ];
 assert.deepEqual(feedbackMetrics(rows),{delivered:5,positive:1,negative:1,rated:2,waiting:1,
  declined:1,expired:0,unknown:1,satisfaction:50,coverage:40});
 assert.equal(feedbackMetrics([{status:'answered'}]).satisfaction,null);
 assert.equal(feedbackMetrics([{status:'answered'}]).coverage,0);
 assert.equal(feedbackMetrics([{status:'rejected'}]).coverage,null);
 assert.equal(durationLabel(180000),'3 мин.');
 assert.equal(durationLabel(8100000),'2 ч. 15 мин.');
 const csv=statisticsCsv(summarize(rows),{basis:'received',selection:['Категория: Дороги']});
 assert.match(csv,/^\ufeff"Раздел";"Показатель";"Значение";"Единица измерения"/u);
 assert.match(csv,/"Оценки";"Доля оценённых ответов";"40";"%"/u);
 assert.match(csv,/"Фильтры";"Категория: Дороги"/u);
});
