import db from '../db/index.js';
import {feedbackState} from './case-blocks.js';
import {STATUSES,acceptanceLabel,complaintStatus,moscowDateTime,parseMoscowDateTime,revisionLabel} from './pure.js';

export const statusGroups={
 untreated:{label:'Необработанные',statuses:['new']},
 active:{label:'Актуальные',statuses:['in_work','info_requested','answer_preparing','approved','awaiting_assignment','redirected']},
 completed:{label:'Завершённые',statuses:['answered','closed','rejected']}
};
export const waitingStatuses=['awaiting_assignment','redirected'];
export const orderLabels={new:'Сначала новые',old:'Сначала старые',due:'По ближайшему сроку ответа'};
export const ratingFilters={satisfied:'Удовлетворён',unsatisfied:'Не удовлетворён',waiting:'Ожидает оценки',
 declined:'Отказались от оценки',expired:'Не оценили до истечения срока',unrated:'Без оценки',
 unknown:'Закрыто без оценки — причина неизвестна',unanswered:'Ответ ещё не предоставлен'};
export const deadlineFilters={current:'Текущая просрочка',late:'Ответ предоставлен с нарушением срока',ontime:'Ответ предоставлен в срок'};
export const dateBases={received:'Дата поступления',answered:'Дата предоставления ответа',closed:'Дата закрытия'};
const workStages={pending_acceptance:acceptanceLabel,accepted:'В работе',revision:revisionLabel};
export const statusLabel=key=>statusGroups[key]?.label||workStages[key]||STATUSES[key]||(key==='overdue'?'Просроченные':'Все');
export const groupOf=status=>Object.keys(statusGroups).find(key=>statusGroups[key].statuses.includes(status));
const joins=`FROM complaints c JOIN categories cat ON cat.id=c.category_id
 JOIN categories sub ON sub.id=c.subcategory_id LEFT JOIN users ex ON ex.id=c.executor_id`;
const historyJoin=`LEFT JOIN LATERAL (
 SELECT h.created_at AS answered_at FROM status_history h WHERE h.complaint_id=c.id AND h.new_status='answered'
 ORDER BY h.created_at DESC,h.id DESC LIMIT 1
) delivered ON true`;
const baseDate={received:'c.created_at',answered:'delivered.answered_at',closed:'c.closed_at'};
const sqlValues=values=>values.map(v=>"'"+v+"'").join(',');
const completed=sqlValues(statusGroups.completed.statuses);
const waiting=sqlValues(waitingStatuses);
const wasDelivered="(delivered.answered_at IS NOT NULL OR c.rating IS NOT NULL OR c.rating_declined_at IS NOT NULL OR c.status='answered')";
const overdue=`c.due_at<now() AND c.status NOT IN (${completed}) AND NOT ${wasDelivered}`;
const late='delivered.answered_at>c.due_at';
const responseStatus=`(SELECT CASE WHEN r.executor_id=c.executor_id THEN r.status END
 FROM responses r WHERE r.complaint_id=c.id ORDER BY r.id DESC LIMIT 1)`;
const pendingAcceptance='c.executor_id IS NOT NULL AND c.executor_accepted_at IS NULL';
const workStageFilters={
 pending_acceptance:pendingAcceptance,
 accepted:`c.executor_accepted_at IS NOT NULL AND ${responseStatus} IS DISTINCT FROM 'revision'`,
 revision:`c.executor_accepted_at IS NOT NULL AND ${responseStatus}='revision'`
};
const ratingConditions={
 satisfied:"c.rating='satisfied'",unsatisfied:"c.rating='unsatisfied'",
 waiting:"c.status='answered' AND c.rating IS NULL AND c.rating_declined_at IS NULL",
 unrated:`c.status<>'rejected' AND c.rating IS NULL AND ${wasDelivered}`,
 declined:'c.rating IS NULL AND c.rating_declined_at IS NOT NULL',
 expired:'c.rating IS NULL AND c.rating_declined_at IS NULL AND c.rating_expired_at IS NOT NULL',
 unknown:`c.status='closed' AND c.rating IS NULL AND c.rating_declined_at IS NULL AND c.rating_expired_at IS NULL AND ${wasDelivered}`,
 unanswered:`c.status<>'rejected' AND NOT ${wasDelivered}`
};
const deadlineConditions={current:overdue,late,ontime:'delivered.answered_at<=c.due_at'};

