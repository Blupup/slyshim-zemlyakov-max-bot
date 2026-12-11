import db from '../db/index.js';
import {statusGroups} from './queries.js';
import {assignmentVersion, complaintStatus, emailValid, numberedLabel, STATUSES, formatDate, moscowDateTime, trimEmail} from './pure.js';
import {getSettlement,settlementLabel,INCIDENT_REGION} from './settlements.js';
import {isResidenceRegion} from './residence.js';

export const findUser = maxId=>db.one('SELECT * FROM users WHERE max_id=$1',[String(maxId)]);
export async function ensureUser(maxId,name,username) {
 await db.query(`INSERT INTO users(max_id,display_name,username) VALUES($1,$2,$3)
  ON CONFLICT(max_id) DO UPDATE SET display_name=COALESCE(EXCLUDED.display_name,users.display_name),
    username=COALESCE(EXCLUDED.username,users.username)`,[String(maxId),name||null,username||null]);
 return findUser(maxId);
}
export async function setSession(user,step,data={}) {
 await db.query(`INSERT INTO conversations(user_id,step,data) VALUES($1,$2,$3)
 ON CONFLICT(user_id) DO UPDATE SET step=$2,data=$3,updated_at=now()`,[user.id,step,JSON.stringify(data)]);
}
export const getSession = user => db.one('SELECT step,data FROM conversations WHERE user_id=$1',[user.id]);
export const clearSession = user => db.query('DELETE FROM conversations WHERE user_id=$1',[user.id]);
export const getPanel=(user,chat,mid)=>db.one(
 'SELECT active,callbacks FROM conversation_panels WHERE user_id=$1 AND chat_key=$2 AND message_id=$3',
 [user.id,chat,mid]);
export function savePanel(user,chat,mid,callbacks){
 return transaction(async client=>{
  await client.query(`UPDATE conversation_panels SET active=false
   WHERE user_id=$1 AND chat_key=$2 AND active AND message_id<>$3`,[user.id,chat,mid]);
  await client.query(`INSERT INTO conversation_panels(user_id,chat_key,message_id,callbacks)
   VALUES($1,$2,$3,$4) ON CONFLICT(user_id,chat_key,message_id)
   DO UPDATE SET active=true, callbacks=EXCLUDED.callbacks,updated_at=now()`,
  [user.id,chat,mid,JSON.stringify(callbacks)]);
 });
}
export const listDrafts=user=>db.many(`SELECT draft_key,data,step FROM conversation_drafts
 WHERE user_id=$1 AND role=$2 ORDER BY updated_at DESC,draft_key`,[user.id,user.role]);
