import db from '../db/index.js';
import {presignedFileUrl} from '../storage/s3.js';
import {numberedLabel, STATUSES, formatDate} from './pure.js';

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
export async function audit(actor,action,entity,id,details={}) {
 await db.query('INSERT INTO audit_log(actor_id,actor_role,action,entity,entity_id,details) VALUES($1,$2,$3,$4,$5,$6)',
  [actor?.id||null,actor?.role||'system',action,entity,id||null,JSON.stringify(details)]);
}
export async function updatePersonal(user,fields) {
 const allowed=['full_name','phone','email','address','consent_at'];
 const keys=Object.keys(fields).filter(k=>allowed.includes(k));if(!keys.length)return;
 await db.query(`UPDATE users SET ${keys.map((x,i)=>`${x}=$${i+1}`).join(',')} WHERE id=$${keys.length+1}`,
  [...keys.map(k=>fields[k]),user.id]);
 await audit(user,'personal_data_updated','users',user.id,{fields:keys});
}
export async function categories(parent=null) {return db.many('SELECT * FROM categories WHERE parent_id IS NOT DISTINCT FROM $1 AND active=true ORDER BY sort_order,id',[parent]);}
export const category = id => db.one('SELECT * FROM categories WHERE id=$1',[id]);
export async function setting(key,defaultValue) {const r=await db.one('SELECT value FROM settings WHERE key=$1',[key]);return r?.value||defaultValue;}
export async function notification(to,kind,message,complaintId=null) {
 if(!to?.id)return;
 await db.query('INSERT INTO notifications(complaint_id,recipient_id,kind,message) VALUES($1,$2,$3,$4)',
  [complaintId,to.id,kind,message]);
}
export async function notifyRole(role,kind,message,complaintId=null) {
 const all=await db.many('SELECT id FROM users WHERE role=$1 AND is_active=true',[role]);
 for(const to of all)await notification(to,kind,message,complaintId);
}
export async function complaint(id) {
 return db.one(`SELECT c.*,u.full_name AS citizen_name,u.max_id AS citizen_max_id,
  cat.name AS category_name,sub.name AS subcategory_name,ex.display_name AS executor_name
 FROM complaints c JOIN users u ON u.id=c.citizen_id
 JOIN categories cat ON cat.id=c.category_id JOIN categories sub ON sub.id=c.subcategory_id
 LEFT JOIN users ex ON ex.id=c.executor_id WHERE c.id=$1`,[id]);
}
export const complaintFiles=id=>db.many('SELECT * FROM attachments WHERE complaint_id=$1 ORDER BY id',[id]);
export async function history(id) {return db.many('SELECT * FROM status_history WHERE complaint_id=$1 ORDER BY created_at DESC LIMIT 12',[id]);}
export async function setStatus(id,status,actor,allowed=null) {
 if(!STATUSES[status])throw new Error('Неизвестный статус');
 const cl=await db.connect();let old;
 try {
  await cl.query('BEGIN');
  const result=await cl.query('SELECT status,citizen_id FROM complaints WHERE id=$1 FOR UPDATE',[id]);
  old=result.rows[0];if(!old)throw new Error('Обращение не найдено');
  if(allowed && !allowed.includes(old.status))throw new Error(`Действие недоступно для статуса «${STATUSES[old.status]}»`);
  if(old.status!==status) {
   await cl.query(`UPDATE complaints SET status=$1,updated_at=now(),
    first_reacted_at=CASE WHEN first_reacted_at IS NULL AND $1 <> 'new' THEN now() ELSE first_reacted_at END,
    closed_at=CASE WHEN $1='closed' THEN now() ELSE closed_at END WHERE id=$2`,[status,id]);
   await cl.query('INSERT INTO status_history(complaint_id,old_status,new_status,actor_id) VALUES($1,$2,$3,$4)',
     [id,old.status,status,actor?.id||null]);
  }
  await cl.query('COMMIT');
 } catch(e){await cl.query('ROLLBACK');throw e;}finally{cl.release();}
 if(old.status!==status){
  await audit(actor,'status_changed','complaints',id,{from:old.status,to:status});
  const owner=await db.one('SELECT id FROM users WHERE id=$1',[old.citizen_id]);
  await notification(owner,'status',`📌 Статус обращения №${(await complaint(id)).reg_number}: ${STATUSES[status]}.`,id);
 }
 return complaint(id);
}
export async function createComplaint(user,data) {
 const cat=await category(data.category_id),sub=await category(data.subcategory_id);
 if(!cat?.active||cat.parent_id!==null || !sub?.active||Number(sub.parent_id)!==Number(cat.id))throw new Error('Неверные категории');
 if(!user.consent_at||!user.full_name||!user.phone||!user.email||!user.address)throw new Error('Не заполнены персональные данные');
 if(!data.description||data.description.length>2000||!data.address)throw new Error('Не заполнена карточка обращения');
 const days=Math.min(Math.max(Number(await setting('response_days','30')),1),365);
 const cl=await db.connect();let c;
 try {
  await cl.query('BEGIN');
  const year=new Date().getFullYear();
  const counter=(await cl.query(`INSERT INTO year_counters(year,last_num) VALUES($1,1)
    ON CONFLICT(year) DO UPDATE SET last_num=year_counters.last_num+1 RETURNING last_num`,[year])).rows[0];
  c=(await cl.query(`INSERT INTO complaints(reg_number,citizen_id,category_id,subcategory_id,description,incident_address,incident_at,due_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8 * INTERVAL '1 day')) RETURNING *`,
    [numberedLabel(year,counter.last_num),user.id,cat.id,sub.id,data.description,data.address,data.incident_at||new Date(),days])).rows[0];
  await cl.query('INSERT INTO status_history(complaint_id,old_status,new_status,actor_id) VALUES($1,NULL,$2,$3)',[c.id,'new',user.id]);
  await cl.query('COMMIT');
 }catch(e){await cl.query('ROLLBACK');throw e;}finally{cl.release();}
 await audit(user,'complaint_created','complaints',c.id,{number:c.reg_number});
 await notification(user,'registered',`✅ Обращение №${c.reg_number} принято. Срок ответа — до ${formatDate(c.due_at)}.`,c.id);
 await notifyRole('moderator','new',`🆕 Новое обращение №${c.reg_number} ожидает модерации.`,c.id);
 return c;
}
export async function addStoredAttachment(actor,complaintId,stored,responseId=null) {
 await db.query('INSERT INTO attachments(complaint_id,response_id,kind,object_key,mime_type) VALUES($1,$2,$3,$4,$5)',
  [complaintId,responseId,stored.kind,stored.key,stored.mime]);
 await audit(actor,'attachment_saved','complaints',complaintId,{kind:stored.kind});
}
export async function selectExecutor(subcategoryId) {
 return db.one(`SELECT u.id,u.max_id,u.display_name,
  (SELECT count(*) FROM complaints c WHERE c.executor_id=u.id AND c.status IN ('in_work','info_requested','answer_preparing','redirected')) AS load
  FROM routing r JOIN users u ON u.id=r.executor_id
  WHERE r.subcategory_id=$1 AND r.active AND u.is_active AND u.role='executor'
  ORDER BY load ASC,u.id ASC LIMIT 1`,[subcategoryId]);
}
export async function assignComplaint(id,executor,actor) {
 const c=await complaint(id);if(!c)throw new Error('Не найдено обращение');
 if(!executor||executor.role!=='executor'||!executor.is_active)throw new Error('Пользователь не является активным исполнителем');
 await db.query('UPDATE complaints SET executor_id=$1,updated_at=now() WHERE id=$2',[executor.id,id]);
 await audit(actor,'executor_assigned','complaints',id,{executor_id:executor.id});
 await notification(executor,'assigned',`🛠️ Вам назначено обращение №${c.reg_number}. Срок: ${formatDate(c.due_at)}.`,id);
 if(c.status!=='in_work')await setStatus(id,'in_work',actor,['new','redirected','in_work','info_requested','answer_preparing','approved','answered']);
 return complaint(id);
}
export async function approveComplaint(id,moderator) {
 const c=await complaint(id);if(!c||c.status!=='new')throw new Error('Обращение уже обработано');
 const ex=await selectExecutor(c.subcategory_id);
 await db.query('UPDATE complaints SET moderator_id=$1 WHERE id=$2',[moderator.id,id]);
 if(ex){await assignComplaint(id,await db.one('SELECT * FROM users WHERE id=$1',[ex.id]),moderator);}
 else{await setStatus(id,'redirected',moderator,['new']);await notifyRole('admin','unassigned',`⚠️ Обращение №${c.reg_number}: нет исполнителя для подкатегории. Назначьте вручную.`,id);}
}
export async function rejectComplaint(id,moderator,reason) {
 if(!reason?.trim())throw new Error('Укажите причину');
 const c=await setStatus(id,'rejected',moderator,['new']);
 await notification({id:c.citizen_id},'rejected',`❌ Обращение №${c.reg_number} отклонено: ${reason}`,id);
 await audit(moderator,'moderation_rejected','complaints',id,{reason});
}
export async function requestInfo(id,actor,request) {
 if(!request?.trim())throw new Error('Укажите, какую информацию требуется дополнить');
 const c=await complaint(id);if(!c)throw new Error('Обращение не найдено');
 await setStatus(id,'info_requested',actor,['new','in_work','redirected']);
 await db.query('INSERT INTO clarifications(complaint_id,author_id,text) VALUES($1,$2,$3)',[id,actor.id,`Запрос: ${request}`]);
 await notification({id:c.citizen_id},'clarification_request',`❓ По обращению №${c.reg_number} нужны уточнения: ${request}\nОтветьте через «Мои обращения».`,id);
}
export async function submitClarification(id,citizen,text) {
 const c=await complaint(id);if(!c||Number(c.citizen_id)!==Number(citizen.id)||c.status!=='info_requested')throw new Error('Уточнение недоступно');
 await db.query('INSERT INTO clarifications(complaint_id,author_id,text) VALUES($1,$2,$3)',[id,citizen.id,text]);
 await setStatus(id,c.executor_id?'in_work':'new',citizen,['info_requested']);
 if(c.executor_id)await notification({id:c.executor_id},'clarified',`ℹ️ Получено уточнение по №${c.reg_number}: ${text}`,id);
 else await notifyRole('moderator','clarified',`ℹ️ Получено уточнение по №${c.reg_number}.`,id);
}
export async function submitAnswer(id,executor,text) {
 const c=await complaint(id);
 if(!c||Number(c.executor_id)!==Number(executor.id)||!['in_work','answer_preparing'].includes(c.status))throw new Error('Обращение не назначено вам или не в работе');
 if(!text?.trim()||text.length>3500)throw new Error('Ответ должен содержать 1–3500 символов');
 const r=await db.one("INSERT INTO responses(complaint_id,executor_id,body) VALUES($1,$2,$3) RETURNING *",[id,executor.id,text]);
 await setStatus(id,'answer_preparing',executor,['in_work','answer_preparing']);
 await audit(executor,'answer_submitted','responses',r.id,{complaint:id});
 await notifyRole('moderator','answer_review',`📝 Ответ на обращение №${c.reg_number} ждёт согласования.`,id);
 return r;
}
export async function latestResponse(complaintId){return db.one('SELECT * FROM responses WHERE complaint_id=$1 ORDER BY id DESC LIMIT 1',[complaintId]);}
export async function approveAnswer(id,moderator) {
 const c=await complaint(id),r=await latestResponse(id);
 if(!c||c.status!=='answer_preparing'||r?.status!=='review')throw new Error('Нет ответа на согласовании');
 await db.query("UPDATE responses SET status='approved',moderator_id=$1,approved_at=now() WHERE id=$2",[moderator.id,r.id]);
 await setStatus(id,'approved',moderator,['answer_preparing']);
 const files=await db.many('SELECT * FROM attachments WHERE response_id=$1 ORDER BY id LIMIT 5',[r.id]);
 await notification({id:c.citizen_id},'answer',`✉️ Ответ на обращение №${c.reg_number}:\n\n${r.body}`,id);
 for(const [i,f] of files.entries()){
  let link;try{link=presignedFileUrl(f.object_key,3600);}catch{link='Файл временно недоступен';}
  await notification({id:c.citizen_id},'answer_attachment',`📎 Приложение ${i+1} к ответу №${c.reg_number}: ${link}`,id);
 }
 // The delivery job moves 'approved' to 'answered' after MAX confirms delivery.
 await audit(moderator,'answer_approved','responses',r.id,{complaint:id});
}
export async function returnAnswer(id,moderator,note) {
 const c=await complaint(id),r=await latestResponse(id);
 if(!c||c.status!=='answer_preparing'||r?.status!=='review')throw new Error('Нет ответа на согласовании');
 await db.query("UPDATE responses SET status='revision',moderator_id=$1,moderator_note=$2 WHERE id=$3",[moderator.id,note,r.id]);
 await setStatus(id,'in_work',moderator,['answer_preparing']);
 await notification({id:c.executor_id},'revision',`↩️ Ответ по №${c.reg_number} возвращён на доработку: ${note}`,id);
}
export async function rateAnswer(id,citizen,rating,comment=null) {
 const c=await complaint(id);if(!c||Number(c.citizen_id)!==Number(citizen.id)||c.status!=='answered')throw new Error('Оценка недоступна');
 if(!['satisfied','unsatisfied'].includes(rating))throw new Error('Некорректная оценка');
 await db.query('UPDATE complaints SET rating=$1,rating_comment=$2 WHERE id=$3',[rating,comment,id]);
 await audit(citizen,'answer_rated','complaints',id,{rating});
 await setStatus(id,'closed',citizen,['answered']);
}
export async function roleChange(admin,target,role) {
 if(!['citizen','moderator','executor','admin'].includes(role))throw new Error('Неверная роль');
 if(target.role==='admin' && role!=='admin') {
  const count=await db.one("SELECT count(*)::int AS n FROM users WHERE role='admin' AND is_active=true");
  if(count.n<=1)throw new Error('Нельзя снять роль с последнего администратора');
 }
 await db.query('UPDATE users SET role=$1,role_assigned_at=now() WHERE id=$2',[role,target.id]);
 if(role!=='executor')await db.query('DELETE FROM routing WHERE executor_id=$1',[target.id]);
 await audit(admin,'role_changed','users',target.id,{from:target.role,to:role});
 await notification(target,'role',`🔑 Ваша роль изменена: ${role}. Откройте /menu.`,null);
}
export async function stats() {
 const rows=await db.many(`SELECT count(*)::int AS total,
  count(*) FILTER(WHERE status IN ('in_work','info_requested','answer_preparing','redirected'))::int AS active,
  count(*) FILTER(WHERE status='closed')::int AS closed,
  count(*) FILTER(WHERE due_at<now() AND status NOT IN ('closed','rejected','answered','approved'))::int AS overdue,
  round(avg(extract(epoch from (coalesce(closed_at,updated_at)-created_at))/86400) FILTER (WHERE status IN ('answered','closed')),1) AS avg_days,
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
 const c=await complaint(id);
 if(c?.status!=='approved')return;
 await setStatus(id,'answered',null,['approved']);
 await notification({id:c.citizen_id},'rating_request',`⭐ Оцените ответ по обращению №${c.reg_number}. Откройте «Мои обращения».`,id);
}

// Periodic tasks keep notification retries, deadlines, and rating closure from depending on user traffic.
export async function runPeriodic() {
 const delivered=await db.many(`SELECT c.id FROM complaints c WHERE c.status='approved'
 AND EXISTS (SELECT 1 FROM notifications n WHERE n.complaint_id=c.id
 AND n.kind='answer' AND n.delivery_status='sent') LIMIT 100`);
 for(const row of delivered)await markAnswerDelivered(row.id);
 const overdue=await db.many(`SELECT c.id,c.reg_number,c.executor_id FROM complaints c
  WHERE c.due_at<now() AND c.status NOT IN ('closed','rejected','answered','approved')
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
 const expired=await db.many(`SELECT id FROM complaints WHERE status='answered' AND updated_at<now()-($1 * interval '1 day') LIMIT 100`,[days]);
 for(const c of expired)await setStatus(c.id,'closed',null,['answered']);
 return {overdue:overdue.length,expired:expired.length};
}
