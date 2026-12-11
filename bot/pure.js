export const STATUSES={new:'Новое',rejected:'Отклонено модератором',in_work:'В работе',info_requested:'Запрошена информация',answer_preparing:'Ответ ожидает согласования',approved:'Согласовано',answered:'Ответ дан',closed:'Закрыто',redirected:'Ожидает переназначения',awaiting_assignment:'Ожидает назначения исполнителя'};
export const acceptanceLabel='Ожидает принятия в работу';
export const revisionLabel='Ответ требует доработки';
export function complaintStatus(c){
 if(c.status==='in_work'&&c.executor_id){
  if(!c.executor_accepted_at)return acceptanceLabel;
  if(c.response_status==='revision')return revisionLabel;
 }
 return STATUSES[c.status]||'';
}
export const assignmentVersion=c=>c.assigned_at?String(new Date(c.assigned_at).getTime()):'legacy';
export const ROLES={citizen:'Гражданин',moderator:'Модератор',executor:'Исполнитель',admin:'Администратор'};
export const hasRole=(user,...roles)=>Boolean(user?.is_active && roles.includes(user.role));
export const trimEmail=value=>String(value??'').replace(/^ +| +$/g,'');
export function emailError(value){
 const address=trimEmail(value);
 if(/[^\x20-\x7e]/u.test(address))return 'characters';
 const [local,domain,...extra]=address.split('@');
 if(address.length>254||local.length>64||!local||!domain||extra.length)return 'format';
 const atom=/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/i;
 const label=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
 const labels=domain.split('.');
 if(!local.split('.').every(part=>atom.test(part))||labels.length<2||
    !labels.every(part=>label.test(part))||!/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/i.test(labels.at(-1)))
  return 'format';
 return null;
}
export const emailValid=value=>emailError(value)===null;
export function normalizeName(value) {
 const name=String(value??'').normalize('NFC').trim().replace(/\s+/gu,' ');
 const parts=name.split(' ');
 if(name.length>200||parts.length<2||parts.length>3)return null;
 const partPattern=/^\p{L}[\p{L}\p{M}]*(?:[’'‐-]\p{L}[\p{L}\p{M}]*)*$/u;
 const repeated=/^(\p{L})\1{2,}$/iu;
 return parts.every(part=>partPattern.test(part)&&!repeated.test(part))?name:null;
}
export function normalizePhone(value) {
 const phone=String(value??'').trim();
 if(!/^(?:\+7|8)[ \t-]*(?:\(\d{3}\)|\d{3})(?:[ \t-]*\d){7}$/.test(phone))return null;
 return '+7'+phone.replace(/\D/g,'').slice(1);
}
export function phoneValid(value) {return normalizePhone(value)!==null;}
export function isoDate(value) {const x=new Date(value);return !Number.isNaN(x.valueOf())&&/^(\d{4}-\d{2}-\d{2})([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(String(value)) ? x : null;}
export function actionPayload(action,id,extra=''){return `${action}:${id}${extra!==''?':'+extra:''}`;}
export function numberedLabel(date,number){return `${date}-${String(number).padStart(4,'0')}`;}
export function formatDate(date){return new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});}
const moscowClock=new Intl.DateTimeFormat('sv-SE',{
 timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
const moscowOffset=new Intl.DateTimeFormat('en',{timeZone:'Europe/Moscow',timeZoneName:'longOffset'});
export const moscowDateTime=date=>moscowClock.format(date);
export function parseMoscowDateTime(value) {
 const match=/^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/.exec(value);
 if(!match)return null;
 const [,day,month,year,hour,minute]=match;
 const local=`${year}-${month}-${day} ${hour}:${minute}`;
 const approximate=new Date(local.replace(' ','T')+':00Z');
 if(!Number.isFinite(+approximate))return null;
 const offset=moscowOffset.formatToParts(approximate).find(part=>part.type==='timeZoneName').value.slice(3);
 const date=new Date(local.replace(' ','T')+':00'+(offset||'Z'));
 return Number.isFinite(+date)&&moscowDateTime(date)===local?date:null;
}
export const dateExample=(date=new Date())=>formatDate(date).replace(',','');
export function clip(value,size=2500){return String(value??'').slice(0,size);}

