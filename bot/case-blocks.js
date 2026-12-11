
import {complaintStatus,formatDate} from './pure.js';
import {placeNotes} from './places.js';

const date=value=>value?formatDate(value):'';
const caseTitle=(c,title)=>`**${title} №${c.reg_number}**`;
const line=(label,value)=>value?`${label}: ${value}`:'';
const text=items=>items.filter(Boolean).join('\n');

export function feedbackState(c){
 if(c.status==='rejected')return 'ineligible';
 if(c.rating==='satisfied')return 'positive';
 if(c.rating==='unsatisfied')return 'negative';
 if(c.rating_declined_at)return 'declined';
 if(c.rating_expired_at)return 'expired';
 if(c.status==='answered')return 'waiting';
 if(c.delivered||c.answered_at)return 'unknown';
 return 'unanswered';
}
export function feedbackLabel(c){
 return {positive:'Удовлетворён',negative:'Не удовлетворён',declined:'Отказался от оценки',
  expired:'Не оценил до истечения срока',waiting:'Ожидает оценки',unknown:'Закрыто без оценки — причина неизвестна',
  ineligible:'Оценка не предусмотрена',unanswered:'Ответ ещё не предоставлен'}[feedbackState(c)];
}
export const ratingActions=id=>[['👍 Да, удовлетворён',`cit:rate:${id}:satisfied`],
 ['👎 Нет, не удовлетворён',`cit:rate:${id}:unsatisfied`],['Не хочу оценивать',`cit:rate:${id}:declined`]];
export const ratingQuestion='Вы удовлетворены результатом рассмотрения вашего обращения?';

export function originalBlock(c,files,staff,title='Обращение'){
 return {heading:caseTitle(c,title),files,label:'Вложения гражданина',lines:[
  line('Статус',complaintStatus(c)),line('Категория',c.category_name),line('Подкатегория',c.subcategory_name),
  line('Место',c.incident_address),...(staff?placeNotes(c):[]),staff&&line('Заявитель',c.citizen_name),
  line('Поступило',date(c.created_at)),line('Дата происшествия',date(c.incident_at)),
  line('Срок ответа',date(c.due_at)),line('Исполнитель',c.executor_name||'Не назначен'),
  staff&&line('Специализация',c.executor_specialty),staff&&line('Дата назначения',date(c.assigned_at)),
  '\nОписание проблемы',c.description]};
}
export function responseBlock(c,r,files,mode='staff'){
 const heading=caseTitle(c,mode==='delivery'?'Получен ответ на обращение':'Ответ исполнителя по обращению');
 const version=mode==='staff'?line('Версия ответа',r.id):'';
 const status={review:'Ожидает согласования',revision:'Возвращён на доработку',approved:'Согласован'};
 return {heading,files,label:'Вложения исполнителя',lines:[
  mode==='delivery'&&line('Категория',c.category_name),line('Исполнитель',r.executor),line('Специализация',r.specialty),
  version,mode==='staff'&&line('Статус ответа',status[r.status]),line('Дата подготовки',date(r.created_at)),
  mode!=='staff'&&line('Дата ответа',date(c.answered_at||r.approved_at)),
  '\nТекст ответа',r.body,mode==='staff'&&line('Причина возврата',r.moderator_note)]};
}
export function clarificationBlock(c,note,files,staff){
 const citizen=String(note.author_id)===String(c.citizen_id);
 return {heading:caseTitle(c,citizen?'Уточнение гражданина по обращению':'Запрос уточнения по обращению'),
  files,label:citizen?'Вложения уточнения':'Вложения запроса',lines:[
   line('Автор',citizen?(staff?note.author||'Гражданин':'Вы'):staff&&note.author?note.author:note.role==='executor'?'Исполнитель':'Специалист'),
   line('Дата',date(note.created_at)),line('Запрос',note.request_id&&'#'+note.request_id),
   note.text.replace(/^Запрос: /u,'')]};
}
export function resultBlock(c,staff){
 return {heading:caseTitle(c,'Результат по обращению'),files:[],lines:[
  line('Оценка',feedbackLabel(c)),line('Дата оценки',date(c.rated_at)),line('Дата ответа',date(c.answered_at)),
  line('Дата закрытия',date(c.closed_at)),line('Причина отклонения',c.status==='rejected'&&c.rejection_reason),
  line('Комментарий гражданина',c.rating_comment),
  staff&&c.rating_declined_at&&'Гражданин отказался от оценки.' ]};
}
export function originalFiles(files){return files.filter(f=>!f.response_id&&!f.clarification_id&&f.source==='citizen');}
export function recordFiles(files,key,id){return files.filter(f=>f[key]&&String(f[key])===String(id));}
export function unknownFiles(files,notes){
 return files.filter(f=>!f.response_id&&f.source!=='executor'&&!originalFiles([f]).length&&
  !notes.some(note=>String(note.id)===String(f.clarification_id)));
}
export function splitBlock(block,tail=''){
 const body=text([...block.lines,block.label&&`${block.label}: ${block.files.length}`,tail]);
 const limit=3600-block.heading.length;
 const chunks=[];
 let remaining=body;
 while(remaining.length>limit){
  const gap=remaining.lastIndexOf('\n',limit);
  const space=remaining.lastIndexOf(' ',limit);
  const end=gap>limit/2?gap:space>limit/2?space:limit-1;
  const cut=/[\uD800-\uDBFF]$/u.test(remaining.slice(0,end))?end-1:end;
  chunks.push(remaining.slice(0,cut).trimEnd());
  remaining=remaining.slice(cut).trimStart();
 }
 chunks.push(remaining);
 return chunks.map((chunk,i)=>text([block.heading+(i?' · продолжение':''),chunk]));
}

