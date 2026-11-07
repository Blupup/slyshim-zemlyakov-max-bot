import {LocalBot,LocalKeyboard} from '../local/transport.js';
const {Bot,Keyboard}=process.env.LOCAL_SIMULATOR==='1'
 ? {Bot:LocalBot,Keyboard:LocalKeyboard}
 : await import('@maxhub/max-bot-api');
import db from '../db/index.js';
import {toCsv} from './export.js';
import {BOT_TOKEN} from '../config.js';
import * as s from './service.js';
import {hasRole,STATUSES,ROLES,formatDate,emailValid,phoneValid,isoDate,clip} from './pure.js';
import {archiveMaxAttachment,presignedFileUrl,storageConfigured} from '../storage/s3.js';
// addStoredAttachment is a database service, not a storage export.

if(!BOT_TOKEN && process.env.LOCAL_SIMULATOR!=='1')throw new Error('BOT_TOKEN не задан. Заполните .env');
const bot=new Bot(BOT_TOKEN);
export default bot;
const button=(title,action)=>Keyboard.button.callback(title,action);
const kb=(rows)=>Keyboard.inlineKeyboard(rows.map(r=>Array.isArray(r)?r:[r]));
const buttons=(pairs)=>kb(pairs.map(([title,action])=>button(title,action)));
const menuButton=button('🏠 Главное меню','menu');
const msg=(ctx,text,keyboard)=>ctx.reply(clip(text,3900),{format:'markdown',attachments:keyboard?[keyboard]:[]});
const sendTo=(maxId,text,keyboard)=>bot.api.sendMessageToUser(Number(maxId),clip(text,3900),{format:'markdown',attachments:keyboard?[keyboard]:[]});
const isStaff=(u,...roles)=>hasRole(u,...roles);
const asId=(raw)=>/^\d+$/.test(String(raw||'')) ? Number(raw):null;
const getActor=ctx=>s.ensureUser(ctx.user.user_id,ctx.user.name,ctx.user.username);
const dialog=(u,step,data={})=>s.setSession(u,step,data);
const alertError=async(ctx,e)=>{console.error('Ошибка обработки MAX:',e);return msg(ctx,`⚠️ ${e?.message||'Не удалось выполнить действие'}` ,buttons([['🏠 Меню','menu']]));};
const run=handler=>async(ctx)=>{try{const user=await getActor(ctx);if(!user.is_active)return msg(ctx,'Доступ заблокирован администратором.');await handler(ctx,user);await flushNotifications();}catch(e){await alertError(ctx,e);}};

function mainMenu(u){
 const rows=[];
 if(u.role==='citizen')rows.push([button('📝 Подать обращение','new')],[button('📂 Мои обращения','mine')]);
 if(isStaff(u,'moderator','admin'))rows.push([button('🛡️ Очередь модерации','mod:queue')],[button('📨 Согласование ответов','mod:answers')]);
 if(isStaff(u,'executor','admin'))rows.push([button('🧰 Мои задачи','ex:queue')]);
 if(isStaff(u,'admin'))rows.push([button('⚙️ Администрирование','adm:home')]);
 if(u.role==='citizen')rows.push([button('👤 Мои данные','profile')]);
 return kb(rows);
}
async function showMenu(ctx,u,text='Выберите действие:') {
 await s.clearSession(u);
 if(u.role==='citizen'&&!u.consent_at)return msg(ctx,'Здравствуйте! Это сервис «Слышим земляков» Костромской области.\n\nДля регистрации и обработки обращений потребуются ФИО, адрес, телефон и email. Данные используются для рассмотрения обращения, уведомлений и хранения в соответствии с регламентом заказчика.\n\nДаете согласие на обработку персональных данных?',buttons([['✅ Согласен','consent:yes'],['❌ Не согласен','consent:no']]));
 return msg(ctx,`🏛️ **Слышим земляков**\n${ROLES[u.role]}.\n\n${text}`,mainMenu(u));
}
async function ensureCitizenProfile(ctx,u) {
 const fresh=await s.findUser(u.max_id);
 if(!fresh.consent_at){await showMenu(ctx,fresh);return false;}
 for(const [field,step,prompt] of [['full_name','p_name','Введите ФИО полностью:'],['address','p_address','Введите адрес проживания:'],['phone','p_phone','Укажите номер телефона в формате +7...:'],['email','p_email','Введите email:']]){
  if(!fresh[field]){
   if(field==='phone' && phoneValid(ctx.user?.phone||ctx.user?.contact?.tel)){
    const phone=ctx.user?.phone||ctx.user?.contact?.tel;
    await dialog(fresh,'p_phone_confirm',{phone});
    await msg(ctx,`📲 Это ваш номер телефона ${phone}?`,buttons([['✅ Да','p:phone_yes'],['✏️ Ввести другой','p:phone_no']]));
    return false;
   }
   await dialog(fresh,step);await msg(ctx,`👤 Анкета гражданина\n\n${prompt}`,field==='phone'?kb([[Keyboard.button.requestContact('📲 Передать телефон из MAX')],[menuButton]]):buttons([['🏠 Меню','menu']]));return false;
  }
 }
 return true;
}
async function beginComplaint(ctx,u){if(!await ensureCitizenProfile(ctx,u))return;await dialog(u,'c_category',{});await chooseCategories(ctx,0);}
async function chooseCategories(ctx,page=0){const all=await s.categories();const offset=Math.max(0,page)*6;const rows=all.slice(offset,offset+6).map(c=>[button(c.name,`cat:${c.id}`)]);
 if(page>0)rows.push([button('⬅️ Назад',`cats:${page-1}`)]);
 if(offset+6<all.length)rows.push([button('➡️ Далее',`cats:${page+1}`)]);
 rows.push([menuButton]);return msg(ctx,'📚 Выберите категорию обращения:',kb(rows));}
