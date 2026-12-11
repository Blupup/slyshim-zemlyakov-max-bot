import {randomUUID} from 'node:crypto';
import {auditPage,formatAuditEvent} from './audit-view.js';
import {callbackRows,isReturn} from './keyboards.js';
import {draftFlow} from './citizen-draft.js';
import {adminManagement} from './admin-management.js';
import {clarificationBlock,originalBlock,originalFiles,ratingActions,ratingQuestion,recordFiles,responseBlock,resultBlock,splitBlock,unknownFiles} from './case-blocks.js';
import {LocalBot,LocalKeyboard} from '../local/transport.js';
const {Bot,Keyboard}=process.env.LOCAL_SIMULATOR==='1'
 ? {Bot:LocalBot,Keyboard:LocalKeyboard}
 : await import('@maxhub/max-bot-api');
import db from '../db/index.js';
import {uploadMaxFile,sendMaxAttachment} from './export.js';
import {reportTypes,reportFilename,buildReportFiles,runReportBatch} from './report-jobs.js';
import {BOT_TOKEN} from '../config.js';
import * as s from './service.js';
import {acceptanceLabel,assignmentVersion,complaintStatus,hasRole,STATUSES,ROLES,formatDate,emailError,emailValid,trimEmail,normalizeName,normalizePhone,clip} from './pure.js';
import {archiveMaxAttachment,retrieveFile,storageConfigured} from '../storage/s3.js';
import {findSettlements,settlementLabel} from './settlements.js';
import {findResidenceRegions,findResidenceSettlements,isResidenceRegion} from './residence.js';
import {fileMime,localFileAttachment,validLocalKey,saveLocalFile} from '../local/files.js';
import {listComplaints,searchComplaint,isListScope,timeIndicators,timeValue,timeExplanation,dayStart,followingDay,quickPeriod,periodReport,reportGroups,statusOptions,statusLabel,orderLabels,dateBases,deadlineFilters,ratingFilters,statusGroups,feedbackIndicators} from './queries.js';

if(!BOT_TOKEN && process.env.LOCAL_SIMULATOR!=='1')throw new Error('BOT_TOKEN не задан. Заполните .env');
const MAX_API_BASE='https://platform-api2.max.ru';
const bot=new Bot(BOT_TOKEN,{clientOptions:{baseUrl:MAX_API_BASE}});
export default bot;
const button=(title,action)=>Keyboard.button.callback(title,action);
const kb=(rows)=>Keyboard.inlineKeyboard(rows.map(r=>Array.isArray(r)?r:[r]));
const buttons=pairs=>kb(callbackRows(pairs).map(row=>row.map(([title,action])=>button(title,action))));
const menuButton=button('🏠 Главное меню','menu');
const local=process.env.LOCAL_SIMULATOR==='1';
function homeKeyboard(keyboard){
 const rows=local?keyboard?.rows:keyboard?.payload?.buttons;
 if(!rows)return buttons([['Главное меню','menu']]);
 if(rows.flat().some(item=>item.payload==='menu'))return keyboard;
 const last=rows.at(-1);
 if(last?.length===1&&isReturn([last[0].text,last[0].payload]))return kb([...rows.slice(0,-1),[...last,menuButton]]);
 return kb([...rows,[menuButton]]);
}
function messageOptions(text,keyboard,attachments=[],navigation=true){
 const keys=navigation?homeKeyboard(keyboard):keyboard;
 return {text:clip(text,3900),format:'markdown',attachments:[...attachments,...(keys?[keys]:[])]};
}
function msg(ctx,text,keyboard,attachments=[],navigation=true){
 const {text:body,...options}=messageOptions(text,keyboard,attachments,navigation);
 return ctx.reply(body,options);
}
async function editPanel(ctx,text,keyboard,navigation=true){
 const event=panelEvents.get(ctx);
 const keys=navigation?homeKeyboard(keyboard):keyboard;
 const rows=(local?keys?.rows:keys?.payload?.buttons)||[];
 const callbacks=rows.flat().filter(item=>item.type==='callback').map(item=>item.payload);
 let mid=null;
 if(event?.panel?.active){
  try{
   const result=await ctx.editMessage({...messageOptions(text,keys,[],false),notify:false});
   if(result?.success===false)throw new Error('В редактировании отказано');
   mid=event.mid;
  }catch(error){console.warn('Редактирование панели отклонено:',error.code||error.name);}
 }
 if(!mid){
  const sent=await msg(ctx,text,keys,[],false);
  mid=sent?.body?.mid||sent?.id||null;
 }
 if(event&&mid)await s.savePanel(event.user,event.chat,String(mid),callbacks);
 return mid;
}
const panelEvents=new WeakMap();
function panel(ctx,text,keyboard,attachments=[],navigation=true){
 if(attachments.length)return msg(ctx,text,keyboard,attachments,navigation);
 return editPanel(ctx,text,keyboard,navigation);
}
const sendTo=(maxId,text,keyboard,attachments=[])=>bot.api.sendMessageToUser(Number(maxId),clip(text,3900),{format:'markdown',attachments:[...attachments,...(keyboard?[keyboard]:[])]});
const isStaff=(u,...roles)=>hasRole(u,...roles);
const asId=(raw)=>/^\d+$/.test(String(raw||'')) ? Number(raw):null;
const getActor=ctx=>s.ensureUser(ctx.user.user_id,ctx.user.name,ctx.user.username);
const dialog=(u,step,data={})=>s.setSession(u,step,data);
const namePrompt='Укажите фамилию, имя и отчество (при наличии)';
const phonePrompt='Укажите номер телефона, например +7 (999) 123-45-67.';
const streetOptions=[['Не указывать улицу','p:skip_street'],['Назад к населённому пункту','p:address_back']];
const missingSettlement='Населённый пункт не найден. Проверьте правильность написания и повторите ввод.';
const draftFile=(attachment)=>attachment.payload?.key;
async function archiveAttachment(attachment,scope){
 if(!local)return archiveMaxAttachment(attachment,scope);
 const key=draftFile(attachment);
 if(!validLocalKey(key))throw new Error('Вложение недоступно. Прикрепите файл повторно.');
 return {key,kind:attachment.type,mime:fileMime(key),name:attachment.payload?.name};
}
function draftMedia(attachment){
 if(local)return localFileAttachment(draftFile(attachment),attachment.type,'Вложение');
 if(attachment.type==='image'&&attachment.payload?.token)return {type:'image',payload:{token:attachment.payload.token}};
 if(attachment.type==='image'&&attachment.payload?.url)return {type:'image',payload:{url:attachment.payload.url}};
 if(attachment.type==='video'&&attachment.payload?.token)return {type:'video',payload:{token:attachment.payload.token}};
 return null;
}
const alertError=async(ctx,e)=>{console.error('Ошибка обработки MAX:',e);return msg(ctx,`⚠️ ${e?.message||'Не удалось выполнить действие'}` ,buttons([['🏠 Меню','menu']]));};
const activeChats=new Map();
const run=(handler,{callback=false}={})=>async ctx=>{
 try{
  if(ctx.callback?.callback_id){
   await ctx.answerOnCallback({}).catch(error=>console.warn('Подтверждение кнопки MAX:',error.message));
  }
  const id=String(ctx.user.user_id);
  const current=(activeChats.get(id)||Promise.resolve()).catch(()=>{}).then(async()=>{
   const user=await getActor(ctx);
   if(!user.is_active)return msg(ctx,'Доступ заблокирован администратором.');
   const chat=local?'local:'+user.max_id:ctx.chatId!=null?'max:'+ctx.chatId:null;
   const mid=callback&&ctx.messageId!=null?String(ctx.messageId):null;
   if(chat){
    const source=mid?await s.getPanel(user,chat,mid):null;
    if(source&&(!source.active||!source.callbacks.includes(ctx.callback.payload)))
     return msg(ctx,'Эта кнопка устарела. Используйте актуальное сообщение или откройте главное меню.',buttons([]));
    panelEvents.set(ctx,{user,chat,mid,panel:source});
   }
   await handler(ctx,user);
   await flushNotifications();
  });
  activeChats.set(id,current);
  try{await current;}finally{if(activeChats.get(id)===current)activeChats.delete(id);}
 }catch(error){await alertError(ctx,error);}
};

