import {randomUUID} from 'node:crypto';
import * as service from './service.js';
import {findSettlements,suggestSettlements,getSettlement,settlementLabel,INCIDENT_REGION} from './settlements.js';
import {clip,dateExample,formatDate,parseMoscowDateTime} from './pure.js';
import {genericPlace,isSpecific,locationRules,normalizePlaceText,placeTypes,streetAddress,streetLabel} from './places.js';

const key=()=>randomUUID();
const district=place=>[settlementLabel(place),place.district!==INCIDENT_REGION?place.district:null,INCIDENT_REGION].filter(Boolean).join(', ');
const placeName=id=>settlementLabel(getSettlement(id)).replace(/^г\. /u,'');
const ruleFor=d=>{
 const rule=locationRules[d.locationRule];
 return rule?.type===d.work?.type?rule:null;
};
const canUseWhole=d=>{
 const w=d.work;
 return ruleFor(d)?.whole!==false&&w?.object&&!genericPlace(w.object)&&(w.type!=='other'||w.scope==='specific');
};
const matchingPlaces=w=>w.suggestions?suggestSettlements(w.query):findSettlements(w.query);
function wholePlaceLabel(w){
 if(w.type==='street'&&/(?:^|\s)двор(?:\s|$)/iu.test(w.object))return 'Проблема во всём дворе';
 if(w.type==='park'&&/(?:^|\s)сквер(?:\s|$)/iu.test(w.object))return 'Проблема во всём сквере';
 return placeTypes[w.type].wholeButton;
}
const typeLabel='Выбрать улицу, парк или другое место';
const placeExamples={
 street:'улица Ленина, возле дома 7',park:'Парк Победы, возле детской площадки',
 road:'трасса Кострома — Ярославль, 12-й километр',building:'улица Ленина, дом 7',
 transit:'остановка «Площадь Мира», маршрут 10',other:'у входа на стадион'
};

