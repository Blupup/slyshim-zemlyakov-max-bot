import {readFileSync} from 'node:fs';

export const INCIDENT_REGION='Костромская область';
export const normalizeSettlement=value=>String(value??'').normalize('NFC').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/gu,' ');

let directory;
const aliases={
 'г':['город'],'п':['поселок'],'пгт':['поселок городского типа'],'с':['село'],
 'д':['деревня'],'рп':['рабочий поселок'],'сп':['сельский поселок'],
 'сл':['слобода'],'ст':['станция'],'х':['хутор'],'м':['местечко']
};
const normalizeType=value=>normalizeSettlement(value).replaceAll('.','');
const labelType=type=>/[.\s]$/.test(type)||type.length>3?type:`${type}.`;
export const settlementLabel=row=>`${labelType(row.type)} ${row.name}`;
export const settlementInput=value=>normalizeSettlement(value).replace(/^(\p{L}+\.)\s*(?=\p{L})/u,'$1 ');
export function settlementKeys(row){
 const type=normalizeType(row.type);
 return new Set([row.name,`${row.type} ${row.name}`,`${type}. ${row.name}`,`${type} ${row.name}`,
  ...(aliases[type]||[]).map(alias=>`${alias} ${row.name}`)].map(normalizeSettlement));
}

function load() {
 if(directory)return directory;
 let data;
 try {
  data=JSON.parse(readFileSync(new URL('../data/settlements.json',import.meta.url),'utf8'));
 } catch(error) {
  if(error.code==='ENOENT')throw new Error('Справочник населённых пунктов недоступен. Загрузите выгрузку ГАР по инструкции в README.');
  throw error;
 }
 if(data.region!=='44'||!data.settlements?.length)throw new Error('Некорректный справочник ГАР региона 44.');
 const byId=new Map(), byInput=new Map();
 for(const row of data.settlements){
  byId.set(row.id,row);
  for(const key of settlementKeys(row)){
   if(!byInput.has(key))byInput.set(key,[]);
   byInput.get(key).push(row);
  }
 }
 return directory={byId,byInput};
}

export const getSettlement=id=>load().byId.get(String(id));
export function findSettlements(input){
 return load().byInput.get(settlementInput(input))||[];
}


export function editDistance(left,right){
 let previous=Array.from({length:right.length+1},(_,i)=>i);
 for(let i=1;i<=left.length;i++){
  const row=[i];
  for(let j=1;j<=right.length;j++)
   row[j]=Math.min(previous[j]+1,row[j-1]+1,previous[j-1]+Number(left[i-1]!==right[j-1]));
  previous=row;
 }
 return previous[right.length];
}
export function suggestSettlements(input){
 return similarSettlements(input,load().byId.values());
}
export function similarSettlements(input,rows){
 const key=normalizeSettlement(input).replace(/^(?:г|город|д|деревня|с|село|п|поселок)\.?\s+/u,'');
 if(key.length<5||key.length>42)return [];
 const ceiling=key.length>=8?2:1;
 return [...rows].flatMap(row=>{
  const candidate=normalizeSettlement(row.name);
  if(Math.abs(candidate.length-key.length)>ceiling)return [];
  const score=editDistance(key,candidate);
  return score<=ceiling?[{row,score}]:[];
 }).sort((a,b)=>a.score-b.score||a.row.name.localeCompare(b.row.name,'ru')).slice(0,12).map(x=>x.row);
}