const scopes={
 moderation:['new'],active:statusGroups.active.statuses,completed:statusGroups.completed.statuses,
 waiting:waitingStatuses,answers:['answer_preparing'],mod_followup:['info_requested'],
 mod_reviewed:Object.keys(STATUSES).filter(x=>!['new','answer_preparing'].includes(x)),
 executor_new:['in_work'],executor_work:['in_work','info_requested'],executor_revision:['in_work'],
 executor_done:['approved','answered','closed']
};
export const isListScope=scope=>scope==='all'||scope==='overdue'||scope==='no_executor'||Object.hasOwn(scopes,scope);
export function statusOptions(scope) {
 const possible=scopes[scope]||Object.keys(STATUSES);
 const onlyStage={executor_new:'pending_acceptance',executor_work:'accepted',executor_revision:'revision'}[scope];
 const stages=Object.entries(workStages).filter(([key])=>!onlyStage||key===onlyStage);
 const groups=Object.entries(statusGroups).filter(([,v])=>v.statuses.some(x=>possible.includes(x))).map(([k,v])=>[k,v.label]);
 return [...groups,...(possible.some(x=>!statusGroups.completed.statuses.includes(x))?[['overdue','Просроченные']]:[]),
  ...possible.flatMap(x=>x==='in_work'?stages:[[x,STATUSES[x]]])];
}

function select(user,scope,filters,basis='received'){
 if(!user?.is_active||!['admin','moderator','executor','citizen'].includes(user.role))throw new Error('Список недоступен');
 if(!isListScope(scope))throw new Error('Неизвестный источник выборки.');
 const params=[],conditions=[];
 const add=value=>{params.push(value);return '$'+params.length;};
 if(user.role==='citizen')conditions.push('c.citizen_id='+add(user.id));
 if(user.role==='executor')conditions.push('c.executor_id='+add(user.id));
 if(user.role==='moderator')conditions.push(`(c.status IN ('new','answer_preparing') OR
  (c.status='info_requested' AND c.executor_id IS NULL) OR c.moderator_id=${add(user.id)}
  OR EXISTS (SELECT 1 FROM notifications n WHERE n.complaint_id=c.id AND n.kind='negative_rating' AND n.recipient_id=${add(user.id)}))`);
 if(scopes[scope])conditions.push('c.status=ANY('+add(scopes[scope])+')');
 if(scope==='overdue')conditions.push(overdue);
 if(scope==='no_executor')conditions.push('c.executor_id IS NULL');
 if(scope==='answers')conditions.push("EXISTS (SELECT 1 FROM responses r WHERE r.complaint_id=c.id AND r.status='review')");
 if(scope==='mod_followup')conditions.push('c.executor_id IS NULL');
 if(scope==='executor_new')conditions.push(pendingAcceptance);
 if(scope==='executor_work')conditions.push("(c.status='info_requested' OR ("+workStageFilters.accepted+'))');
 if(scope==='executor_revision')conditions.push(workStageFilters.revision);
 if(filters.category)conditions.push('c.category_id='+add(filters.category));
 if(filters.subcategory)conditions.push('c.subcategory_id='+add(filters.subcategory));
 if(Object.hasOwn(statusGroups,filters.group))conditions.push('c.status=ANY('+add(statusGroups[filters.group].statuses)+')');
 if(Object.hasOwn(ratingConditions,filters.rating))conditions.push('('+ratingConditions[filters.rating]+')');
 if(Object.hasOwn(deadlineConditions,filters.deadline))conditions.push('('+deadlineConditions[filters.deadline]+')');
 if(filters.status==='overdue')conditions.push(overdue);
 else if(Object.hasOwn(statusGroups,filters.status))conditions.push('c.status=ANY('+add(statusGroups[filters.status].statuses)+')');
 else if(Object.hasOwn(workStageFilters,filters.status))conditions.push("c.status='in_work' AND "+workStageFilters[filters.status]);
 else if(Object.hasOwn(STATUSES,filters.status))conditions.push('c.status='+add(filters.status));
 if(filters.place)conditions.push('c.settlement_id='+add(filters.place));
 if(filters.executor&&user.role==='admin'){
  if(filters.executor==='none')conditions.push('c.executor_id IS NULL');
  else if(filters.executor==='waiting')conditions.push(`c.status IN (${waiting})`);
  else conditions.push('c.executor_id='+add(filters.executor));
 }
 if(filters.number)conditions.push('c.reg_number='+add(filters.number));
 const date=baseDate[basis]||baseDate.received;
 if(filters.from)conditions.push(date+'>='+add(filters.from));
 if(filters.until)conditions.push(date+'<'+add(filters.until));
 if(basis==='answered'||basis==='closed')conditions.push(date+' IS NOT NULL');
 return {params,add,where:conditions.length?'WHERE '+conditions.join(' AND '):''};
}
const fields=`c.id,c.reg_number,c.description,c.created_at,c.updated_at,c.due_at,c.status,
 c.executor_id,c.executor_accepted_at,${responseStatus} AS response_status,
 c.settlement_label,c.incident_address,cat.name AS category,sub.name AS subcategory,
 coalesce(ex.full_name,ex.display_name,ex.max_id) AS executor,
 (${overdue}) AS overdue, coalesce((${late}),false) AS late,(c.status IN (${completed})) AS completed,(c.status IN (${waiting})) AS waiting`;