function mainMenu(u,drafts=[]){
 const rows=[];
 if(u.role==='citizen')rows.push([button('📝 Подать обращение','new')],
  [button('📂 Мои обращения','mine'),button('👤 Мои данные','profile')]);
 if(isStaff(u,'moderator','admin'))rows.push([button('🛡️ Очередь модерации','mod:queue')],[button('📨 Согласование ответов','mod:answers')]);
 if(u.role==='moderator')rows.push([button('На проверке','mod:followup'),button('Рассмотренные','mod:reviewed')]);
 if(isStaff(u,'executor','admin'))rows.push([button('🧰 Мои задачи','ex:queue')]);
 if(isStaff(u,'admin'))rows.push([button('⚙️ Администрирование','adm:home')]);

 if(drafts.some(d=>d.draft_key==='c'))rows.push([button('Продолжить создание обращения','draft:resume:c')]);
 if(drafts.some(d=>d.draft_key.startsWith('e-')))rows.push([button('Продолжить подготовку ответа','draft:list:0')]);
 return kb(rows);
}
async function showMenu(ctx,u,text='Выберите действие:',discarded=false) {
 if(!discarded&&u.role==='citizen'){
  const state=await s.getSession(u);
  if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 }
 await s.clearSession(u);
 if(u.role==='citizen'&&!u.consent_at)return panel(ctx,'Здравствуйте! Это сервис «Слышим земляков» Костромской области.\n\nДля регистрации и обработки обращений потребуются ФИО, адрес, телефон и email. Данные используются для рассмотрения обращения, уведомлений и хранения в соответствии с регламентом заказчика.\n\nДаете согласие на обработку персональных данных?',buttons([['✅ Согласен','consent:yes'],['❌ Не согласен','consent:no']]));
 if(text!=='Выберите действие:'){
  await msg(ctx,text,undefined,[],false);
  const event=panelEvents.get(ctx);
  if(event)event.panel=null;
 }
 return panel(ctx,`🏛️ **Слышим земляков**\n${ROLES[u.role]}.\n\nВыберите действие:`,mainMenu(u,await s.listDrafts(u)),[],false);
}
function draftKey(state){
 if(state?.step.startsWith('c_'))return 'c';
 if(/^e_(answer|files|cancel|delete)$/.test(state?.step||'')&&state.data.id)return 'e-'+state.data.id;
 return null;
}
const isPending=state=>!!state&&(draftKey(state)||/^p_|^m_|^cit_|^list_(start|end|number|lookup|place_input|place_choice|reset_confirm)$|^report_(start|end)$|^a_|^e_|^op_confirm$|^manage_confirm$|^manage_input$/.test(state.step));
function menuExitPrompt(ctx,state){
 const {before,key,next}=state.data, draft=draftKey(before);
 if(state.step==='nav_confirm')return panel(ctx,next?
  'Отменить текущее действие и перейти к выбранному обращению? Несохранённые данные будут удалены.':
  'Отменить действие и выйти в главное меню? Несохранённые данные этой операции будут удалены.',buttons([
  [next?'Да, отменить и перейти':'Да, отменить и выйти','nav:discard:'+key],['Продолжить действие','nav:continue:'+key]]),[],false);
 const label=draft==='c'?'У вас есть незавершённое обращение.':draft?'У вас есть незавершённый ответ.':'Вы ещё не закончили действие.';
 return panel(ctx,label+' Что сделать?',buttons([
  ...(draft?[[next?'Сохранить черновик и перейти':'Сохранить черновик и выйти','nav:save:'+key]]:[]),
  [draft==='c'?'Продолжить оформление':draft?'Продолжить подготовку':'Продолжить действие','nav:continue:'+key],
  [draft==='c'?'Отменить создание обращения':draft?'Отменить подготовку ответа':'Отменить действие и выйти','nav:confirm:'+key]]),[],false);
}
async function requestMenu(ctx,u,next){
 const state=await s.getSession(u);
 if(state?.step.startsWith('nav_'))return menuExitPrompt(ctx,state);
 if(!isPending(state))return showMenu(ctx,u);
 const data={before:state,key:randomUUID(),next};
 await dialog(u,'nav_prompt',data);
 return menuExitPrompt(ctx,{step:'nav_prompt',data});
}
async function resumeOperation(ctx,u,state){
 const d=state.data;
 if(state.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 if(draftKey(state)){
  const c=await s.complaint(d.id);
  if(!c||String(c.executor_id)!==String(u.id)||c.status!=='in_work'||!c.executor_accepted_at){
   await s.pauseDraft(u,draftKey(state),state);
   return showMenu(ctx,u,'Черновик сохранён. Подготовка ответа сейчас недоступна.');
  }
  const step=state.step==='e_answer'||state.step==='e_cancel'&&d.previous==='e_answer'?'e_answer':'e_files';
  const next={...d,key:randomUUID(),assignment:assignmentVersion(c)};
  await dialog(u,step,next);
  return step==='e_answer'?answerPrompt(ctx,next):answerPreview(ctx,next);
 }
 if(state.step==='a_assign'){
  const c=await s.complaint(d.id);
  if(!c||!s.assignable(c.status))return restoreComplaint(ctx,u,d);
  return showAssignmentChoices(ctx,c,d.key);
 }
 if(state.step==='op_confirm')return panel(ctx,d.prompt,operationButtons(d));
 if(state.step.startsWith('manage_')&&d.inputPrompt)return panel(ctx,d.inputPrompt,buttons(d.inputButtons||[]));
 if(d.inputPrompt)return panel(ctx,d.inputPrompt,cancelInput(d,state.step,d.inputButtons));
 if(state.step==='list_reset_confirm')return panel(ctx,'Сбросить все фильтры?',buttons([
  ['Да, сбросить всё','list:reset_yes:'+d.resetKey],['Нет, оставить фильтры','list:filters']]));
 return panel(ctx,'Продолжите ввод или вернитесь в главное меню.');
}
function callbackKeepsOperation(state,root,cmd){
 if(!isPending(state)||draftKey(state)||['op','view','history'].includes(root))return true;
 const step=state.step;
 if(step.startsWith('p_'))return root==='consent'||root==='p'&&cmd!=='reset';
 if(step==='list_lookup')return root==='list'&&['back','lookup'].includes(cmd);
 if(step==='list_place_choice')return root==='list'&&['place','place_page','filters'].includes(cmd);
 if(step==='list_reset_confirm')return root==='list'&&['reset_yes','filters'].includes(cmd);
 if(step.startsWith('report_'))return root==='report'&&['summary','cancel','period_back'].includes(cmd);
 if(step==='cit_rating')return root==='rate';
 if(step==='cit_info_files')return root==='cit_media';
 if(step==='a_assign')return root==='adm'&&['assign','assignees'].includes(cmd);
 if(step.startsWith('manage_'))return root==='manage';
 return false;
}
async function handleMenuExit(ctx,u,cmd,key){
 const state=await s.getSession(u);
 if(!state?.step.startsWith('nav_')||key!==state.data.key)return msg(ctx,'Эта кнопка перехода устарела.');
 const {before,next}=state.data;
 if(cmd==='continue'){
  await dialog(u,before.step,before.data);
  return resumeOperation(ctx,u,before);
 }
 if(cmd==='confirm'&&state.step==='nav_prompt'){
  const data={...state.data,key:randomUUID()};
  await dialog(u,'nav_confirm',data);
  return menuExitPrompt(ctx,{step:'nav_confirm',data});
 }
 if(cmd==='save'&&state.step==='nav_prompt'&&draftKey(before)){
  await s.pauseDraft(u,draftKey(before),before);
  if(next)return handleCallback(ctx,u,next);
  return showMenu(ctx,u,'Черновик сохранён.');
 }
 if(cmd==='discard'&&state.step==='nav_confirm'){
  if(next){await s.clearSession(u);return handleCallback(ctx,u,next);}
  return showMenu(ctx,u,'Действие отменено.',true);
 }
 return menuExitPrompt(ctx,state);
}
async function handleDraft(ctx,u,cmd,key){
 if(isPending(await s.getSession(u)))return requestMenu(ctx,u);
 if(cmd==='resume'&&((key==='c'&&u.role==='citizen')||(/^e-\d+$/.test(key)&&isStaff(u,'executor','admin')))){
  const state=await s.takeDraft(u,key);
  return state?resumeOperation(ctx,u,state):showMenu(ctx,u,'Черновик уже открыт или отсутствует.');
 }
 if(cmd==='list'&&isStaff(u,'executor','admin')){
  const drafts=(await s.listDrafts(u)).filter(row=>row.draft_key.startsWith('e-'));
  const items=await Promise.all(drafts.map(async row=>({key:row.draft_key,case:await s.complaint(row.data.id)})));
  return panel(ctx,'**Черновики ответов**',buttons(paginatedPairs(items.filter(row=>row.case),asId(key)||0,'draft:list',
   row=>['Обращение №'+row.case.reg_number,'draft:resume:'+row.key])));
 }
 return showMenu(ctx,u);
}
const profileFields=['full_name','address','phone','email'];
const profileBack={
 p_region:['Назад к имени','p:previous:name'],
 p_phone:['Назад к адресу','p:previous:address'],
 p_email:['Назад к телефону','p:previous:phone']
};
const regionExample='Например: Костромская область, Татарстан или Москва.';
const regionPrompt='**В каком регионе России вы проживаете?**\n\n'+regionExample;
const emailExample='Например: ivan.petrov@mail.ru.';
const emailPrompt='**Укажите адрес электронной почты.**\n\n'+emailExample;
async function ensureCitizenProfile(ctx,u,profileDraft){
 const fresh=await s.findUser(u.max_id);
 if(!fresh.consent_at){await showMenu(ctx,fresh);return false;}
 const profile=profileDraft||fresh;
 for(const [field,step,prompt] of [['full_name','p_name',namePrompt],['address','p_region',regionPrompt],['phone','p_phone',phonePrompt],['email','p_email',emailPrompt]]){
  if(profile[field])continue;
  const data={profileDraft};
  const phone=field==='phone'&&normalizePhone(ctx.user?.phone||ctx.user?.contact?.tel);
  if(phone)await promptInput(ctx,fresh,'p_phone_confirm',{...data,phone},`Это ваш номер телефона ${phone}?`,
   [['Да','p:phone_yes'],['Ввести другой','p:phone_no']]);
  else await showProfileStep(ctx,fresh,step,data,`Анкета гражданина\n\n${prompt}`);
  return false;
 }
 if(profileDraft)await s.updatePersonal(fresh,profileDraft);
 return true;
}
async function showProfileStep(ctx,u,step,data,text,extra=[]){
 const back=data.profileField?
  [['Оставить прежний '+(data.profileField==='address'?'адрес проживания':'адрес электронной почты'),'p:keep_profile']]:
  profileBack[step]?[profileBack[step]]:[];
 return promptInput(ctx,u,step,data,text,[...extra,...back]);
}
async function saveProfileField(ctx,u,field,value){
 const state=await s.getSession(u);
 if(state?.data?.profileField===field){
  await s.updatePersonal(u,{[field]:value});
  await s.clearSession(u);
  return showCitizenProfile(ctx,await s.findUser(u.max_id),'Изменения сохранены.');
 }
 const draft=state?.data?.profileDraft;
 if(draft)draft[field]=value;
 else await s.updatePersonal(u,{[field]:value});
 if(await ensureCitizenProfile(ctx,u,draft))return showMenu(ctx,await s.findUser(u.max_id),'Анкета заполнена.');
}
async function showCitizenProfile(ctx,u,notice=''){
 await s.audit(u,'personal_data_viewed','users',u.id,{scope:'own_profile'});
 const fixes=[
  u.address&&!isResidenceRegion(u.address.split(',')[0])?'Проверьте регион проживания и при необходимости обновите адрес.':'',
  u.email&&!emailValid(u.email)?'Указанный адрес электронной почты нужно исправить.':''
 ];
 return panel(ctx,[notice,`👤 ФИО: ${u.full_name||'—'}\nАдрес: ${u.address||'—'}\nТелефон: ${u.phone||'—'}\nЭлектронная почта: ${u.email||'—'}`,
  ...fixes].filter(Boolean).join('\n\n'),buttons([
  ['Изменить адрес проживания','p:edit_address'],['Изменить электронную почту','p:edit_email'],
  ['✏️ Изменить анкету','p:reset'],['Главное меню','menu']]));
}
const settlementPrompt=d=>`Регион: ${d.region}\n\nУкажите населённый пункт проживания.`;
function askResidence(ctx,u,kind,data,notice=''){
 const {residenceChoice,...d}=data;
 const isRegion=kind==='region';
 if(isRegion){delete d.region;delete d.settlement;delete d.regionConfirmed;}
 return showProfileStep(ctx,u,isRegion?'p_region':'p_settlement',d,
  [notice,isRegion?regionPrompt:settlementPrompt(d)].filter(Boolean).join('\n\n'),
  isRegion?[]:[['Изменить регион проживания','p:region_back']]);
}
function showResidenceChoice(ctx,u,d,choice){
 const {kind,options,chosen,approximate,manualQuery,page=0}=choice;
 const code=randomUUID();
 d={...d,residenceChoice:{...choice,code}};
 const region=kind==='region', title=region?'регион проживания':'населённый пункт проживания';
 const back=['Назад',`p:residence_back:0:${code}`];
 const again=[region?'Указать другой регион':'Указать другой населённый пункт',`p:residence_again:0:${code}`];
 const changeRegion=region?[]:[['Изменить регион проживания','p:region_back']];
 if(options.length===0){
  return showProfileStep(ctx,u,'p_settlement_missing',d,
   `В справочнике региона «${d.region}» не найдено «${manualQuery}». Проверьте написание или укажите населённый пункт вручную.`,
   [['Указать вручную',`p:residence_manual:0:${code}`],again,...changeRegion,back]);
 }
 if(chosen===undefined){
  const pairs=options.slice(page*5,page*5+5).map((item,i)=>[clip(item.label,120),`p:residence_pick:${page*5+i}:${code}`]);
  if(page>0)pairs.push(['Предыдущая страница',`p:residence_page:${page-1}:${code}`]);
  if((page+1)*5<options.length)pairs.push(['Следующая страница',`p:residence_page:${page+1}:${code}`]);
  if(!region&&approximate&&manualQuery)pairs.push(['Указать вручную',`p:residence_manual:0:${code}`]);
  return showProfileStep(ctx,u,`p_${kind}_choices`,d,
   `**Уточните ${title}**\n\nНайдено несколько подходящих вариантов:`,[...pairs,again,...changeRegion,back]);
 }
 const item=options[chosen];
 const warning=item.manual?'Название указано вручную и не подтверждено справочником.':approximate?'Возможное совпадение.':'';
 const actions=[['✅ Да, всё верно',`p:residence_yes:0:${code}`],again,...changeRegion];
 if(!region&&approximate&&manualQuery)actions.push(['Указать вручную',`p:residence_manual:0:${code}`]);
 return showProfileStep(ctx,u,`p_${kind}_confirm`,d,
  [`**Проверьте ${title}**`,item.label,warning,'Всё верно?'].filter(Boolean).join('\n\n'),[...actions,back]);
}
function confirmResidenceInput(ctx,u,kind,d,input){
 if(kind==='region'){
  const {matches,approximate}=findResidenceRegions(input);
  if(matches.length===0)return askResidence(ctx,u,kind,d,'Не удалось найти такой регион. Проверьте название и попробуйте ещё раз.');
  if(matches.length>5)return askResidence(ctx,u,kind,d,'Подходит несколько регионов. Введите более точное название.');
  return showResidenceChoice(ctx,u,d,{kind,approximate,options:matches.map(value=>({value,label:value})),
   ...(matches.length===1?{chosen:0}:{})});
 }
 if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
 if(input.length>160||!/^[\p{L}\p{M}0-9 .()'’\-–]+$/u.test(input)||!/\p{L}/u.test(input))
  return askResidence(ctx,u,kind,d,'Введите название населённого пункта.');
 const {matches,approximate}=findResidenceSettlements(d.region,input);
 const options=matches.map(place=>{
  const value=settlementLabel(place);
  return {value:matches.filter(other=>other.name===place.name&&other.type===place.type).length>1&&place.district?
   value+' ('+place.district+')':value,label:[value,place.district].filter(Boolean).join(' · ')};
 });
 return showResidenceChoice(ctx,u,d,{kind,approximate,manualQuery:input,options,...(matches.length===1?{chosen:0}:{})});
}
function residenceControl(ctx,u,state,cmd,arg,code){
 const d=state?.data,choice=d?.residenceChoice;
 if(!choice||code!==choice.code||!/^p_(?:region|settlement)_(?:confirm|choices|missing)$/.test(state.step))
  return msg(ctx,'Эта кнопка устарела. Используйте последний экран анкеты.');
 const {kind,options,chosen,manualQuery}=choice;
 if(cmd==='residence_again')return askResidence(ctx,u,kind,d);
 if(cmd==='residence_back')return chosen!==undefined&&options.length>1?
  showResidenceChoice(ctx,u,d,{...choice,chosen:undefined}):askResidence(ctx,u,kind,d);
 if(cmd==='residence_manual'&&kind==='settlement'&&manualQuery&&(options.length===0||choice.approximate))
  return showResidenceChoice(ctx,u,d,{kind,options:[{label:manualQuery,value:manualQuery,manual:true}],chosen:0});
 const n=asId(arg);
 if(cmd==='residence_pick'&&chosen===undefined&&n!==null&&options[n])return showResidenceChoice(ctx,u,d,{...choice,chosen:n});
 if(cmd==='residence_page'&&chosen===undefined&&n!==null&&n*5<options.length)
  return showResidenceChoice(ctx,u,d,{...choice,page:n});
 if(cmd!=='residence_yes'||chosen===undefined)return msg(ctx,'Используйте кнопки последнего экрана анкеты.');
 const value=options[chosen].value;
 delete d.residenceChoice;
 if(kind==='region')return showProfileStep(ctx,u,'p_settlement',{...d,region:value,regionConfirmed:true,settlement:null},
  settlementPrompt({region:value}),[['Изменить регион проживания','p:region_back']]);
 return showProfileStep(ctx,u,'p_street',{...d,settlement:value},'Укажите улицу проживания или пропустите этот шаг.',streetOptions);
}
const citizenDraft=draftFlow({send:panel,notify:msg,buttons,menu:showMenu,archive:archiveAttachment,media:draftMedia});
async function beginComplaint(ctx,u){
 const state=await s.getSession(u);
 if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
 if((await s.listDrafts(u)).some(row=>row.draft_key==='c'))return handleDraft(ctx,u,'resume','c');
 if(await ensureCitizenProfile(ctx,u))return citizenDraft.start(ctx,u);
}
function showSettlementChoices(ctx,matches,page,prefix,back='menu'){
 return panel(ctx,'Найдено несколько населённых пунктов. Выберите нужный.',buttons(paginatedPairs(
  matches,page,`${prefix}:place_page`,place=>[`${settlementLabel(place)} · ${place.district}`,`${prefix}:place:${place.id}`],'Назад',back)));
}
const cancelAnswer=d=>['❌ Отменить подготовку ответа','e:cancel:'+d.key];
function answerFileActions(d){
 return [['✅ Отправить на согласование','e:submit:'+d.key],
  [['Изменить текст','e:edit:'+d.key],['Добавить фото','e:add:'+d.key]],
  ['Управление вложениями','e:files:'+d.key],cancelAnswer(d)];
}
async function answerPreview(ctx,d,notice=''){
 const c=await s.complaint(d.id);
 if(!d.attachments?.length)return panel(ctx,[`**Проверьте ответ по обращению №${c.reg_number}**`,
  notice,'Текст ответа',d.answer].filter(Boolean).join('\n\n'),buttons(answerFileActions(d)));
 return sendBlock(replyTo(ctx),{heading:`**Проверьте ответ по обращению №${c.reg_number}**`,
  files:d.attachments||[],label:'Вложения исполнителя',lines:[notice,'Текст ответа',d.answer]},answerFileActions(d),'',true);
}
function answerPrompt(ctx,d){
 return panel(ctx,`Введите официальный ответ гражданину (5–3500 символов).${d.answer?'\n\nТекущий ответ: '+clip(d.answer,3000):''}`,
  buttons([...(d.answer?[['К вложениям','e:keep:'+d.key]]:[]),cancelAnswer(d)]));
}
async function restoreComplaint(ctx,u,d){
 if(d.resume)await dialog(u,'list_menu',d.resume);
 else await s.clearSession(u);
 return complaintCard(ctx,u,d.id,d.resume);
}


const cancellationNames={m_date:'ввод даты',m_reject:'отклонение обращения',m_info:'запрос уточнения',e_info:'запрос уточнения',
 m_return:'возврат на доработку',cit_info:'отправку уточнения',cit_info_files:'отправку уточнения',
 cit_rating:'ввод оценки',e_decline:'отказ от исполнения',report_start:'ввод дат отчёта',report_end:'ввод дат отчёта',
 list_lookup:'поиск',list_start:'ввод периода',list_end:'ввод периода',list_number:'ввод номера',list_place_input:'ввод населённого пункта',
 list_place_choice:'выбор населённого пункта',a_role_target:'назначение роли',a_block:'изменение доступа',
 a_route_exec:'добавление исполнителя в маршрут',a_cadd:'добавление категории',a_sadd:'добавление подкатегории',
 a_crename:'переименование категории',a_ctoggle:'изменение видимости категории',a_deadline:'изменение срока ответа',
 a_reaction:'изменение срока реакции'};
function cancelInput(d,step,extra=[]){
 if(d.profileField)return buttons(extra);
 if(step==='p_phone')return kb([[Keyboard.button.requestContact('Передать телефон из MAX')],
  ...extra.map(([label,action])=>[button(label,action)]),
  [button('Отменить заполнение анкеты','op:ask:'+d.flowKey)]]);
 const name=cancellationNames[step]||(step.startsWith('p_')?'заполнение анкеты':'текущее действие');
 return buttons([...extra,['Отменить '+name,`op:ask:${d.flowKey}`]]);
}
async function promptInput(ctx,u,step,data,text,extra=[]){
 const payload={...data,flowKey:randomUUID(),inputPrompt:text,inputButtons:extra};
 await dialog(u,step,payload);
 return panel(ctx,text,cancelInput(payload,step,extra));
}
function operationButtons(data){
 return buttons([['Да, отменить','op:yes:'+data.operationKey],['Нет, продолжить','op:no:'+data.operationKey]]);
}
async function handleOperation(ctx,u,cmd,key){
 const state=await s.getSession(u);
 if(cmd==='ask'&&state?.data.flowKey===key&&state.step!=='op_confirm'){
  const name=cancellationNames[state.step]||(state.step.startsWith('p_')?'заполнение анкеты':'текущее действие');
  const prompt=`Отменить ${name}? Ранее сохранённые данные останутся. Незавершённые изменения не будут применены.`;
  const data={before:state,operationKey:randomUUID(),prompt};
  await dialog(u,'op_confirm',data);
  return panel(ctx,prompt,operationButtons(data));
 }
 if(state?.step!=='op_confirm'||key!==state.data.operationKey)return panel(ctx,'Кнопка подтверждения устарела.');
 const {step,data}=state.data.before;
 if(cmd==='no'){
  await dialog(u,step,data);
  return panel(ctx,data.inputPrompt,cancelInput(data,step,data.inputButtons));
 }
 if(cmd!=='yes')return panel(ctx,'Выберите действие.');
 if(step.startsWith('list_')){
  const {flowKey,inputPrompt,inputButtons,entry,placeQuery,...list}=data;
  await dialog(u,'list_menu',list);
  return filterMenu(ctx,u,list);
 }
 if(step.startsWith('report_')&&isStaff(u,'admin')){
  const {flowKey,inputPrompt,inputButtons,entry,...settings}=data;
  return showReportPeriod(ctx,u,settings);
 }
 if(step==='m_date')return openList(ctx,u,'moderation');
 if(data.id&&/^(m_|e_|cit_)/.test(step))return restoreComplaint(ctx,u,data);
 if(step.startsWith('a_')&&isStaff(u,'admin')){
  await s.clearSession(u);
  return adminHome(ctx);
 }
 return showMenu(ctx,u,'Изменения отменены.');
}

function groupMedia(files){
 const batches=[];
 for(const file of files){
  const batch=batches.at(-1);
  if(!batch||batch.length>=8||batch[0].kind==='file'||file.kind==='file')batches.push([file]);
  else batch.push(file);
 }
 return batches;
}
async function storedMedia(file){
 if(local)return localFileAttachment(file.object_key,file.kind,file.original_name||'Вложение');
 const limit=file.kind==='video'?250000000:50000000;
 const {body,contentType}=await retrieveFile(file.object_key,limit);
 if(file.kind==='file')return uploadMaxFile(bot.api,body,file.original_name||'attachment',contentType);
 const name=file.original_name||('attachment.'+(file.kind==='video'?'mp4':contentType==='image/png'?'png':'jpg'));
 return uploadMaxFile(bot.api,body,name,contentType,file.kind);
}
async function sendBlock(send,block,actions=[],tail='',pending=false){
 const collected=[];
 for(const file of block.files){
  try{
   const attachment=pending?draftMedia(file):await storedMedia(file);
   if(attachment)collected.push({kind:pending?file.type:file.kind,attachment});
  }catch(error){console.warn('Вложение карточки недоступно',file.id,error.code||error.name);}
 }
 const batches=groupMedia(collected);
 const warning=block.files.length-collected.length;
 const chunks=splitBlock({...block,lines:[...block.lines,warning?`Недоступно вложений: ${warning}`:'']},tail);
 const count=chunks.length+Math.max(0,batches.length-1);
 for(let index=0;index<count;index++){
  const batch=index<chunks.length-1?[]:batches[index-chunks.length+1]||[];
  const label=chunks[index]||`${block.heading} · ${block.label}, часть ${index-chunks.length+2}`;
  const keyboard=index===count-1&&actions.length?buttons(actions):undefined;
  const attachments=batch.map(item=>item.attachment);
  if(local||!attachments.length)await send(label,keyboard,attachments);
  else await sendMaxAttachment(items=>send(label,keyboard,items),attachments);
 }
}
const replyTo=ctx=>(text,keyboard,files)=>msg(ctx,text,keyboard,files,Boolean(keyboard));
async function saveRating(ctx,u,id,rating,comment){
 const number=await s.rateAnswer(id,u,rating,comment);
 const state=await s.getSession(u);
 if(state?.step==='cit_rating'&&String(state.data.id)===String(id))await s.clearSession(u);
 const note=rating==='declined'?'Отказ от оценки зафиксирован.':'Спасибо за отзыв. Ваша оценка сохранена.';
 return msg(ctx,`${note}\nОбращение №${number} закрыто.`,buttons([['К обращению','view:'+id],['Главное меню','menu']]));
}
function reviewActions(c,response){
 return [['✅ Согласовать ответ',`mod:accept:${c.id}:${response.id}`],
  ['↩️ Вернуть на доработку',`mod:return:${c.id}:${response.id}`]];
}
function caseActions(c,u,response,hasDraft=false){
 if(!s.canViewComplaint(u,c))return [];
 const id=c.id,actions=[];
 if(isStaff(u,'moderator','admin')&&c.status==='new')actions.push(
  ['✅ Одобрить',`mod:approve:${id}`],[['Запросить дополнение',`mod:info:${id}`],['❌ Отклонить',`mod:reject:${id}`]]);
 if(u.role==='citizen'&&c.status==='info_requested')actions.push(['Дополнить обращение',`cit:info:${id}`]);
 if(isStaff(u,'executor','admin')&&String(u.id)===String(c.executor_id)&&c.status==='in_work'){
  const action=cmd=>`ex:${cmd}:${id}:${assignmentVersion(c)}`;
  actions.push(c.executor_accepted_at?
   [hasDraft?'Продолжить подготовку ответа':c.response_status==='revision'?'Доработать ответ':'Подготовить ответ',action('answer')]:
   ['✅ Принять в работу',action('accept')]);
  actions.push([['Запросить уточнение',action('info')],['Не моя компетенция',action('decline')]]);
 }
 if(u.role==='admin'&&s.assignable(c.status))actions.push([c.executor_id?'Переназначить':'Назначить исполнителя',`adm:reassign:${id}`]);
 if(isStaff(u,'moderator','admin')&&c.status==='answer_preparing'&&response?.status==='review')
  actions.push(...reviewActions(c,response));
 if(u.role==='citizen'&&c.status==='answered'&&!c.rating&&!c.rating_declined_at)actions.push(...ratingActions(id));
 return actions;
}
const backToList=(action,list)=>list?.viewToken?action+'~'+list.viewToken:action;
const caseNavigation=(c,list)=>[['История обращения',backToList('history:'+c.id,list)],
 ...(list?[['Назад к списку',backToList('list:back',list)]]:[]),['Главное меню','menu']];
const staleCase=(ctx,id)=>msg(ctx,'Это действие уже недоступно. Откройте актуальную карточку обращения.',
 buttons([['Открыть обращение','view:'+id]]));
const attachList=(actions,list)=>actions.map(pair=>Array.isArray(pair[0])?
 pair.map(([label,action])=>[label,backToList(action,list)]):[pair[0],backToList(pair[1],list)]);
async function hasAnswerDraft(u,c){
 if(String(c.executor_id)!==String(u.id)||!c.executor_accepted_at)return false;
 const state=await s.getSession(u);
 if(draftKey(state)==='e-'+c.id)return true;
 return (await s.listDrafts(u)).some(row=>row.draft_key==='e-'+c.id);
}
async function complaintCard(ctx,u,id,list){
 const c=await s.complaint(id);
 if(!c)return msg(ctx,'Обращение не найдено.');
 if(!s.canViewComplaint(u,c))return msg(ctx,'Обращение вам недоступно.');
 if(u.role!=='citizen')await s.audit(u,'personal_data_viewed','complaints',id);
 const [files,responses,notes,hasDraft]=await Promise.all([
  s.complaintFiles(id),s.responseHistory(id),s.clarificationHistory(id),hasAnswerDraft(u,c)]);
 const citizen=u.role==='citizen';
 const response=citizen?s.deliveredResponse(c,responses):responses[0];
 const allActions=caseActions(c,u,response,hasDraft);
 const responseActions=allActions.filter(action=>!Array.isArray(action[0])&&/^(?:mod:(?:accept|return):|cit:rate:)/.test(action[1]));
 const actions=allActions.filter(action=>!responseActions.includes(action));
 const navigation=caseNavigation(c,list);
 if(u.role==='admin'&&responses.length>1)navigation.splice(1,0,['История версий ответа',backToList(`versions:${id}:0`,list)]);
 const entries=[[originalBlock(c,originalFiles(files),!citizen),attachList(actions,list)]];
 for(const note of notes)entries.push([clarificationBlock(c,note,recordFiles(files,'clarification_id',note.id),!citizen),[]]);
 const legacy=unknownFiles(files,notes);
 if(legacy.length)entries.push([{heading:`Обращение №${c.reg_number}`,lines:[],files:legacy,label:'Источник вложения не определён'},[]]);
 if(['answered','closed','rejected'].includes(c.status))entries.push([resultBlock(c,!citizen),[]]);
 if(response){
  const rating=responseActions.some(([,action])=>action.startsWith('cit:rate:'));
  entries.push([responseBlock(c,response,recordFiles(files,'response_id',response.id),citizen?'citizen':'staff'),
   attachList(responseActions,list),rating?ratingQuestion:'']);
 }
 entries.at(-1)[1].push(...navigation);
 for(const [block,keyboard,tail] of entries)await sendBlock(replyTo(ctx),block,keyboard,tail);
}
async function showVersions(ctx,u,id,page=0,list){
 const c=await s.complaint(id);
 if(!c||!isStaff(u,'admin'))return msg(ctx,'История версий недоступна.');
 const [responses,files]=await Promise.all([s.responseHistory(id),s.complaintFiles(id)]);
 const offset=Math.min(Math.max(0,page),Math.max(0,responses.length-1));
 const selected=responses[offset];
 if(!selected)return msg(ctx,'У обращения пока нет ответов.');
 const actions=[...(offset?[['Более новая версия',`versions:${id}:${offset-1}`]]:[]),
  ...(offset+1<responses.length?[['Более ранняя версия',`versions:${id}:${offset+1}`]]:[]),['К обращению',`view:${id}`]];
 return sendBlock(replyTo(ctx),responseBlock(c,selected,recordFiles(files,'response_id',selected.id)),attachList(actions,list));
}
function paginatedPairs(items,page,base,render,backLabel='🏠 Меню',back='menu') {
 const at=Math.max(0,Number(page)||0)*4;
 const pairs=items.slice(at,at+4).map(render);
 if(at>0)pairs.push(['← Предыдущая страница',`${base}:${Math.max(0,Number(page)-1)}`]);
 if(at+4<items.length)pairs.push(['Следующая страница →',`${base}:${Number(page)+1}`]);
 pairs.push([backLabel,back]);
 return pairs;
}
async function showAssignmentChoices(ctx,c,assignmentKey,page=0) {
 const all=(await s.availableExecutors()).filter(executor=>executor.id!==c.executor_id);
 const candidates=all.slice(page*4,page*4+4);
 const lines=candidates.map(executor=>`${executor.name} · ${clip(executor.specialization||'Без закреплённых подкатегорий',470)}`);
 const pairs=paginatedPairs(all,page,`adm:assignees:${c.id}`,executor=>[executor.name,`adm:assign:${c.id}:${executor.id}:${assignmentKey}`],'К обращению',`view:${c.id}`);
 return panel(ctx,`Обращение №${c.reg_number}\n${lines.join('\n')||'Других активных исполнителей нет.'}`,buttons(pairs));
}
async function showComplaintHistory(ctx,u,id,list){
 const c=await s.complaint(id);
 if(!s.canViewComplaint(u,c))return panel(ctx,'Обращение вам недоступно.');
 const [statuses,assignments,clarifications]=await Promise.all([s.history(id),s.assignmentHistory(id),s.clarificationHistory(id)]);
 const changeLabels={executor_assigned:acceptanceLabel,executor_accepted:'Принято в работу',executor_declined:'Отказ исполнителя',assignment_waiting:'Ожидание назначения'};
 const changes=assignments.map(entry=>`${formatDate(entry.created_at)} · ${changeLabels[entry.action]} · ${entry.previous_name?entry.previous_name+' → ':''}${entry.executor_name||'без исполнителя'} · ${entry.actor_name||'система'}`);
 const workTransitions={new:acceptanceLabel,awaiting_assignment:acceptanceLabel,redirected:acceptanceLabel,
  answer_preparing:'Ответ требует доработки',info_requested:'Получено уточнение'};
 const transitions=statuses.map(entry=>`${formatDate(entry.created_at)} · ${STATUSES[entry.old_status]?STATUSES[entry.old_status]+' → ':''}${
  entry.new_status==='in_work'&&workTransitions[entry.old_status]||STATUSES[entry.new_status]}`);
 const publicChanges=assignments.map(entry=>`${formatDate(entry.created_at)} · ${changeLabels[entry.action]}`);
 const assignmentsText=assignments.length?`\n\nРабота исполнителя\n${(u.role==='citizen'?publicChanges:changes).join('\n')}`:'';
 const clarificationsText=clarifications.length?'\n\nУточнения\n'+clarifications.map(item=>`${formatDate(item.created_at)} · ${ROLES[item.role]} · ${clip(item.text,220)}`).join('\n'):'';
 return panel(ctx,`**Обращение №${c.reg_number}**\nСтатус: ${complaintStatus(c)}${assignmentsText}\n\nСтатусы\n${transitions.join('\n')||'Статусы пока не менялись.'}${clarificationsText}`,buttons([['К обращению',backToList(`view:${id}`,list)]]));
}
const listLabels={all:'Обращения',active:'Актуальные обращения',completed:'Завершённые обращения',
 overdue:'Просроченные обращения',waiting:'Ожидают назначения / переназначения',no_executor:'Обращения без исполнителя',moderation:'Очередь модерации',answers:'Согласование ответов',
 mod_followup:'Обращения на проверке',mod_reviewed:'Рассмотренные обращения',executor_new:'Новые поручения',
 executor_work:'Обращения в работе',executor_revision:'Возвращено на доработку',executor_done:'Завершённые обращения'};
const executorSections=[
 ['Новые поручения','ex:section:executor_new'],['Обращения в работе','ex:section:executor_work'],
 ['Ответы на согласовании','ex:section:answers'],['Возвращено на доработку','ex:section:executor_revision'],
 ['Завершённые обращения','ex:section:executor_done'],['Все мои обращения','ex:section:all'],
 ['Главное меню','menu']
];
const listPrompts={
 start:'Введите дату начала периода (ДД.ММ.ГГГГ).',
 place_input:'Введите название населённого пункта Костромской области.',
 number:'Введите полный номер обращения, например 2026-0001.'
};
const listFields=[
 ['category','Категория','category','categoryName','Все'],
 ['subcategory','Подкатегория','subcategory','subcategoryName','Все'],
 ['group','Группа обращений','groups','group','Все'],
 ['status','Статус','statuses','status','Все'],
 ['rating','Удовлетворённость','ratings','rating','Все оценки'],
 ['deadline','Срок ответа','deadlines','deadline','Все'],
 ['period','Период','period','period','За всё время'],
 ['place','Населённый пункт','place_menu','placeName','Все'],
 ['executor','Исполнитель','executors','executorName','Все'],
 ['number','Номер обращения','number_menu','number','Не указан'],
 ['order','Сортировка','order','order','Сначала новые']
];
const listDefaultKeys={
 category:['category','categoryName','subcategory','subcategoryName'],subcategory:['subcategory','subcategoryName'],
 status:['status'],group:['group'],rating:['rating'],deadline:['deadline'],period:['period','from','until'],place:['place','placeName'],executor:['executor','executorName'],
 number:['number'],order:['order']
};
function displayFilter(filters,key,name,empty){
  const options={rating:ratingFilters,deadline:deadlineFilters,order:orderLabels};
 if(key==='status'||key==='group')return statusLabel(filters[key]);
 return options[key]?.[filters[key]]||filters[name]||empty;
}
function filterLines(filters,{active=false,period=true}={}){
 return listFields.filter(([key])=>(period||key!=='period')&&(!active||filters[key]&&!(key==='order'&&filters[key]==='new')))
  .map(([key,title,,name,empty])=>`${title}: ${displayFilter(filters,key,name,empty)}`);
}
async function rememberList(u,state){
 if(state.report){
  await rememberReport(u,{...state.report,filters:state.filters});
  return dialog(u,'list_menu',state);
 }
 await db.query(`INSERT INTO complaint_list_preferences(user_id,scope,filters,page) VALUES($1,$2,$3,$4)
  ON CONFLICT(user_id,scope) DO UPDATE SET filters=EXCLUDED.filters,page=EXCLUDED.page`,
 [u.id,state.scope,state.filters,state.page||0]);
 return dialog(u,'list_menu',state);
}
async function openList(ctx,u,scope='all',page){
 if(!isListScope(scope))return msg(ctx,'Раздел обращений недоступен.');
 if(u.role==='citizen'){
  const draft=await s.getSession(u);
  if(draft?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,draft);
 }
 const saved=await db.one('SELECT filters,page FROM complaint_list_preferences WHERE user_id=$1 AND scope=$2',[u.id,scope]);
 const current=saved?null:await s.getSession(u);
 const previous=current?.step?.startsWith('list_')&&current.data.scope===scope?current.data:null;
 const state={scope,filters:saved?.filters||previous?.filters||{},page:saved?.page||previous?.page||0};
 return showList(ctx,u,state,page??state.page);
}
const listSize=3;
const bindList=(state,pairs)=>pairs.map(([label,action])=>[label,/^(list|view):/.test(action)?backToList(action,state):action]);
async function showList(ctx,u,state,page=0){
 page=Number.isSafeInteger(page)?Math.max(0,Math.min(page,1000000)):0;
 const {scope,filters}=state;
 let {rows,total}=await listComplaints(u,scope,filters,page,listSize);
 const last=Math.max(0,Math.ceil(total/listSize)-1);
 if(page>last){
  page=last;
  ({rows,total}=await listComplaints(u,scope,filters,page,listSize));
 }
 state.page=page;
 delete state.more;
 state.viewToken=randomUUID();
 const entries=rows.map(c=>[`№${c.reg_number} · ${complaintStatus(c)}${c.overdue?' · Просрочено':''}`,
  [c.category,c.settlement_label||'Населённый пункт не выделен'].join(' · '),
  'Поступило: '+formatDate(c.created_at)].join('\n'));
 const actions=rows.map(c=>[`Открыть №${c.reg_number}`,`view:${c.id}`]);
 if(page>0)actions.push(['Предыдущая страница',`list:page:${page-1}`]);
 if(page<last)actions.push(['Следующая страница',`list:page:${page+1}`]);
 actions.push(['Фильтры','list:filters'],['Поиск по номеру','list:lookup']);
 if(!total)actions.push(['Сбросить фильтры','list:reset']);
 if(u.role==='admin')actions.push(['Сформировать отчёт','list:report'],
  state.userCard?['Назад к пользователю','list:user_back']:['Назад','adm:queues']);
 if(u.role==='executor')actions.push(['Мои задачи','ex:queue']);
 const selected=filterLines(filters,{active:true}).filter(line=>!line.startsWith('Сортировка:'));
 const filterText=selected.length?'Фильтры: '+selected.join(' · '):'Фильтры не установлены';
 const listText=`**${listLabels[scope]}**\nНайдено обращений: ${total} · Страница ${page+1} из ${last+1}\n${orderLabels[filters.order]||orderLabels.new}\n${filterText}\n\n${entries.join('\n\n')||'Обращения не найдены. Измените или сбросьте фильтры.'}`;
 const keys=buttons(bindList(state,actions));
 await panel(ctx,listText,keys);
 await rememberList(u,state);
}
async function filterMenu(ctx,u,state,more=Boolean(state.more)){
 const available=listFields.filter(([key])=>key!=='executor'||u.role==='admin');
 const fields=available.filter(([key])=>more?['place','executor','number','order','rating','deadline'].includes(key):
  ['category','subcategory','group','status','period'].includes(key));
 const pairs=fields.map(([key,title,action])=>[`${state.filters[key]&&!(key==='order'&&state.filters[key]==='new')?'✓ ':''}${title}`,`list:${action}`]);
 if(more)pairs.push(['Назад к фильтрам','list:filters']);
 else pairs.push(['Дополнительные фильтры','list:more'],['Сбросить всё','list:reset']);
 pairs.unshift(state.report?['Применить фильтры','report:summary']:['Применить фильтры','list:back']);
 pairs.push(['Главное меню','menu']);
 const {total}=await listComplaints(u,state.scope,state.filters,0,1,state.report?.basis);
 const active=filterLines(state.filters).filter(line=>u.role==='admin'||!line.startsWith('Исполнитель:'));
 const text=`**${state.report?'Фильтры отчёта':'Фильтры обращений'}**\n${active.join('\n')}\n\nНайдено обращений: ${total}${total?'':'\nПо выбранным параметрам обращений нет.'}`;
 const keyboard=buttons(state.viewToken?bindList(state,pairs):pairs);
 return panel(ctx,text,keyboard);
}
async function saveFilter(ctx,u,state,changes){
 state.filters={...state.filters,...changes};
 state.page=0;
 delete state.entry;
 delete state.placeQuery;
 await rememberList(u,state);
 return filterMenu(ctx,u,state);
}
const cancelList=(d,step)=>cancelInput(d,step);
async function listChoices(ctx,u,state,key,values,page,cmd,choose){
 const current=listFields.find(field=>field[0]===key);
 const pairs=paginatedPairs(values,page,'list:'+cmd,([id,label])=>[`${String(state.filters[key])===String(id)?'✓ ':''}${clip(label,120)}`,`list:${choose}:${id}`],
  'Назад к фильтрам',state.more?'list:more':'list:filters');
 pairs.splice(pairs.length-1,0,['Все / сбросить','list:clear:'+key]);
 const body=`**${current[1]}**\nВыбрано: ${displayFilter(state.filters,key,current[3],current[4])}`;
 const keys=buttons(state.viewToken?bindList(state,pairs):pairs);
 return panel(ctx,body,keys);
}
function periodValues(first,last){
 const start=dayStart(first),end=followingDay(last);
 if(!start||!end||start>=end)return null;
 return {from:start.toISOString(),until:end.toISOString(),period:`${first}–${last}`};
}
async function processListText(ctx,u,state,text){
 const data=state.data;
 if(state.step==='list_lookup'){
  const matches=await searchComplaint(u,text);
  if(matches?.length===1){
   await dialog(u,'list_menu',data);
   return complaintCard(ctx,u,matches[0].id,data);
  }
  const message=!matches?'Введите номер в формате 2026-0010, №2026-0010 или 0010.':matches.length?
   'Найдено несколько обращений. Введите полный регистрационный номер.':'Обращение с таким номером не найдено или недоступно.';
  return panel(ctx,message,buttons([['Повторить поиск','list:lookup'],['Назад к списку','list:back']]));
 }
 if(state.step==='list_start'){
  if(!dayStart(text))return panel(ctx,listPrompts.start,cancelList(data,state.step));
  data.entry=text;
  return promptInput(ctx,u,'list_end',data,'Введите дату окончания периода (ДД.ММ.ГГГГ).');
 }
 if(state.step==='list_end'){
  const values=periodValues(data.entry,text);
  if(!values)return panel(ctx,'Введите дату окончания не раньше даты начала (ДД.ММ.ГГГГ).',cancelList(data,state.step));
  return saveFilter(ctx,u,data,values);
 }
 if(state.step==='list_number'){
  if(!/^\d{4}-\d{4,}$/.test(text))return panel(ctx,listPrompts.number,cancelList(data,state.step));
  return saveFilter(ctx,u,data,{number:text});
 }
 if(state.step==='list_place_input'||state.step==='list_place_choice'){
  const matches=findSettlements(text);
  if(!matches.length)return panel(ctx,missingSettlement,cancelList(data,state.step));
  if(matches.length===1)return saveFilter(ctx,u,data,{place:matches[0].id,placeName:settlementLabel(matches[0])});
  data.placeQuery=text;
  await dialog(u,'list_place_choice',data);
  return panel(ctx,'Найдено несколько населённых пунктов. Выберите нужный.',buttons(paginatedPairs(matches,0,'list:place_page',
   place=>[`${settlementLabel(place)} · ${place.district}`,`list:place:${place.id}`],'Назад к фильтрам','list:filters')));
 }
 return filterMenu(ctx,u,data);
}
async function processListControl(ctx,u,cmd,arg){
 const current=await s.getSession(u);
 if(!current?.step.startsWith('list_'))return panel(ctx,'Откройте список обращений для фильтрации.',mainMenu(u));
 const state=current.data;
 const page=/^\d+$/.test(arg||'')?Math.min(Number(arg),1000000):0;
 if(cmd==='filters'||cmd==='more'){
  delete state.entry;
  delete state.placeQuery;
  state.more=cmd==='more';
  await dialog(u,'list_menu',state);
  return filterMenu(ctx,u,state,cmd==='more');
 }
 if(state.report&&['back','page','report'].includes(cmd)){
  if(current.step!=='list_menu')return panel(ctx,'Завершите или отмените текущее изменение фильтра.');
  return showReport(ctx,u,{...state.report,filters:state.filters});
 }
 if(cmd==='user_back'&&state.userCard&&isStaff(u,'admin'))return management.restoreUser(ctx,u,state.userCard);
 if(cmd==='page'||cmd==='back')return showList(ctx,u,state,cmd==='back'?state.page||0:page);
 if(cmd==='report'&&isStaff(u,'admin'))return showReport(ctx,u,{basis:'received',kind:'summary',source:'filtered',
  filters:{...state.filters},listScope:state.scope});
 if(cmd==='lookup'&&!state.report)
  return promptInput(ctx,u,'list_lookup',state,'Введите регистрационный номер обращения. Например, 2026-0010.',[['Назад к списку','list:back']]);
 if(cmd==='reset'){
  const resetKey=randomUUID();
  await dialog(u,'list_reset_confirm',{...state,resetKey});
  return panel(ctx,'Сбросить все фильтры и вернуться к первой странице?',buttons([
   ['Да, сбросить всё','list:reset_yes:'+resetKey],['Нет, оставить фильтры','list:filters']]));
 }
 if(cmd==='reset_yes'&&current.step==='list_reset_confirm'&&state.resetKey===arg){
  delete state.resetKey;
  state.filters={};
  return saveFilter(ctx,u,state,{});
 }
 if(current.step==='list_reset_confirm')return panel(ctx,'Подтвердите сброс фильтров или вернитесь к настройкам.');
 if(cmd==='clear'&&Object.hasOwn(listDefaultKeys,arg)&&(arg!=='executor'||u.role==='admin')){
  return saveFilter(ctx,u,state,Object.fromEntries(listDefaultKeys[arg].map(k=>[k,null])));
 }
 if(cmd==='status'&&state.report&&(Object.hasOwn(statusGroups,arg)||arg==='overdue'))return filterMenu(ctx,u,state);
 if(Object.hasOwn(listPrompts,cmd)){
  return promptInput(ctx,u,`list_${cmd}`,state,listPrompts[cmd]);
 }
 if(cmd==='period')return panel(ctx,`Период: ${state.filters.period||'За всё время'}`,buttons([
  ...periodChoices('list:period_pick','list:start','list:clear:period'),['Назад к фильтрам','list:filters']]));
 if(cmd==='period_pick'){
  const range=quickPeriod(arg);
  if(range)return saveFilter(ctx,u,state,periodValues(...range));
 }
 if(cmd==='number_menu'||cmd==='place_menu'){
  const place=cmd==='place_menu',key=place?'place':'number';
  return panel(ctx,`Выбрано: ${(place?state.filters.placeName:state.filters.number)||'Не указано'}`,buttons([
   ['Указать значение',place?'list:place_input':'list:number'],['Все / сбросить','list:clear:'+key],['Назад к фильтрам','list:filters']]));
 }
 if(cmd==='place'||cmd==='place_page'){
  if(current.step!=='list_place_choice')return filterMenu(ctx,u,state);
  const matches=findSettlements(state.placeQuery);
  if(cmd==='place_page')return showSettlementChoices(ctx,matches,page,'list','list:filters');
  const place=matches.find(row=>row.id===arg);
  if(place)return saveFilter(ctx,u,state,{place:place.id,placeName:settlementLabel(place)});
 }
 if(cmd==='order')return listChoices(ctx,u,state,'order',Object.entries(orderLabels),0,'order','sort');
 if(cmd==='sort'&&Object.hasOwn(orderLabels,arg))return saveFilter(ctx,u,state,{order:arg});
 const choices={groups:['group',Object.entries(statusGroups).map(([k,v])=>[k,v.label])],
  ratings:['rating',Object.entries(ratingFilters)],deadlines:['deadline',Object.entries(deadlineFilters)]};
 if(Object.hasOwn(choices,cmd)){
  const [key,items]=choices[cmd];
  return listChoices(ctx,u,state,key,items,page,cmd,key);
 }
 if(Object.values(choices).some(([key,items])=>key===cmd&&items.some(([id])=>id===arg)))
  return saveFilter(ctx,u,state,{[cmd]:arg});
 if(cmd==='statuses')return listChoices(ctx,u,state,'status',statusOptions(state.scope)
  .filter(([key])=>!state.report||!Object.hasOwn(statusGroups,key)&&key!=='overdue'),page,'statuses','status');
 if(cmd==='status'&&statusOptions(state.scope).some(([key])=>key===arg))return saveFilter(ctx,u,state,{status:arg});
 if(cmd==='category'||cmd==='subcategory'){
  if(cmd==='subcategory'&&!state.filters.category)return panel(ctx,'Сначала выберите категорию.',buttons([['Выбрать категорию','list:category'],['Назад к фильтрам','list:filters']]));
  const values=await s.categories(cmd==='subcategory'?state.filters.category:null);
  return listChoices(ctx,u,state,cmd,values.map(x=>[x.id,x.name]),page,cmd,'set_'+cmd);
 }
 if((cmd==='set_category'||cmd==='set_subcategory')&&asId(arg)){
  const category=await s.category(arg);
  if(category?.active&&cmd==='set_category'&&!category.parent_id)
   return saveFilter(ctx,u,state,{category:category.id,categoryName:category.name,
    ...(category.id===state.filters.category?{}:{subcategory:null,subcategoryName:null})});
  if(category?.active&&cmd==='set_subcategory'&&category.parent_id===state.filters.category)
   return saveFilter(ctx,u,state,{subcategory:category.id,subcategoryName:category.name});
 }
 if(u.role==='admin'&&cmd==='executors'){
  const values=await s.availableExecutors();
  return listChoices(ctx,u,state,'executor',[['none','Исполнитель не назначен'],['waiting','Ожидают назначения / переназначения'],
   ...values.map(x=>[x.id,x.name])],page,'executors','executor');
 }
 if(u.role==='admin'&&cmd==='executor'){
  const name={none:'Не назначен',waiting:'Ожидают назначения / переназначения'}[arg];
  if(typeof name==='string')return saveFilter(ctx,u,state,{executor:arg,executorName:name});
  const executor=(await s.availableExecutors()).find(item=>item.id===arg);
  if(executor)return saveFilter(ctx,u,state,{executor:executor.id,executorName:executor.name});
 }
 return filterMenu(ctx,u,state);
}

async function adminHome(ctx){return panel(ctx,'⚙️ Управление сервисом',buttons([
 ['📋 Очереди обращений','adm:queues'],
 [['📊 Отчётность','adm:stats'],['📜 Журнал действий','adm:audit:0']],
 [['👥 Пользователи','adm:users'],['Исполнители','adm:executors']],
 [['🗂️ Категории','adm:categories'],['🔀 Маршрутизация','adm:routes']],
 ['⏰ Сроки','adm:deadlines'],['Главное меню','menu']]));}
async function showAdminExecutors(ctx,page=0){
 const all=await s.availableExecutors();
 const rows=all.slice(page*4,page*4+4).map(item=>`${item.name} · ${clip(item.specialization||'Без закреплённых подкатегорий',470)}`);
 const pairs=[];
 if(page)pairs.push(['Назад',`adm:executors:${page-1}`]);
 if(all.length>(page+1)*4)pairs.push(['Далее',`adm:executors:${page+1}`]);
 pairs.push(['Маршрутизация','adm:routes'],['К администрированию','adm:home']);
 return panel(ctx,`**Исполнители**\n${rows.join('\n')||'Активных исполнителей нет.'}`,buttons(pairs));
}
const periodChoices=(prefix,custom,all)=>[['За всё время',all],['Сегодня',prefix+':today'],
 ['Последние 7 дней',prefix+':week'],['Текущий месяц',prefix+':month'],['Предыдущий месяц',prefix+':previous'],['Произвольный период',custom]];
const reportOptions=()=>buttons([...periodChoices('report:pick','report:custom','report:pick:all'),['Назад к отчёту','report:summary']]);
async function showReportPeriod(ctx,u,state){
 await dialog(u,'report_result',state);
 return panel(ctx,`Период: ${state.filters.period||'За всё время'}`,reportOptions());
}
const reportPeriodBack=[['Назад','report:period_back']];

const defaultReport=()=>({basis:'received',kind:'summary',source:'all',filters:{}});
function visibleReportSettings(state){
 const {batch,entry,flowKey,inputPrompt,inputButtons,...preferences}=state;
 const scope=state.scope||state.listScope;
 return {...preferences,scope:isListScope(scope)?scope:'all',filters:state.filters||{}};
}
const reportSource=scope=>scope==='all'?'Все обращения':listLabels[scope]||'Все обращения';
async function rememberReport(u,state){
 await db.query(`INSERT INTO complaint_list_preferences(user_id,scope,filters,page) VALUES($1,'report',$2,0)
  ON CONFLICT(user_id,scope) DO UPDATE SET filters=EXCLUDED.filters`,[u.id,state]);
}
async function adminStats(ctx,u,openFiles=false){
 const saved=await db.one("SELECT filters FROM complaint_list_preferences WHERE user_id=$1 AND scope='report'",[u.id]);
 const state=visibleReportSettings({...defaultReport(),...saved?.filters});
 return openFiles?reportPicker(ctx,u,state,{key:randomUUID(),selected:[]}):showReport(ctx,u,state);
}
async function showReport(ctx,u,state){
 state=visibleReportSettings(state);
 const {filters,basis,scope}=state;
 const {total}=await listComplaints(u,scope,filters,0,1,basis);
 await rememberReport(u,state);
 await dialog(u,'report_result',state);
 const active=filterLines(filters,{active:true,period:false}).filter(line=>!line.startsWith('Сортировка:'));
 const text=['**Отчётность**','Источник выборки: '+reportSource(scope),
  'Период: '+(filters.period||'За всё время'),'Основание периода: '+dateBases[basis],
  active.length?'Активные фильтры: '+active.join('; '):'Активные фильтры: отсутствуют',
  'Найдено обращений: '+total].join('\n');
 return panel(ctx,text,buttons([
  ['📄 Сформировать файлы','report:files'],
  [['Настроить фильтры','report:filters'],['Выбрать период','report:period']],
  [['Основание периода','report:bases'],['Источник выборки','report:sources']],
  [['Статистика','report:statistics'],['Разбивки','report:groups']],
  ['Назад',state.listScope?'report:list':'adm:home']]));
}
const reportJobs=new Map(),failedReports=new Map();
async function authorizeReport(u){
 const fresh=await s.findUser(u.max_id);
 if(!isStaff(fresh,'admin'))throw new Error('Выгрузка доступна только активному администратору.');
 return fresh;
}
async function reportSnapshot(u,state){
 const actor=await authorizeReport(u);
 const settings=visibleReportSettings(state);
 const formedAt=new Date();
 const reportId=randomUUID().split('-')[0];
 const report=await periodReport(actor,settings);
 const metadata={period:settings.filters.period||'За всё время',basis:settings.basis,
  selection:filterLines(settings.filters,{active:true,period:false}),source:reportSource(settings.scope),
  photos:state.photos,formedAt,reportId};
 return {report,metadata,settings};
}
async function deliverReport(u,ctx,type,content,index,total,snapshot){
 await authorizeReport(u);
 const {title,format}=reportTypes[type];
 const name=reportFilename(type,snapshot.metadata,index,total);
 const text=title+' готов'+(total>1?` · часть ${index+1} из ${total}`:'.');
 if(local){
  const key=await saveLocalFile(content,format);
  await authorizeReport(u);
  return msg(ctx,text,undefined,[localFileAttachment(key,'file',name)],false);
 }
 const attachment=await uploadMaxFile(bot.api,content,name,format==='pdf'?'application/pdf':'text/csv; charset=utf-8');
 return sendMaxAttachment(async value=>{
  await authorizeReport(u);
  return msg(ctx,text,undefined,[value],false);
 },attachment);
}
async function executeReport(ctx,u,snapshot,items,progress){
 const {report,metadata,settings}=snapshot;
 return runReportBatch({items,
  build:async type=>{await authorizeReport(u);return buildReportFiles(report,type,metadata,async missing=>{
   await s.audit(u,'report_attachment_unavailable','complaints',missing.complaintId,{attachment_id:missing.attachmentId});
  });},
  deliver:(...args)=>deliverReport(u,ctx,...args,snapshot),
  onProgress:async type=>{
   if(progress&&reportTypes[type].format==='pdf')await msg(ctx,`Формируется ${reportTypes[type].title}. Обращений: ${report.total}.`,undefined,[],false);
  },
  onError:async(type,stage,error)=>{
   console.warn('Отчёт завершился ошибкой:',type,stage,error.code||error.name);
   await s.audit(u,'report_export_failed','complaints',null,{type,stage,reportId:metadata.reportId});
  }
 });
}
async function finishReport(ctx,u,snapshot,result){
 await authorizeReport(u);
 const {report,metadata,settings}=snapshot;
 await s.audit(u,'report_export','complaints',null,{period:metadata.period,basis:metadata.basis,scope:settings.scope,
  filters:settings.filters,complaints:report.total,reportId:metadata.reportId,completed:result.completed,failed:result.failed});
 const key=String(u.id);
 if(result.failed.length){
  failedReports.delete(key);
  if(failedReports.size>=20)failedReports.delete(failedReports.keys().next().value);
  failedReports.set(key,{snapshot,items:result.failed});
 }else failedReports.delete(key);
 const text=`Формирование завершено.\nВыполнено форматов: ${result.completed.length} из ${result.completed.length+result.failed.length}.\nОтправлено файлов: ${result.delivered}.`+
  (result.failed.length?'\nСбой: '+result.failed.map(item=>reportTypes[item.type].title+' ('+(item.stage==='delivery'?'доставка':'формирование')+')').join(', ')+'.':'');
 return msg(ctx,text,buttons([...(result.failed.length?[['Повторить неудачные','report:retry:'+metadata.reportId]]:[]),
  ['Сформировать ещё файлы','report:reopen:files'],['Изменить параметры','report:reopen']]));
}
function launchBatch(ctx,u,snapshot,items){
 const key=String(u.id);
 if(reportJobs.has(key))return msg(ctx,'Ваш отчёт уже формируется.');
 const task=Promise.resolve().then(async()=>{
  const result=await executeReport(ctx,u,snapshot,items,true);
  await finishReport(ctx,u,snapshot,result);
 }).catch(error=>console.error('Пакет отчётов:',error.code||error.name)).finally(()=>reportJobs.delete(key));
 reportJobs.set(key,task);
}
async function exportReport(ctx,u,state,format,stats=false){
 const key=String(u.id);
 if(reportJobs.has(key))return msg(ctx,'Ваш отчёт уже формируется.');
 const snapshot=await reportSnapshot(u,state);
 const type=stats?'statistics':state.kind+'-'+format;
 const result=await executeReport(ctx,u,snapshot,[{type}],false);
 return finishReport(ctx,u,snapshot,result);
}
async function reportPicker(ctx,u,state,batch){
 const keys=Object.keys(reportTypes),selected=batch.selected;
 const actions=keys.map(type=>[(selected.includes(type)?'✓ ':'')+reportTypes[type].title,`report:toggle:${type}:${batch.key}`]);
 actions.push([selected.length===keys.length?'Снять выбор':'Выбрать все',`report:toggle:all:${batch.key}`]);
 if(selected.includes('detail-pdf'))actions.push(['Фотографии: '+(state.photos===false?'выключены':'включены'),`report:toggle:photos:${batch.key}`]);
 actions.push([`Сформировать выбранные (${selected.length})`,'report:generate:'+batch.key],
  ['О форматах','report:formats:'+batch.key],['Назад','report:summary']);
 const text=`**Выберите необходимые отчёты**\nИсточник: ${reportSource(state.scope)}. Выбрано: ${selected.length}.`;
 await panel(ctx,text,buttons(actions));
 return dialog(u,'report_result',{...state,batch});
}
async function processReportControl(ctx,u,cmd,arg,arg2){
 if(!isStaff(u,'admin'))return panel(ctx,'Доступ только администратору.');
 const current=await s.getSession(u);
 if(current?.data?.report&&current.step.startsWith('list_')){
  if(cmd==='summary'&&!['list_start','list_end','list_number','list_place_input','list_place_choice','list_reset_confirm'].includes(current.step))
   return showReport(ctx,u,{...current.data.report,filters:current.data.filters});
  return panel(ctx,'Сначала завершите настройку фильтра или отмените ввод.');
 }
 if(!current?.step.startsWith('report_'))return panel(ctx,'Откройте раздел «Отчёты и статистика».',mainMenu(u));
 const {entry,batch,...raw}=current.data;
 const state=visibleReportSettings(raw);
 if(cmd==='period_back'){
  if(current.step==='report_end')return promptInput(ctx,u,'report_start',state,
   `Введите дату начала отчётного периода (ДД.ММ.ГГГГ). Ранее введено: ${entry}.`,reportPeriodBack);
  return showReportPeriod(ctx,u,state);
 }
 if(cmd==='filters'&&current.step==='report_result'){
  const filter={scope:state.scope,report:state,filters:{...state.filters}};
  await dialog(u,'list_menu',filter);
  return filterMenu(ctx,u,filter);
 }
 if((cmd==='cancel'||cmd==='summary')&&['report_end','report_start'].includes(current.step))return handleOperation(ctx,u,'ask',current.data.flowKey);
 if(cmd==='cancel'||cmd==='summary')return showReport(ctx,u,state);
 if(current.step!=='report_result')return panel(ctx,'Сначала закончите ввод дат или отмените его.',cancelInput(current.data,current.step));
 if(cmd==='files')return reportPicker(ctx,u,state,{key:randomUUID(),selected:[]});
 if(cmd==='picker'&&batch?.key===arg){
  batch.confirmed=false;
  batch.key=randomUUID();
  return reportPicker(ctx,u,state,batch);
 }
 if(cmd==='formats'&&batch?.key===arg)return panel(ctx,[
  '**Форматы отчётов**',
  'Сводный PDF — статистика и краткий реестр без фотографий.',
  'Подробный PDF — карточки обращений, ответы и фотографии.',
  'Сводный CSV реестра — краткая таблица всех выбранных обращений.',
  'Подробный CSV реестра — таблица с описаниями и ответами.',
  'CSV статистики — числовые показатели и разбивки.'
 ].join('\n\n'),buttons([['Назад','report:picker:'+batch.key]]));
 if(cmd==='toggle'&&batch?.key===arg2){
  if(arg==='all')batch.selected=batch.selected.length===Object.keys(reportTypes).length?[]:Object.keys(reportTypes);
  else if(arg==='photos'&&batch.selected.includes('detail-pdf')){
   state.photos=state.photos===false;
   await rememberReport(u,state);
  }else if(Object.hasOwn(reportTypes,arg)){
   batch.selected=batch.selected.includes(arg)?batch.selected.filter(type=>type!==arg):[...batch.selected,arg];
  }
  batch.confirmed=false;
  batch.key=randomUUID();
  return reportPicker(ctx,u,state,batch);
 }
 if(cmd==='generate'||cmd==='generate_yes'){
  if(batch?.key!==arg||cmd==='generate_yes'&&!batch.confirmed)return panel(ctx,'Выбор файлов устарел. Откройте формирование заново.');
  if(!batch.selected.length)return panel(ctx,'Выберите хотя бы один формат.',buttons([['К выбору файлов','report:picker:'+batch.key]]));
  if(reportJobs.has(String(u.id)))return panel(ctx,'Ваш отчёт уже формируется.');
  const snapshot=await reportSnapshot(u,state);
  if(cmd==='generate'&&(batch.selected.length>=3||snapshot.report.total>=100&&batch.selected.some(type=>type.endsWith('-pdf')))){
   batch.confirmed=true;
   batch.key=randomUUID();
   await dialog(u,'report_result',{...state,batch});
   return panel(ctx,`Будет сформировано видов отчётов: ${batch.selected.length}.\nОбращений в выборке: ${snapshot.report.total}.\nФотографии в подробном PDF: ${state.photos===false?'выключены':'включены'}.`,
    buttons([['Подтвердить формирование','report:generate_yes:'+batch.key],['Назад к выбору','report:picker:'+batch.key]]));
  }
  await dialog(u,'report_result',state);
  await msg(ctx,`Отчёт поставлен в очередь. Обращений: ${snapshot.report.total}.`,undefined,[],false);
  return launchBatch(ctx,u,snapshot,batch.selected.map(type=>({type})));
 }
 if(cmd==='retry'){
  const previous=failedReports.get(String(u.id));
  if(!previous||arg!==previous.snapshot.metadata.reportId)return panel(ctx,'Этот пакет уже недоступен для повтора.');
  if(reportJobs.has(String(u.id)))return panel(ctx,'Ваш отчёт уже формируется.');
  failedReports.delete(String(u.id));
  return launchBatch(ctx,u,previous.snapshot,previous.items);
 }
 if(cmd==='list'&&state.listScope)return openList(ctx,u,state.listScope);
 if(cmd==='period')return showReportPeriod(ctx,u,state);
 const range=quickPeriod(cmd==='pick'?arg:cmd);
 if(range||cmd==='pick'&&arg==='all'){
  const selection=range?periodValues(...range):{from:null,until:null,period:null};
  return showReport(ctx,u,{...state,filters:{...state.filters,...selection}});
 }
 if(cmd==='custom'){
  return promptInput(ctx,u,'report_start',state,'Введите дату начала отчётного периода (ДД.ММ.ГГГГ).',reportPeriodBack);
 }

 if(cmd==='options')return panel(ctx,'**Параметры отчёта**',buttons([
  ['Период','report:period'],['Основание периода','report:bases'],['Выборка обращений','report:sources'],['К отчёту','report:summary']]));
 if(cmd==='bases')return panel(ctx,'Выберите основание периода.',buttons([
  ...Object.entries(dateBases).map(([key,label])=>[`${key===state.basis?'✓ ':''}${label}`,`report:basis:${key}`]),['К отчёту','report:summary']]));
 if(cmd==='basis'&&Object.hasOwn(dateBases,arg))return showReport(ctx,u,{...state,basis:arg});
 if(cmd==='sources')return panel(ctx,'Выберите источник выборки.',buttons([
  ...['all','moderation','active','completed','answers','overdue','waiting','no_executor'].map(scope=>
   [(state.scope===scope?'✓ ':'')+reportSource(scope),'report:source:'+scope]),['К отчёту','report:summary']]));
 if(cmd==='source'&&['all','moderation','active','completed','answers','overdue','waiting','no_executor'].includes(arg))
  return showReport(ctx,u,{...state,scope:arg});
 if(cmd==='photos'&&state.kind==='detail')return showReport(ctx,u,{...state,photos:state.photos===false});
 if(cmd==='types')return panel(ctx,'Выберите вид отчёта.\n\nСводный — статистика и краткий перечень выбранных обращений: номера, категории, статусы, исполнители, сроки, результаты и оценки. Фотографии доступны в подробном отчёте.\n\nПодробный — статистика и полные карточки с адресами, описаниями, уточнениями, фотографиями, ответами, причинами отклонения и оценками.',buttons([
  [state.kind==='summary'?'✓ Сводный':'Сводный','report:type:summary'],
  [state.kind==='detail'?'✓ Подробный':'Подробный','report:type:detail'],['К отчёту','report:summary']]));
 if(cmd==='type'&&['summary','detail'].includes(arg))return showReport(ctx,u,{...state,kind:arg});
 if(cmd==='csv')return exportReport(ctx,u,state,'csv',true);
 if(cmd==='file'&&['pdf','csv'].includes(arg))return exportReport(ctx,u,state,arg);
 if(cmd==='statistics'){
  const result=await periodReport(u,state);
  return panel(ctx,['**Статистика обращений**',...result.metrics.map(([label,value])=>label+': '+value),'',timeExplanation].join('\n'),
   buttons([['Разбивки','report:groups'],['Назад','report:summary']]));
 }
 if(cmd==='groups'){
  const keys=Object.entries(reportGroups);
  return panel(ctx,'Выберите разбивку отчёта.',buttons(paginatedPairs(keys,asId(arg)||0,'report:groups',
   ([key,title])=>[title,`report:group:${key}:0`],'К отчёту','report:summary')));
 }
 if(cmd==='group'&&Object.hasOwn(reportGroups,arg)){
  const report=await periodReport(u,visibleReportSettings(state));
  const rows=report.groups[arg];
  const page=/^\d+$/.test(arg2||'')?Number(arg2):0;
  const size=/^(ratings|time)_/.test(arg)?4:12;
  const from=page*size;
  const values=rows.slice(from,from+size).map(([label,count,feedback])=>arg.startsWith('time_')?
   `**${clip(label,150)}**\n${timeIndicators.map(([name,key])=>`${name}: ${timeValue(feedback,key)}`).join('\n')}`:
   feedback?
   `**${clip(label,150)}**\n${feedbackIndicators.map(([name,key,unit])=>`${name}: ${feedback[key]===null?'Недостаточно данных':feedback[key]+(unit==='%'?'%':'')}`).join('\n')}`:
   `${clip(label,190)}: ${count}`);
  const pairs=[];
  if(page>0)pairs.push(['Назад',`report:group:${arg}:${page-1}`]);
  if(from+size<rows.length)pairs.push(['Далее',`report:group:${arg}:${page+1}`]);
  pairs.push(['К разбивкам','report:groups']);
  return panel(ctx,`**${reportGroups[arg]}**\n${values.join('\n')||'Нет данных'}`,buttons(pairs));
 }
 return showReport(ctx,u,state);
}

async function showAudit(ctx,requested=0){
 const {rows,total,page,pages}=await auditPage(requested);
 const heading=`**Журнал действий**\nЗаписей: ${total} · Страница ${page+1} из ${pages}\nПорядок: от новых к старым.`;
 const paging=[];
 if(page>0)paging.push(['← Более новые',`adm:audit_page:${page-1}`]);
 if(page+1<pages)paging.push(['Более старые →',`adm:audit_page:${page+1}`]);
 const keyboard=buttons([...(paging.length?[paging]:[]),['Назад','adm:home'],['Главное меню','menu']]);
 const text=heading+'\n\n'+(rows.map(formatAuditEvent).join('\n\n')||'Записей пока нет.');
 return panel(ctx,text,keyboard);
}
const management=adminManagement({send:panel,buttons,openAssignments:(ctx,u,state)=>
 showList(ctx,u,{scope:'active',filters:{executor:state.id,executorName:'Выбранный исполнитель'},userCard:state},0)});
async function showRoutes(ctx,page=0){
 const cats=await s.categories();return panel(ctx,'🔀 Выберите категорию для настройки маршрута:',buttons(paginatedPairs(cats,page,'adm:routes_page',c=>[c.name,`adm:rparent:${c.id}`],'⚙️ Назад','adm:home')));
}
bot.command('start',run((ctx,u)=>requestMenu(ctx,u)));
bot.on('bot_started',run((ctx,u)=>requestMenu(ctx,u)));
bot.command('menu',run((ctx,u)=>requestMenu(ctx,u)));
bot.command('status',run(async(ctx,u)=>isPending(await s.getSession(u))?requestMenu(ctx,u):openList(ctx,u)));
bot.command('stats',run(async(ctx,u)=>isStaff(u,'admin')?(isPending(await s.getSession(u))?requestMenu(ctx,u):adminStats(ctx,u)):msg(ctx,'Доступ запрещён.')));

bot.on('message_created',run(async(ctx,u)=>{
 const rawText=ctx.message?.body?.text||'';
 const text=rawText.trim();
 if(/^\/\w+(?:\s|$)/.test(text))return; // handled by bot.command
 const state=await s.getSession(u);const step=state?.step||'';const d=state?.data||{};
 if(step.startsWith('nav_'))return menuExitPrompt(ctx,state);
 const att=(ctx.message?.body?.attachments||[]).filter(a=>['image','video'].includes(a.type));
 if(step==='op_confirm')return msg(ctx,d.prompt,operationButtons(d));
 if(step==='manage_input')return management.onText(ctx,u,state,text);
 const retry=message=>(step==='p_email'?panel:msg)(ctx,message,d.flowKey?cancelInput(d,step,d.inputButtons):undefined);
 if(step.startsWith('list_'))return processListText(ctx,u,state,text);
 if((step.startsWith('a_')||step.startsWith('report_'))&&!isStaff(u,'admin'))return showMenu(ctx,u,'Доступ запрещён.');
 if(step.startsWith('m_')&&!isStaff(u,'admin','moderator'))return showMenu(ctx,u,'Доступ запрещён.');
 if(step.startsWith('e_')&&!isStaff(u,'admin','executor'))return showMenu(ctx,u,'Доступ запрещён.');
 if(/^(p_|c_|cit_)/.test(step)&&u.role!=='citizen')return showMenu(ctx,u,'Доступ запрещён.');
 if(step==='report_start'){
  if(!dayStart(text))return retry('Введите существующую дату начала (ДД.ММ.ГГГГ).');
  return promptInput(ctx,u,'report_end',{...d,entry:text},'Введите дату окончания отчётного периода (ДД.ММ.ГГГГ).',reportPeriodBack);
 }
 if(step==='report_end'){
  const {entry,flowKey,inputPrompt,inputButtons,...state}=d;
  const values=periodValues(entry,text);
  if(!values)return retry('Дата окончания должна быть не раньше даты начала (ДД.ММ.ГГГГ).');
  return showReport(ctx,u,{...state,filters:{...state.filters,...values}});
 }
 if(step==='p_name') {
  const name=normalizeName(text);
  if(!name)return retry(`Проверьте правильность введённых данных. ${namePrompt}. Например: Иванов Иван Иванович.`);
  return saveProfileField(ctx,u,'full_name',name);
 }
 if(step==='p_address')return askResidence(ctx,u,'region',d);
 if(/^p_(?:region|settlement)(?:_|$)/.test(step))
  return confirmResidenceInput(ctx,u,step.startsWith('p_region')?'region':'settlement',d,text.replace(/\s+/gu,' '));
 if(step==='p_street'){
  if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
  const addressPart=text.replace(/\s+/gu,' ');
  if(!/\p{L}/u.test(addressPart)||addressPart.length>160)return retry('Введите название длиной до 160 символов.');
  return saveProfileField(ctx,u,'address',[d.region,d.settlement,addressPart].join(', '));
 }
 if(step==='p_phone' && ctx.contactInfo?.tel){
  const phone=normalizePhone(ctx.contactInfo.tel);
  if(!phone)return retry(`Телефон из MAX имеет неверный формат. ${phonePrompt}`);
  return promptInput(ctx,u,'p_phone_confirm',{...d,phone},`Это ваш номер телефона ${phone}?`,
   [['Да','p:phone_yes'],['Ввести другой','p:phone_no']]);
 }
 if(step==='p_phone') {const phone=normalizePhone(text);return phone?saveProfileField(ctx,u,'phone',phone):retry(`Неверный номер. ${phonePrompt}`);}
 if(step==='p_email'){
  const error=emailError(rawText);
  if(error==='characters')return retry('**В адресе электронной почты есть недопустимые символы.**\n\nИспользуйте латинские буквы (английскую раскладку), цифры и допустимые специальные символы.\n\n'+emailExample+'\n\nВведите электронную почту повторно.');
  if(error)return retry('Проверьте адрес электронной почты. Он должен содержать имя пользователя, символ @ и домен.\n\n'+emailExample);
  return saveProfileField(ctx,u,'email',trimEmail(rawText));
 }
 if(step.startsWith('c_'))return citizenDraft.onText(ctx,u,state,text,att);
 if(step==='m_reject'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(text.length<3)return retry('Причина должна содержать не менее 3 символов.');
  await s.rejectComplaint(d.id,u,text);
  if(d.resume)await dialog(u,'list_menu',d.resume);
  else await s.clearSession(u);
  return msg(ctx,'Обращение отклонено.',buttons([['Открыть обращение','view:'+d.id],['К очереди модерации','mod:queue']]));
 }
 if(step==='m_info'||step==='e_info') {if(text.length<5)return retry('Напишите, что именно требуется уточнить.');await s.requestInfo(d.id,u,text,d.assignment);return showMenu(ctx,u,'Запрос отправлен гражданину.');}
 if(step==='m_return') {if(text.length<5)return retry('Введите комментарий для доработки.');await s.returnAnswer(d.id,u,text,d.responseId||'legacy');return showMenu(ctx,u,'Ответ возвращён исполнителю.');}
 if(step==='cit_info'){
  if(text.length<3||text.length>3500)return retry('Напишите пояснение от 3 до 3500 символов.');
  const fileKey=randomUUID();
  return promptInput(ctx,u,'cit_info_files',{...d,text,fileKey,attachments:d.attachments||[]},
   'Добавьте до 5 фотографий или видео либо отправьте уточнение без вложений.',
   [['Отправить уточнение','cit_media:send:'+fileKey],['Назад к тексту','cit_media:edit:'+fileKey]]);
 }
 if(step==='cit_info_files'){
  if(!att.length)return retry('Прикрепите вложения или нажмите «Отправить уточнение».');
  if((d.attachments||[]).length+att.length>5)return retry('К уточнению можно приложить не более пяти вложений.');
  d.attachments=[...(d.attachments||[]),...att];
  await dialog(u,step,d);
  return retry('Вложений к уточнению: '+d.attachments.length);
 }
 if(step==='cit_rating') {
  if(!text||text.length>1000)return retry('Введите комментарий до 1000 символов или пропустите его.');
  return saveRating(ctx,u,d.id,'unsatisfied',text);
 }
 if(step==='e_answer'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(text.length<5||text.length>3500)return answerPrompt(ctx,d);
  d.answer=text;
  d.attachments||=[];
  await dialog(u,'e_files',d);
  return answerPreview(ctx,d,'Можно приложить до пяти фотографий или видео.');
 }
 if(step==='e_files'){
  if(!d.key){d.key=randomUUID();await dialog(u,step,d);}
  if(!att.length)return answerPreview(ctx,d,'Пришлите файлы или отправьте ответ на согласование.');
  if(d.attachments.length+att.length>5)return answerPreview(ctx,d,'Лимит — 5 файлов.');
  d.attachments.push(...att.map(a=>({type:a.type,payload:a.payload})));
  await dialog(u,'e_files',d);
  return answerPreview(ctx,d);
 }
 if(step==='e_decline'){if(text.length<5)return retry('Укажите причину отказа от исполнения.');await s.declineComplaint(d.id,u,text,d.assignment);return showMenu(ctx,u,'Обращение возвращено администратору.');}
 if(step==='a_role_target') {const [target,role]=text.split(/\s+/);if(!(/^(\d+|@?[a-zA-Z0-9_.]{3,64})$/.test(target))||!['citizen','moderator','executor','admin'].includes(role))return retry('Формат: MAX_ID роль\nРоли: citizen, moderator, executor, admin');let person;
 if(/^\d+$/.test(target)){
  person=await s.findUser(target);
 }else{
  person=await db.one('SELECT * FROM users WHERE lower(username)=lower($1)',[target.replace(/^@/,'')]);
  if(!person)return retry('Пользователь с таким никнеймом ещё не открывал бот. Укажите числовой MAX ID.');
 }
 return management.confirmRole(ctx,u,person,role,target);}
 if(step==='a_block') {const [target,flag]=text.split(/\s+/);if(!/^\d+$/.test(target)||!['0','1'].includes(flag))return retry('Формат: MAX_ID 0 (заблокировать) или MAX_ID 1 (разблокировать)');const person=await s.findUser(target);if(!person)return retry('Пользователь не найден');if(Number(person.id)===Number(u.id)&&flag==='0')return retry('Нельзя заблокировать себя');return management.confirmBlock(ctx,u,person,flag==='1');}
 if(step==='a_route_exec') {if(!/^\d+$/.test(text))return retry('Введите числовой MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))return retry('Этот MAX ID не принадлежит активному исполнителю');await db.query('INSERT INTO routing(subcategory_id,executor_id) VALUES($1,$2) ON CONFLICT(subcategory_id,executor_id) DO UPDATE SET active=true',[d.subcategory_id,person.id]);await s.audit(u,'route_added','routing',d.subcategory_id,{executor_id:person.id});return showMenu(ctx,u,'Маршрутизация настроена.');}
 if(step==='a_reassign') {if(!/^\d+$/.test(text))return retry('Введите MAX ID исполнителя.');const person=await s.findUser(text);if(!person||!isStaff(person,'executor'))return retry('Исполнитель не найден или роль не назначена');await s.assignComplaint(d.id,person,u);return showMenu(ctx,u,'Обращение назначено.');}
 if(step==='a_cadd') {if(text.length<3||text.length>150)return retry('Название: 3–150 символов.');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,NULL)',[text]);await s.audit(u,'category_created','categories',null,{name:text});return showMenu(ctx,u,'Категория добавлена.');}
 if(step==='a_sadd') {const [parent,...rest]=text.split(/\s+/),name=rest.join(' ');const cat=await s.category(parent);if(!cat||cat.parent_id!==null||name.length<3)return retry('Формат: ID_категории название подкатегории');await db.query('INSERT INTO categories(name,parent_id) VALUES($1,$2)',[name,cat.id]);await s.audit(u,'subcategory_created','categories',null,{parent:cat.id,name});return showMenu(ctx,u,'Подкатегория добавлена.');}
 if(step==='a_crename') {const [id,...rest]=text.split(/\s+/),name=rest.join(' ');if(!asId(id)||name.length<3)return retry('Формат: ID новое название');await db.query('UPDATE categories SET name=$1 WHERE id=$2',[name,id]);await s.audit(u,'category_renamed','categories',id,{name});return showMenu(ctx,u,'Название обновлено.');}
 if(step==='a_ctoggle') {if(!asId(text))return retry('Введите ID категории.');await db.query('UPDATE categories SET active=NOT active WHERE id=$1',[text]);await s.audit(u,'category_toggled','categories',text);return showMenu(ctx,u,'Видимость обновлена.');}
 if(step==='a_deadline') {const days=Number(text);if(!Number.isInteger(days)||days<1||days>365)return retry('Укажите целое число дней от 1 до 365.');await db.query("UPDATE settings SET value=$1 WHERE key='response_days'",[String(days)]);await s.audit(u,'deadline_updated','settings',null,{response_days:days});return showMenu(ctx,u,'Срок ответа изменён для новых обращений.');}
 if(step==='a_reaction') {const hrs=Number(text);if(!Number.isInteger(hrs)||hrs<1||hrs>720)return retry('Укажите число часов от 1 до 720.');await db.query("UPDATE settings SET value=$1 WHERE key='reaction_hours'",[String(hrs)]);await s.audit(u,'reaction_deadline_updated','settings',null,{reaction_hours:hrs});return showMenu(ctx,u,'Срок первой реакции изменён.');}
 if(step==='m_date'){
  const parts=text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const day=parts&&[parts[3],parts[2],parts[1]].join('.');
  if(!day||!dayStart(day))return retry('Введите существующую дату ГГГГ-ММ-ДД.');
  const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND created_at>=$1 AND created_at<$2 LIMIT 6",[dayStart(day),followingDay(day)]);
  await s.clearSession(u);
  return msg(ctx,'📅 Обращения за '+text+':',buttons([...rows.map(r=>[r.reg_number,`view:${r.id}`]),['🛡️ К очереди','mod:queue']]));
 }
 return msg(ctx,'Откройте меню для выбора действия.',mainMenu(u));
}));
async function handleCallback(ctx,u,raw=ctx.callback?.payload){
 const [payload,viewToken]=String(raw||'').split('~',2);const parts=payload.split(':');const [root,cmd,arg,arg2]=parts;
 // NOTE: Never use callbacks as authorization. Check current persisted role and ownership here.
 if(payload==='menu')return requestMenu(ctx,u);
 if(root==='nav')return handleMenuExit(ctx,u,cmd,arg);
 if(root==='draft')return handleDraft(ctx,u,cmd,arg);
 const currentView=await s.getSession(u);
 if(currentView?.step.startsWith('nav_'))return menuExitPrompt(ctx,currentView);
 if(viewToken&&currentView?.data?.viewToken!==viewToken)return msg(ctx,'Кнопка относится к предыдущему списку.');
 const list=viewToken&&currentView?.step==='list_menu'?currentView.data:undefined;
 const target=['view','history','versions'].includes(root)?asId(cmd):
  ['cit','mod','ex'].includes(root)||root==='adm'&&['reassign','history'].includes(cmd)?asId(arg):null;
 if(target&&isPending(currentView)&&String(currentView.data.id)!==String(target))return requestMenu(ctx,u,raw);
 if(!callbackKeepsOperation(currentView,root,cmd))return requestMenu(ctx,u);
 if(draftKey(currentView)&&!['c','e','view','history'].includes(root)&&
    !(root==='ex'&&cmd==='answer')&&payload!=='new')
  return requestMenu(ctx,u,target?raw:undefined);
 if(root==='p'&&cmd?.startsWith('residence_')&&u.role==='citizen'&&u.consent_at)
  return residenceControl(ctx,u,currentView,cmd,arg,arg2);
 if(payload==='p:skip_street'&&u.role==='citizen'&&u.consent_at){
  if(currentView?.step!=='p_street')return msg(ctx,'Этот шаг уже завершён.');
  const d=currentView.data;
  if(!d.regionConfirmed||!isResidenceRegion(d.region))return askResidence(ctx,u,'region',d);
  return saveProfileField(ctx,u,'address',[d.region,d.settlement].join(', '));
 }
 if(root==='p' && ['phone_yes','phone_no'].includes(cmd)){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const state=await s.getSession(u);
  if(state?.step!=='p_phone_confirm')return msg(ctx,'Подтверждение устарело.');
  if(cmd==='phone_no')return showProfileStep(ctx,u,'p_phone',state.data,'Введите другой номер телефона:');
  const phone=normalizePhone(state.data.phone);
  if(!phone)return showProfileStep(ctx,u,'p_phone',state.data,phonePrompt);
  return saveProfileField(ctx,u,'phone',phone);
 }
 if(root==='p'&&['address_back','region_back'].includes(cmd)&&u.role==='citizen'){
  if(cmd==='address_back'&&currentView?.step==='p_street')
   return askResidence(ctx,u,currentView.data.regionConfirmed?'settlement':'region',currentView.data);
  if(cmd==='region_back'&&currentView?.step.startsWith('p_settlement'))
   return askResidence(ctx,u,'region',currentView.data);
  return msg(ctx,'Кнопка устарела.');
 }
 if(root==='p'&&cmd==='previous'&&u.role==='citizen'&&profileBack[currentView?.step]?.[1]===payload){
  const [step,prompt]={name:['p_name',namePrompt],address:['p_region',regionPrompt],phone:['p_phone',phonePrompt]}[arg];
  if(step==='p_region')return askResidence(ctx,u,'region',currentView.data);
  return showProfileStep(ctx,u,step,currentView.data,prompt);
 }
 if(root==='consent'){
  if(u.role!=='citizen')return showMenu(ctx,u);
  if(cmd==='no')return msg(ctx,'Без согласия обработка обращений невозможна. Чтобы изменить решение, используйте /start.');
  if(cmd==='yes'){await s.updatePersonal(u,{consent_at:new Date()});await msg(ctx,'✅ Согласие получено.');return ensureCitizenProfile(ctx,await s.findUser(u.max_id)).then(ok=>ok&&showMenu(ctx,u));}
 }
 if(u.role==='citizen'&&!u.consent_at)return showMenu(ctx,u);
 if(root==='op')return handleOperation(ctx,u,cmd,arg);
 if(root==='list')return processListControl(ctx,u,cmd,arg);
 if(root==='report')return cmd==='reopen'&&isStaff(u,'admin')?adminStats(ctx,u,arg==='files'):processReportControl(ctx,u,cmd,arg,arg2);
 if(root==='manage')return management.handle(ctx,u,cmd,arg,arg2);
 if(payload==='profile'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  return showCitizenProfile(ctx,u);
 }
 if(root==='p'&&['edit_address','edit_email','keep_profile'].includes(cmd)&&u.role==='citizen'){
  if(cmd==='keep_profile'){
   if(!currentView?.step.startsWith('p_')||!currentView.data.profileField)return msg(ctx,'Эта кнопка устарела.');
   await s.clearSession(u);
   return showCitizenProfile(ctx,u);
  }
  if(isPending(currentView))return requestMenu(ctx,u);
  if(cmd==='edit_address')return askResidence(ctx,u,'region',{profileField:'address'},
   u.address?'Сейчас указан адрес: '+u.address:'');
  return showProfileStep(ctx,u,'p_email',{profileField:'email'},
   [u.email?'Сейчас указана почта: '+u.email:'',emailPrompt].filter(Boolean).join('\n\n'));
 }
 if(payload==='p:reset'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const state=await s.getSession(u);
  if(state?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,state);
  return ensureCitizenProfile(ctx,u,Object.fromEntries(profileFields.map(field=>[field,null])));
 }
 if(payload==='new'){if(u.role!=='citizen')return msg(ctx,'Только для граждан.');return beginComplaint(ctx,u);}
 if(root==='mine'){if(u.role!=='citizen')return msg(ctx,'Недоступно.');return openList(ctx,u,'all',cmd==='page'?Number(arg)||0:0);}
 if(root==='view'){
  if(!asId(cmd))return;
  const state=await s.getSession(u);
  if(state?.step==='a_assign'&&String(state.data.id)===String(cmd))return restoreComplaint(ctx,u,state.data);
  return complaintCard(ctx,u,Number(cmd),list);
 }
 if(root==='history'&&asId(cmd))return showComplaintHistory(ctx,u,cmd,list);
 if(root==='versions'&&asId(cmd))return showVersions(ctx,u,cmd,asId(arg)||0,list);
 if(root==='c'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  return citizenDraft.onClick(ctx,u,await s.getSession(u),cmd,arg,arg2);
 }
 if(root==='rate'){
  const state=await s.getSession(u);
  if(u.role!=='citizen'||state?.step!=='cit_rating'||arg!==state.data.key)return msg(ctx,'Кнопка оценки устарела.');
  if(cmd==='skip')return saveRating(ctx,u,state.data.id,'unsatisfied');
  if(cmd==='back'){
   const c=await s.complaint(state.data.id);
   await s.clearSession(u);
   if(!s.canViewComplaint(u,c)||c.status!=='answered')return msg(ctx,'Оценка больше недоступна.');
   return msg(ctx,`Обращение №${c.reg_number}\n${ratingQuestion}`,buttons(ratingActions(c.id)));
  }
 }
 if(root==='cit_media'){
  const state=await s.getSession(u);
  if(u.role!=='citizen'||state?.step!=='cit_info_files'||arg!==state.data.fileKey)return msg(ctx,'Кнопка устарела.');
  const d=state.data;
  if(cmd==='edit')return promptInput(ctx,u,'cit_info',d,'Введите исправленный текст уточнения. Вложения сохранятся.');
  if(cmd!=='send')return msg(ctx,'Выберите действие.');
  const c=await s.complaint(d.id);
  if(!s.canViewComplaint(u,c)||c.status!=='info_requested')return restoreComplaint(ctx,u,d);
  const files=[];
  for(const a of d.attachments)files.push(await archiveAttachment(a,'clarification'));
  await s.submitClarification(d.id,u,d.text,files);
  return showMenu(ctx,u,'Уточнение передано.');
 }
 if(root==='cit'){
  if(u.role!=='citizen')return msg(ctx,'Недоступно.');
  const draft=await s.getSession(u);
  if(draft?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,draft);
  const id=asId(arg),c=await s.complaint(id);
  if(!c||Number(c.citizen_id)!==Number(u.id))return msg(ctx,'Это не ваше обращение.');
  if(cmd==='info'){if(c.status!=='info_requested')return staleCase(ctx,id);return promptInput(ctx,u,'cit_info',{id,attachments:[],resume:list},'Напишите информацию, которую запросили по обращению:');}
  if(cmd==='rate'){
   if(c.status!=='answered'||c.rating||c.rating_declined_at)return msg(ctx,'Оценка уже сохранена или срок оценки истёк.');
   if(['satisfied','declined'].includes(arg2))return saveRating(ctx,u,id,arg2);
   if(arg2==='unsatisfied'){
    const existing=await s.getSession(u);
    if(existing?.step.startsWith('c_'))return citizenDraft.resume(ctx,u,existing);
    const key=randomUUID();
    return promptInput(ctx,u,'cit_rating',{id,key},'Расскажите, почему вы не удовлетворены результатом рассмотрения.',[
     ['Пропустить комментарий','rate:skip:'+key],['Назад','rate:back:'+key]]);
   }
  }
 }
 if(root==='mod'){
  if(!isStaff(u,'moderator','admin'))return msg(ctx,'Требуются права модератора.');
  if(cmd==='queue')return openList(ctx,u,'moderation',Number(arg)||0);
  if(cmd==='answers')return openList(ctx,u,'answers',Number(arg)||0);
  if(cmd==='followup')return openList(ctx,u,'mod_followup');
  if(cmd==='reviewed')return openList(ctx,u,'mod_reviewed');
  if(cmd==='filters')return panel(ctx,'🔎 Выберите фильтр:',buttons([['📅 По дате','mod:date'],['📁 По категории','mod:category'],['🛡️ Очередь','mod:queue']]));
  if(cmd==='date')return promptInput(ctx,u,'m_date',{},'Введите дату обращений: ГГГГ-ММ-ДД');
  if(cmd==='category'||cmd==='category_page'){
   const cats=await s.categories();return panel(ctx,'Выберите категорию:',buttons(paginatedPairs(cats,cmd==='category_page'?Number(arg):0,'mod:category_page',x=>[x.name,`mod:cat:${x.id}`],'🛡️ Очередь','mod:queue')));
  }
  if(cmd==='cat'){
   const cat=await s.category(arg);if(!cat?.active)return msg(ctx,'Категория не найдена.');
   const rows=await db.many("SELECT id,reg_number FROM complaints WHERE status='new' AND category_id=$1 ORDER BY created_at LIMIT 15",[cat.id]);
   return panel(ctx,`🛡️ ${cat.name}:`,buttons([...rows.slice(0,6).map(x=>[x.reg_number,`view:${x.id}`]),['🛡️ Вся очередь','mod:queue']]));
  }
  const id=asId(arg);if(!id)return;
  if(cmd==='approve'){
   const current=await s.complaint(id);
   if(current?.status!=='new')return staleCase(ctx,id);
   const c=await s.approveComplaint(id,u);
   const fields=`Номер: №${c.reg_number}\nКатегория: ${c.category_name}\nПодкатегория: ${c.subcategory_name}\n`;
   const assignment=c.executor_id?
    `Назначенный исполнитель: ${c.executor_name}\nСпециализация: ${clip(c.executor_specialty||'Нет закреплённых категорий',240)}\nСпособ назначения: автоматически по подкатегории\n`:
    'Для этой подкатегории нет доступного исполнителя. Обращение передано администратору для ручного распределения.\n';
   return msg(ctx,`**${c.executor_id?'Обращение одобрено':'Обращение одобрено, но исполнитель не назначен'}**\n${fields}${assignment}Статус: ${complaintStatus(c)}`,
    buttons([['Открыть обращение','view:'+id],['К очереди модерации','mod:queue']]));
  }
  if(cmd==='accept'){
   const responses=await s.responseHistory(id);
   const answer=responses[0];
   if(answer?.status!=='review'||String(answer.id)!==String(arg2||((responses.length===1)?answer.id:'')))return staleCase(ctx,id);
   await s.approveAnswer(id,u,answer.id);return msg(ctx,'✅ Ответ согласован и поставлен в очередь доставки.',buttons([['📨 К очереди','mod:answers']]));}
  if(cmd==='reject'||cmd==='info'||cmd==='return'){
   const c=await s.complaint(id);if(!c)return msg(ctx,'Не найдено.');
   if(['reject','info'].includes(cmd)&&c.status!=='new')return msg(ctx,'Обращение уже обработано.');
   if(cmd==='return'&&c.status!=='answer_preparing')return msg(ctx,'Ответ не ожидает согласования.');
   const step={reject:'m_reject',info:'m_info',return:'m_return'}[cmd];
   const responses=cmd==='return'?await s.responseHistory(id):[];
   const responseId=responses[0]?.id;
   if(cmd==='return'&&(!responseId||String(responseId)!==String(arg2||((responses.length===1)?responseId:''))))
    return msg(ctx,'Кнопка относится к другой версии ответа. Откройте карточку.');
   const draft={id,key:randomUUID(),responseId,resume:list};
   return promptInput(ctx,u,step,draft,{reject:'Напишите причину отклонения:',info:'Какую информацию запросить у гражданина?',return:'Что требуется исправить в ответе?'}[cmd]);
  }
 }
 if(root==='ex'||root==='e'){
  if(!isStaff(u,'executor','admin'))return msg(ctx,'Требуются права исполнителя.');
  if(cmd==='queue')return u.role==='executor'?panel(ctx,'**Мои задачи**',buttons(executorSections)):openList(ctx,u);
  if(cmd==='section'&&executorSections.some(([,action])=>action===payload))return openList(ctx,u,arg);
  if(root==='e'&&['submit','edit','keep','cancel','discard','resume','add','files','file','remove','remove_yes','remove_no'].includes(cmd)){
   const state=await s.getSession(u);
   const legacySubmit=cmd==='submit'&&state?.step==='e_files'&&!state.data.key&&arg===undefined;
   if(!['e_answer','e_files','e_cancel','e_delete'].includes(state?.step)||(!legacySubmit&&arg!==state.data.key))
    return msg(ctx,'Кнопка устарела. Откройте карточку обращения.');
   const d=state.data;
   const c=await s.complaint(d.id);
   if(!c||Number(c.executor_id)!==Number(u.id)||c.status!=='in_work'||
      d.assignment&&assignmentVersion(c)!==d.assignment)return restoreComplaint(ctx,u,d);
   if(cmd==='discard'&&state.step==='e_cancel')return restoreComplaint(ctx,u,d);
   if(cmd==='cancel'&&state.step!=='e_cancel'){
    await dialog(u,'e_cancel',{...d,previous:state.step});
    return panel(ctx,'Отменить подготовку ответа? Черновик ответа будет удалён, само обращение останется в работе.',buttons([
     ['Да, отменить подготовку','e:discard:'+d.key],['Нет, продолжить','e:resume:'+d.key]]));
   }
   if(cmd==='resume'&&state.step==='e_cancel'){
    const {previous,...draft}=d;
    await dialog(u,previous,draft);
    return previous==='e_answer'?answerPrompt(ctx,draft):answerPreview(ctx,draft);
   }
   if(cmd==='edit'&&state.step==='e_files'){
    await dialog(u,'e_answer',d);
    return answerPrompt(ctx,d);
   }
   if(cmd==='keep'&&state.step==='e_answer'&&d.answer){
    await dialog(u,'e_files',d);
    return answerPreview(ctx,d);
   }
   if(state.step==='e_files'&&cmd==='add')return answerPreview(ctx,d,'Прикрепите фотографии или видео. После загрузки проверьте ответ.');
   if(state.step==='e_files'&&cmd==='files')return panel(ctx,d.attachments.length?'Выберите вложение к черновику ответа.':'К черновику ответа пока нет вложений.',buttons([
    ...d.attachments.map((file,i)=>[`${file.type==='video'?'Видео':'Фото'} № ${i+1}`,`e:file:${d.key}:${i}`]),
    ['Назад к ответу','e:add:'+d.key]]));
   const index=Number(arg2);
   if(state.step==='e_files'&&['file','remove'].includes(cmd)&&Number.isInteger(index)&&d.attachments[index]){
    if(cmd==='file')return sendBlock(replyTo(ctx),
     {heading:`Обращение №${c.reg_number} · вложение № ${index+1} черновика ответа`,files:[d.attachments[index]],lines:[]},
     [['❌ Удалить вложение',`e:remove:${d.key}:${index}`],['Назад к вложениям','e:files:'+d.key]],'',true);
    d.deleteKey=randomUUID();
    d.deleteIndex=index;
    await dialog(u,'e_delete',d);
    return panel(ctx,`Удалить вложение № ${index+1} из черновика ответа?`,buttons([
     ['Да, удалить',`e:remove_yes:${d.key}:${d.deleteKey}`],['Нет, оставить',`e:remove_no:${d.key}:${d.deleteKey}`]]));
   }
   if(state.step==='e_delete'&&['remove_yes','remove_no'].includes(cmd)&&arg2===d.deleteKey){
    if(cmd==='remove_yes')d.attachments.splice(d.deleteIndex,1);
    delete d.deleteKey;
    delete d.deleteIndex;
    d.key=randomUUID();
    await dialog(u,'e_files',d);
    return answerPreview(ctx,d);
   }
   if(cmd!=='submit'||state.step!=='e_files')return msg(ctx,'Это действие сейчас недоступно.');
   const stored=[];
   for(const a of d.attachments||[])stored.push(await archiveAttachment(a,'answer'));
   await s.submitAnswer(d.id,u,d.answer,stored,d.assignment);
   return showMenu(ctx,u,'Ответ передан на согласование модератору.');
  }
  const id=asId(arg);
  if(!id)return;
  const c=await s.complaint(id);if(!c||Number(c.executor_id)!==Number(u.id))return msg(ctx,'Обращение не назначено вам.');
  if(c.status!=='in_work'||arg2!==assignmentVersion(c))return staleCase(ctx,id);
  if(cmd==='accept'){
   if(!await s.acceptComplaint(id,u,arg2))return staleCase(ctx,id);
   return complaintCard(ctx,u,id,list);
  }
  if(cmd==='answer'||cmd==='info'||cmd==='decline'){
   if(cmd==='answer'){
    if(!c.executor_accepted_at)return staleCase(ctx,id);
    const current=await s.getSession(u);
    if(['e_answer','e_files','e_cancel','e_delete'].includes(current?.step)){
     if(String(current.data.id)!==String(id))return requestMenu(ctx,u,raw);
     if(current.data.assignment&&current.data.assignment!==arg2)return staleCase(ctx,id);
     if(!current.data.key){current.data.key=randomUUID();await dialog(u,current.step,current.data);}
     if(current.step==='e_answer')return answerPrompt(ctx,current.data);
     if(current.step==='e_files')return answerPreview(ctx,current.data);
     if(current.step==='e_delete')return resumeOperation(ctx,u,current);
     return panel(ctx,'Подтвердите отмену или продолжите работу с черновиком.',buttons([
      ['Да, отменить подготовку','e:discard:'+current.data.key],['Нет, продолжить','e:resume:'+current.data.key]]));
    }
    if((await s.listDrafts(u)).some(row=>row.draft_key==='e-'+id))return handleDraft(ctx,u,'resume','e-'+id);
    const previous=(await s.responseHistory(id))[0];
    const draft={id,key:randomUUID(),attachments:[],resume:list,assignment:arg2};
    if(previous?.status==='revision'&&String(previous.executor_id)===String(u.id)){
     draft.answer=previous.body;
     await sendBlock(replyTo(ctx),responseBlock(c,previous,recordFiles(await s.complaintFiles(id),'response_id',previous.id)));
    }
    await dialog(u,'e_answer',draft);
    return answerPrompt(ctx,draft);
   }
   return promptInput(ctx,u,cmd==='info'?'e_info':'e_decline',{id,resume:list,assignment:arg2},
    cmd==='info'?'Что нужно уточнить у гражданина?':'Укажите причину, почему обращение не в вашей компетенции.');
  }
 }
 if(root==='adm'){
  if(!isStaff(u,'admin'))return msg(ctx,'Доступ только администратору.');
  if(cmd==='home')return adminHome(ctx);
  if(cmd==='stats'||cmd==='csv')return adminStats(ctx,u);
  if(cmd==='users')return management.usersMenu(ctx);
  if(cmd==='executors')return showAdminExecutors(ctx,Math.max(0,Number(arg)||0));
  if(cmd==='role')return promptInput(ctx,u,'a_role_target',{},'Введите через пробел MAX ID и роль: citizen, moderator, executor, admin\nПример: 12345678 moderator');
  if(cmd==='block')return promptInput(ctx,u,'a_block',{},'Введите MAX_ID 0, чтобы заблокировать, или MAX_ID 1, чтобы разблокировать.');
  if(cmd==='routes'||cmd==='routes_page')return showRoutes(ctx,cmd==='routes_page'?Number(arg):0);
  if(cmd==='rparent'&&asId(arg)){
   const cat=await s.category(arg);if(!cat||cat.parent_id)return msg(ctx,'Категория не найдена.');
   const subs=await s.categories(cat.id);
   return panel(ctx,`Подкатегории: ${cat.name}`,buttons(paginatedPairs(subs,asId(arg2)||0,`adm:rparent:${cat.id}`,
    row=>[row.name,`adm:rsub:${row.id}`],'Назад к маршрутам','adm:routes')));
  }
  if(cmd==='rsub'&&asId(arg)){
   const sub=await s.category(arg);if(!sub?.parent_id)return msg(ctx,'Подкатегория не найдена.');
   const page=Math.min(asId(arg2)||0,1000000);
   const routes=await db.many(`SELECT r.executor_id,u.max_id,u.display_name
    FROM routing r JOIN users u ON u.id=r.executor_id WHERE r.subcategory_id=$1 AND r.active
    ORDER BY r.executor_id LIMIT 6 OFFSET $2`,[sub.id,page*5]);
   const rows=routes.slice(0,5).map(row=>[`Убрать ${row.display_name||row.max_id}`,`adm:runbind:${sub.id}:${row.executor_id}`]);
   if(page)rows.push(['Предыдущая страница',`adm:rsub:${sub.id}:${page-1}`]);
   if(routes.length>5)rows.push(['Следующая страница',`adm:rsub:${sub.id}:${page+1}`]);
   rows.unshift(['Назначить исполнителя',`adm:radd:${sub.id}`]);
   rows.push(['Назад',`adm:rparent:${sub.parent_id}`]);
   return panel(ctx,`🔀 ${sub.name}\nИсполнители:\n${routes.slice(0,5).map(row=>row.display_name||row.max_id).join('\n')||'Не закреплены'}`,buttons(rows));
  }
  if(cmd==='radd'){const sub=await s.category(arg);if(!sub?.parent_id)return panel(ctx,'Нет подкатегории.');return promptInput(ctx,u,'a_route_exec',{subcategory_id:sub.id},`Введите MAX ID исполнителя для «${sub.name}»:`);}
  if(cmd==='runbind'){
   const sub=await s.category(arg);const ex=asId(arg2);if(!sub?.parent_id||!ex)return msg(ctx,'Неверная настройка.');
   await db.query('UPDATE routing SET active=false WHERE subcategory_id=$1 AND executor_id=$2',[sub.id,ex]);await s.audit(u,'route_removed','routing',sub.id,{executor_id:ex});return msg(ctx,'Маршрут удалён.',buttons([['⚙️ Маршрутизация','adm:routes']]));
  }
  if(cmd==='categories'||cmd==='clist')return management.categories(ctx,u);
  const catActions={cadd:['a_cadd','Введите название новой категории:'],sadd:['a_sadd','Введите: ID категории и название подкатегории.'],crename:['a_crename','Введите ID и новое название:'],ctoggle:['a_ctoggle','Введите ID категории, которую нужно показать/скрыть:']};
  if(catActions[cmd])return promptInput(ctx,u,catActions[cmd][0],{},catActions[cmd][1]);
  if(cmd==='complaints')return openList(ctx,u);
  if(cmd==='overdue')return openList(ctx,u,'overdue',asId(arg)||0);
  if(cmd==='queues')return panel(ctx,'**Очереди обращений**',buttons([
   ...['all','moderation','active','completed','answers','overdue','waiting','no_executor'].map(scope=>
    [reportSource(scope),'adm:queue:'+scope]),['Назад','adm:home']]));
  if(cmd==='queue'&&['all','moderation','active','completed','answers','overdue','waiting','no_executor'].includes(arg))
   return openList(ctx,u,arg);
  if(cmd==='list'||cmd.startsWith('complaints_')){
   const status=cmd==='list'?arg:cmd.slice('complaints_'.length);
   const scope={all:'all',new:'moderation',active:'active',completed:'completed',overdue:'overdue',
    answer_preparing:'answers',awaiting_assignment:'waiting'}[status];
   if(scope)return openList(ctx,u,scope,asId(arg2)||0);
   if(Object.hasOwn(STATUSES,status))return showList(ctx,u,{scope:'all',filters:{status}},asId(arg2)||0);
  }
  if(cmd==='history'&&asId(arg))return showComplaintHistory(ctx,u,arg);
  if(['reassign','assignees','assign'].includes(cmd)&&asId(arg)){
   const c=await s.complaint(arg);if(!c||!s.assignable(c.status))return msg(ctx,'Назначение недоступно.');
   let state=await s.getSession(u);
   if(cmd==='reassign'){
    state={step:'a_assign',data:{id:c.id,key:randomUUID(),resume:list,assignment:assignmentVersion(c)}};
    await dialog(u,state.step,state.data);
   }else if(state?.step!=='a_assign'||state.data.id!==c.id){
    return msg(ctx,'Выбор исполнителя устарел. Откройте карточку.');
   }
   if(cmd==='assign'&&asId(arg2)){
    if(!state.data.key||parts[4]!==state.data.key)return msg(ctx,'Выбор исполнителя устарел.');
    try{await s.assignComplaint(c.id,{id:arg2},u,state.data.assignment);}
    catch(error){
     if(error.code!=='STALE_ASSIGNMENT')throw error;
     return restoreComplaint(ctx,u,state.data);
    }
    return restoreComplaint(ctx,u,state.data);
   }
   return showAssignmentChoices(ctx,c,state.data.key,cmd==='assignees'?Math.max(0,Number(arg2)||0):0);
  }
  if(cmd==='audit'||cmd==='audit_page')return showAudit(ctx,Math.min(asId(arg)||0,2147483647));
  if(cmd==='deadlines')return panel(ctx,'⏰ Настройка сроков:',buttons([['📅 Срок ответа (дни)','adm:respdays'],['🕒 Первая реакция (часы)','adm:reaction'],['⚙️ Назад','adm:home']]));
  if(cmd==='respdays')return promptInput(ctx,u,'a_deadline',{},'Укажите срок ответа в календарных днях (по умолчанию 30):');
  if(cmd==='reaction')return promptInput(ctx,u,'a_reaction',{},'Укажите срок первой реакции в часах:');
 }
 return msg(ctx,'Кнопка устарела или не поддерживается. Откройте меню.',mainMenu(u));
}
bot.on('message_callback',run((ctx,u)=>handleCallback(ctx,u),{callback:true}));

let flushing=false;
async function deliverNotification(n,u){
 const id=n.complaint_id;
 const send=(text,keyboard,files)=>sendTo(n.max_id,text,keyboard,files);
 const card=[['Открыть обращение','view:'+id]];
 const c=id?await s.complaint(id):null;
 if(n.kind==='answer_attachment')return;
 if(!u?.is_active){
  if(n.kind==='answer')throw new Error('Получатель ответа недоступен.');
  return;
 }
 if(n.kind==='rating_request'||n.kind==='rating_reminder'){
  if(c?.status==='answered'&&!c.rating&&!c.rating_declined_at&&s.canViewComplaint(u,c))
   await send(n.message,buttons(ratingActions(id)));
  return;
 }
 if(n.kind==='negative_rating'){
  if(u.role!=='moderator'||!s.canViewComplaint(u,c))return;
  return send(`**Получена отрицательная оценка**\nОбращение №${c.reg_number}\nКатегория: ${c.category_name}\nИсполнитель: ${c.executor_name||'Не назначен'}\n${c.rating_comment?'Комментарий: '+c.rating_comment:'Комментарий не предоставлен'}`,
   buttons([...card,['История обращения','history:'+id]]));
 }
 if(!['assigned','new','answer','clarification_request','clarified','answer_review','revision'].includes(n.kind)){
  return send(n.message,n.kind==='registered'?buttons(card):undefined);
 }
 if(!s.canViewComplaint(u,c)){
  if(n.kind==='answer')throw new Error('Получатель не имеет доступа к ответу.');
  return;
 }
 if(n.kind==='assigned'&&u.role==='citizen')return send(n.message,buttons(card));
 const files=await s.complaintFiles(id);
 if(n.kind==='assigned'||n.kind==='new'){
  if(n.kind==='assigned'&&String(c.executor_id)!==String(u.id))return;
  const response=c.status==='answer_preparing'?(await s.responseHistory(id))[0]:null;
  const actions=caseActions(c,u,response,await hasAnswerDraft(u,c))
   .filter(action=>Array.isArray(action[0])||!/^mod:(accept|return):/.test(action[1]));
  return sendBlock(send,originalBlock(c,originalFiles(files),true,'Новое обращение'),[...actions,...caseNavigation(c)]);
 }
 if(n.kind==='clarification_request'||n.kind==='clarified'){
  const notes=await s.clarificationHistory(id);
  const note=notes.find(x=>String(x.id)===String(n.clarification_id));
  if(!note)return send(n.message,buttons(card));
  const actions=n.kind==='clarification_request'?[...caseActions(c,u),...card]:card;
  return sendBlock(send,clarificationBlock(c,note,recordFiles(files,'clarification_id',note.id),u.role!=='citizen'),actions);
 }
 const history=await s.responseHistory(id);
 const response=history.find(x=>String(x.id)===String(n.response_id))||(!n.response_id&&n.kind==='answer'&&
  (s.deliveredResponse(c,history)||history.find(x=>x.status==='approved')));
 if(!response){
  if(n.kind==='answer')throw new Error('Согласованная версия ответа не найдена.');
  return send(n.message,buttons(card));
 }
 if(n.kind==='answer'){
  if(u.role!=='citizen'||response.status!=='approved'||!['approved','answered','closed'].includes(c.status))
   throw new Error('Состояние ответа не допускает доставку.');
  const ask=['approved','answered'].includes(c.status)&&!c.rating&&!c.rating_declined_at;
  return sendBlock(send,responseBlock({...c,answered_at:c.answered_at||new Date()},response,recordFiles(files,'response_id',response.id),'delivery'),
   [...(ask?ratingActions(id):[]),...card],ask?ratingQuestion:'');
 }
 if(n.kind==='answer_review'){
  if(!isStaff(u,'moderator','admin')||c.status!=='answer_preparing'||response.status!=='review'||history[0]?.id!==response.id)return;
  await sendBlock(send,originalBlock(c,originalFiles(files),true));
  return sendBlock(send,responseBlock(c,response,recordFiles(files,'response_id',response.id)),
   [...caseActions(c,u,response).filter(action=>!Array.isArray(action[0])&&/^mod:(accept|return):/.test(action[1])),
    ...caseNavigation(c)]);
 }
 if(u.role!=='executor'||String(u.id)!==String(response.executor_id)||history[0]?.id!==response.id||c.response_status!=='revision'||c.status!=='in_work')return;
 return sendBlock(send,responseBlock(c,response,recordFiles(files,'response_id',response.id)),
  [...caseActions(c,u,response,await hasAnswerDraft(u,c)),...caseNavigation(c)]);
}
export async function flushNotifications() {
 if(flushing)return;flushing=true;
 try{
  const pending=await db.many(`SELECT n.*,u.max_id FROM notifications n JOIN users u ON u.id=n.recipient_id
   WHERE n.delivery_status IN ('pending','failed') AND n.attempts<5 AND n.created_at>now()-interval '30 days'
   ORDER BY n.id LIMIT 40`);
  for(const n of pending){
   try{
    await deliverNotification(n,await s.findUser(n.max_id));
    await db.query("UPDATE notifications SET delivery_status='sent',attempts=attempts+1,sent_at=now() WHERE id=$1",[n.id]);
    if(n.kind==='answer')await s.markAnswerDelivered(n.complaint_id);
   }catch(e){
    console.error(`Уведомление #${n.id}:`,e?.message||e);
    await db.query("UPDATE notifications SET delivery_status='failed',attempts=attempts+1 WHERE id=$1 AND delivery_status<>'sent'",[n.id]);
   }
  }
 }finally{flushing=false;}
}
