export const STATUSES={new:'Новое',rejected:'Отклонено модератором',in_work:'В работе',info_requested:'Запрошена информация',answer_preparing:'Ответ готовится',approved:'Согласовано',answered:'Ответ дан',closed:'Закрыто',redirected:'Переадресовано'};
export const ROLES={citizen:'Гражданин',moderator:'Модератор',executor:'Исполнитель',admin:'Администратор'};
export const hasRole=(user,...roles)=>Boolean(user?.is_active && roles.includes(user.role));
export function emailValid(value) {return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value||'')) && String(value).length<=254;}
export function phoneValid(value) {return /^\+?[\d\s()\-]{10,22}$/.test(String(value||''));}
export function isoDate(value) {const x=new Date(value);return !Number.isNaN(x.valueOf())&&/^(\d{4}-\d{2}-\d{2})([ T]\d{2}:\d{2}(:\d{2})?)?$/.test(String(value)) ? x : null;}
export function actionPayload(action,id,extra=''){return `${action}:${id}${extra!==''?':'+extra:''}`;}
export function numberedLabel(date,number){return `${date}-${String(number).padStart(4,'0')}`;}
export function formatDate(date){return new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});}
export function clip(value,size=2500){return String(value??'').slice(0,size);}
