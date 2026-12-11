import PDFDocument from 'pdfkit';
import {mkdtemp,readFile,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {join,dirname} from 'node:path';
import {complaintStatus,formatDate,clip} from './pure.js';
import {groupOf,statusGroups,dateBases,durationLabel,feedbackIndicators,timeIndicators,timeExplanation,reportGroups} from './queries.js';
import {toCsv} from './export.js';
import {feedbackLabel} from './case-blocks.js';
import {placeNotes,placeTypes} from './places.js';
import {attachmentCaption,attachmentSource,attachmentTypes,pdfPartLimit,preparePhotos,sourceLabels} from './report-media.js';

const fonts=join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')),'ttf');
const date=value=>value?formatDate(value):'—';
const outcome=row=>{
 if(row.status==='rejected')return 'Отклонено модератором';
 if(row.delivered||row.answered_at||row.status==='answered')return row.late?'Ответ предоставлен с нарушением срока':'Ответ предоставлен';
 return complaintStatus(row);
};
const durationMs=row=>row.answered_at&&row.answered_at>=row.created_at?row.answered_at-row.created_at:null;
const decimal=value=>value===null||value===undefined?'':String(value).replace('.',',');
const yesNo=flag=>flag?'Да':'Нет';
const countBySource=(row,source)=>(row.attachments||[]).filter(file=>attachmentSource(file)===source).length;
function record(row,detail){
 const basic={
  'Номер обращения':row.reg_number,'Группа':statusGroups[groupOf(row.status)].label,'Статус':complaintStatus(row),
  'Категория':row.category,'Подкатегория':row.subcategory,'Населённый пункт':row.settlement_label||'',
  'Поступило':date(row.created_at),'Срок ответа':date(row.due_at),'Исполнитель':row.executor||'Не назначен',
  'Дата ответа':date(row.answered_at),'Результат':outcome(row),'Текущая просрочка':yesNo(row.overdue),
  'Ответ с нарушением срока':row.answered_at?yesNo(row.late):'','Оценка':feedbackLabel(row),
  'Вложения гражданина':countBySource(row,'citizen'),'Вложения уточнений':countBySource(row,'clarification'),
  'Вложения исполнителя':countBySource(row,'executor'),'Вложения неизвестного источника':countBySource(row,'unknown'),
  'Вложения всего':row.files??row.attachments?.length??0
 };
 if(detail)Object.assign(basic,{'Тип места':placeTypes[row.place_type]?.label||'','Адрес происшествия':row.incident_address,
  'Объект происшествия':row.place_object||'','Дополнительный ориентир':row.place_hint||'',
  'Масштаб проблемы':row.place_scope==='whole'?placeTypes[row.place_type]?.whole||'Вся территория':'',
  'Точное место неизвестно':row.place_scope?yesNo(row.place_scope==='uncertain'):'',
  'Описание':row.description,'Уточнения':(row.clarifications||[]).map(note=>date(note.date)+' · '+note.text).join('\n'),
  'Дата происшествия':date(row.incident_at),'Дата назначения':date(row.assigned_at),'Дата закрытия':date(row.closed_at),
  'Специализация исполнителя':row.executor_specialty||'','Предоставленный ответ':row.answer||'',
  'Причина отклонения':row.reason||'','Комментарий к оценке':row.rating_comment||'',
  'Дата оценки':date(row.rated_at),'Рассмотрение, мин.':durationMs(row)===null?'':decimal(Math.round(durationMs(row)/600)/100),
  'Задержка ответа, мин.':row.late?decimal(Math.round((row.answered_at-row.due_at)/600)/100):'',
  'Имена, типы и источники вложений':(row.attachments||[]).map(file=>[
   attachmentTypes[file.kind]||'Файл',file.name||'Имя файла не сохранено',attachmentCaption(file)].join(' · ')).join('\n')});
 return basic;
}
function csvContext({period='За всё время',basis='received',selection=[],source='Все обращения',formedAt,reportId}={}){
 return {'Источник выборки':source,'Период отчёта':period,'Основание периода':dateBases[basis],
  'Дата формирования':formedAt?date(formedAt):'','Идентификатор формирования':reportId||'',
  'Фильтры':selection.join(' | ')||'Все обращения'};
}
export function complaintsCsv(report,detail,settings){
 const context=csvContext(settings);
 return toCsv(Object.values(report.buckets).flat().map(row=>({...record(row,detail),...context})),
  [...Object.keys(record({status:'new'},detail)),...Object.keys(context)],';');
}
export function statisticsCsv(report,settings){
 const rows=[],context=csvContext(settings);
 const append=(section,name,value,unit='')=>rows.push({
  'Раздел':section,'Показатель':name,'Значение':value,'Единица измерения':unit
 });
 for(const [key,value] of Object.entries(context))append('Параметры отчёта',key,value);
 for(const [label,value] of report.headerMetrics)append('Общая статистика',label,value,'шт.');
 const appendTime=(section,prefix,metrics)=>{
  for(const [label,key] of timeIndicators){
   const value=metrics[key];
   append(section,prefix+label,key==='count'?value:value===null?'Недостаточно данных':decimal(Math.round(value/600)/100),key==='count'?'шт.':'мин.');
  }
 };
 appendTime('Сроки','',report.timing);
 for(const [label,key,unit] of feedbackIndicators)append('Оценки',label,decimal(report.feedback[key]),unit);
 for(const [key,items] of Object.entries(report.groups)){
  for(const [label,value,feedback] of items){
   if(feedback&&key.startsWith('time_'))appendTime(reportGroups[key],label+' · ',feedback);
   else if(feedback){
    for(const [indicator,id,unit] of feedbackIndicators)append(reportGroups[key],label+' · '+indicator,decimal(feedback[id]),unit);
   }else append(reportGroups[key],label,value,'шт.');
  }
 }
 return toCsv(rows,Object.keys(rows[0]),';');
}
const colors={blue:'#163653',slate:'#394959',gray:'#D8E0E7',light:'#F1F5F8'};
function footer(doc,index){
 const y=doc.page.height-35;
 doc.save().moveTo(48,y-8).lineTo(doc.page.width-48,y-8).strokeColor(colors.gray).stroke().restore();
 const originalBottom=doc.page.margins.bottom;
 doc.page.margins.bottom=0;
 doc.font('normal').fontSize(9).fillColor(colors.slate).text('Слышим земляков',48,y,{width:300,lineBreak:false});
 doc.text('Страница '+index,doc.page.width-160,y,{width:112,align:'right',lineBreak:false});
 doc.page.margins.bottom=originalBottom;
}
function renderPdf(report,{detail=false,period,basis='received',selection=[],images=null,source='Все обращения',formedAt=new Date(),reportId,part=null}){
 return new Promise((resolve,reject)=>{
  const doc=new PDFDocument({size:'A4',margins:{top:48,right:48,bottom:56,left:48},
   info:{Title:'Отчёт по обращениям граждан',Author:'Слышим земляков'}});
  const chunks=[];
  doc.on('data',chunk=>chunks.push(chunk));
  doc.on('error',reject);
  doc.on('end',()=>resolve(Buffer.concat(chunks)));
  doc.registerFont('normal',join(fonts,'DejaVuSans.ttf'));
  doc.registerFont('bold',join(fonts,'DejaVuSans-Bold.ttf'));
  let pageNumber=0;
  const stamp=()=>{
   const {x,y}=doc;
   footer(doc,++pageNumber);
   doc.x=x;doc.y=y;
   doc.font('normal').fontSize(9.5).fillColor(colors.slate);
  };
  stamp();
  doc.on('pageAdded',stamp);
  doc.font('bold').fontSize(12).fillColor(colors.blue).text('СЛЫШИМ ЗЕМЛЯКОВ');
  doc.moveDown(.28).font('normal').fontSize(10).fillColor(colors.slate).text('Сервис обращений граждан Костромской области');
  doc.moveDown(.7).font('bold').fontSize(22).fillColor(colors.blue).text('Отчёт по обращениям граждан');
  doc.moveDown(.42).font('normal').fontSize(10).fillColor(colors.slate)
   .text(`${detail?'Подробный':'Сводный'} отчёт  ·  Сформирован ${date(formedAt)}`)
   .text(`Период: ${period||'За всё время'}  ·  Основание: ${dateBases[basis]}`);
  doc.text('Источник выборки: '+source);
  if(reportId)doc.text('Идентификатор формирования: '+reportId);
  if(part)doc.text(`Часть ${part.index} из ${part.total} · Всего обращений: ${report.total} · Записей или фрагментов в части: ${part.rows}`)
   .fontSize(8.5).text('Статистика приведена по всему отчёту.');
  doc.fontSize(10).text('Фильтры: '+(selection.length?selection.map(x=>clip(x,115)).join('  ·  '):'Все обращения'));
  doc.moveDown(.65);
  const x=48, width=doc.page.width-96, half=width/2;
  for(let i=0;i<report.metrics.length;i+=2){
   const y=doc.y;
   doc.rect(x,y,width,25).fill(i%4===0?colors.light:'#FFFFFF');
   for(let j=0;j<2&&report.metrics[i+j];j++){
    const [label,value]=report.metrics[i+j],left=x+j*half;
    doc.font('normal').fontSize(8.5).fillColor(colors.slate).text(label,left+7,y+6,{width:half-87});
    doc.font('bold').fontSize(9).fillColor(colors.blue).text(String(value),left+half-81,y+6,{width:74,align:'right'});
   }
   doc.x=x;doc.y=y+25;
  }
  const distribution=(left,top,title,items)=>{
   const itemsShown=items.length>8?[...items.slice(0,7),['Остальные',items.slice(7).reduce((n,item)=>n+item[1],0)]]:items;
   doc.font('bold').fontSize(10).fillColor(colors.blue).text(title,left,top,{width:half-18});
   let y=doc.y+4;
   if(!itemsShown.length)doc.font('normal').fontSize(8.5).fillColor(colors.slate).text('Нет данных.',left,y);
   for(const [label,count] of itemsShown){
    doc.font('normal').fontSize(8.5).fillColor(colors.slate);
    const height=doc.heightOfString(label,{width:half-45});
    doc.text(label,left,y,{width:half-45});
    doc.font('bold').fontSize(8.5).fillColor(colors.blue).text(String(count),left+half-40,y,{width:23,align:'right'});
    y+=Math.max(14,height+3);
   }
  };
  doc.font('normal').fontSize(8.5).fillColor(colors.slate).text(timeExplanation);
  const top=doc.y+14;
  distribution(x,top,'Распределение по категориям',report.groups.category);
  distribution(x+half+4,top,'Актуальные поручения исполнителей',report.groups.load);
  if(!Object.values(report.buckets).some(rows=>rows.length)){
   doc.x=x;doc.y=top+55;
   doc.font('normal').fontSize(10).fillColor(colors.slate).text('По выбранным параметрам обращений нет.');
  }else{
   doc.addPage();
   doc.font('bold').fontSize(16).fillColor(colors.blue).text('Реестр обращений').moveDown(.5);
   let activeNumber=null;
   const pageBottom=()=>doc.page.height-doc.page.margins.bottom;
   const continuation=()=>{
    if(!activeNumber)return;
    doc.font('bold').fontSize(11).fillColor(colors.blue)
     .text('Обращение №'+activeNumber+' — продолжение').moveDown(.32);
    doc.font('normal').fontSize(9.5).fillColor(colors.slate);
   };
   doc.on('pageAdded',continuation);
   for(const [key,group] of Object.entries(statusGroups)){
    const entries=report.buckets[key];
    if(!entries.length)continue;
    const reserve=(detail?detailStartHeight(doc,entries[0],images):summaryHeight(doc,entries[0]))+28;
    if(doc.y+reserve>pageBottom())doc.addPage();
    doc.moveDown(.35).font('bold').fontSize(13).fillColor(colors.blue).text(`${group.label} (${entries.length})`).moveDown(.25);
    for(const row of entries){
     if(doc.y+(detail?detailStartHeight(doc,row,images):summaryHeight(doc,row))>pageBottom())doc.addPage();
     doc.font('bold').fontSize(10.5).fillColor(colors.blue)
      .text(`Обращение №${row.reg_number} · ${complaintStatus(row)}${row.continuation?' — продолжение':''}`);
     activeNumber=detail?row.reg_number:null;
     if(detail){
      if(row.overdue) doc.font('bold').fontSize(9).fillColor('#883B1C').text('Текущая просрочка');
      renderRecord(doc,row,images);
     }else{
      doc.font('normal').fontSize(9).fillColor(colors.slate);
      for(const line of summaryLines(row))doc.text(line,{lineGap:0.6});
     }
     activeNumber=null;
     doc.y+=4;
     if(doc.y+5<pageBottom()){
      doc.moveTo(x,doc.y).lineTo(x+width,doc.y).strokeColor(colors.gray).stroke();
      doc.y+=5;
     }
    }
   }
   doc.off('pageAdded',continuation);
  }
  doc.end();
 });
}


function summaryLines(row){
 const files=['citizen','clarification','executor','unknown'].map((source,i)=>{
  const count=countBySource(row,source);
  return count?['гражданин','уточнения','исполнитель','источник неизвестен'][i]+' — '+count:'';
 }).filter(Boolean).join(', ');
 return [
  [row.category,row.subcategory].filter(Boolean).join(' / '),
  [row.settlement_label,row.executor||'Исполнитель не назначен'].filter(Boolean).join(' · '),
  `Поступило ${date(row.created_at)} · Срок ${date(row.due_at)}${row.answered_at?' · Ответ '+date(row.answered_at):''}`,
  [outcome(row)!==complaintStatus(row)?outcome(row):'',feedbackLabel(row),row.overdue?'Текущая просрочка':''].filter(Boolean).join(' · '),
  'Вложения: '+(files||row.files||'нет')
 ].filter(Boolean);
}
function summaryHeight(doc,row){
 doc.font('normal').fontSize(9);
 return 28+summaryLines(row).reduce((sum,line)=>sum+doc.heightOfString(line,{lineGap:0.6}),0);
}
function detailStartHeight(doc,row,images){
 const files=row.attachments||[];
 if(images&&files.some(file=>file.kind==='image'&&images.get(file.id)))return 100;
 const values=record(row,true);
 const labels=['Статус','Категория','Подкатегория','Поступило','Населённый пункт','Тип места','Адрес происшествия',
  'Описание','Исполнитель','Специализация исполнителя','Предоставленный ответ','Причина отклонения','Дата происшествия',
  'Срок ответа','Дата назначения','Дата ответа','Дата закрытия','Оценка','Комментарий к оценке'];
 const fields=labels.map(label=>values[label]&&values[label]!=='—'?`${label}: ${values[label]}`:'').filter(Boolean);
 const lines=[...fields,...placeNotes(row),...(row.clarifications||[]).map(note=>note.text),
  ...files.map(file=>file.name||attachmentCaption(file))];
 doc.font('normal').fontSize(9.5);
 const height=55+lines.reduce((sum,line)=>sum+doc.heightOfString(line,{lineGap:1.5}),0)+files.length*16+(row.clarifications?.length||0)*31;
 return height<=365?height:100;
}
function showAttachments(doc,files,images,detail,source){
 if(!files.length)return;
 const x=doc.page.margins.left,width=doc.page.width-x-doc.page.margins.right;
 const photos=files.filter(file=>file.kind==='image');
 const other=files.filter(file=>file.kind!=='image');
 const cols=detail?2:3,gap=12,cell=(width-gap*(cols-1))/cols,maxHeight=detail?190:125;
 const sectionTitle=sourceLabels[source]+' ('+files.length+')';
 const heading=continued=>doc.moveDown(.32).font('bold').fontSize(10).fillColor(colors.blue)
  .text(sectionTitle+(continued?' — продолжение':''));
 const nextPage=()=>doc.addPage();
 if(!images||other.length){
  if(doc.y>doc.page.height-120)nextPage();
  heading(false);
 }
 for(const file of other){
  doc.font('normal').fontSize(9).fillColor(colors.slate).text(`${attachmentTypes[file.kind]||'Файл'} · ${file.name||'Имя файла не сохранено'} · ${attachmentCaption(file)}`);
 }
 if(!images){
  for(const file of photos)doc.font('normal').fontSize(9).fillColor(colors.slate).text(`Фото · ${file.name||'Имя файла не сохранено'} · ${attachmentCaption(file)} · ${date(file.created_at)}`);
  return;
 }
 for(let i=0;i<photos.length;i+=cols){
  const row=photos.slice(i,i+cols);
  const height=Math.max(22,...row.map(file=>{
   const image=images.get(file.id);
   return image?Math.min(maxHeight,cell*image.height/image.width):22;
  }));
  const captions=row.map((file,j)=>`Фото ${file.photoNumber??(i+j+1)} — ${clip(attachmentCaption(file),120)}\nЗагружено: ${date(file.created_at)}`);
  doc.font('normal').fontSize(8.5);
  const captionHeight=Math.max(...captions.map(c=>doc.heightOfString(c,{width:cell,lineGap:1})));
  const headingNeeded=i===0&&!other.length;
  if(doc.y+height+captionHeight+12+(headingNeeded?18:0)>doc.page.height-doc.page.margins.bottom){
   nextPage();
   heading(!headingNeeded);
  }else if(headingNeeded)heading(false);
  const y=doc.y+4;
  for(const [j,file] of row.entries()){
   const left=x+j*(cell+gap), image=images.get(file.id);
   if(image)doc.image(image.buffer,left,y,{fit:[cell,height],align:'center',valign:'center'});
   else doc.font('normal').fontSize(9).fillColor(colors.slate).text('Вложение недоступно',left,y,{width:cell});
   doc.font('normal').fontSize(8.5).fillColor(colors.slate).text(captions[j],left,y+height+3,{width:cell,lineGap:1});
  }
  doc.x=x;
  doc.y=y+height+captionHeight+8;
 }
}
function renderRecord(doc,row,images){
 const values=record(row,true);
 const field=(label,value=values[label])=>{
  if(value!==''&&value!=null&&value!=='—')doc.font('normal').fontSize(9.5).fillColor(colors.slate).text(label+': '+value,{lineGap:1.5});
 };
 const attachments=(source,items=(row.attachments||[]).filter(file=>attachmentSource(file)===source))=>
  showAttachments(doc,items,images,true,source);
 for(const label of ['Статус','Категория','Подкатегория','Поступило','Населённый пункт','Тип места','Адрес происшествия'])field(label);
 const address=row.incident_address||'';
 if(row.place_hint&&!address.includes(row.place_hint))field('Дополнительный ориентир');
 for(const note of placeNotes(row).filter(line=>!line.startsWith('Тип места'))){
  doc.font('normal').fontSize(9.5).fillColor(colors.slate).text(note);
 }
 field('Описание');
 attachments('citizen');
 for(const note of row.clarifications||[]){
  if(doc.y+45>doc.page.height-doc.page.margins.bottom)doc.addPage();
  doc.moveDown(.25).font('bold').fontSize(9.5).fillColor(colors.blue).text(note.citizen?'Уточнение гражданина':'Запрос уточнения');
  doc.font('normal').fontSize(9.5).fillColor(colors.slate).text(`${date(note.date)} · ${note.text.replace(/^Запрос: /u,'')}`,{lineGap:1.5});
  if(note.id)attachments('clarification',(row.attachments||[]).filter(
   file=>attachmentSource(file)==='clarification'&&String(file.clarification_id)===String(note.id)));
 }
 const loose=(row.attachments||[]).filter(file=>attachmentSource(file)==='clarification'&&
  !(row.clarifications||[]).some(note=>note.id&&String(note.id)===String(file.clarification_id)));
 attachments('clarification',loose);
 field('Исполнитель');
 field('Специализация исполнителя');
 if(row.reason)field('Причина отклонения');
 if(row.answer)field('Предоставленный ответ');
 else if(row.status!=='rejected')field('Результат',row.delivered?'Ответ предоставлен, текст отсутствует в истории':'Ответ ещё не предоставлен');
 attachments('executor');
 attachments('unknown');
 for(const label of ['Дата происшествия','Срок ответа','Дата назначения','Дата ответа','Дата закрытия'])field(label);
 if(durationMs(row)!==null)field('Время рассмотрения',durationLabel(durationMs(row)));
 if(row.late)field('Ответ предоставлен с нарушением срока',durationLabel(row.answered_at-row.due_at));
 if(feedbackLabel(row)!=='Ответ ещё не предоставлен')field('Оценка');
 field('Комментарий к оценке');
}
const groupedRows=rows=>Object.fromEntries(Object.keys(statusGroups).map(k=>[k,rows.filter(row=>groupOf(row.status)===k)]));
function splitRecord(row){
 const files=row.attachments||[];
 if(files.length<2)throw new Error('Одна запись превышает размер файла. Уточните отбор или отключите фотографии.');
 const counters={};
 const numbered=files.map(file=>{
  if(file.kind!=='image'||file.photoNumber)return file;
  const source=attachmentSource(file);
  counters[source]=(counters[source]||0)+1;
  return {...file,photoNumber:counters[source]};
 });
 const half=Math.floor(numbered.length/2);
 return [{...row,attachments:numbered.slice(0,half)},
  {...row,attachments:numbered.slice(half),continuation:true}];
}
export async function complaintsPdfParts(report,options={}){
 const withPhotos=options.detail===true&&options.photos!==false;
 const limit=options.limit||pdfPartLimit;
 const rows=Object.values(report.buckets).flat();
 const formedAt=options.formedAt||new Date();
 const reportId=options.reportId||randomUUID().split('-')[0];
 const photos=new Map(),temporary=[];
 const count=rows.reduce((sum,row)=>sum+(row.attachments||[]).filter(file=>file.kind==='image').length,0);
 const directory=withPhotos&&count>25?await mkdtemp(join(tmpdir(),'slyshim-pdf-')):null;
 async function render(items,part){
  const images=withPhotos?new Map():null;
  if(images)for(const row of items)for(const file of row.attachments||[]){
   const image=photos.get(file.id);
   if(image)images.set(file.id,image.path?{...image,buffer:await readFile(image.path)}:image);
  }
  return renderPdf({...report,buckets:groupedRows(items)},{...options,formedAt,reportId,images,part});
 }
 const batches=[];
 async function fit(items){
  const measured=await render(items,{index:9999,total:9999,rows:items.length});
  if(measured.length<=limit){batches.push(items);return;}
  if(items.length>1){
   const half=Math.floor(items.length/2);
   await fit(items.slice(0,half));
   await fit(items.slice(half));
  }else{
   if(!items.length)throw new Error('Параметры отчёта превышают размер файла.');
   for(const fragment of splitRecord(items[0]))await fit([fragment]);
  }
 }
 try{
  const candidates=[];
  let current=[],bytes=0;
  for(const row of rows){
   let size=2048+Buffer.byteLength([row.description,row.answer,...(row.clarifications||[]).map(item=>item.text)].filter(Boolean).join(' '));
   if(withPhotos){
    const prepared=await preparePhotos({rows:[row]},options);
    for(const [id,image] of prepared){
     if(!image)continue;
     size+=image.buffer.length;
     if(!directory){photos.set(id,image);continue;}
     const path=join(directory,String(temporary.length)+'.jpeg');
     temporary.push(path);
     await writeFile(path,image.buffer);
     photos.set(id,{path,width:image.width,height:image.height});
    }
   }
   if(current.length&&bytes+size>limit-32768){candidates.push(current);current=[];bytes=0;}
   current.push(row);
   bytes+=size;
  }
  if(current.length||!candidates.length)candidates.push(current);
  if(candidates.length===1){
   const full=await render(candidates[0],null);
   if(full.length<=limit)return [full];
  }
  for(const items of candidates)await fit(items);
  const parts=[];
  for(const [index,items] of batches.entries()){
   const buffer=await render(items,{index:index+1,total:batches.length,rows:items.length});
   if(buffer.length>limit)throw new Error('Часть отчёта превышает размер файла.');
   parts.push(buffer);
  }
  return parts;
 }finally{
  await Promise.allSettled(temporary.map(path=>unlink(path)));
  if(directory)await rmdir(directory).catch(error=>console.warn('Не удалён временный каталог PDF:',error.code));
 }
}
export async function complaintsPdf(report,options={}){
 const [first,...rest]=await complaintsPdfParts(report,options);
 if(rest.length)throw new Error('Результат состоит из нескольких PDF-файлов.');
 return first;
}