function sort(order){
 return order==='due'?'completed, CASE WHEN NOT completed THEN due_at END ASC, created_at DESC,id DESC':
  order==='old'?'created_at ASC,id ASC':'created_at DESC,id DESC';
}
export async function listComplaints(user,scope,filters,page,size=3,basis='received'){
 const {params,add,where}=select(user,scope,filters,basis);
 const order=sort(filters.order);
 const rows=await db.many(`WITH selected AS (SELECT ${fields} ${joins} ${historyJoin} ${where})
 SELECT subset.*,counts.total FROM (SELECT count(*)::int AS total FROM selected) counts
 LEFT JOIN LATERAL (SELECT * FROM selected ORDER BY ${order} LIMIT ${add(size)} OFFSET ${add(page*size)}) subset ON true
 ORDER BY ${order}`,params);
 return {total:rows[0].total,rows:rows.filter(row=>row.id!==null)};
}

export async function searchComplaint(user,input){
 const number=String(input).trim().replace(/^№\s*/u,'');
 if(!/^\d{4}-\d{4,8}$|^\d{1,8}$/u.test(number))return null;
 const {params,add,where}=select(user,'all',{});
 const match=number.includes('-')?'c.reg_number='+add(number):
  "split_part(c.reg_number,'-',2)="+add(number.padStart(4,'0'));
 return db.many(`SELECT c.id,c.reg_number ${joins} ${where||'WHERE true'} AND ${match}
  ORDER BY c.reg_number DESC LIMIT 2`,params);
}

export function dayStart(input){
 return /^\d{2}\.\d{2}\.\d{4}$/.test(input)?parseMoscowDateTime(input+' 00:00'):null;
}
export function followingDay(input){
 if(!dayStart(input))return null;
 const [day,month,year]=input.split('.').map(Number);
 const next=new Date(Date.UTC(year,month-1,day+1)).toISOString().slice(0,10).split('-').reverse().join('.');
 return dayStart(next);
}
export function quickPeriod(kind,now=new Date()){
 const [year,month,day]=moscowDateTime(now).slice(0,10).split('-').map(Number);
 const calendar=(y,m,d)=>new Date(Date.UTC(y,m-1,d)).toISOString().slice(0,10).split('-').reverse().join('.');
 const today=calendar(year,month,day);
 const periods={today:[today,today],week:[calendar(year,month,day-6),today],
  month:[calendar(year,month,1),calendar(year,month+1,0)],previous:[calendar(year,month-1,1),calendar(year,month,0)]};
 return Object.hasOwn(periods,kind)?periods[kind]:null;
}

export const reportGroups={category:'Категории',status:'Статусы',place:'Населённые пункты',
 executor:'Исполнители',weekly:'Недели поступления',ratings_category:'Оценки по категориям',
 ratings_executor:'Оценки по исполнителям',time_category:'Время ответа по категориям',time_executor:'Время ответа по исполнителям',load:'Актуальные поручения по исполнителям'};

