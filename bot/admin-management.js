
import {randomUUID} from 'node:crypto';
import db from '../db/index.js';
import * as service from './service.js';
import {ROLES,clip} from './pure.js';

const pageSize=5;
const roles={citizen:'Граждане',moderator:'Модераторы',executor:'Исполнители',admin:'Администраторы',blocked:'Заблокированные'};
const nav=['К администрированию','adm:home'];
const personName=user=>user.full_name||user.display_name||user.username||('MAX ID '+user.max_id);
const catTitle=category=>clip(category.name,105)+(category.active?'':' · скрыта');
const makeKey=()=>randomUUID();
const personState=user=>({role:user.role,active:user.is_active,assigned:user.role_assigned_at?.toISOString()||''});
const pager=(page,last,callback)=>[
 ...(page>0?[['Предыдущая страница',callback(page-1)]]:[]),
 ...(page<last?[['Следующая страница',callback(page+1)]]:[])
];
function pageNumber(value){return /^\d+$/.test(String(value||''))?Math.min(Number(value),1000000):0;}
function userCriteria(state){
 if(state.group==='blocked')return {where:'NOT is_active',params:[]};
 if(Object.hasOwn(roles,state.group))return {where:'role=$1 AND is_active',params:[state.group]};
 const term=state.term||'';
 if(/^#?\d{1,20}$/.test(term))return {where:term.startsWith('#')?'id::text=$1':'(max_id=$1 OR id::text=$1)',params:[term.replace(/^#/,'')]};
 if(term.startsWith('@'))return {where:"lower(username)=lower($1)",params:[term.slice(1)]};
 return {where:`strpos(lower(concat_ws(' ',full_name,display_name,username)),lower($1))>0`,params:[term]};
}

export function adminManagement({send,buttons,openAssignments}){
 const screen=(ctx,text,pairs)=>send(ctx,text,buttons(pairs));
 const usersMenu=(ctx)=>screen(ctx,'**Управление пользователями**',[
  ...Object.entries(roles).map(([key,title])=>[title,'manage:users:'+key]),
  [['Поиск','manage:search'],['Назначить по MAX ID','adm:role']],nav]);

 async function userList(ctx,u,state,requested=0){
  const {where,params}=userCriteria(state);
  const total=(await db.one(`SELECT count(*)::int AS total FROM users WHERE ${where}`,params)).total;
  const last=Math.max(0,Math.ceil(total/pageSize)-1),page=Math.min(requested,last);
  const rows=await db.many(`SELECT id,max_id,full_name,display_name,username,role,is_active FROM users
   WHERE ${where} ORDER BY id LIMIT ${pageSize} OFFSET $${params.length+1}`,[...params,page*pageSize]);
  const specialties=await service.executorSpecializations(rows.filter(row=>row.role==='executor').map(row=>row.id));
  const key=makeKey(),current={area:'users',group:state.group,term:state.term,page,key};
  await service.setSession(u,'manage_list',current);
  const lines=rows.map(row=>[clip(personName(row),120),ROLES[row.role],row.is_active?'активен':'заблокирован',
   specialties.get(row.id)?.slice(0,3).join(', ')].filter(Boolean).join(' · '));
  return screen(ctx,`**${roles[state.group]||'Результаты поиска'}**\nНайдено: ${total} · Страница ${page+1} из ${last+1}\n${lines.join('\n')||'Пользователи не найдены.'}`,[
   ...rows.map(row=>[clip(personName(row),105),`manage:user:${row.id}:${key}`]),
   ...pager(page,last,n=>`manage:userpage:${n}:${key}`),['Назад','adm:users']]);
 }
 async function userCard(ctx,u,id,back){
  const target=await db.one('SELECT * FROM users WHERE id=$1',[id]);
  if(!target)return screen(ctx,'Пользователь не найден.',[['К пользователям','adm:users']]);
  const count=target.role==='executor'?await service.accountAssignments(id):0;
  const specialty=(await service.executorSpecializations([id])).get(String(id))?.join(', ');
  const key=makeKey(),state={area:'user',id:target.id,key,back,expected:personState(target)};
  await service.setSession(u,'manage_list',state);
  await service.audit(u,'personal_data_viewed','users',id,{scope:'staff_card'});
  const lines=[`**${personName(target)}**`,`Роль: ${ROLES[target.role]} · ${target.is_active?'активен':'заблокирован'}`,
   `MAX ID: ${target.max_id} · Внутренний ID: ${id}`,target.username&&'Никнейм: @'+target.username,
   target.phone&&'Телефон: '+target.phone,target.email&&'Email: '+target.email,target.address&&'Адрес: '+target.address,
   specialty&&'Специализация: '+specialty,count&&`Активные поручения: ${count}. Перед изменением роли или блокировкой переназначьте их.`];
  return screen(ctx,lines.filter(Boolean).join('\n'),[
   ['Изменить роль',`manage:roles:0:${key}`],
   ...(count?[['Активные поручения',`manage:assignments:0:${key}`]]:[]),
   [target.is_active?'Заблокировать':'Восстановить доступ',`manage:block:0:${key}`],['Назад к списку',`manage:userback:0:${key}`]]);
 }

 async function categoryList(ctx,u,parent=null,requested=0){
  const current=parent?await service.category(parent):null;
  if(parent&&!current)return screen(ctx,'Категория не найдена.',[['К справочнику','adm:categories']]);
  const {total,active}=await db.one(`SELECT count(*)::int AS total,count(*) FILTER (WHERE active)::int AS active
   FROM categories WHERE parent_id IS NOT DISTINCT FROM $1`,[parent]);
  const last=Math.max(0,Math.ceil(total/pageSize)-1),page=Math.min(requested,last);
  const rows=await db.many(`SELECT id,name,active FROM categories WHERE parent_id IS NOT DISTINCT FROM $1
   ORDER BY sort_order,id LIMIT ${pageSize} OFFSET $2`,[parent,page*pageSize]);
  const key=makeKey(),state={area:'categories',parent,page,key};
  await service.setSession(u,'manage_list',state);
  const actions=rows.map(row=>[catTitle(row),`manage:cat:${row.id}:${key}`]);
  actions.push(...pager(page,last,n=>`manage:catpage:${n}:${key}`));
  if(current){
   actions.unshift(['Добавить подкатегорию',`manage:catadd:0:${key}`]);
   actions.push(['Настройки категории',`manage:catoptions:0:${key}`],
    ['Назад',`manage:cattop:0:${key}`]);
  }else{
   actions.unshift(['Добавить категорию',`manage:catadd:0:${key}`]);
   actions.push(nav);
  }
  return screen(ctx,`**${current?catTitle(current):'Управление категориями'}**\n${current?'Подкатегорий':'Категорий'}: ${total} · Активных: ${active}\nСтраница ${page+1} из ${last+1}`,actions);
 }
 async function categoryCard(ctx,u,id,back){
  const cat=await service.category(id);
  if(!cat)return screen(ctx,'Запись справочника не найдена.',[['К категориям','adm:categories']]);
  const key=makeKey();
  await service.setSession(u,'manage_list',{area:'category',id:cat.id,active:cat.active,name:cat.name,back,key});
  const assigned=cat.parent_id?await db.many(`SELECT coalesce(u.full_name,u.display_name,u.max_id) AS name,
   count(*) OVER()::int AS total FROM routing r JOIN users u ON u.id=r.executor_id
   WHERE r.subcategory_id=$1 AND r.active AND u.is_active AND u.role='executor' ORDER BY u.id LIMIT 5`,[id]):[];
  const routing=cat.parent_id?[
   assigned.length?'Исполнители: '+assigned.map(row=>row.name).join(', ')+(assigned[0].total>assigned.length?' и другие':''):
    'Ответственный исполнитель не назначен.']:[];
  return screen(ctx,[`**${catTitle(cat)}**`,cat.active?'Видимость: показывается':'Видимость: скрыта',...routing].join('\n'),[
   ['Изменить название',`manage:rename:0:${key}`],[cat.active?'Скрыть':'Восстановить видимость',`manage:visibility:0:${key}`],
   ...(cat.parent_id?[['Настроить маршрутизацию','adm:rsub:'+id]]:[]),['Назад',`manage:catback:0:${key}`]]);
 }
 function input(ctx,u,state,prompt,action){
  const key=makeKey();
  const data={...state,key,inputPrompt:prompt,task:action,inputButtons:[['Назад','manage:cancel:0:'+key]]};
  return service.setSession(u,'manage_input',data).then(()=>screen(ctx,prompt,data.inputButtons));
 }
 function confirm(ctx,u,state,prompt,changes){
  const key=makeKey(),pairs=[['Да, подтвердить','manage:apply:0:'+key],['Нет, отменить','manage:cancel:0:'+key]];
  return service.setSession(u,'manage_confirm',{...state,key,changes,inputPrompt:prompt,inputButtons:pairs})
   .then(()=>screen(ctx,prompt,pairs));
 }
 async function writeCategory(u,state,text){
  const title=text.replace(/\s+/gu,' ').trim();
  if(title.length<3||title.length>150)return null;
  if(state.task==='add'){
   const inserted=await db.one('INSERT INTO categories(name,parent_id) VALUES($1,$2) RETURNING id',[title,state.parent]);
   await service.audit(u,state.parent?'subcategory_created':'category_created','categories',inserted.id,{name:title,parent:state.parent});
   return inserted.id;
  }
  const changed=await db.one('UPDATE categories SET name=$1 WHERE id=$2 AND name=$3 RETURNING id',[title,state.id,state.name]);
  if(!changed)throw new Error('Название уже изменилось. Откройте карточку заново.');
  await service.audit(u,'category_renamed','categories',state.id,{name:title});
  return changed.id;
 }
 async function onText(ctx,u,state,text){
  if(u.role!=='admin'||state.step!=='manage_input')return false;
  const d=state.data;
  if(d.task==='search'){
   if(text.length<2&&!/^\d$/.test(text)||text.length>120)return screen(ctx,'Введите ID, никнейм или часть имени.',d.inputButtons);
   return userList(ctx,u,{term:text});
  }
  if(!await writeCategory(u,d,text))return screen(ctx,'Введите название от 3 до 150 символов.',d.inputButtons);
  if(d.task==='add')return categoryList(ctx,u,d.parent,d.page);
  return categoryCard(ctx,u,d.id,d.back);
 }
 async function handle(ctx,u,cmd,arg,key){
  if(u.role!=='admin')return send(ctx,'Доступ только администратору.');
  const previous=await service.getSession(u);
  if(cmd==='search'||cmd==='users'&&Object.hasOwn(roles,arg)){
   if(/^manage_(input|confirm)$/.test(previous?.step||''))return screen(ctx,'Завершите или отмените текущее действие.',previous.data.inputButtons);
   if(cmd==='search')return input(ctx,u,{area:'users'},'Введите MAX ID, внутренний ID, ФИО или никнейм с @.','search');
   return userList(ctx,u,{group:arg});
  }
  if(!previous?.step.startsWith('manage_')||!key||key!==previous.data.key)return send(ctx,'Кнопка устарела. Откройте раздел заново.');
  const d=previous.data;
  if(cmd==='cancel'){
   if(d.area==='user')return userCard(ctx,u,d.id,d.back);
   if(d.area==='category')return categoryCard(ctx,u,d.id,d.back);
   if(d.area==='categories')return categoryList(ctx,u,d.parent,d.page);
   return usersMenu(ctx);
  }
  if(cmd==='apply'&&previous.step==='manage_confirm'){
   await service.setSession(u,'manage_list',{...d,key:makeKey()});
   if(d.area==='user_new'){
    const target=await db.one("INSERT INTO users(max_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING id",[d.maxId]);
    if(!target)return screen(ctx,'Пользователь уже зарегистрирован. Откройте его карточку.',[['Поиск','manage:search']]);
    await service.roleChange(u,target,d.changes.role);
    return userCard(ctx,u,target.id,null);
   }
   if(d.area==='user'){
    if(d.changes.role)await service.roleChange(u,{id:d.id},d.changes.role,d.expected);
    else await service.accountBlock(u,d.id,d.changes.active,d.expected);
    return userCard(ctx,u,d.id,d.back);
   }
   if(d.area==='category'){
    const changed=await db.one('UPDATE categories SET active=$1 WHERE id=$2 AND active=$3 RETURNING id',[d.changes.active,d.id,d.active]);
    if(!changed)return screen(ctx,'Видимость уже изменена.',[['К справочнику','adm:categories']]);
    await service.audit(u,'category_toggled','categories',d.id,{active:d.changes.active});
    return categoryCard(ctx,u,d.id,d.back);
   }
  }
  if(previous.step!=='manage_list')return screen(ctx,'Завершите или отмените текущее действие.',d.inputButtons||[]);
  if(d.area==='users'){
   if(cmd==='userpage')return userList(ctx,u,d,pageNumber(arg));
   if(cmd==='user'&&/^\d+$/.test(arg))return userCard(ctx,u,arg,d);
  }
  if(d.area==='user'){
   if(cmd==='userback')return d.back?userList(ctx,u,d.back,d.back.page):usersMenu(ctx);
   if(cmd==='assignments')return openAssignments(ctx,u,d);
   if(cmd==='roles')return screen(ctx,'Выберите новую роль.',[
    ...Object.entries(ROLES).map(([role,label])=>[label,`manage:setrole:${role}:${key}`]),['Назад',`manage:cancel:0:${key}`]]);
   if(cmd==='block'||cmd==='setrole'&&Object.hasOwn(ROLES,arg)){
    const target=await db.one('SELECT * FROM users WHERE id=$1',[d.id]);
    if(!target)return usersMenu(ctx);
    const changes=cmd==='block'?{active:!d.expected.active}:{role:arg};
    const prompt=cmd==='block'?`${d.expected.active?'Заблокировать':'Восстановить доступ для'} ${personName(target)}?`:
     `Изменить роль пользователя ${personName(target)} с «${ROLES[d.expected.role]}» на «${ROLES[arg]}»?`;
    return confirm(ctx,u,d,prompt,changes);
   }
  }
  if(d.area==='categories'){
   if(cmd==='catpage')return categoryList(ctx,u,d.parent,pageNumber(arg));
   if(cmd==='cattop')return categoryList(ctx,u);
   if(cmd==='catoptions'&&d.parent)return categoryCard(ctx,u,d.parent,d);
   if(cmd==='catadd')return input(ctx,u,d,d.parent?'Введите название новой подкатегории.':'Введите название новой категории.','add');
   if(cmd==='cat'&&/^\d+$/.test(arg)){
    const category=await service.category(arg);
    if(!category||String(category.parent_id)!==String(d.parent))return screen(ctx,'Откройте категорию в справочнике.',[['К справочнику','adm:categories']]);
    return category.parent_id?categoryCard(ctx,u,category.id,d):categoryList(ctx,u,category.id);
   }
  }
  if(d.area==='category'){
   if(cmd==='catback')return categoryList(ctx,u,d.back.parent,d.back.page);
   if(cmd==='rename')return input(ctx,u,d,'Введите новое название.','rename');
   if(cmd==='visibility')return confirm(ctx,u,d,`${d.active?'Скрыть':'Восстановить видимость'} «${d.name}»?`,{active:!d.active});
  }
  return send(ctx,'Действие недоступно.');
 }
 function confirmRole(ctx,u,target,role,maxId){
  if(!target)return confirm(ctx,u,{area:'user_new',maxId},`Назначить роль «${ROLES[role]}» пользователю MAX ID ${maxId}?`,{role});
  const state={area:'user',id:target.id,expected:personState(target)};
  return confirm(ctx,u,state,`Изменить роль пользователя ${personName(target)} с «${ROLES[target.role]}» на «${ROLES[role]}»?`,{role});
 }
 function confirmBlock(ctx,u,target,active){
  return confirm(ctx,u,{area:'user',id:target.id,expected:personState(target)},
   `${active?'Восстановить доступ для':'Заблокировать'} ${personName(target)}?`,{active});
 }
 return {usersMenu,categories:categoryList,handle,onText,confirmRole,confirmBlock,
  restoreUser:(ctx,u,state)=>userCard(ctx,u,state.id,state.back)};
}