const detailButtons=()=>buttons([['✅ Отправить','c:send'],['✏️ Изменить описание','c:edit'],['🗑️ Удалить вложения','c:remove_files'],['🏠 Отмена','menu']]);
function preview(u,d,cat,sub){return `**Проверьте обращение**\n👤 ${u.full_name}\n📁 ${cat?.name||'—'} → ${sub?.name||'—'}\n📍 ${d.address||'—'}\n🕓 ${formatDate(d.incident_at||new Date())}\n📝 ${d.description||'—'}\n📷 Вложений: ${(d.attachments||[]).length}`;}
async function sendPreview(ctx,u,d){const [cat,sub]=await Promise.all([s.category(d.category_id),s.category(d.subcategory_id)]);await dialog(u,'c_confirm',d);return msg(ctx,preview(u,d,cat,sub),detailButtons());}
async function complaintCard(ctx,u,id){
 const c=await s.complaint(id);if(!c)return msg(ctx,'Обращение не найдено.');
 if(u.role==='citizen'&&Number(c.citizen_id)!==Number(u.id))return msg(ctx,'Доступ запрещён.');
 if(u.role==='executor'&&Number(c.executor_id)!==Number(u.id))return msg(ctx,'Обращение не назначено вам.');
 if(!isStaff(u,'admin','moderator','executor','citizen'))return msg(ctx,'Доступ запрещён.');
 if(u.role!=='citizen')await s.audit(u,'personal_data_viewed','complaints',id);
 const files=(await s.complaintFiles(id)).filter(f=>u.role!=='citizen'||(f.response_id===null || ['answered','closed'].includes(c.status)));
 const list=files.slice(0,5).map((f,i)=>{try{return `\n📎 ${i+1}. ${f.kind==='video'?'Видео':'Фото'}: ${presignedFileUrl(f.object_key,600)}`;}catch{return '\n📎 Файл недоступен';}}).join('');
 const title=`**Обращение №${c.reg_number}**\n📌 ${STATUSES[c.status]}\n📁 ${c.category_name} / ${c.subcategory_name}\n📍 ${c.incident_address}\n📆 Событие: ${formatDate(c.incident_at)}\n⏰ Ответ до ${formatDate(c.due_at)}\n📝 ${c.description}`;
 const staffData=u.role==='citizen'?'':`\n👤 Заявитель: ${c.citizen_name} (${c.citizen_max_id})`;
 const response=await s.latestResponse(id);
 const extra=response&&(u.role!=='citizen')?`\n\n💬 Ответ исполнителя (${response.status}): ${response.body}`:'';
 const text=clip(title+staffData+list+extra,3500);
 const arr=[];
 if(u.role==='citizen'){
  if(c.status==='info_requested')arr.push(['✍️ Дополнить обращение',`cit:info:${id}`]);
  if(c.status==='answered')arr.push(['👍 Доволен',`cit:rate:${id}:satisfied`],['👎 Не доволен',`cit:rate:${id}:unsatisfied`]);
  arr.push(['📂 Мои обращения','mine']);
 }
 if(isStaff(u,'moderator','admin')){
  if(c.status==='new')arr.push(['✅ Одобрить',`mod:approve:${id}`],['❌ Отклонить',`mod:reject:${id}`],['❓ Запросить дополнение',`mod:info:${id}`]);
  if(c.status==='answer_preparing')arr.push(['✅ Согласовать ответ',`mod:accept:${id}`],['↩️ Доработка',`mod:return:${id}`]);
 }
 if(isStaff(u,'executor','admin')&&Number(c.executor_id)===Number(u.id)){
  if(c.status==='in_work')arr.push(['✅ Принять в работу',`ex:accept:${id}`],['✉️ Подготовить ответ',`ex:answer:${id}`],['❓ Уточнить',`ex:info:${id}`],['↩️ Не моя компетенция',`ex:decline:${id}`]);
 }
 if(u.role==='admin')arr.push(['🔀 Переназначить',`adm:reassign:${id}`]);
 arr.push(['🏠 Меню','menu']);
 return msg(ctx,text,buttons(arr));
}
function paginatedPairs(items,page,base,render,backLabel='🏠 Меню',back='menu') {
 const at=Math.max(0,Number(page)||0)*4;
 const pairs=items.slice(at,at+4).map(render);
 if(at>0)pairs.push(['⬅️ Назад',`${base}:${Math.max(0,Number(page)-1)}`]);
 if(at+4<items.length)pairs.push(['➡️ Далее',`${base}:${Number(page)+1}`]);
 pairs.push([backLabel,back]);
 return pairs;
}
async function showMine(ctx,u,page=0){
 const items=await s.listUserComplaints(u);
 return msg(ctx,items.length?'📂 Ваши обращения:':'У вас ещё нет обращений.',buttons(paginatedPairs(items,page,'mine:page',c=>[`${c.reg_number} · ${STATUSES[c.status]}`,`view:${c.id}`])));
}
async function showModeration(ctx,page=0){
 const rows=await s.listModeratorQueue();
 const arr=paginatedPairs(rows,page,'mod:queue',c=>[`${c.reg_number} · ${formatDate(c.created_at)}`,`view:${c.id}`],'📨 Ответы исполнителей','mod:answers');
 // Filter controls in a separate submenu; total <=8 buttons.
 arr.push(['🔎 Фильтры','mod:filters']);
 return msg(ctx,rows.length?'🛡️ Очередь модерации:':'Новых обращений нет.',buttons(arr));
}
async function showAnswers(ctx,page=0){
 const rows=await s.listPendingResponses();
 return msg(ctx,rows.length?'📨 Ответы на согласование:':'Ответов на согласование нет.',buttons(paginatedPairs(rows,page,'mod:answers',c=>[c.reg_number,`view:${c.id}`],'🛡️ Модерация','mod:queue')));
}
async function showExecutor(ctx,u,page=0){
 const rows=u.role==='admin'?await s.listAdminComplaints('in_work'):await s.listExecutorComplaints(u);
 return msg(ctx,rows.length?'🧰 Назначенные обращения:':'Назначенных обращений нет.',buttons(paginatedPairs(rows,page,'ex:queue',c=>[`${c.reg_number} · ${STATUSES[c.status]}`,`view:${c.id}`])));
}
async function adminHome(ctx){return msg(ctx,'⚙️ Управление сервисом',buttons([
 ['📊 Статистика','adm:stats'],['👥 Пользователи и роли','adm:users'],['🔀 Маршрутизация','adm:routes'],
 ['🗂️ Категории','adm:categories'],['📋 Все обращения','adm:complaints'],['📜 Журнал действий','adm:audit:0'],
 ['⏰ Сроки','adm:deadlines'],['🏠 Меню','menu']]));}