export async function periodReport(user,settings){
 if(!user?.is_active||user.role!=='admin')throw new Error('Доступ только администратору.');
 const {basis='received',filters={},scope='all'}=settings;
 const {params,where}=select(user,scope,filters,basis);
 const rows=await db.many(`SELECT ${fields},c.assigned_at,c.incident_at,c.closed_at,c.rating,c.rating_comment,c.rated_at,c.rating_declined_at,c.rating_expired_at,
  delivered.answered_at,${wasDelivered} AS delivered,reply.body AS answer,rejected.reason,
  (SELECT string_agg(DISTINCT p.name, ', ' ORDER BY p.name) FROM routing rt
   JOIN categories child ON child.id=rt.subcategory_id JOIN categories p ON p.id=child.parent_id
   WHERE rt.executor_id=c.executor_id AND rt.active) AS executor_specialty,
  c.place_type,c.place_object,c.place_hint,c.place_scope,
  coalesce(trace.attachments,'[]'::jsonb) AS attachments,coalesce(notes.clarifications,'[]'::jsonb) AS clarifications,
  trace.quantity AS files, to_char(date_trunc('week',c.created_at AT TIME ZONE 'Europe/Moscow'),'YYYY-MM-DD') AS weekly
  ${joins} ${historyJoin}
  LEFT JOIN LATERAL (
   SELECT r.id,r.body,r.executor_id FROM responses r WHERE r.complaint_id=c.id AND r.status='approved'
    AND r.approved_at<=delivered.answered_at ORDER BY r.approved_at DESC,r.id DESC LIMIT 1
  ) reply ON c.status IN ('answered','closed')
  LEFT JOIN LATERAL (
   SELECT a.details->>'reason' AS reason FROM audit_log a WHERE a.entity='complaints' AND a.entity_id=c.id
   AND a.action='moderation_rejected' ORDER BY a.created_at DESC,a.id DESC LIMIT 1
  ) rejected ON c.status='rejected'
  LEFT JOIN LATERAL (
   SELECT count(*)::int AS quantity,jsonb_agg(jsonb_build_object(
    'id',a.id,'key',a.object_key,'kind',a.kind,'name',a.original_name,'created_at',a.created_at,'clarification_id',cl.id,
    'source',CASE WHEN a.response_id=reply.id THEN 'executor'
     WHEN a.clarification_id IS NOT NULL AND cl.author_id=c.citizen_id THEN 'clarification'
     WHEN a.source='citizen' AND a.clarification_id IS NULL THEN 'citizen'
     ELSE NULL END,
    'executor',CASE WHEN a.response_id=reply.id THEN coalesce(author.full_name,author.display_name) END
   ) ORDER BY a.id) AS attachments
   FROM attachments a LEFT JOIN clarifications cl ON cl.id=a.clarification_id AND cl.complaint_id=c.id
   LEFT JOIN users author ON author.id=reply.executor_id
   WHERE a.complaint_id=c.id AND (a.response_id=reply.id OR a.response_id IS NULL AND (a.source IS DISTINCT FROM 'executor'))
  ) trace ON true
  LEFT JOIN LATERAL (
   SELECT jsonb_agg(jsonb_build_object('id',f.id,'request_id',f.request_id,'text',f.text,'date',f.created_at,'citizen',f.author_id=c.citizen_id)
    ORDER BY f.id) AS clarifications FROM clarifications f WHERE f.complaint_id=c.id
  ) notes ON true
  ${where} ORDER BY ${sort(filters.order)}`,params);
 return summarize(rows);
}
export function durationLabel(ms){
 if(!Number.isFinite(ms)||ms<0)return '—';
 if(ms<60000)return 'Менее минуты';
 const minutes=Math.floor(ms/60000),hours=Math.floor(minutes/60),days=Math.floor(hours/24);
 if(days)return `${days} д.${hours%24?' '+hours%24+' ч.':''}`;
 if(hours)return `${hours} ч.${minutes%60?' '+minutes%60+' мин.':''}`;
 return minutes+' мин.';
}
export function timeMetrics(rows){
 const values=rows.filter(row=>row.status!=='rejected'&&row.answered_at&&row.created_at)
  .map(row=>new Date(row.answered_at)-new Date(row.created_at))
  .filter(ms=>Number.isFinite(ms)&&ms>=0).sort((a,b)=>a-b);
 const count=values.length;
 if(!count)return {count:0,average:null,median:null,minimum:null,maximum:null};
 const middle=Math.floor(count/2);
 return {count,average:values.reduce((sum,ms)=>sum+ms,0)/count,
  median:count%2?values[middle]:(values[middle-1]+values[middle])/2,minimum:values[0],maximum:values.at(-1)};
}
export const timeIndicators=[
 ['Среднее время ответа','average'],['Медианное время ответа','median'],['Минимальное время ответа','minimum'],
 ['Максимальное время ответа','maximum'],['Обращений в расчёте','count']
];
export const timeValue=(metrics,key)=>key==='count'?metrics.count:metrics[key]===null?'Недостаточно данных':durationLabel(metrics[key]);
export const timeExplanation='От регистрации до предоставления ответа гражданину. Не менее половины ответов предоставлены за медианное время или быстрее и не менее половины — за это время или медленнее.';
export function feedbackMetrics(rows){
 const result={delivered:0,positive:0,negative:0,rated:0,waiting:0,declined:0,expired:0,unknown:0,satisfaction:null,coverage:null};
 for(const row of rows){
  const key=feedbackState(row);
  if(!Object.hasOwn(result,key))continue;
  result.delivered++;
  result[key]++;
 }
 result.rated=result.positive+result.negative;
 if(result.rated)result.satisfaction=Math.round(1000*result.positive/result.rated)/10;
 if(result.delivered)result.coverage=Math.round(1000*result.rated/result.delivered)/10;
 return result;
}
export const feedbackIndicators=[
 ['Предоставлено ответов','delivered','шт.'],['Положительных оценок','positive','шт.'],
 ['Отрицательных оценок','negative','шт.'],['Оценено ответов','rated','шт.'],
 ['Ожидают оценки','waiting','шт.'],['Отказались от оценки','declined','шт.'],
 ['Не оценили до истечения срока','expired','шт.'],['Закрыто без оценки — причина неизвестна','unknown','шт.'],
 ['Удовлетворённость среди оценивших','satisfaction','%'],['Доля оценённых ответов','coverage','%']
];
export function summarize(rows){
 const buckets=Object.fromEntries(Object.keys(statusGroups).map(k=>[k,[]]));
 const groups=Object.fromEntries(Object.keys(reportGroups).map(k=>[k,new Map()]));
 const counts=(key,label,row)=>{
  const items=groups[key].get(label)||[];
  items.push(row);
  groups[key].set(label,items);
 };
 let overdueCount=0,lateCount=0,waitingCount=0,rejected=0;
 for(const row of rows){
  const group=groupOf(row.status);
  buckets[group].push(row);
  const category=row.category||'Не указана',executor=row.executor||'Не назначен';
  counts('category',category,row);
  counts('status',complaintStatus(row),row);
  counts('place',row.settlement_label||'Не указан',row);
  counts('executor',executor,row);
  counts('weekly',row.weekly||'Не указана',row);
  counts('ratings_category',category,row);
  counts('ratings_executor',executor,row);
  counts('time_category',category,row);
  counts('time_executor',executor,row);
  if(group==='active'&&row.executor)counts('load',row.executor,row);
  if(row.overdue)overdueCount++;
  if(row.late)lateCount++;
  if(row.waiting)waitingCount++;
  if(row.status==='rejected')rejected++;
 }
 const feedback=feedbackMetrics(rows),timing=timeMetrics(rows);
 const headerMetrics=[
  ['Всего обращений',rows.length],...Object.entries(statusGroups).map(([k,v])=>[v.label,buckets[k].length]),
  ['Текущие просроченные',overdueCount],['Ответы с нарушением срока',lateCount],
  ['Ожидают назначения / переназначения',waitingCount],['Отклонено',rejected]
 ];
 const metrics=[...headerMetrics,...timeIndicators.map(([label,key])=>[label,timeValue(timing,key)]),
  ...feedbackIndicators.map(([label,key,unit])=>[label,feedback[key]===null?'Недостаточно данных':
   unit==='%'?feedback[key]+'%':feedback[key]])];
 return {total:rows.length,buckets,rows,metrics,headerMetrics,feedback,timing,groups:Object.fromEntries(Object.entries(groups).map(([k,v])=>
  [k,[...v].map(([label,items])=>[label,items.length,k.startsWith('ratings_')?feedbackMetrics(items):k.startsWith('time_')?timeMetrics(items):null])
   .sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'ru'))]))};
}