export function draftFlow({send,notify=send,buttons,menu,archive,media}){
 const pick=(d,label,name,arg)=>[label,`c:${name}:${d.screen}${arg===undefined?'':':'+arg}`];
 const settlementPrompt='Укажите населённый пункт Костромской области, где возникла проблема.';
 const stateActions=(step,d)=>{
  const back=pick(d,'Назад','back'), cancel=pick(d,'Отменить создание обращения','discard');
  const keepPlace=pick(d,'Оставить прежнее место','keep_place');
  const keepSettlement=pick(d,'Оставить прежний населённый пункт','keep_settlement');
  const settlementBack=d.settlementEdit?[keepSettlement]:[back];
  const tail=[back,...(d.settlementEdit?[keepSettlement]:[]),...(d.placeEdit?[keepPlace]:[])];
  switch(step){
   case 'c_category':return [cancel];
   case 'c_description':return [back,cancel];
   case 'c_edit_description':return [pick(d,'Оставить прежнее описание','cancel_desc')];
   case 'c_settlement':return settlementBack;
   case 'c_place_confirm':return [pick(d,'Да, всё верно','place_yes'),pick(d,'Нет, выбрать другой','place_again'),back,
    ...(d.settlementEdit?[keepSettlement]:[])];
   case 'c_place_type':return [...Object.entries(placeTypes).filter(([k])=>k!=='transit'||d.locationRule==='transit').map(([k,v])=>pick(d,v.label,'type',k)),
    pick(d,'Изменить населённый пункт','change_settlement'),...tail];
   case 'c_place_edit':return [pick(d,typeLabel,'type_menu'),keepPlace];
   case 'c_place_object':return [pick(d,'Не знаю точное место','unknown'),
    ...(d.work.objectFrom==='c_place_type'?[]:[pick(d,typeLabel,'type_menu')]),...tail];
   case 'c_place_hint':return [...(canUseWhole(d)?[pick(d,wholePlaceLabel(d.work),'whole')]:[]),
    pick(d,'Не знаю точное место','unknown'),pick(d,'Изменить место','object_menu'),
    ...(d.work?.object&&!genericPlace(d.work.object)&&d.work.type!=='other'&&d.work.type!=='street'&&d.work.type!=='park'&&d.work.type!=='road'?
    [pick(d,'Указанного места достаточно','enough')]:[]),...tail];
   case 'c_whole':return [pick(d,'Да, ко всей территории','whole_yes'),pick(d,'Нет, уточнить место','hint'),...tail];
   case 'c_unknown':return [pick(d,'Продолжить без уточнения','unknown_ask'),...tail];
   case 'c_unknown_confirm':return [pick(d,'Да, продолжить','unknown_yes'),pick(d,'Нет, уточнить место','unknown'),...tail];
   case 'c_location_review':
    return [pick(d,'✅ Да, всё верно','location_yes'),
     [pick(d,'Изменить место','edit_place'),pick(d,'Изменить населённый пункт','change_settlement')],
     ...(ruleFor(d)?.details&&streetAddress(d.work.object||'')?
      [pick(d,d.work.hint?'Изменить квартиру или подъезд':'Указать квартиру или подъезд','address_detail')]:[]),
     ...(d.settlementEdit?[keepSettlement]:d.placeEdit?[keepPlace]:[])];
   case 'c_address_detail':return [back];
   case 'c_date':return d.editingDate?[pick(d,'Оставить прежнюю дату и время','cancel_date')]:[back,cancel];
   case 'c_files':return [pick(d,'Готово','files_done'),
    ...(d.fileMode==='initial'&&((d.attachments?.length||0)+(d.pending?.length||0)===0)?[]:
     d.fileMode==='initial'?[pick(d,'Продолжить без вложений','files_empty')]:[]),
    pick(d,d.fileMode==='extra'?'Отменить добавление фотографий':'Отменить загрузку','files_cancel'),
    pick(d,d.fileMode==='extra'?'Назад к обращению':'Назад','back')];
   case 'c_confirm':return [pick(d,'✅ Отправить обращение','send'),
    [pick(d,'Изменить описание проблемы','edit_desc'),pick(d,'Изменить место','address')],
    [pick(d,'Изменить дату и время','date_edit'),pick(d,'Добавить фото','add_files')],
    pick(d,'Управление вложениями','attachments'),pick(d,'Отменить создание обращения','discard')];
   case 'c_attachments':return [...d.attachments.map((a,i)=>pick(d,`${a.type==='video'?'Видео':'Фото'} № ${i+1}`,'file',i)),pick(d,'К проверке','preview')];
   case 'c_file':return [pick(d,'❌ Удалить вложение','delete_file'),pick(d,'Назад к вложениям','attachments')];
   case 'c_operation':return [pick(d,d.operation.yes,'confirm_operation',d.operation.id),pick(d,d.operation.no,'resume_operation',d.operation.id)];
   default:return [];
  }
 };
 function messageFor(step,d){
  const w=d.work||{};
  const rule=ruleFor(d);
  switch(step){
   case 'c_category':return 'Выберите категорию обращения:';
   case 'c_description':return 'Подробно опишите проблему (от 10 до 2000 символов).';
   case 'c_edit_description':return `**Изменение описания проблемы**\nТекущее описание: ${clip(d.description,2900)}\n\nВведите новое описание проблемы или оставьте прежнее.`;
   case 'c_settlement':return d.settlementEdit?
    `Сейчас указан населённый пункт: ${placeName(d.settlementEdit.work.settlement)}.\n\nВведите другое название или оставьте прежний населённый пункт.`:settlementPrompt;
   case 'c_place_confirm':return `Найден населённый пункт:\n\n${district(getSettlement(w.candidate))}.\n\nВы имели в виду этот населённый пункт?`;
   case 'c_place_type':return `**Где возникла проблема?**\n\nНаселённый пункт: ${placeName(w.settlement)}.`;
   case 'c_place_edit':return `**Где именно возникла проблема?**\n\nСейчас указано: ${w.landmark}\n\nНапишите новое место.\n\nНапример: ${placeExamples[w.type]||placeExamples.other}.`;
   case 'c_place_object':return rule?.prompt||placeTypes[w.type].prompt;
   case 'c_address_detail':return 'Укажите квартиру или подъезд, если это поможет исполнителю. Например: подъезд 2, кв. 15.';
   case 'c_place_hint':return `Вы указали: ${w.object}.\n`+(rule?.hint||({
     street:'Укажите номер ближайшего дома, перекрёсток, название остановки или другой ориентир.',
     park:'Где именно в парке находится проблема? Укажите вход, площадку, памятник или другой ориентир.',
     road:'Уточните участок: километр, поворот, мост или ближайший населённый пункт.',
     building:'Уточните название, адрес или ориентир, по которому можно найти объект.',
     other:'Укажите ближайший объект или ориентир, по которому можно найти место.'
    })[w.type]);
   case 'c_whole':return 'Правильно ли мы понимаем, что проблема относится ко всей указанной территории, а не к отдельному участку?';
   case 'c_unknown':return 'Если точный адрес неизвестен, опишите, что находится рядом, с какой стороны расположена проблема или как добраться до места.';
   case 'c_unknown_confirm':return 'Без ориентира исполнителю может быть сложно найти это место. Продолжить?';
   case 'c_location_review':
    return [rule?.details?'**Проверьте адрес**':'**Проверьте место происшествия**',
     `Населённый пункт: ${placeName(w.settlement)}`, `Место: ${w.landmark}`,
     ...(w.scope==='whole'?[wholePlaceLabel(w)]:[]),
     ...(w.scope==='uncertain'?['Точное место неизвестно.']:[]),'Всё верно?'].join('\n\n');
   case 'c_date':return `${d.editingDate?'Текущая дата: '+formatDate(d.incident_at)+'\n':''}Укажите дату и время происшествия (например, ${dateExample()}).`;
   case 'c_files':return `Прикрепите ${d.fileMode==='extra'?'дополнительные фотографии':'фотографии или видео'}. После загрузки нажмите «Готово».${d.fileMode==='extra'?'':' Если материалов нет, нажмите «Готово» без вложений.'}\nСохранено: ${d.attachments?.length||0}. Новых: ${d.pending?.length||0}. Лимит: 5.`;
   case 'c_attachments':return d.attachments.length?'Вложения к черновику':'Вложений нет.';
   case 'c_operation':return d.operation.prompt;
   default:return '';
  }
 }
 async function loadLocationRule(d){
  if(d.locationRule===undefined&&d.subcategory_id)d.locationRule=(await service.category(d.subcategory_id))?.location_rule??null;
 }
 async function screen(ctx,u,step,d,notice){
  d.screen=key();
  await service.setSession(u,step,d);
  if(step==='c_category'||step==='c_subcategory'){
   const isCategory=step==='c_category';
   const items=await service.categories(isCategory?null:d.category_id);
   const max=Math.max(0,Math.ceil(items.length/4)-1);
   const page=Math.min(d.page||0,max);
   const pairs=items.slice(page*4,page*4+4).map(x=>pick(d,x.name,isCategory?'category':'subcategory',x.id));
   if(page)pairs.push(pick(d,'Предыдущая страница','page',page-1));
   if(page<max)pairs.push(pick(d,'Следующая страница','page',page+1));
   if(!isCategory)pairs.push(pick(d,'Назад к категориям','back'));
   pairs.push(pick(d,'Отменить создание обращения','discard'));
   return send(ctx,notice||(isCategory?'Выберите категорию обращения:':'Выберите подкатегорию:'),buttons(pairs));
  }
  if(step==='c_place_choices'){
   const matches=matchingPlaces(d.work);
   const page=d.work.page||0;
   const pairs=matches.slice(page*4,page*4+4).map(row=>pick(d,clip(district(row),124),'candidate',row.id));
   if(page)pairs.push(pick(d,'Предыдущая страница','places_page',page-1));
   if((page+1)*4<matches.length)pairs.push(pick(d,'Следующая страница','places_page',page+1));
   pairs.push(pick(d,'Ввести другое название','place_again'));
   if(d.settlementEdit)pairs.push(pick(d,'Оставить прежний населённый пункт','keep_settlement'));
   return send(ctx,d.work.suggestions?'Точного совпадения нет. Выберите похожий населённый пункт или введите другое название.':'Найдено несколько населённых пунктов. Выберите подходящий:',buttons(pairs));
  }
  if(step==='c_confirm'){
   const [cat,sub]=await Promise.all([service.category(d.category_id),service.category(d.subcategory_id)]);
   const fileCounts=[['image','фото'],['video','видео']].map(([type,label])=>{
    const count=d.attachments.filter(a=>a.type===type).length;
    return count?`${count} ${label}`:'';
   }).filter(Boolean);
   const address=d.landmark;
   const text=['**Проверьте обращение**',`Гражданин: ${u.full_name}`,`Категория: ${cat?.name}`,
    `Подкатегория: ${sub?.name}`,`Населённый пункт: ${placeName(d.settlement_id)}`,`Место: ${address}`,
    `Дата и время: ${formatDate(d.incident_at)}`,`Описание проблемы: ${d.description}`,
    `Вложений: ${d.attachments.length}${fileCounts.length?' ('+fileCounts.join(', ')+')':''}`].join('\n');
   return send(ctx,text,buttons(stateActions(step,d)));
  }
  if(step==='c_file'){
   const item=d.attachments[d.fileIndex],attachment=item&&media(item);
   return send(ctx,attachment?`Вложение №${d.fileIndex+1}`:'Предпросмотр недоступен для этого вложения.',
    buttons(stateActions(step,d)),attachment?[attachment]:[]);
  }
  const prompt=messageFor(step,d);
  return send(ctx,notice?notice+'\n\n'+prompt:prompt,buttons(stateActions(step,d)));
 }
 function placeWork(d){
  return {settlement:d.settlement_id,type:d.place_type,object:d.place_object,hint:d.place_hint,
   landmark:d.landmark,scope:d.place_scope};
 }
 function changePlace(ctx,u,d,from){
  if(!d.placeEdit)d.placeEdit={from,work:from==='c_confirm'?null:{...d.work},hadSettlementEdit:!!d.settlementEdit};
  d.work||=placeWork(d);
  return screen(ctx,u,'c_place_edit',d);
 }
 function keepPlace(ctx,u,d){
  const {from,work,hadSettlementEdit}=d.placeEdit;
  delete d.placeEdit;
  if(!hadSettlementEdit)delete d.settlementEdit;
  d.work=work;
  return screen(ctx,u,from,d);
 }
 function changeSettlement(ctx,u,d,from){
  d.settlementEdit||={from,work:{...d.work},hadPlaceEdit:!!d.placeEdit};
  return screen(ctx,u,'c_settlement',d);
 }
 function keepSettlement(ctx,u,d){
  const {from,work,hadPlaceEdit}=d.settlementEdit;
  delete d.settlementEdit;
  if(!hadPlaceEdit)delete d.placeEdit;
  d.work=work;
  return screen(ctx,u,from,d);
 }
 function finishFiles(ctx,u,d,{dropNew=false,dropAll=false}={}){
  d.attachments=dropAll?[]:[...(d.attachments||[]),...(dropNew?[]:d.pending||[])];
  delete d.pending;
  delete d.fileMode;
  return preview(ctx,u,d);
 }
 function preview(ctx,u,d){
  d.attachments||=[];
  if(!d.settlement_id||!d.landmark){
   d.work=placeWork(d);
   return screen(ctx,u,d.work.settlement?'c_place_type':'c_settlement',d);
  }
  if(!d.incident_at)return screen(ctx,u,'c_date',d);
  return screen(ctx,u,'c_confirm',d);
 }
 function openOperation(ctx,u,step,d,kind,prompt,yes,no='Нет, продолжить'){
  d.operation={id:key(),step,kind,prompt,yes,no};
  return screen(ctx,u,'c_operation',d);
 }
 async function applyOperation(ctx,u,d){
  const {kind}=d.operation;
  delete d.operation;
  if(kind==='discard')return menu(ctx,u,'Создание обращения отменено.',true);
  if(kind==='files_cancel')return finishFiles(ctx,u,d,{dropNew:true});
  if(kind==='files_empty')return finishFiles(ctx,u,d,{dropAll:true});
  if(kind==='delete_file'){
   d.attachments.splice(d.fileIndex,1);
   delete d.fileIndex;
   return screen(ctx,u,'c_attachments',d);
  }
 }
 function startFiles(ctx,u,d,mode){
  d.fileMode=mode;
  d.pending||=[];
  return screen(ctx,u,'c_files',d);
 }
 function reviewPlace(ctx,u,d,scope){
  const w=d.work;
  w.scope=scope;
  const raw=w.object||'';
  const address=['street','building'].includes(w.type)?streetAddress(raw):null;
  const object=address||(w.type==='street'?streetLabel(raw):raw);
  w.landmark=[object,w.hint].filter(Boolean).join(', ')||'Точное место не указано';
  if(w.landmark.length>500)return screen(ctx,u,'c_place_hint',d,'Сократите адрес и ориентир до 500 символов в сумме.');
  return screen(ctx,u,'c_location_review',d);
 }
 async function resume(ctx,u,state){
  const d=state.data;
  d.attachments||=[];
  await loadLocationRule(d);
  if(d.editingPlace){
   d.placeEdit={from:'c_confirm',work:null};
   delete d.editingPlace;
   d.work||=placeWork(d);
   if(state.step==='c_address_menu'||d.operation?.kind==='location'){
    delete d.operation;
    return screen(ctx,u,'c_place_edit',d);
   }
  }
  if(state.step==='c_operation'&&['date','description'].includes(d.operation?.kind)){
   const step=d.operation.step;
   delete d.operation;
   return screen(ctx,u,step,d);
  }
  if(['c_landmark','c_address','c_address_choice','c_place_choice','c_date_choice'].includes(state.step)){
   d.work=placeWork(d);
   return screen(ctx,u,d.work.settlement?'c_place_type':'c_settlement',d);
  }
  if(state.step==='c_more_files')return startFiles(ctx,u,d,'extra');
  if(['c_files','c_confirm'].includes(state.step)&&!d.landmark)return preview(ctx,u,d);
  if(state.step==='c_settlement'&&!d.work)d.work=placeWork(d);
  return screen(ctx,u,state.step,d);
 }
 async function onText(ctx,u,state,text,attachments){
  const {step,data:d}=state;
  if(!d.screen||step==='c_address_menu'||d.editingPlace)return resume(ctx,u,state);
  await loadLocationRule(d);
  if(step==='c_description'||step==='c_edit_description'){
   if(text.length<10||text.length>2000)return screen(ctx,u,step,d,'Описание должно содержать от 10 до 2000 символов.');
   d.description=text;
   if(step==='c_edit_description')return preview(ctx,u,d);
   if(d.landmark)return preview(ctx,u,d);
   d.work=placeWork(d);
   return screen(ctx,u,'c_settlement',d);
  }
  if(step==='c_settlement'){
   const matches=findSettlements(text);
   if(!matches.length&&!suggestSettlements(text).length)return screen(ctx,u,step,d,'Населённый пункт не найден. Проверьте написание и повторите ввод.');
   if(matches.length===1){
    d.work.candidate=matches[0].id;
    delete d.work.candidateFrom;
    return screen(ctx,u,'c_place_confirm',d);
   }
   Object.assign(d.work,{query:text,page:0,suggestions:matches.length===0});
   return screen(ctx,u,'c_place_choices',d);
  }
  if(step==='c_address_detail'){
   const detail=text.trim();
   if(detail.length<2||detail.length>120)return screen(ctx,u,step,d,'Укажите квартиру или подъезд (до 120 символов).');
   d.work.hint=detail;
   return reviewPlace(ctx,u,d,'specific');
  }
  if(['c_place_edit','c_place_object','c_place_hint','c_unknown'].includes(step)){
   const value=normalizePlaceText(text);
   if(!value)return screen(ctx,u,step,d,'Укажите понятное название или ориентир длиной до 430 символов.');
   if(step==='c_place_object'||step==='c_place_edit'){
    d.work.type||=locationRules[d.locationRule]?.recommended||'other';
    const street=['street','building'].includes(d.work.type)&&streetAddress(value);
    const rule=ruleFor(d);
    const specific=rule?.details?Boolean(street):isSpecific(d.work.type,value);
    const route=d.work.type==='transit'&&/^(?:(?:маршрут(?:ка)?|номер)\s*)?№?\s*\d+[а-я]?\.?$/iu.test(value);
    Object.assign(d.work,{object:street?text.trim():value,hint:null,hintFrom:step});
    if(route)return reviewPlace(ctx,u,d,'whole');
    return specific?reviewPlace(ctx,u,d,'specific'):screen(ctx,u,'c_place_hint',d);
   }
   if(ruleFor(d)?.details&&streetAddress(value)){
    Object.assign(d.work,{object:text.trim(),hint:null});
    return reviewPlace(ctx,u,d,'specific');
   }
   if(genericPlace(value)||value.toLocaleLowerCase('ru')===d.work.object?.toLocaleLowerCase('ru'))
    return screen(ctx,u,step,d,'Укажите дополнительную деталь, по которой можно найти это место.');
   d.work.hint=value.replace(/^(Возле|Рядом|У|Около|Напротив|Между|Со стороны)(?=\s)/u,m=>m.toLocaleLowerCase('ru'));
   return reviewPlace(ctx,u,d,step==='c_unknown'&&!isSpecific(d.work.type,value)&&value.split(' ').length<4?'uncertain':'specific');
  }
  if(step==='c_date'){
   const when=parseMoscowDateTime(text);
   if(!when)return screen(ctx,u,step,d,'Введите существующую дату в формате ДД.ММ.ГГГГ ЧЧ:ММ.');
   if(when>new Date())return screen(ctx,u,step,d,'Указанные дата и время не могут быть позже текущего момента.');
   d.incident_at=when.toISOString();
   if(d.editingDate){delete d.editingDate;return preview(ctx,u,d);}
   return startFiles(ctx,u,d,'initial');
  }
  if(step==='c_files'){
   const allowed=d.fileMode==='extra'?attachments.filter(a=>a.type==='image'):attachments;
   if(!allowed.length||allowed.length!==attachments.length)return screen(ctx,u,step,d,'Отправьте разрешённое вложение или нажмите «Готово».');
   const newFiles=[...(d.pending||[]),...allowed];
   if(d.attachments.length+newFiles.length>5)return screen(ctx,u,step,d,'Допускается не более пяти вложений.');
   d.pending=newFiles;
   return screen(ctx,u,step,d);
  }
  return screen(ctx,u,step,d,'Выберите действие кнопкой.');
 }
 async function onClick(ctx,u,state,cmd,token,arg){
  if(!state?.step.startsWith('c_')||!token||token!==state.data.screen)
   return notify(ctx,'Кнопка устарела. Откройте текущий черновик через меню.');
  const {step,data:d}=state,w=d.work;
  if(step==='c_address_menu'||d.editingPlace)return resume(ctx,u,state);
  await loadLocationRule(d);
  if(step==='c_operation'){
   if(arg!==d.operation.id)return notify(ctx,'Подтверждение устарело.');
   if(cmd==='confirm_operation')return applyOperation(ctx,u,d);
   if(cmd==='resume_operation'){
    const previous=d.operation.step;
    delete d.operation;
    return screen(ctx,u,previous,d);
   }
   return send(ctx,'Подтвердите отмену или продолжите работу.');
  }
  if(cmd==='discard'&&['c_category','c_subcategory','c_description','c_date','c_confirm'].includes(step))
   return openOperation(ctx,u,step,d,'discard','Отменить создание обращения? Все данные и вложения этого черновика будут удалены. Восстановить черновик будет невозможно.',
    'Да, удалить черновик','Нет, продолжить оформление');
  if(cmd==='page'&&['c_category','c_subcategory'].includes(step)){d.page=Math.max(0,Number(arg)||0);return screen(ctx,u,step,d);}
  if(cmd==='category'&&step==='c_category'){
   const value=await service.category(arg);
   if(value?.active&&!value.parent_id){
    if(d.category_id!==value.id)delete d.subcategory_id;
    Object.assign(d,{category_id:value.id,categoryPage:d.page||0,page:0});
    return screen(ctx,u,'c_subcategory',d);
   }
  }
  if(cmd==='subcategory'&&step==='c_subcategory'){
   const value=await service.category(arg);
   if(value?.active&&value.parent_id===d.category_id){
    Object.assign(d,{subcategory_id:value.id,locationRule:value.location_rule});
    return screen(ctx,u,'c_description',d);
   }
  }
  if(cmd==='keep_place'&&d.placeEdit)return keepPlace(ctx,u,d);
  if(cmd==='keep_settlement'&&d.settlementEdit)return keepSettlement(ctx,u,d);
  if(cmd==='back'){
   if(step==='c_place_type'&&w?.typeBefore){
    const {screen:from,work}=w.typeBefore;
    d.work=work;
    return screen(ctx,u,from,d);
   }
   if(step==='c_place_confirm'&&w?.candidateFrom==='c_place_choices')return screen(ctx,u,'c_place_choices',d);
   if(step==='c_subcategory')d.page=d.categoryPage||0;
   if(step==='c_place_object'&&w?.objectFrom==='c_place_confirm')w.candidate=w.settlement;
   const back={c_subcategory:'c_category',c_description:'c_subcategory',c_settlement:'c_description',
    c_place_choices:'c_settlement',c_place_confirm:'c_settlement',c_place_type:w?.typeFrom||'c_settlement',
    c_place_object:w?.objectFrom||'c_place_type',c_place_hint:w?.hintFrom||'c_place_object',
    c_unknown:w?.unknownFrom||(w?.object?'c_place_hint':'c_place_object'),
    c_unknown_confirm:'c_unknown',c_whole:'c_place_hint',
    c_address_detail:'c_location_review',c_date:'c_location_review',c_files:'c_date'}[step];
   if(step==='c_files'&&d.fileMode==='extra')return finishFiles(ctx,u,d);
   if(step==='c_date'){
    d.work={...placeWork(d),settlement:d.settlement_id,type:d.place_type,object:d.place_object,hint:d.place_hint,scope:d.place_scope};
    if(!d.work.settlement)return screen(ctx,u,'c_settlement',d);
    if(!d.work.type)return screen(ctx,u,'c_place_type',d);
   }
   if(back)return screen(ctx,u,back,d);
  }
  if(step==='c_place_choices'&&cmd==='places_page'){w.page=Math.max(0,Number(arg)||0);return screen(ctx,u,step,d);}
  if(step==='c_place_choices'&&cmd==='candidate'&&matchingPlaces(w).some(x=>x.id===arg)){
   w.candidate=arg;w.candidateFrom=step;return screen(ctx,u,'c_place_confirm',d);
  }
  if(['c_place_choices','c_place_confirm'].includes(step)&&cmd==='place_again')return screen(ctx,u,'c_settlement',d);
  if(step==='c_place_confirm'&&cmd==='place_yes'&&getSettlement(w.candidate)){
   const selected=w.candidate;
   if(d.settlementEdit?.work.settlement===selected)return keepSettlement(ctx,u,d);
   if(w.settlement!==selected)d.work={settlement:selected,candidate:selected,candidateFrom:w.candidateFrom,typeFrom:step};
   const recommended=locationRules[d.locationRule]?.recommended;
   if(!d.work.type&&recommended)Object.assign(d.work,{type:recommended,objectFrom:step});
   return screen(ctx,u,d.work.type?'c_place_object':'c_place_type',d);
  }
  if(step==='c_confirm'&&cmd==='address'||step==='c_location_review'&&cmd==='edit_place')
   return changePlace(ctx,u,d,step);
  if(w&&cmd==='change_settlement')return changeSettlement(ctx,u,d,step);
  if(w?.settlement&&cmd==='type_menu'){
   d.work={...w,typeBefore:{screen:step,work:{...w,typeBefore:undefined}}};
   return screen(ctx,u,'c_place_type',d);
  }
  if(step==='c_place_type'&&cmd==='type'&&Object.hasOwn(placeTypes,arg)){
   if(w.type!==arg)Object.assign(w,{type:arg,object:null,hint:null,landmark:null,scope:null});
   w.objectFrom=step;
   return screen(ctx,u,'c_place_object',d);
  }
  if(w?.type&&cmd==='object_menu')return screen(ctx,u,'c_place_object',d);
  if(['c_place_object','c_place_hint','c_unknown_confirm'].includes(step)&&cmd==='unknown'){
   if(step!=='c_unknown_confirm')w.unknownFrom=step;
   return screen(ctx,u,'c_unknown',d);
  }
  if(step==='c_unknown'&&cmd==='unknown_ask')return screen(ctx,u,'c_unknown_confirm',d);
  if(step==='c_unknown_confirm'&&cmd==='unknown_yes'){w.hint=null;return reviewPlace(ctx,u,d,'uncertain');}
  if(step==='c_place_hint'&&cmd==='whole'&&canUseWhole(d)){
   w.wholeFrom=step;
   return screen(ctx,u,'c_whole',d);
  }
  if(step==='c_whole'&&cmd==='hint')return screen(ctx,u,w.wholeFrom||'c_place_hint',d);
  if(step==='c_whole'&&cmd==='whole_yes'){
   if(w.wholeFrom==='c_place_hint')w.hint=null;
   delete w.wholeFrom;
   return reviewPlace(ctx,u,d,'whole');
  }
  if(step==='c_place_hint'&&cmd==='enough'&&w?.object)return reviewPlace(ctx,u,d,'specific');
  if(step==='c_location_review'&&cmd==='address_detail'&&ruleFor(d)?.details&&streetAddress(w.object||''))
   return screen(ctx,u,'c_address_detail',d);
  if(step==='c_location_review'&&cmd==='location_yes'){
   Object.assign(d,{settlement_id:w.settlement,landmark:w.landmark,place_type:w.type,place_object:w.object,place_hint:w.hint,place_scope:w.scope});
   delete d.work;
   delete d.settlementEdit;
   if(d.placeEdit?.from==='c_confirm'){delete d.placeEdit;return preview(ctx,u,d);}
   delete d.placeEdit;
   return screen(ctx,u,'c_date',d);
  }
  if(step==='c_confirm'&&cmd==='date_edit'){d.editingDate=true;return screen(ctx,u,'c_date',d);}
  if(step==='c_date'&&d.editingDate&&cmd==='cancel_date'){delete d.editingDate;return preview(ctx,u,d);}
  if(step==='c_confirm'&&cmd==='edit_desc')return screen(ctx,u,'c_edit_description',d);
  if(step==='c_edit_description'&&cmd==='cancel_desc')return preview(ctx,u,d);
  if(step==='c_confirm'&&cmd==='add_files')return d.attachments.length>=5?
   screen(ctx,u,'c_attachments',d,'Достигнут лимит в пять вложений.'):startFiles(ctx,u,d,'extra');
  if(step==='c_files'&&cmd==='files_done')return finishFiles(ctx,u,d);
  if(step==='c_files'&&cmd==='files_empty')return openOperation(ctx,u,step,d,'files_empty',
   'Продолжить без вложений? Все фотографии и видео из черновика будут исключены.','Да, продолжить без вложений','Нет, оставить вложения');
  if(step==='c_files'&&cmd==='files_cancel')return openOperation(ctx,u,step,d,'files_cancel',
   'Отменить добавление? Обращение и ранее сохранённые вложения останутся. Новые файлы этой операции будут исключены.',
   'Да, отменить добавление','Нет, продолжить загрузку');
  if(['c_confirm','c_file'].includes(step)&&cmd==='attachments')return screen(ctx,u,'c_attachments',d);
  if(step==='c_attachments'&&cmd==='preview')return preview(ctx,u,d);
  if(step==='c_attachments'&&cmd==='file'&&/^\d+$/.test(arg)&&d.attachments[Number(arg)]){
   d.fileIndex=Number(arg);return screen(ctx,u,'c_file',d);
  }
  if(step==='c_file'&&cmd==='delete_file'&&d.attachments[d.fileIndex])return openOperation(ctx,u,step,d,'delete_file',
   `Вы уверены, что хотите удалить вложение № ${d.fileIndex+1}?`,'Да, удалить','Нет, оставить');
  if(step==='c_confirm'&&cmd==='send'){
   const stored=[];
   for(const a of d.attachments)stored.push(await archive(a,'incoming'));
   return service.createComplaint(u,d,stored,true);
  }
  return notify(ctx,'Действие не подходит для текущего шага. Используйте кнопки последнего сообщения.');
 }
 return {start:(ctx,u)=>screen(ctx,u,'c_category',{attachments:[]}),resume,onText,onClick};
}