async function adminStats(ctx){const {summary:x,byCategory,byExecutor,weekly,satisfactionByCategory,satisfactionByExecutor}=await s.stats();
 const text=`📊 **Статистика обращений**\nВсего: ${x.total} · В работе: ${x.active}\nПросрочено: ${x.overdue} · Закрыто: ${x.closed}\nСреднее время ответа: ${x.avg_days??'—'} дн.\nДовольны: ${x.rated?Math.round(100*x.satisfied/x.rated)+'%':'нет оценок'}\n\n**Категории:**\n${byCategory.map(c=>`${c.name}: ${c.qty}`).join('\n')||'—'}\n\n**Нагрузка исполнителей:**\n${byExecutor.map(e=>`${e.name}: ${e.active}`).join('\n')||'—'}\n\n**Динамика по неделям:**\n${weekly.map(w=>`${w.week}: ${w.qty}`).join('\n')||'—'}\n\n**Оценки по категориям:**\n${satisfactionByCategory.map(c=>`${c.name}: ${c.satisfied}/${c.rated} положительных`).join('\n')||'—'}\n\n**Оценки по исполнителям:**\n${satisfactionByExecutor.map(c=>`${c.name}: ${c.satisfied}/${c.rated} положительных`).join('\n')||'—'}`;
 return msg(ctx,text,buttons([['📄 Экспорт CSV','adm:csv'],['⚙️ Назад','adm:home']]));}
async function exportCsv(ctx,u) {
 const records=await db.many(`SELECT c.reg_number,c.status,cat.name AS category,sub.name AS subcategory,
 to_char(c.created_at,'YYYY-MM-DD HH24:MI') AS created_at,to_char(c.due_at,'YYYY-MM-DD HH24:MI') AS due_at,
 coalesce(ex.display_name,ex.max_id,'') AS executor,coalesce(c.rating,'') AS rating
 FROM complaints c JOIN categories cat ON cat.id=c.category_id
 JOIN categories sub ON sub.id=c.subcategory_id LEFT JOIN users ex ON ex.id=c.executor_id
 ORDER BY c.created_at DESC LIMIT 10000`);
 const headers=['reg_number','status','category','subcategory','created_at','due_at','executor','rating'];
 const csv=toCsv(records,headers);
 if(process.env.LOCAL_SIMULATOR==='1') {
  const {writeFile,mkdir}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const dir=join(process.cwd(),'exports');await mkdir(dir,{recursive:true});
  const filename=`citizens-${new Date().toISOString().replaceAll(':','-')}.csv`;
  await writeFile(join(dir,filename),csv,'utf8');
  await s.audit(u,'csv_export','complaints',null,{rows:records.length,local:true});
  return msg(ctx,`📄 CSV-отчёт сохранён в папке exports: ${filename}`);
 }
 const registration=await fetch('https://platform-api2.max.ru/uploads?type=file',{
  method:'POST',headers:{Authorization:BOT_TOKEN},signal:AbortSignal.timeout(20000)});
 if(!registration.ok)throw new Error(`MAX не выдал адрес для загрузки CSV: ${registration.status}`);
 const upload=await registration.json();if(!upload.url)throw new Error('MAX не вернул адрес загрузки');
 const form=new FormData();form.append('data',new Blob([csv],{type:'text/csv; charset=utf-8'}),`citizens-${new Date().toISOString().slice(0,10)}.csv`);
 const response=await fetch(upload.url,{method:'POST',body:form,signal:AbortSignal.timeout(45000)});
 if(!response.ok)throw new Error(`MAX отклонил файл: ${response.status}`);
 const result=await response.json();const token=result.token||result.payload?.token;
 if(!token)throw new Error('MAX не вернул токен CSV-файла');
 await bot.api.sendMessageToUser(Number(u.max_id),'📊 Выгрузка обращений в CSV:',
  {attachments:[{type:'file',payload:{token}}]});
 await s.audit(u,'csv_export','complaints',null,{rows:records.length});
 return msg(ctx,'✅ Выгрузка отправлена отдельным сообщением.');
}
async function showAudit(ctx,page=0){const rows=await db.many('SELECT a.*,u.display_name FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 8 OFFSET $1',[page*8]);
 const text=rows.map(a=>`${formatDate(a.created_at)} · ${a.display_name||a.actor_role||'система'} · ${a.action} · ${a.entity} #${a.entity_id||'—'}`).join('\n');
 const arr=[];if(page>0)arr.push(['⬅️ Ранее',`adm:audit:${page-1}`]);if(rows.length===8)arr.push(['➡️ Старше',`adm:audit:${page+1}`]);arr.push(['⚙️ Назад','adm:home']);return msg(ctx,'📜 Журнал:\n'+(text||'Пусто'),buttons(arr));}
async function showAdminsUsers(ctx,u){await s.audit(u,'personal_data_viewed','users',null,{scope:'staff_list'});const rows=await db.many("SELECT id,max_id,username,display_name,role,is_active FROM users ORDER BY CASE WHEN role='admin' THEN 0 WHEN role='moderator' THEN 1 WHEN role='executor' THEN 2 ELSE 3 END,id LIMIT 25");
 return msg(ctx,'👥 Пользователи:\n'+rows.map(x=>`${x.is_active?'✅':'🚫'} ${x.display_name||x.username||'—'} [${x.max_id}] — ${ROLES[x.role]}`).join('\n'),buttons([
 ['🔑 Назначить / снять роль','adm:role'],['🚫 Блокировка / разблокировка','adm:block'],['⚙️ Назад','adm:home']]));}
async function showRoutes(ctx,page=0){
 const cats=await s.categories();return msg(ctx,'🔀 Выберите категорию для настройки маршрута:',buttons(paginatedPairs(cats,page,'adm:routes_page',c=>[c.name,`adm:rparent:${c.id}`],'⚙️ Назад','adm:home')));
}
async function showCategoriesAdmin(ctx){return msg(ctx,'🗂️ Управление категориями:',buttons([
 ['➕ Добавить категорию','adm:cadd'],['➕ Добавить подкатегорию','adm:sadd'],['✏️ Переименовать','adm:crename'],['👁️ Скрыть / показать','adm:ctoggle'],['📋 Список категорий','adm:clist'],['⚙️ Назад','adm:home']]));}
async function adminListCategories(ctx){const rows=await db.many('SELECT c.id,c.name,c.active,c.parent_id,p.name AS parent_name FROM categories c LEFT JOIN categories p ON p.id=c.parent_id ORDER BY p.sort_order,c.sort_order,c.id LIMIT 100');
 const text=rows.map(x=>`${x.active?'✅':'🚫'} #${x.id}: ${x.parent_name?x.parent_name+' → ':''}${x.name}`).join('\n');return msg(ctx,'🗂️ Категории:\n'+text,buttons([['⚙️ Назад','adm:categories']]));}

