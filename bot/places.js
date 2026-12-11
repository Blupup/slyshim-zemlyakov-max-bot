export const placeTypes={
 street:{label:'Улица или двор',whole:'Вся улица или двор',wholeButton:'Проблема на всей улице / во дворе',change:'Изменить улицу',
  prompt:'Укажите улицу и номер ближайшего дома, перекрёсток или другой ориентир. Например: ул. Войкова, возле дома № 15.'},
 park:{label:'Парк или сквер',whole:'Вся территория парка или сквера',wholeButton:'Проблема во всём парке',change:'Изменить название парка',
  prompt:'Укажите парк или сквер и часть территории. Например: Парк Победы, возле главного входа.'},
 road:{label:'Дорога или трасса',whole:'Весь указанный участок',wholeButton:'Проблема на всём участке',change:'Изменить дорогу',
  prompt:'Укажите название или номер дороги и уточните участок: километр, поворот или место между населёнными пунктами.'},
 building:{label:'Здание или организация',whole:'Всё здание или объект',wholeButton:'Проблема во всём здании',change:'Изменить название объекта',
  prompt:'Укажите здание, организацию, адрес или ориентир. Например: Школа № 30, возле центрального входа.'},
 transit:{label:'Маршрут транспорта',whole:'Весь маршрут',wholeButton:'Проблема на всём маршруте',change:'Изменить маршрут',
  prompt:'Укажите номер маршрута, остановку, номер транспорта или место происшествия. Для проблемы на всём маршруте достаточно его номера.'},
 other:{label:'Другое место',whole:'Вся указанная территория',wholeButton:'Проблема на всей территории',change:'Изменить описание места',
  prompt:'Опишите место и ориентиры своими словами. Например: возле моста со стороны набережной.'}
};
export const locationRules={
 utility_building:{recommended:'building',type:'building',whole:false,details:true,
  prompt:'Укажите адрес дома, в котором возникла проблема. Например: ул. Ленина, д. 7.',
  hint:'Укажите номер дома и улицу, если они известны. Квартиру или подъезд можно добавить при подтверждении адреса.'},
 waste:{recommended:'street',type:'street',prompt:'Укажите адрес ближайшего дома или расположение контейнерной площадки.',
  hint:'Укажите ближайший дом, двор или ориентир, по которому можно найти контейнерную площадку.'},
 street:{type:'street',hint:'Укажите номер ближайшего дома, перекрёсток, остановку или другой ориентир.'},
 park:{type:'park',hint:'Где именно в парке находится проблема? Укажите вход, площадку, памятник или другой ориентир.'},
 lighting:{type:'street',hint:'Укажите ближайший дом, перекрёсток или номер фонаря. Если света нет на всей улице, выберите «Проблема на всей улице / во дворе».'},
 transit:{recommended:'transit',type:'transit',hint:'Укажите номер маршрута, остановку, номер транспорта или место происшествия.'}
};
export const uncertainPlace='Точное местоположение не указано. Может потребоваться дополнительное уточнение.';
export function placeNotes(place){
 return [
  placeTypes[place.place_type]&&'Тип места: '+placeTypes[place.place_type].label.toLowerCase(),
  place.place_scope==='whole'&&'Масштаб проблемы: '+(placeTypes[place.place_type]?.whole||'Вся указанная территория').toLowerCase(),
  place.place_scope==='uncertain'&&uncertainPlace
 ].filter(Boolean);
}
export function normalizePlaceText(text){
 const value=String(text).normalize('NFC').trim().replace(/\s+/gu,' ').replace(/\s+([,.;])/gu,'$1');
 if(value.length>430||!/\p{L}{2}|\d/iu.test(value)||/^(.)\1+$/iu.test(value)||/^(?:не знаю|нет|там|тут|не помню|test|тест|asdf|йцук)[.! ]*$/iu.test(value))return '';
 const capitalized=value.replace(/^\p{L}/u,c=>c.toLocaleUpperCase('ru'));
 return capitalized.replace(/(^|\s)(дома|дом|д\.)\s+(?!№)(\d)/giu,'$1$2 № $3');
}
const streetPrefix=/^(?:ул(?:ица)?\.?|просп(?:ект)?\.?|пр-т|пер(?:еулок)?\.?|бульвар|бул\.|шоссе|наб(?:ережная)?\.?|площадь|пл\.)\s+/iu;
const namedObject=/^(?:школа|лицей|гимназия|детский сад|контейнерная площадка|парк|сквер|трасса|дорога|остановка|маршрут|магазин|больница|поликлиника|участок|возле|около|напротив|рядом|дом|здание)(?:\s|№|$)/iu;
export function streetAddress(value){
 const match=/^(.+?)(?:\s*,\s*|\s+)(?:(?:д(?:ом)?\.?)\s*|№\s*)?№?\s*(\d{1,5}[а-я]?(?:[\/-]\d{1,5}[а-я]?)?)(?:[\s,]+(корпус|корп\.|строение|стр\.)\s*№?\s*(\d{1,5}[а-я]?))?\.?$/iu.exec(String(value).trim().replace(/\s+/gu,' '));
 if(!match)return null;
 const [,rawStreet,number,unit,unitNumber]=match;
 const street=rawStreet.trim();
 const name=street.replace(streetPrefix,'');
 if(namedObject.test(street)||!/^[\p{L}\d][\p{L}\d .«»'-]*$/u.test(name)||!/\p{L}{2}/u.test(name)||
    /(?:километр|км|остановка|вход|фонарь|дом)$/iu.test(name))return null;
 const prefix=street.match(streetPrefix)?.[0].toLocaleLowerCase('ru');
 return (prefix?prefix+name:streetLabel(name))+
  ', д. '+number+(unit?' '+(/^корп/iu.test(unit)?'корпус':'строение')+' '+unitNumber:'');
}
export const genericPlace=value=>/^(?:магазин|школа|дом|здание|улица|парк|сквер|дорога|трасса|остановка|где-то рядом)[.! ]*$/iu.test(value);
const marker=/^(?:у|возле|около|напротив|между|рядом с|около|со стороны|у въезда|у входа|на подъезде|во дворе)\s+\S/iu;
export function isSpecific(type,value){
 const parts=value.split(/[,;]\s*/u);
 if(['street','building'].includes(type)&&streetAddress(value))return true;
 if(parts.length>1&&parts[1].length>=3)return true;
 if(marker.test(value)&&value.split(' ').length>=3)return true;
 switch(type){
  case 'street':return /(?:возле|около|напротив|рядом с)\s+.+\d|перекр[её]ст|пересечен|(?:^|\s)(?:д\.|дом[а]?|корпус)\s*№?\s*\d/iu.test(value);
  case 'park':return /(?:возле|около|рядом с|на)\s+(?:главн\w*|центральн\w*|детск\w*|вход[а-я]*|площадк[а-я]*|памятник[а-я]*|алле[а-я]*)/iu.test(value);
  case 'road':return /(?:\d+\s*(?:[-‑][а-я]+\s+)?(?:км|километр)|(?:км|километр)\s*\d+)|между\s+.+\s+и\s+.+|(?:возле|у)\s+(?:поворот|съезд)/iu.test(value);
  case 'transit':return /^(?:(?:маршрут(?:ка)?|автобус|троллейбус|номер)\s*)?№?\s*\d{1,4}[а-я]?(?:\s|$)|остановк[аиуе]\s+[«"\p{L}]/iu.test(value);
  case 'building':return /[«"]\S[^»"]+[»"]|(?:дом|д\.)\s*№?\s*\d+/iu.test(value);
  default:return value.split(' ').length>=5&&/\b\d|возле|рядом|со стороны|напротив/iu.test(value);
 }
}
export function streetLabel(value){
 return /^\p{L}{3,}(?:[- ]\p{L}{3,}){0,2}$/u.test(value)&&!/^(?:улица|переулок|проспект|бульвар|шоссе|двор|остановка)(?:\s|$)/iu.test(value)
  ?'ул. '+value:value;
}

