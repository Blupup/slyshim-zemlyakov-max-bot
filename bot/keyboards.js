// Layout is expressed as callback rows in both transports.
export function callbackRows(pairs) {
 const rows=[], navigation=[], pages=[];
 let home;
 for(const entry of pairs){
  const row=Array.isArray(entry[0])?entry:[entry];
  const actions=row.filter(pair=>{
   if(pair[1]!=='menu')return true;
   home=['🏠 Главное меню','menu'];
   return false;
  });
  if(!actions.length)continue;
  if(actions.every(isPage))pages.push(...actions);
  else if(actions.length===1&&isReturn(actions[0]))navigation.push(actions);
  else rows.push(actions);
 }
 if(home){
  if(navigation.length)navigation.at(-1).push(home);
  else navigation.push([home]);
 }
 const paging=pages.length>2?pages.map(page=>[page]):pages.length?[pages]:[];
 return [...rows,...paging,...navigation];
}
function isPage([label,action]){
 return /страница|более (?:новые|старые)/iu.test(label)&&/(?:page|audit_page)(?::|~)/.test(action);
}
export function isReturn([label,action]){
 return typeof action==='string'&& /^(?:[🏠⚙️⬅️➡️ ]+)?(?:Назад(?: к .+)?|К (?:отчёту|разбивкам|проверке|обращению|администрированию|списку(?: вложений)?)|Главное меню)$/u.test(label);
}