// Commands and stateful input. Every nontrivial draft lives in PostgreSQL.
bot.command('start',run((ctx,u)=>showMenu(ctx,u)));
bot.on('bot_started',run((ctx,u)=>showMenu(ctx,u)));
bot.command('menu',run((ctx,u)=>showMenu(ctx,u)));
bot.command('status',run(async(ctx,u)=>u.role==='citizen'?showMine(ctx,u):showMenu(ctx,u)));
bot.command('stats',run(async(ctx,u)=>isStaff(u,'admin')?adminStats(ctx):msg(ctx,'Доступ запрещён.')));

bot.on('message_created',run(async(ctx,u)=>{
 const text=(ctx.message?.body?.text||'').trim();
 if(text.startsWith('/'))return; // handled by bot.command
 const state=await s.getSession(u);const step=state?.step||'';const d=state?.data||{};
 const att=(ctx.message?.body?.attachments||[]).filter(a=>['image','video'].includes(a.type));
 if(step==='p_name') {if(text.length<5||text.length>200)return msg(ctx,'Введите ФИО от 5 до 200 символов.');await s.updatePersonal(u,{full_name:text});return ensureCitizenProfile(ctx,u).then(async()=>{const fresh=await s.findUser(u.max_id);if(fresh.email)await showMenu(ctx,fresh);});}
 if(step==='p_address') {if(text.length<5||text.length>500)return msg(ctx,'Укажите полный адрес (5–500 символов).');await s.updatePersonal(u,{address:text});return ensureCitizenProfile(ctx,u).then(async()=>{const fresh=await s.findUser(u.max_id);if(fresh.email)await showMenu(ctx,fresh);});}
 if(step==='p_phone' && ctx.contactInfo?.tel){
  const phone=ctx.contactInfo.tel;
  if(!phoneValid(phone))return msg(ctx,'Телефон из MAX имеет неверный формат. Введите номер вручную.');
  await dialog(u,'p_phone_confirm',{phone});
  return msg(ctx,`📲 Это ваш номер телефона ${phone}?`,buttons([['✅ Да','p:phone_yes'],['✏️ Ввести другой','p:phone_no']]));
 }
 if(step==='p_phone') {const phone=text;if(!phoneValid(phone))return msg(ctx,'Неверный номер телефона. Например: +7 999 123-45-67.');await s.updatePersonal(u,{phone});return ensureCitizenProfile(ctx,u).then(async()=>{const fresh=await s.findUser(u.max_id);if(fresh.email)await showMenu(ctx,fresh);});}
 if(step==='p_email') {if(!emailValid(text))return msg(ctx,'Неверный формат email. Повторите ввод.');await s.updatePersonal(u,{email:text});return showMenu(ctx,await s.findUser(u.max_id),'Анкета заполнена.');}
 if(step==='c_description') {if(text.length<10||text.length>2000)return msg(ctx,'Опишите проблему подробнее (от 10 до 2000 символов).');d.description=text;d.attachments||=[];await dialog(u,'c_files',d);return msg(ctx,'📷 Отправьте до 5 фотографий или видео по одному сообщению. Можно продолжить без вложений.',buttons([['➡️ Продолжить','c:files_done'],['🏠 Отмена','menu']]));}
 if(step==='c_files') {if(!att.length)return msg(ctx,'Отправьте фото/видео либо нажмите «Продолжить».',buttons([['➡️ Продолжить','c:files_done']]));if((d.attachments||[]).length+att.length>5)return msg(ctx,'Можно прикрепить не более 5 файлов.');d.attachments=[...(d.attachments||[]),...att.map(a=>({type:a.type,payload:a.payload}))];await dialog(u,'c_files',d);return msg(ctx,`📎 Прикреплено: ${d.attachments.length}/5`,buttons([['➡️ Продолжить','c:files_done'],['🏠 Отмена','menu']]));}
 if(step==='c_address') {if(text.length<5||text.length>500)return msg(ctx,'Введите точный адрес происшествия.');d.address=text;await dialog(u,'c_date_choice',d);return msg(ctx,'📅 Когда произошло событие?',buttons([['🕒 Сейчас','c:date_now'],['✏️ Указать дату и время','c:date_edit']]));}
 if(step==='c_date') {const when=isoDate(text);if(!when||when>new Date(Date.now()+86400000))return msg(ctx,'Введите дату в формате ГГГГ-ММ-ДД ЧЧ:ММ (например, 2026-09-22 14:30).');d.incident_at=when.toISOString();return sendPreview(ctx,u,d);}
 if(step==='m_reject') {if(text.length<3)return msg(ctx,'Причина должна содержать не менее 3 символов.');await s.rejectComplaint(d.id,u,text);return showMenu(ctx,u,'Обращение отклонено.');}
 if(step==='m_info'||step==='e_info') {if(text.length<5)return msg(ctx,'Напишите, что именно требуется уточнить.');await s.requestInfo(d.id,u,text);return showMenu(ctx,u,'Запрос отправлен гражданину.');}
 if(step==='m_return') {if(text.length<5)return msg(ctx,'Введите комментарий для доработки.');await s.returnAnswer(d.id,u,text);return showMenu(ctx,u,'Ответ возвращён исполнителю.');}
 if(step==='cit_info') {if(text.length<3)return msg(ctx,'Добавьте пояснения.');await s.submitClarification(d.id,u,text);return showMenu(ctx,u,'Уточнение передано.');}
 if(step==='cit_rating') {if(text.length>1000)return msg(ctx,'Не более 1000 символов.');await s.rateAnswer(d.id,u,'unsatisfied',text);return showMenu(ctx,u,'Спасибо за оценку.');}
 if(step==='e_answer') {if(text.length<5||text.length>3500)return msg(ctx,'Ответ должен содержать 5–3500 символов.');d.answer=text;d.attachments=[];await dialog(u,'e_files',d);return msg(ctx,'При необходимости приложите фото документов или схемы (до 5), затем нажмите «На согласование».',buttons([['📨 На согласование','e:submit'],['🏠 Отмена','menu']]));}
 if(step==='e_files') {if(!att.length)return msg(ctx,'Пришлите файлы или нажмите «На согласование».',buttons([['📨 На согласование','e:submit']]));if(d.attachments.length+att.length>5)return msg(ctx,'Лимит — 5 файлов.');d.attachments.push(...att.map(a=>({type:a.type,payload:a.payload})));await dialog(u,'e_files',d);return msg(ctx,`📎 Файлов к ответу: ${d.attachments.length}/5`,buttons([['📨 На согласование','e:submit']]));}
 if(step==='e_decline'){if(text.length<5)return msg(ctx,'Укажите причину отказа от исполнения.');const c=await s.complaint(d.id);if(!c||Number(c.executor_id)!==Number(u.id))throw new Error('Нет доступа к обращению');await db.query('UPDATE complaints SET executor_id=NULL WHERE id=$1',[d.id]);await s.setStatus(d.id,'redirected',u,['in_work']);await s.notifyRole('admin','needs_reassign',`↩️ Обращение №${c.reg_number} возвращено на переназначение: ${text}`,d.id);return showMenu(ctx,u,'Обращение возвращено администратору.');}
 if(step==='a_role_target') {const [target,role]=text.split(/\s+/);if(!(/^(\d+|@?[a-zA-Z0-9_.]{3,64})$/.test(target))||!['citizen','moderator','executor','admin'].includes(role))return msg(ctx,'Формат: MAX_ID роль\nРоли: citizen, moderator, executor, admin');let person;
 if(/^\d+$/.test(target)){
  await db.query('INSERT INTO users(max_id) VALUES($1) ON CONFLICT DO NOTHING',[target]);person=await s.findUser(target);
 }else{
  person=await db.one('SELECT * FROM users WHERE lower(username)=lower($1)',[target.replace(/^@/,'')]);
  if(!person)throw new Error('Пользователь с таким никнеймом ещё не открывал бот. Укажите числовой MAX ID.');
 }
 await s.roleChange(u,person,role);return showMenu(ctx,u,'Роль изменена.');}
 if(step==='a_block') {const [target,flag]=text.split(/\s+/);if(!/^\d+$/.test(target)||!['0','1'].includes(flag))return msg(ctx,'Формат: MAX_ID 0 (заблокировать) или MAX_ID 1 (разблокировать)');const person=await s.findUser(target);if(!person)throw new Error('Пользователь не найден');if(Number(person.id)===Number(u.id)&&flag==='0')throw new Error('Нельзя заблокировать себя');await db.query('UPDATE users SET is_active=$1 WHERE id=$2',[flag==='1',person.id]);await s.audit(u,'user_blocked','users',person.id,{active:flag==='1'});return showMenu(ctx,u,'Доступ обновлён.');}
 if(step==='a_route_exec') {if(!/^\d+$/.test(text))return msg(ctx,'Введите числовой MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))throw new Error('Этот MAX ID не принадлежит активному исполнителю');await db.query('INSERT INTO routing(subcategory_id,executor_id) VALUES($1,$2) ON CONFLICT(subcategory_id,executor_id) DO UPDATE SET active=true',[d.subcategory_id,person.id]);await s.audit(u,'route_added','routing',d.subcategory_id,{executor_id:person.id});return showMenu(ctx,u,'Маршрутизация настроена.');}
 if(step==='a_reassign') {if(!/^\d+$/.test(text))return msg(ctx,'Введите MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))throw new Error('Исполнитель не найден или роль не назначена');await s.assignComplaint(d.id,person,u);return showMenu(ctx,u,'Обращение назначено.');}
 if(step==='a_cadd') {if(text.length<3||text.length>150)return msg(ctx,'Название: 3–150 символов.');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,NULL)',[text]);await s.audit(u,'category_created','categories',null,{name:text});return showMenu(ctx,u,'Категория добавлена.');}
 if(step==='a_sadd') {const [parent,...rest]=text.split(/\s+/),name=rest.join(' ');const cat=await s.category(parent);if(!cat||cat.parent_id!==null||name.length<3)return msg(ctx,'Формат: ID_категории название подкатегории');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,$2)',[name,cat.id]);await s.audit(u,'subcategory_created','categories',null,{parent:cat.id,name});return showMenu(ctx,u,'Подкатегория добавлена.');}
 if(step==='a_crename') {const [id,...rest]=text.split(/\s+/),name=rest.join(' ');if(!asId(id)||name.length<3)return msg(ctx,'Формат: ID новое название');await db.query('UPDATE categories SET name=$1 WHERE id=$2',[name,id]);await s.audit(u,'category_renamed','categories',id,{name});return showMenu(ctx,u,'Название обновлено.');}
 if(step==='a_ctoggle') {if(!asId(text))return msg(ctx,'Введите ID категории.');await db.query('UPDATE categories SET active=NOT active WHERE id=$1',[text]);await s.audit(u,'category_toggled','categories',text);return showMenu(ctx,u,'Видимость обновлена.');}
 if(step==='a_deadline') {const days=Number(text);if(!Number.isInteger(days)||days<1||days>365)return msg(ctx,'Укажите целое число дней от 1 до 365.');await db.query("UPDATE settings SET value=$1 WHERE key='response_days'",[String(days)]);await s.audit(u,'deadline_updated','settings',null,{response_days:days});return showMenu(ctx,u,'Срок ответа изменён для новых обращений.');}
 if(step==='a_reaction') {const hrs=Number(text);if(!Number.isInteger(hrs)||hrs<1||hrs>720)return msg(ctx,'Укажите число часов от 1 до 720.');await db.query("UPDATE settings SET value=$1 WHERE key='reaction_hours'",[String(hrs)]);await s.audit(u,'reaction_deadline_updated','settings',null,{reaction_hours:hrs});return showMenu(ctx,u,'Срок первой реакции изменён.');}
 if(step==='m_date') {if(!/^\d{4}-\d{2}-\d{2}$/.test(text))return msg(ctx,'Введите дату ГГГГ-ММ-ДД.');const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND created_at::date=$1::date LIMIT 6",[text]);return msg(ctx,'📅 Обращения за '+text+':',buttons([...rows.map(r=>[r.reg_number,`view:${r.id}`]),['🛡️ К очереди','mod:queue']]));}
 return msg(ctx,'Откройте меню для выбора действия.',mainMenu(u));
}));
bot.on('message_callback',run(async(ctx,u)=>{
 const payload=String(ctx.callback?.payload||'');const parts=payload.split(':');const [root,cmd,arg,arg2]=parts;
 // NOTE: Never use callbacks as authorization. Check current persisted role and ownership here.
 if(payload==='menu')return showMenu(ctx,u);
 if(root==='p' && ['phone_yes','phone_no'].includes(cmd)){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const state=await s.getSession(u);
  if(state?.step!=='p_phone_confirm')return msg(ctx,'Подтверждение устарело.');
  if(cmd==='phone_no'){await dialog(u,'p_phone');return msg(ctx,'Введите другой номер телефона:');}
  await s.updatePersonal(u,{phone:state.data.phone});
  const fresh=await s.findUser(u.max_id);
  if(await ensureCitizenProfile(ctx,fresh))return showMenu(ctx,fresh,'Телефон подтверждён.');
  return;
 }
 if(root==='consent'){
  if(u.role!=='citizen')return showMenu(ctx,u);
  if(cmd==='no')return msg(ctx,'Без согласия обработка обращений невозможна. Чтобы изменить решение, используйте /start.');
  if(cmd==='yes'){await s.updatePersonal(u,{consent_at:new Date()});await msg(ctx,'✅ Согласие получено.');return ensureCitizenProfile(ctx,await s.findUser(u.max_id)).then(ok=>ok&&showMenu(ctx,u));}
 }
 if(u.role==='citizen'&&!u.consent_at)return showMenu(ctx,u);
 if(payload==='profile'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  await s.audit(u,'personal_data_viewed','users',u.id,{scope:'own_profile'});
  return msg(ctx,`👤 ФИО: ${u.full_name||'—'}\nАдрес: ${u.address||'—'}\nТелефон: ${u.phone||'—'}\nEmail: ${u.email||'—'}`,buttons([['✏️ Изменить анкету','p:reset'],['🏠 Меню','menu']]));
 }
 if(payload==='p:reset'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  await s.updatePersonal(u,{full_name:null,address:null,phone:null,email:null});
  return ensureCitizenProfile(ctx,await s.findUser(u.max_id));
 }
 if(payload==='new'){if(u.role!=='citizen')return msg(ctx,'Только для граждан.');return beginComplaint(ctx,u);}
 if(root==='mine'){if(u.role!=='citizen')return msg(ctx,'Недоступно.');return showMine(ctx,u,cmd==='page'?Number(arg):0);}
 if(root==='view'){if(!asId(cmd))return;return complaintCard(ctx,u,Number(cmd));}
 if(root==='cats') {if(u.role!=='citizen')return;const state=await s.getSession(u);if(state?.step!=='c_category')return msg(ctx,'Сначала начните новое обращение.');return chooseCategories(ctx,Number(cmd)||0);}
 if(root==='cat'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');const state=await s.getSession(u);if(state?.step!=='c_category')return msg(ctx,'Начните подачу через меню.');
  const c=await s.category(cmd);if(!c||c.parent_id!==null||!c.active)throw new Error('Категория недоступна');
  await s.setSession(u,'c_subcategory',{category_id:c.id});const subs=await s.categories(c.id);
  return msg(ctx,`📚 ${c.name}\n\nВыберите подкатегорию:`,kb([...subs.map(x=>[button(x.name,`sub:${x.id}`)]),[menuButton]]));
 }
 if(root==='sub'){
  if(u.role!=='citizen')return;const state=await s.getSession(u),d=state?.data;
  if(state?.step!=='c_subcategory'||!d)return msg(ctx,'Начните подачу через меню.');
  const sub=await s.category(cmd);if(!sub?.active||Number(sub.parent_id)!==Number(d.category_id))throw new Error('Неверная подкатегория');
  d.subcategory_id=sub.id;await dialog(u,'c_description',d);return msg(ctx,'📝 Подробно опишите проблему (не более 2000 символов):');
 }
 if(root==='c'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');const state=await s.getSession(u),d=state?.data||{};
  if(cmd==='remove_files'){if(state?.step!=='c_confirm')return;d.attachments=[];return sendPreview(ctx,u,d);}
  if(cmd==='edit'){if(state?.step!=='c_confirm')return;await dialog(u,'c_description',d);return msg(ctx,'✏️ Введите новое описание проблемы:');}
  if(cmd==='files_done'){
   if(state?.step!=='c_files')return msg(ctx,'Нажмите «Подать обращение» в меню.');
   await dialog(u,'c_address_choice',d);return msg(ctx,`📍 Адрес происшествия. В вашей анкете: ${u.address}`,buttons([['✅ Использовать адрес из анкеты','c:address_default'],['✏️ Указать другой адрес','c:address_other']]));
  }
  if(cmd==='address_default'||cmd==='address_other'){
   if(state?.step!=='c_address_choice')return;
   if(cmd==='address_other'){await dialog(u,'c_address',d);return msg(ctx,'Введите адрес, по которому произошёл инцидент:');}
   d.address=u.address;await dialog(u,'c_date_choice',d);return msg(ctx,'📅 Время события:',buttons([['🕒 Сейчас','c:date_now'],['✏️ Указать вручную','c:date_edit']]));
  }
  if(cmd==='date_edit'||cmd==='date_now'){
   if(state?.step!=='c_date_choice')return;
   if(cmd==='date_edit'){await dialog(u,'c_date',d);return msg(ctx,'Введите дату и время в формате ГГГГ-ММ-ДД ЧЧ:ММ');}
   d.incident_at=new Date().toISOString();return sendPreview(ctx,u,d);
  }
  if(cmd==='send'){
   if(state?.step!=='c_confirm')return msg(ctx,'Карточка ещё не подтверждена.');
   if(d.attachments?.length&&!storageConfigured())return msg(ctx,'⚠️ Хранилище файлов не настроено. Обращение с вложениями не отправлено. Свяжитесь с администратором или удалите вложения при редактировании.');
   // Archive files before accepting a complaint; prevents phantom attachments on network errors.
   const archived=[];
   for(const attachment of d.attachments||[])archived.push(await archiveMaxAttachment(attachment,'incoming'));
   const c=await s.createComplaint(u,d);
   for(const stored of archived)await s.addStoredAttachment(u,c.id,stored);
   await s.clearSession(u);
   return msg(ctx,`✅ Обращение №${c.reg_number} принято.\nОтвет ожидается до ${formatDate(c.due_at)}.\nИзменения статуса придут в этот чат.`,mainMenu(u));
  }
 }
 if(root==='cit'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');const id=asId(arg),c=await s.complaint(id);
  if(!c||Number(c.citizen_id)!==Number(u.id))return msg(ctx,'Это не ваше обращение.');
  if(cmd==='info'){if(c.status!=='info_requested')return msg(ctx,'Дополнение сейчас не требуется.');await dialog(u,'cit_info',{id});return msg(ctx,'Напишите информацию, которую запросил исполнитель:');}
  if(cmd==='rate'){
   if(c.status!=='answered')return msg(ctx,'Ответ ещё не готов для оценки.');
   if(arg2==='satisfied'){await s.rateAnswer(id,u,'satisfied');return showMenu(ctx,u,'Спасибо за отзыв!');}
   if(arg2==='unsatisfied'){await dialog(u,'cit_rating',{id});return msg(ctx,'Нам жаль, что ответ вас не удовлетворил. Напишите комментарий:');}
  }
 }
 if(root==='mod'){
  if(!isStaff(u,'moderator','admin'))return msg(ctx,'Требуются права модератора.');
  if(cmd==='queue')return showModeration(ctx,Number(arg)||0);
  if(cmd==='answers')return showAnswers(ctx,Number(arg)||0);
  if(cmd==='filters')return msg(ctx,'🔎 Выберите фильтр:',buttons([['📅 По дате','mod:date'],['📁 По категории','mod:category'],['🛡️ Очередь','mod:queue']]));
  if(cmd==='date'){await dialog(u,'m_date');return msg(ctx,'Введите дату обращений: ГГГГ-ММ-ДД');}
  if(cmd==='category'||cmd==='category_page'){
   const cats=await s.categories();return msg(ctx,'Выберите категорию:',buttons(paginatedPairs(cats,cmd==='category_page'?Number(arg):0,'mod:category_page',x=>[x.name,`mod:cat:${x.id}`],'🛡️ Очередь','mod:queue')));
  }
  if(cmd==='cat'){
   const cat=await s.category(arg);if(!cat?.active)return msg(ctx,'Категория не найдена.');
   const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND category_id=$1 ORDER BY created_at LIMIT 15",[cat.id]);
   return msg(ctx,`🛡️ ${cat.name}:`,buttons([...rows.slice(0,6).map(x=>[x.reg_number,`view:${x.id}`]),['🛡️ Вся очередь','mod:queue']]));
  }
  const id=asId(arg);if(!id)return;
  if(cmd==='approve'){await s.approveComplaint(id,u);return complaintCard(ctx,u,id);}
  if(cmd==='accept'){await s.approveAnswer(id,u);return msg(ctx,'✅ Ответ согласован и поставлен в очередь доставки.',buttons([['📨 К очереди','mod:answers']]));}
  if(cmd==='reject'||cmd==='info'||cmd==='return'){
   const c=await s.complaint(id);if(!c)return msg(ctx,'Не найдено.');
   if(['reject','info'].includes(cmd)&&c.status!=='new')return msg(ctx,'Обращение уже обработано.');
   if(cmd==='return'&&c.status!=='answer_preparing')return msg(ctx,'Ответ не ожидает согласования.');
   const step={reject:'m_reject',info:'m_info',return:'m_return'}[cmd];await dialog(u,step,{id});
   return msg(ctx,{reject:'Напишите причину отклонения:',info:'Какую информацию запросить у гражданина?',return:'Что требуется исправить в ответе?'}[cmd]);
  }
 }
 if(root==='ex'||root==='e'){
  if(!isStaff(u,'executor','admin'))return msg(ctx,'Требуются права исполнителя.');
  if(cmd==='queue')return showExecutor(ctx,u,Number(arg)||0);
  const id=asId(arg);if(root==='e'&&cmd==='submit'){
   const state=await s.getSession(u);if(state?.step!=='e_files')return msg(ctx,'Начните с карточки обращения.');
   const d=state.data,c=await s.complaint(d.id);
   if(!c||Number(c.executor_id)!==Number(u.id))throw new Error('Обращение не назначено вам');
   const stored=[];for(const a of d.attachments||[])stored.push(await archiveMaxAttachment(a,'answer'));
   const r=await s.submitAnswer(d.id,u,d.answer);
   for(const f of stored)await s.addStoredAttachment(u,d.id,f,r.id);
   return showMenu(ctx,u,'Ответ передан на согласование модератору.');
  }
  if(!id)return;
  const c=await s.complaint(id);if(!c||Number(c.executor_id)!==Number(u.id))return msg(ctx,'Обращение не назначено вам.');
  if(cmd==='accept'){
   if(c.status!=='in_work')return msg(ctx,'Статус обращения не позволяет принять его.');
   await db.query('UPDATE complaints SET executor_accepted_at=COALESCE(executor_accepted_at,now()) WHERE id=$1',[id]);
   await s.audit(u,'executor_accepted','complaints',id);return complaintCard(ctx,u,id);
  }
  if(cmd==='answer'||cmd==='info'||cmd==='decline'){
   if(c.status!=='in_work')return msg(ctx,'Действие недоступно в этом статусе.');
   await dialog(u,({answer:'e_answer',info:'e_info',decline:'e_decline'})[cmd],{id});
   return msg(ctx,({answer:'Напишите официальный ответ гражданину (1–3500 символов):',info:'Что нужно уточнить у гражданина?',decline:'Укажите причину, почему обращение не в вашей компетенции:'})[cmd]);
  }
 }
 if(root==='adm'){
  if(!isStaff(u,'admin'))return msg(ctx,'Доступ только администратору.');
  if(cmd==='home')return adminHome(ctx);
  if(cmd==='stats')return adminStats(ctx);
  if(cmd==='csv')return exportCsv(ctx,u);
  if(cmd==='users')return showAdminsUsers(ctx,u);
  if(cmd==='role'){await dialog(u,'a_role_target');return msg(ctx,'🔑 Введите через пробел MAX ID и роль: citizen, moderator, executor, admin\nПример: 12345678 moderator');}
  if(cmd==='block'){await dialog(u,'a_block');return msg(ctx,'Введите MAX_ID 0, чтобы заблокировать, или MAX_ID 1, чтобы разблокировать.');}
  if(cmd==='routes'||cmd==='routes_page')return showRoutes(ctx,cmd==='routes_page'?Number(arg):0);
  if(cmd==='rparent'){
   const cat=await s.category(arg);if(!cat||cat.parent_id!==null)return msg(ctx,'Категория не найдена.');
   const subs=await s.categories(cat.id);return msg(ctx,`Подкатегории: ${cat.name}`,buttons([...subs.map(x=>[x.name,`adm:rsub:${x.id}`]),['⚙️ Назад','adm:routes']]));
  }
  if(cmd==='rsub'){
   const sub=await s.category(arg);if(!sub?.parent_id)return msg(ctx,'Подкатегория не найдена.');
   const routes=await db.many('SELECT r.executor_id,u.max_id,u.display_name FROM routing r JOIN users u ON u.id=r.executor_id WHERE r.subcategory_id=$1 AND r.active',[sub.id]);
   const rows=routes.map(r=>[`❌ Убрать ${r.display_name||r.max_id}`,`adm:runbind:${sub.id}:${r.executor_id}`]);
   rows.push(['➕ Назначить исполнителя',`adm:radd:${sub.id}`],['⚙️ Назад','adm:routes']);
   return msg(ctx,`🔀 ${sub.name}\nИсполнители:\n${routes.map(r=>r.display_name||r.max_id).join('\n')||'Не закреплены'}`,buttons(rows));
  }
  if(cmd==='radd'){const sub=await s.category(arg);if(!sub?.parent_id)return msg(ctx,'Нет подкатегории.');await dialog(u,'a_route_exec',{subcategory_id:sub.id});return msg(ctx,`Введите MAX ID исполнителя для «${sub.name}»: `);}
  if(cmd==='runbind'){
   const sub=await s.category(arg);const ex=asId(arg2);if(!sub?.parent_id||!ex)return msg(ctx,'Неверная настройка.');
   await db.query('UPDATE routing SET active=false WHERE subcategory_id=$1 AND executor_id=$2',[sub.id,ex]);await s.audit(u,'route_removed','routing',sub.id,{executor_id:ex});return msg(ctx,'Маршрут удалён.',buttons([['⚙️ Маршрутизация','adm:routes']]));
  }
  if(cmd==='categories')return showCategoriesAdmin(ctx);
  if(cmd==='clist')return adminListCategories(ctx);
  const catActions={cadd:['a_cadd','Введите название новой категории:'],sadd:['a_sadd','Введите: ID категории и название подкатегории.'],crename:['a_crename','Введите ID и новое название:'],ctoggle:['a_ctoggle','Введите ID категории, которую нужно показать/скрыть:']};
  if(catActions[cmd]){await dialog(u,catActions[cmd][0]);return msg(ctx,catActions[cmd][1]);}
  if(cmd==='complaints')return msg(ctx,'📋 Фильтр обращений:',buttons([
   ['Все','adm:complaints_all'],['Новые','adm:complaints_new'],['В работе','adm:complaints_in_work'],['Просроченные','adm:overdue'],['⚙️ Назад','adm:home']]));
  if(cmd==='overdue'){
   const rows=await db.many("SELECT id,reg_number FROM complaints WHERE due_at<now() AND status NOT IN ('closed','rejected','answered','approved') ORDER BY due_at LIMIT 100");
   return msg(ctx,'⏰ Просроченные обращения:',buttons(paginatedPairs(rows,Number(arg)||0,'adm:overdue',x=>[x.reg_number,`view:${x.id}`],'⚙️ Назад','adm:home')));
  }
  if(cmd==='list'){
   const status=arg==='all'?null:arg;
   const rows=await s.listAdminComplaints(status);
   return msg(ctx,'📋 Обращения:',buttons(paginatedPairs(rows,Number(arg2)||0,`adm:list:${arg}`,x=>[`${x.reg_number} · ${STATUSES[x.status]}`,`view:${x.id}`],'⚙️ Назад','adm:complaints')));
  }
  if(cmd.startsWith('complaints_')){
   const status=cmd.slice('complaints_'.length);const rows=await s.listAdminComplaints(status==='all'?null:status);
   return msg(ctx,'📋 Обращения:',buttons(paginatedPairs(rows,0,`adm:list:${status}`,x=>[`${x.reg_number} · ${STATUSES[x.status]}`,`view:${x.id}`],'⚙️ Назад','adm:complaints')));
  }
  if(cmd==='reassign'){
   const c=await s.complaint(arg);if(!c)return msg(ctx,'Обращение не найдено.');await dialog(u,'a_reassign',{id:c.id});return msg(ctx,`🔀 Обращение ${c.reg_number}. Введите MAX ID нового исполнителя:`);
  }
  if(cmd==='audit')return showAudit(ctx,Math.min(Math.max(Number(arg)||0,0),999));
  if(cmd==='deadlines')return msg(ctx,'⏰ Настройка сроков:',buttons([['📅 Срок ответа (дни)','adm:respdays'],['🕒 Первая реакция (часы)','adm:reaction'],['⚙️ Назад','adm:home']]));
  if(cmd==='respdays'){await dialog(u,'a_deadline');return msg(ctx,'Укажите срок ответа в календарных днях (по умолчанию 30):');}
  if(cmd==='reaction'){await dialog(u,'a_reaction');return msg(ctx,'Укажите срок первой реакции в часах:');}
 }
 return msg(ctx,'Кнопка устарела или не поддерживается. Откройте меню.',mainMenu(u));
}));

let flushing=false;
export async function flushNotifications() {
 if(flushing)return;flushing=true;
 try{
  const pending=await db.many(`SELECT n.*,u.max_id FROM notifications n JOIN users u ON u.id=n.recipient_id
   WHERE n.delivery_status IN ('pending','failed') AND n.attempts<5 AND n.created_at>now()-interval '30 days'
   ORDER BY n.id LIMIT 40`);
  for(const n of pending){
   try{
    const keyboard=n.kind==='answer'?buttons([['📂 Мои обращения','mine']]):null;
    await sendTo(n.max_id,n.message,keyboard);
    await db.query("UPDATE notifications SET delivery_status='sent',attempts=attempts+1,sent_at=now() WHERE id=$1",[n.id]);
    if(n.kind==='answer'&&n.complaint_id){
     try{await s.markAnswerDelivered(n.complaint_id);}catch(e){console.error('Подтверждение ответа:',e);}
    }
   }catch(e){console.error(`Уведомление #${n.id}:`,e?.message||e);await db.query("UPDATE notifications SET delivery_status='failed',attempts=attempts+1 WHERE id=$1",[n.id]);}
  }
 }finally{flushing=false;}
}
