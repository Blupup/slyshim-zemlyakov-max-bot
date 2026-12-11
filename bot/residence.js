import {readFileSync} from 'node:fs';
import {editDistance,findSettlements,INCIDENT_REGION,normalizeSettlement,settlementInput,settlementKeys,
 similarSettlements,suggestSettlements} from './settlements.js';

const readDirectory=name=>JSON.parse(readFileSync(new URL('../data/'+name,import.meta.url),'utf8'));
const normalizeRegion=value=>normalizeSettlement(
 String(value??'').replace(/[.()\-–—]/gu,' ')
).replace(/(^| )обл(?= |$)/gu,'$1область').replace(/(^| )респ(?= |$)/gu,'$1республика');
const regions=readDirectory('residence-regions.json').map(([name,...aliases])=>({
 name,keys:[name,...aliases,name.replace(/ область$/u,''),name.replace(/ край$/u,''),name.replace(/^Республика /u,'')].map(normalizeRegion)
}));
const regionNames=new Set(regions.map(region=>region.name));
const settlements=new Map(Object.entries(readDirectory('residence-settlements.json')).map(([region,rows])=>
 [region,rows.map(([type,name,district])=>({type,name,district}))]));
for(const city of ['Москва','Санкт-Петербург','Севастополь'])settlements.set(city,[{type:'г',name:city}]);

export function findResidenceRegions(input){
 const key=normalizeRegion(input);
 if(key.length>100||!/^[а-я]+(?: [а-я]+)*$/u.test(key))return {matches:[],approximate:false};
 const exact=regions.filter(region=>region.keys.includes(key));
 if(exact.length)return {matches:exact.map(region=>region.name),approximate:false};
 if(key.length<4)return {matches:[],approximate:false};
 const prefixes=regions.filter(region=>region.keys.some(alias=>alias.startsWith(key)));
 if(prefixes.length)return {matches:prefixes.map(region=>region.name),approximate:true};
 if(key.length<5)return {matches:[],approximate:false};
 const ceiling=key.length>=8?2:1;
 const scored=regions.flatMap(region=>{
  const score=Math.min(...region.keys.filter(alias=>Math.abs(alias.length-key.length)<=ceiling)
   .map(alias=>editDistance(key,alias)));
  return score<=ceiling?[{name:region.name,score}]:[];
 }).sort((a,b)=>a.score-b.score||a.name.localeCompare(b.name,'ru'));
 return {matches:scored.map(region=>region.name),approximate:true};
}

export const isResidenceRegion=name=>regionNames.has(name);

export function findResidenceSettlements(region,input){
 input=String(input??'').replace(/^п\.г\.т\.\s*/iu,'пгт ');
 const rows=settlements.get(region)||[];
 const key=settlementInput(input);
 const exact=region===INCIDENT_REGION?findSettlements(input):rows.filter(row=>settlementKeys(row).has(key));
 if(exact.length)return {matches:exact,approximate:false};
 const matches=region===INCIDENT_REGION?suggestSettlements(input):similarSettlements(input,rows);
 return {matches,approximate:matches.length>0};
}