export function pauseDraft(user,key,state){
 return transaction(async client=>{
  await client.query(`INSERT INTO conversation_drafts(user_id,role,draft_key,step,data) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(user_id,role,draft_key) DO UPDATE SET step=EXCLUDED.step,data=EXCLUDED.data,updated_at=now()`,
  [user.id,user.role,key,state.step,state.data]);
  await client.query('DELETE FROM conversations WHERE user_id=$1',[user.id]);
 });
}
export function takeDraft(user,key){
 return transaction(async client=>{
  const draft=(await client.query(`DELETE FROM conversation_drafts WHERE user_id=$1 AND role=$2 AND draft_key=$3
   RETURNING step,data`,[user.id,user.role,key])).rows[0];
  if(!draft)return null;
  await client.query(`INSERT INTO conversations(user_id,step,data) VALUES($1,$2,$3)
   ON CONFLICT(user_id) DO UPDATE SET step=EXCLUDED.step,data=EXCLUDED.data,updated_at=now()`,[user.id,draft.step,draft.data]);
  return draft;
 });
}
export async function audit(actor,action,entity,id,details={},connection=db) {
 await connection.query('INSERT INTO audit_log(actor_id,actor_role,action,entity,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',
  [actor?.id||null,actor?.role||'system',action,entity,id||null,JSON.stringify(details)]);
}
export async function updatePersonal(user,fields) {
 const allowed=['full_name','phone','email','address','consent_at'];
 const keys=Object.keys(fields).filter(k=>allowed.includes(k));if(!keys.length)return;
 if(keys.includes('email')&&!emailValid(fields.email))throw new Error('Проверьте адрес электронной почты.');
 if(keys.includes('address')){
  const [region,settlement]=String(fields.address??'').split(',');
  if(!isResidenceRegion(region)||!settlement?.trim())throw new Error('Подтвердите регион и населённый пункт проживания.');
 }
 await db.query(`UPDATE users SET ${keys.map((x,i)=>`${x}=$${i+1}`).join(',')} WHERE id=$${keys.length+1}`,
  [...keys.map(k=>k==='email'?trimEmail(fields[k]):fields[k]),user.id]);
 await audit(user,'personal_data_updated','users',user.id,{fields:keys});
}
export async function categories(parent=null) {return db.many('SELECT * FROM categories WHERE parent_id IS NOT DISTINCT FROM $1 AND active=true ORDER BY sort_order,id',[parent]);}
export const category = id => db.one('SELECT * FROM categories WHERE id=$1',[id]);
export async function setting(key,defaultValue) {const r=await db.one('SELECT value FROM settings WHERE key=$1',[key]);return r?.value||defaultValue;}
export async function notification(to,kind,message,complaintId=null,connection=db,links={}) {
 if(!to?.id)return;
 await connection.query('INSERT INTO notifications(complaint_id,recipient_id,kind,message,response_id,clarification_id) VALUES($1,$2,$3,$4,$5,$6)',
  [complaintId,to.id,kind,message,links.response??null,links.clarification??null]);
}
export async function notifyRole(role,kind,message,complaintId=null,connection=db,links={}) {
 const {rows}=await connection.query('SELECT id FROM users WHERE role=$1 AND is_active=true',[role]);
 for(const to of rows)await notification(to,kind,message,complaintId,connection,links);
}
export async function complaint(id,connection=db) {
 const {rows}=await connection.query(`SELECT c.*,u.full_name AS citizen_name,u.max_id AS citizen_max_id,
  cat.name AS category_name,sub.name AS subcategory_name,
  (SELECT CASE WHEN r.executor_id=c.executor_id THEN r.status END FROM responses r
   WHERE r.complaint_id=c.id ORDER BY r.id DESC LIMIT 1) AS response_status,
  ARRAY(SELECT DISTINCT n.recipient_id FROM notifications n WHERE n.complaint_id=c.id AND n.kind='negative_rating') AS feedback_reviewers,
  (SELECT max(h.created_at) FROM status_history h WHERE h.complaint_id=c.id AND h.new_status='answered') AS answered_at,
  (SELECT a.details->>'reason' FROM audit_log a WHERE a.entity='complaints' AND a.entity_id=c.id
   AND a.action='moderation_rejected' ORDER BY a.id DESC LIMIT 1) AS rejection_reason,
  coalesce(ex.full_name,ex.display_name,ex.max_id) AS executor_name,
  (SELECT string_agg(DISTINCT parent.name, ', ' ORDER BY parent.name)
   FROM routing r JOIN categories child ON child.id=r.subcategory_id AND child.active
   JOIN categories parent ON parent.id=child.parent_id AND parent.active
   WHERE r.executor_id=c.executor_id AND r.active) AS executor_specialty
 FROM complaints c JOIN users u ON u.id=c.citizen_id
 JOIN categories cat ON cat.id=c.category_id JOIN categories sub ON sub.id=c.subcategory_id
 LEFT JOIN users ex ON ex.id=c.executor_id WHERE c.id=$1`,[id]);
 return rows[0]||null;
}
export const complaintFiles=id=>db.many('SELECT * FROM attachments WHERE complaint_id=$1 ORDER BY id',[id]);
export function canViewComplaint(user,c){
 if(!user?.is_active||!c)return false;
 switch(user.role){
  case 'admin':return true;
  case 'citizen':return String(c.citizen_id)===String(user.id);
  case 'executor':return String(c.executor_id)===String(user.id);
  case 'moderator':return ['new','answer_preparing'].includes(c.status)||
   (c.status==='info_requested'&&c.executor_id===null)||String(c.moderator_id)===String(user.id)||c.feedback_reviewers?.some(id=>String(id)===String(user.id))===true;
  default:return false;
 }
}
export async function history(id) {return db.many('SELECT * FROM status_history WHERE complaint_id=$1 ORDER BY created_at DESC LIMIT 12',[id]);}
export function clarificationHistory(id) {
 return db.many(`SELECT c.*,u.role,coalesce(u.full_name,u.display_name) AS author
  FROM clarifications c JOIN users u ON u.id=c.author_id WHERE c.complaint_id=$1 ORDER BY c.id`,[id]);
}
export function responseHistory(id) {
 return db.many(`SELECT r.*,coalesce(u.full_name,u.display_name,u.max_id) AS executor,
  (SELECT string_agg(DISTINCT cat.name, ', ' ORDER BY cat.name)
   FROM routing r2 JOIN categories sub ON sub.id=r2.subcategory_id
   JOIN categories cat ON cat.id=sub.parent_id WHERE r2.executor_id=r.executor_id AND r2.active) AS specialty
  FROM responses r JOIN users u ON u.id=r.executor_id WHERE r.complaint_id=$1 ORDER BY r.id DESC`,[id]);
}
export function deliveredResponse(complaint,responses){
 if(!['answered','closed'].includes(complaint.status))return null;
 return responses.find(r=>r.status==='approved'&&complaint.answered_at&&r.approved_at<=complaint.answered_at)||null;
}
async function transaction(work){
 const client=await db.connect();
 try {
  await client.query('BEGIN');
  const result=await work(client);
  await client.query('COMMIT');
  return result;
 }catch(error){
  await client.query('ROLLBACK');
  throw error;
 }finally{client.release();}
}
async function lockComplaint(client,id){
 const result=await client.query('SELECT * FROM complaints WHERE id=$1 FOR UPDATE',[id]);
 if(!result.rowCount)throw new Error('Обращение не найдено');
 return result.rows[0];
}
async function transition(client,c,status,actor,allowed,notify=true){
 if(!Object.hasOwn(STATUSES,status))throw new Error('Неизвестный статус');
 if(allowed&&!allowed.includes(c.status))throw new Error(`Действие недоступно для статуса «${STATUSES[c.status]}»`);
 if(c.status===status)return;
 await client.query(`UPDATE complaints SET status=$1,updated_at=now(),
  first_reacted_at=CASE WHEN first_reacted_at IS NULL AND $1 <> 'new' THEN now() ELSE first_reacted_at END,
  closed_at=CASE WHEN $1='closed' THEN now() ELSE closed_at END WHERE id=$2`,[status,c.id]);
 await client.query('INSERT INTO status_history(complaint_id,old_status,new_status,actor_id) VALUES($1,$2,$3,$4)',
  [c.id,c.status,status,actor?.id||null]);
 await audit(actor,'status_changed','complaints',c.id,{from:c.status,to:status},client);
 if(notify)await notification({id:c.citizen_id},'status',`📌 Статус обращения №${c.reg_number}: ${complaintStatus({...c,status})}.`,c.id,client);
}
export async function setStatus(id,status,actor,allowed=null){
 await transaction(async client=>transition(client,await lockComplaint(client,id),status,actor,allowed));
 return complaint(id);
}
export async function createComplaint(user,data,files=[],consumeDraft=false) {
 const cat=await category(data.category_id),sub=await category(data.subcategory_id);
 if(!cat?.active||cat.parent_id!==null || !sub?.active||Number(sub.parent_id)!==Number(cat.id))throw new Error('Неверные категории');
 if(!user.consent_at||!user.full_name||!user.phone||!user.email||!user.address)throw new Error('Не заполнены персональные данные');
 const settlement=getSettlement(data.settlement_id);
 const incident=new Date(data.incident_at);
 if(!data.description||data.description.length>2000||!data.landmark||data.landmark.length>500||!settlement
    ||!data.incident_at||!Number.isFinite(+incident)||incident>new Date())throw new Error('Не заполнена карточка обращения');
 const place=settlementLabel(settlement);
 const address=[INCIDENT_REGION,place,settlement.district===INCIDENT_REGION?null:settlement.district,data.landmark].filter(Boolean).join(', ');
 const days=Math.min(Math.max(Number(await setting('response_days','30')),1),365);
 return transaction(async cl=>{
  if(consumeDraft){
   const consumed=await cl.query("DELETE FROM conversations WHERE user_id=$1 AND step='c_confirm' AND data=$2::jsonb RETURNING user_id",[user.id,JSON.stringify(data)]);
   if(!consumed.rowCount)throw new Error('Черновик изменился или уже отправлен');
  }
  const year=Number(moscowDateTime(new Date()).slice(0,4));
  const counter=(await cl.query(`INSERT INTO year_counters(year,last_num) VALUES($1,1)
    ON CONFLICT(year) DO UPDATE SET last_num=year_counters.last_num+1 RETURNING last_num`,[year])).rows[0];
  const c=(await cl.query(`INSERT INTO complaints(reg_number,citizen_id,category_id,subcategory_id,description,incident_address,incident_at,due_at,settlement_id,settlement_label,place_type,place_object,place_hint,place_scope)
     VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8 * INTERVAL '1 day'),$9,$10,$11,$12,$13,$14) RETURNING *`,
    [numberedLabel(year,counter.last_num),user.id,cat.id,sub.id,data.description,address,incident,days,settlement.id,place,
      data.place_type??null,data.place_object??null,data.place_hint??null,data.place_scope??null])).rows[0];
  await storeAttachments(cl,c.id,files,'citizen');
  await cl.query('INSERT INTO status_history(complaint_id,old_status,new_status,actor_id) VALUES($1,NULL,$2,$3)',[c.id,'new',user.id]);
  await audit(user,'complaint_created','complaints',c.id,{number:c.reg_number},cl);
  await notification(user,'registered',`✅ Обращение №${c.reg_number} принято. Срок ответа — до ${formatDate(c.due_at)}.`,c.id,cl);
  await notifyRole('moderator','new',`🆕 Новое обращение №${c.reg_number} ожидает модерации.`,c.id,cl);
  return c;
 });
}
async function storeAttachments(connection,complaintId,files,source,responseId=null,clarificationId=null){
 for(const file of files){
  const name=typeof file.name==='string'?file.name.split(/[\\/]/u).at(-1).replace(/[\x00-\x1F\x7F]/gu,'').slice(0,200)||null:null;
  await connection.query(`INSERT INTO attachments(complaint_id,response_id,clarification_id,kind,object_key,mime_type,source,original_name)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[complaintId,responseId,clarificationId,file.kind,file.key,file.mime,source,name]);
 }
}
export async function addStoredAttachment(actor,complaintId,stored,responseId=null) {
 await db.query('INSERT INTO attachments(complaint_id,response_id,kind,object_key,mime_type) VALUES($1,$2,$3,$4,$5)',
  [complaintId,responseId,stored.kind,stored.key,stored.mime]);
 await audit(actor,'attachment_saved','complaints',complaintId,{kind:stored.kind});
}
export async function selectExecutor(subcategoryId,connection=db) {
 const {rows}=await connection.query(`SELECT u.id,u.max_id,u.display_name,
  (SELECT count(*) FROM complaints c WHERE c.executor_id=u.id AND c.status IN ('in_work','info_requested','answer_preparing','redirected')) AS load
  FROM routing r JOIN users u ON u.id=r.executor_id
  WHERE r.subcategory_id=$1 AND r.active AND u.is_active AND u.role='executor'
  ORDER BY load ASC,u.id ASC LIMIT 1 FOR SHARE OF u`,[subcategoryId]);
 return rows[0]||null;
}
export const assignable=status=>['in_work','info_requested','answer_preparing','redirected','awaiting_assignment'].includes(status);

export async function executorSpecializations(ids){
 if(!ids.length)return new Map();
 const rows=await db.many(`SELECT r.executor_id,array_agg(DISTINCT cat.name ORDER BY cat.name) AS names
  FROM routing r JOIN categories sub ON sub.id=r.subcategory_id AND sub.active
  JOIN categories cat ON cat.id=sub.parent_id AND cat.active
  WHERE r.active AND r.executor_id=ANY($1) GROUP BY r.executor_id`,[ids]);
 return new Map(rows.map(row=>[row.executor_id,row.names]));
}

export async function availableExecutors() {
 return db.many(`SELECT u.id,coalesce(u.full_name,u.display_name,u.max_id) AS name,
  string_agg(DISTINCT cat.name||' / '||sub.name, ', ') AS specialization
  FROM users u LEFT JOIN routing r ON r.executor_id=u.id AND r.active
  LEFT JOIN categories sub ON sub.id=r.subcategory_id AND sub.active
  LEFT JOIN categories cat ON cat.id=sub.parent_id AND cat.active
  WHERE u.role='executor' AND u.is_active GROUP BY u.id ORDER BY name,u.id`);
}

export async function assignmentHistory(id){
 return db.many(`SELECT a.created_at,a.action,
  coalesce(old.full_name,old.display_name,old.max_id) AS previous_name,
  coalesce(ex.full_name,ex.display_name,ex.max_id) AS executor_name,
  coalesce(actor.full_name,actor.display_name,actor.max_id,a.actor_role) AS actor_name
  FROM audit_log a LEFT JOIN users old ON old.id::text=a.details->>'previous_executor_id'
  LEFT JOIN users ex ON ex.id::text=a.details->>'executor_id'
  LEFT JOIN users actor ON actor.id=a.actor_id
  WHERE a.entity='complaints' AND a.entity_id=$1 AND a.action IN ('executor_assigned','executor_accepted','executor_declined','assignment_waiting')
  ORDER BY a.id DESC LIMIT 10`,[id]);
}

export function acceptComplaint(id,actor,version){
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(!actor.is_active||!['executor','admin'].includes(actor.role)||c.executor_id!==actor.id||
     c.status!=='in_work'||c.executor_accepted_at||assignmentVersion(c)!==version)return false;
  await client.query('UPDATE complaints SET executor_accepted_at=now(),updated_at=now() WHERE id=$1',[id]);
  await audit(actor,'executor_accepted','complaints',id,{executor_id:actor.id},client);
  return true;
 });
}

async function changeAssignment(id,actor,mode,value,version){
 const expectedRoles={approve:['moderator','admin'],manual:['admin'],decline:['executor','admin']};
 if(!actor.is_active||!expectedRoles[mode].includes(actor.role))throw new Error('Нет доступа к назначению');
 const client=await db.connect();
 try {
  await client.query('BEGIN');
  // Serialize routing so the least-loaded executor is selected from committed assignments.
  await client.query('SELECT pg_advisory_xact_lock(4242893)');
  const c=(await client.query('SELECT * FROM complaints WHERE id=$1 FOR UPDATE',[id])).rows[0];
  if(!c)throw new Error('Обращение не найдено');
  let executor=null;
  if(mode==='approve'){
   if(c.status!=='new')throw new Error('Обращение уже обработано');
   executor=await selectExecutor(c.subcategory_id,client);
  }else if(mode==='manual'){
   if(!assignable(c.status))throw new Error('Назначение недоступно для этого статуса');
   if(version&&assignmentVersion(c)!==version)
    throw Object.assign(new Error('Назначение изменилось. Откройте актуальную карточку.'),{code:'STALE_ASSIGNMENT'});
   executor=(await client.query("SELECT id FROM users WHERE id=$1 AND role='executor' AND is_active FOR SHARE",[value])).rows[0];
   if(!executor)throw new Error('Выберите активного исполнителя');
   if(c.executor_id===executor.id)throw new Error('Этот исполнитель уже назначен');
  }else if(c.status!=='in_work'||c.executor_id!==actor.id||version&&assignmentVersion(c)!==version){
   throw new Error('Обращение не находится у вас в работе');
  }
  const status=executor?(mode==='manual'&&c.status==='info_requested'?'info_requested':'in_work')
   :mode==='decline'?'redirected':'awaiting_assignment';
  const action=executor?'executor_assigned':mode==='decline'?'executor_declined':'assignment_waiting';
  await client.query(`UPDATE complaints SET executor_id=$1,status=$2,moderator_id=COALESCE($3,moderator_id),
   assigned_at=CASE WHEN $1::bigint IS NULL THEN NULL ELSE now() END,updated_at=now(),executor_accepted_at=NULL,
   first_reacted_at=COALESCE(first_reacted_at,now()) WHERE id=$4`,[executor?.id??null,status,mode==='approve'?actor.id:null,id]);
  if(c.status!==status)await client.query(
   'INSERT INTO status_history(complaint_id,old_status,new_status,actor_id) VALUES($1,$2,$3,$4)',[id,c.status,status,actor.id]);
  if(mode==='manual'&&c.status==='answer_preparing')await client.query(
   "UPDATE responses SET status='revision', moderator_note='Сменился исполнитель' WHERE complaint_id=$1 AND status='review'",[id]);
  await audit(actor,action,'complaints',id,{executor_id:executor?.id??null,previous_executor_id:c.executor_id,
   ...(mode==='decline'?{reason:value}:{})},client);
  if(executor){
   await notification(executor,'assigned',`🛠️ Вам назначено обращение №${c.reg_number}. Срок: ${formatDate(c.due_at)}.`,id,client);
   if(c.executor_id)await notification({id:c.executor_id},'reassigned',`Обращение №${c.reg_number} передано другому исполнителю.`,id,client);
   await notification({id:c.citizen_id},'assigned',`Обращение №${c.reg_number}. Ваше обращение передано исполнителю для рассмотрения.`,id,client);
  }else{
   const waiting=mode==='decline'?'Ваше обращение ожидает переназначения исполнителя.':
    'Ваше обращение прошло модерацию и ожидает назначения исполнителя.';
   await notification({id:c.citizen_id},'unassigned',`Обращение №${c.reg_number}. ${waiting}`,id,client);
   await notifyRole('admin','unassigned',`Обращение №${c.reg_number}: ${mode==='decline'?value:'нет исполнителя для подкатегории'}. Назначьте вручную.`,id,client);
  }
  const assigned=await complaint(id,client);
  await client.query('COMMIT');
  return assigned;
 } catch(error) {
  await client.query('ROLLBACK');
  throw error;
 } finally {client.release();}
}
export const assignComplaint=(id,executor,actor,version)=>changeAssignment(id,actor,'manual',executor?.id,version);
export const approveComplaint=(id,moderator)=>changeAssignment(id,moderator,'approve');
export const declineComplaint=(id,executor,reason,version)=>changeAssignment(id,executor,'decline',reason,version);
export async function rejectComplaint(id,moderator,reason) {
 if(!reason?.trim())throw new Error('Укажите причину');
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  await transition(client,c,'rejected',moderator,['new'],false);
  await client.query('UPDATE complaints SET moderator_id=$1 WHERE id=$2',[moderator.id,id]);
  await notification({id:c.citizen_id},'rejected',`❌ Обращение №${c.reg_number} отклонено: ${reason}`,id,client);
  await audit(moderator,'moderation_rejected','complaints',id,{reason},client);
 });
}
export async function requestInfo(id,actor,request,version) {
 if(!request?.trim())throw new Error('Укажите, какую информацию требуется дополнить');
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(version&&(c.executor_id!==actor.id||assignmentVersion(c)!==version))throw new Error('Назначение изменилось. Откройте актуальную карточку.');
  const allowed=c.executor_id===actor.id&&['executor','admin'].includes(actor.role)?['in_work']:
   ['moderator','admin'].includes(actor.role)?['new']:[];
  await transition(client,c,'info_requested',actor,allowed,false);
  if(c.status==='new')await client.query('UPDATE complaints SET moderator_id=$1 WHERE id=$2',[actor.id,id]);
  const saved=(await client.query('INSERT INTO clarifications(complaint_id,author_id,text) VALUES($1,$2,$3) RETURNING id',[id,actor.id,request])).rows[0];
  await notification({id:c.citizen_id},'clarification_request',`По обращению №${c.reg_number} нужны уточнения.`,id,client,{clarification:saved.id});
 });
}
export async function submitClarification(id,citizen,text,files=[]) {
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(c.citizen_id!==citizen.id||c.status!=='info_requested')throw new Error('Уточнение недоступно');
  await transition(client,c,c.executor_id?'in_work':'new',citizen,['info_requested']);
  const saved=(await client.query(`INSERT INTO clarifications(complaint_id,author_id,text,request_id)
   VALUES($1,$2,$3,(SELECT id FROM clarifications WHERE complaint_id=$1 AND author_id<>$2 ORDER BY id DESC LIMIT 1))
   RETURNING id`,[id,citizen.id,text])).rows[0];
  await storeAttachments(client,id,files,'clarification',null,saved.id);
  const title=`Получено уточнение по №${c.reg_number}.`;
  if(c.executor_id)await notification({id:c.executor_id},'clarified',title,id,client,{clarification:saved.id});
  else await notifyRole('moderator','clarified',title,id,client,{clarification:saved.id});
 });
}
export async function submitAnswer(id,executor,text,files=[],version) {
 if(!text?.trim()||text.length>3500)throw new Error('Ответ должен содержать 1–3500 символов');
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(c.executor_id!==executor.id||c.status!=='in_work')throw new Error('Обращение не назначено вам или не в работе');
  if(!c.executor_accepted_at)throw new Error('Сначала примите обращение в работу.');
  if(version&&assignmentVersion(c)!==version)throw new Error('Назначение изменилось. Откройте актуальную карточку.');
  const r=(await client.query('INSERT INTO responses(complaint_id,executor_id,body) VALUES($1,$2,$3) RETURNING *',[id,executor.id,text])).rows[0];
  await storeAttachments(client,id,files,'executor',r.id);
  await transition(client,c,'answer_preparing',executor,['in_work']);
  await audit(executor,'answer_submitted','responses',r.id,{complaint:id},client);
  await notifyRole('moderator','answer_review',`📝 Ответ на обращение №${c.reg_number} ждёт согласования.`,id,client,{response:r.id});
  return r;
 });
}
export async function latestResponse(complaintId){return db.one('SELECT * FROM responses WHERE complaint_id=$1 ORDER BY id DESC LIMIT 1',[complaintId]);}
async function reviewAnswer(id,moderator,note,expected){
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  const r=(await client.query('SELECT * FROM responses WHERE complaint_id=$1 ORDER BY id DESC LIMIT 1',[id])).rows[0];
  if(c.status!=='answer_preparing'||r?.status!=='review'||r.executor_id!==c.executor_id||(expected&&String(expected)!==String(r.id)))throw new Error('Нет ответа на согласовании');
  if(note!==null){
   await client.query("UPDATE responses SET status='revision',moderator_id=$1,moderator_note=$2 WHERE id=$3",[moderator.id,note,r.id]);
   await transition(client,{...c,response_status:'revision'},'in_work',moderator,['answer_preparing']);
   await notification({id:c.executor_id},'revision',`↩️ Ответ по №${c.reg_number} возвращён на доработку: ${note}`,id,client,{response:r.id});
   await audit(moderator,'answer_returned','responses',r.id,{complaint:id},client);
   return;
  }
  await client.query("UPDATE responses SET status='approved',moderator_id=$1,approved_at=now() WHERE id=$2",[moderator.id,r.id]);
  await transition(client,c,'approved',moderator,['answer_preparing'],false);
  await notification({id:c.citizen_id},'answer',`Получен ответ на обращение №${c.reg_number}.`,id,client,{response:r.id});
  await audit(moderator,'answer_approved','responses',r.id,{complaint:id},client);
 });
}
export const approveAnswer=(id,moderator,responseId)=>reviewAnswer(id,moderator,null,responseId);
export const returnAnswer=(id,moderator,note,responseId)=>reviewAnswer(id,moderator,note,responseId);
export async function rateAnswer(id,citizen,rating,comment=null) {
 if(!['satisfied','unsatisfied','declined'].includes(rating))throw new Error('Некорректная оценка');
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(c.citizen_id!==citizen.id||c.status!=='answered'||c.rating||c.rating_declined_at)throw new Error('Оценка уже сохранена или срок оценки истёк.');
  if(rating==='declined'){
   await client.query('UPDATE complaints SET rating_declined_at=now() WHERE id=$1',[id]);
   await audit(citizen,'rating_declined','complaints',id,{},client);
  }else{
   await client.query('UPDATE complaints SET rating=$1,rating_comment=$2,rated_at=now() WHERE id=$3',[rating,comment||null,id]);
   await audit(citizen,'answer_rated','complaints',id,{rating},client);
  }
  await transition(client,c,'closed',citizen,['answered'],false);
  if(rating==='unsatisfied'){
   const assigned=c.moderator_id||(await client.query(
    "SELECT moderator_id FROM responses WHERE complaint_id=$1 AND status='approved' ORDER BY id DESC LIMIT 1",[id])).rows[0]?.moderator_id;
   const moderator=assigned&&(await client.query("SELECT id FROM users WHERE id=$1 AND role='moderator' AND is_active",[assigned])).rows[0];
   const message=`Получена отрицательная оценка по обращению №${c.reg_number}.`;
   if(moderator)await notification(moderator,'negative_rating',message,id,client);
   else await notifyRole('moderator','negative_rating',message,id,client);
  }
  return c.reg_number;
 });
}
export async function accountAssignments(id,connection=db){
 const {rows:[result]}=await connection.query(`SELECT count(*)::int AS total FROM complaints
  WHERE executor_id=$1 AND status=ANY($2)`,[id,statusGroups.active.statuses]);
 return result.total;
}
async function changeAccount(admin,id,changes,expected){
 return transaction(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(4242896)');
  const actor=(await client.query('SELECT role,is_active FROM users WHERE id=$1',[admin.id])).rows[0];
  if(actor?.role!=='admin'||!actor.is_active)throw new Error('Требуются права активного администратора.');
  const target=(await client.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[id])).rows[0];
  if(!target)throw new Error('Пользователь не найден.');
  if(expected&&(target.role!==expected.role||target.is_active!==expected.active||
   String(target.role_assigned_at?.toISOString()||'')!==String(expected.assigned||'')))
   throw new Error('Данные пользователя изменились. Откройте карточку заново.');
  const role=changes.role??target.role, active=changes.active??target.is_active;
  if(role===target.role&&active===target.is_active)return;
  if(target.role==='admin'&&target.is_active&&(role!=='admin'||!active)){
   const {rows:[count]}=await client.query("SELECT count(*)::int AS n FROM users WHERE role='admin' AND is_active");
   if(count.n<=1)throw new Error('Последний активный администратор должен сохранить доступ.');
  }
  if(String(id)===String(admin.id)&&!active)throw new Error('Свою учётную запись нельзя заблокировать.');
  if(target.role==='executor'&&(role!=='executor'||!active)&&await accountAssignments(id,client))
   throw new Error('У исполнителя есть активные обращения. Сначала переназначьте их.');
  await client.query(`UPDATE users SET role=$1,is_active=$2,
   role_assigned_at=CASE WHEN role<>$1 THEN now() ELSE role_assigned_at END WHERE id=$3`,[role,active,id]);
  if(role!==target.role){
   if(role!=='executor')await client.query('UPDATE routing SET active=false WHERE executor_id=$1 AND active',[id]);
   await audit(admin,'role_changed','users',id,{from:target.role,to:role},client);
   await notification(target,'role',`Ваша роль изменена: ${role}. Откройте главное меню.`,null,client);
  }
  if(active!==target.is_active)await audit(admin,'user_blocked','users',id,{active},client);
 });
}
export async function roleChange(admin,target,role,expected){
 if(!['citizen','moderator','executor','admin'].includes(role))throw new Error('Неверная роль.');
 return changeAccount(admin,target.id,{role},expected);
}
export const accountBlock=(admin,id,active,expected)=>changeAccount(admin,id,{active},expected);
export async function stats() {
 const rows=await db.many(`SELECT count(*)::int AS total,
  count(*) FILTER(WHERE status=ANY($1))::int AS active,
  count(*) FILTER(WHERE status=ANY($2))::int AS closed,
  count(*) FILTER(WHERE due_at<now() AND NOT (status=ANY($2)))::int AS overdue,
  round(avg(extract(epoch from (delivery.answered_at-c.created_at))/86400) FILTER (WHERE status IN ('answered','closed')),1) AS avg_days,
  count(*) FILTER(WHERE rating='satisfied')::int AS satisfied,
  count(*) FILTER(WHERE rating IS NOT NULL)::int AS rated
  FROM complaints`);
 const byCategory=await db.many(`SELECT cat.name,count(*)::int AS qty FROM complaints c JOIN categories cat ON cat.id=c.category_id GROUP BY cat.id ORDER BY qty DESC LIMIT 8`);
 const byExecutor=await db.many(`SELECT coalesce(u.display_name,u.max_id) AS name,count(c.id)::int AS active
  FROM users u LEFT JOIN complaints c ON c.executor_id=u.id AND c.status IN ('in_work','info_requested','answer_preparing')
  WHERE u.role='executor' GROUP BY u.id ORDER BY active DESC LIMIT 12`);
 const satisfactionByCategory=await db.many(`SELECT cat.name,
   count(*) FILTER(WHERE c.rating='satisfied')::int AS satisfied,
   count(*) FILTER(WHERE c.rating IS NOT NULL)::int AS rated
   FROM complaints c JOIN categories cat ON cat.id=c.category_id
   WHERE c.rating IS NOT NULL GROUP BY cat.id ORDER BY rated DESC LIMIT 8`);
 const satisfactionByExecutor=await db.many(`SELECT coalesce(u.display_name,u.max_id) AS name,
   count(*) FILTER(WHERE c.rating='satisfied')::int AS satisfied,
   count(*) FILTER(WHERE c.rating IS NOT NULL)::int AS rated
   FROM complaints c JOIN users u ON u.id=c.executor_id
   WHERE c.rating IS NOT NULL GROUP BY u.id ORDER BY rated DESC LIMIT 10`);
 const weekly=await db.many(`SELECT to_char(date_trunc('week',created_at),'DD.MM.YYYY') AS week,count(*)::int AS qty
  FROM complaints WHERE created_at>now()-interval '8 weeks' GROUP BY 1 ORDER BY 1`);
 return {summary:rows[0],byCategory,byExecutor,weekly,satisfactionByCategory,satisfactionByExecutor};
}
export async function listUserComplaints(user) {return db.many('SELECT id,reg_number,status,created_at FROM complaints WHERE citizen_id=$1 ORDER BY created_at DESC LIMIT 100',[user.id]);}
export async function listModeratorQueue() {return db.many("SELECT id,reg_number,status,created_at FROM complaints WHERE status='new' ORDER BY created_at LIMIT 100");}
export async function listPendingResponses() {return db.many(`SELECT c.id,c.reg_number FROM complaints c WHERE c.status='answer_preparing' AND EXISTS (SELECT 1 FROM responses r WHERE r.complaint_id=c.id AND r.status='review') ORDER BY c.updated_at LIMIT 100`);}
export async function listExecutorComplaints(user) {return db.many("SELECT id,reg_number,status FROM complaints WHERE executor_id=$1 AND status IN ('in_work','info_requested','answer_preparing','redirected') ORDER BY due_at LIMIT 100",[user.id]);}
export async function listAdminComplaints(status=null) {return db.many('SELECT id,reg_number,status FROM complaints WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT 100',[status]);}

export async function markAnswerDelivered(id) {
 return transaction(async client=>{
  const c=await lockComplaint(client,id);
  if(c.status!=='approved')return;
  await transition(client,c,'answered',null,['approved'],false);
 });
}

// Periodic tasks keep notification retries, deadlines, and rating closure from depending on user traffic.
export async function runPeriodic() {
 const delivered=await db.many(`SELECT c.id FROM complaints c WHERE c.status='approved'
 AND EXISTS (SELECT 1 FROM notifications n WHERE n.complaint_id=c.id
 AND n.kind='answer' AND n.delivery_status='sent') LIMIT 100`);
 for(const row of delivered)await markAnswerDelivered(row.id);
 const overdue=await db.many(`SELECT c.id,c.reg_number,c.executor_id FROM complaints c
  WHERE c.due_at<now() AND c.status NOT IN ('closed','rejected','answered')
  AND NOT EXISTS(SELECT 1 FROM escalations e WHERE e.complaint_id=c.id AND e.kind='overdue') LIMIT 100`);
 for(const c of overdue){
  const recipients=await db.many(`SELECT id FROM users WHERE (id=$1 OR role='admin') AND is_active=true`,[c.executor_id]);
  for(const to of recipients){
   const inserted=await db.one(`INSERT INTO escalations(complaint_id,kind,recipient_id) VALUES($1,'overdue',$2)
    ON CONFLICT DO NOTHING RETURNING id`,[c.id,to.id]);
   if(inserted)await notification(to,'overdue',`⏰ Просрочено обращение №${c.reg_number}.`,c.id);
  }
  await audit(null,'overdue_escalation','complaints',c.id);
 }
 const soon=await db.many(`SELECT id,reg_number,executor_id FROM complaints
  WHERE due_at>now() AND due_at<=now()+interval '1 day' AND executor_id IS NOT NULL
  AND status IN ('in_work','info_requested','answer_preparing')
  AND NOT EXISTS(SELECT 1 FROM escalations e WHERE e.complaint_id=complaints.id AND e.kind='deadline_soon') LIMIT 100`);
 for(const c of soon){
  const saved=await db.one(`INSERT INTO escalations(complaint_id,kind,recipient_id) VALUES($1,'deadline_soon',$2)
    ON CONFLICT DO NOTHING RETURNING id`,[c.id,c.executor_id]);
  if(saved)await notification({id:c.executor_id},'deadline_soon',`⏳ Менее суток до срока ответа по обращению №${c.reg_number}.`,c.id);
 }
 const hours=Math.max(1,Number(await setting('reaction_hours','24'))||24);
 const slow=await db.many(`SELECT c.id,c.reg_number,c.executor_id FROM complaints c
 WHERE c.first_reacted_at IS NULL AND c.created_at<now()-($1*interval '1 hour')
 AND c.status NOT IN ('closed','rejected')
 AND NOT EXISTS(SELECT 1 FROM escalations e WHERE e.complaint_id=c.id AND e.kind='no_reaction') LIMIT 100`,[hours]);
 for(const c of slow){
  const recipients=await db.many("SELECT id FROM users WHERE (id=$1 OR role='admin') AND is_active=true",[c.executor_id]);
  for(const to of recipients){const inserted=await db.one(`INSERT INTO escalations(complaint_id,kind,recipient_id) VALUES($1,'no_reaction',$2) ON CONFLICT DO NOTHING RETURNING id`,[c.id,to.id]);
   if(inserted)await notification(to,'no_reaction',`⌛ По обращению №${c.reg_number} превышен срок первой реакции.`,c.id);
  }
 }
 const days=Math.max(1,Number(await setting('rating_days','7'))||7);
 const feedback=await db.many(`SELECT c.id,h.delivered
  FROM complaints c CROSS JOIN LATERAL (SELECT max(created_at) AS delivered FROM status_history
   WHERE complaint_id=c.id AND new_status='answered') h
  WHERE c.status='answered' AND h.delivered<=now()-(least($1::int,3)*interval '1 day')
   AND (h.delivered<=now()-($1::int*interval '1 day') OR NOT EXISTS
    (SELECT 1 FROM notifications n WHERE n.kind='rating_reminder' AND n.complaint_id=c.id))
  ORDER BY h.delivered LIMIT 400`,[days]);
 let expired=0;
 for(const {id,delivered} of feedback){
  await transaction(async client=>{
   const c=await lockComplaint(client,id);
   if(c.status!=='answered'||c.rating||c.rating_declined_at)return;
   const age=Date.now()-Number(delivered);
   if(age>=days*86400000){
    await client.query('UPDATE complaints SET rating_expired_at=now() WHERE id=$1',[id]);
    await transition(client,c,'closed',null,['answered'],false);
    expired++;
    return;
   }
   if(age<3*86400000)return;
   await client.query(`INSERT INTO notifications(complaint_id,recipient_id,kind,message)
    VALUES($1,$2,'rating_reminder',$3) ON CONFLICT DO NOTHING`,
    [id,c.citizen_id,`Вы получили ответ на обращение №${c.reg_number}. Если есть возможность, оцените результат рассмотрения.`]);
  });
 }
 return {overdue:overdue.length,expired};
}




