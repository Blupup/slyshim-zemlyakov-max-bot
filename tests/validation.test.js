import test from 'node:test';
import assert from 'node:assert/strict';
import {emailError,emailValid,normalizeName,normalizePhone,parseMoscowDateTime} from '../bot/pure.js';
import {findResidenceRegions,findResidenceSettlements} from '../bot/residence.js';
import {findSettlements,getSettlement} from '../bot/settlements.js';
import {dayStart,followingDay,quickPeriod} from '../bot/queries.js';
import {identifyMedia} from '../local/files.js';

test('регистрация принимает ФИО без отчества и форматирует телефон',()=>{
 assert.equal(normalizeName('  О’Нил   Жан-Люк '),'О’Нил Жан-Люк');
 assert.equal(normalizeName('Иванов Иван Иванович'),'Иванов Иван Иванович');
 for(const name of ['Иван','Иванов Иван2','Иванов Ааааа','Иванов Иван!'])assert.equal(normalizeName(name),null);
 assert.equal(normalizePhone('8 (999) 123-45-67'),'+79991234567');
 assert.equal(normalizePhone('+7 999 123 45 67'),'+79991234567');
 for(const phone of ['+7a9991234567','+7999123456','79991234567','+7(9991234567'])assert.equal(normalizePhone(phone),null);
});

test('календарные даты проверяются в Europe/Moscow',()=>{
 assert.equal(parseMoscowDateTime('29.02.2024 14:30').toISOString(),'2024-02-29T11:30:00.000Z');
 for(const value of ['31.02.2026 10:00','29.02.2026 10:00','15.12.2026 24:00','2026-12-10 10:00'])assert.equal(parseMoscowDateTime(value),null);
 assert.equal(dayStart('01.01.2026').toISOString(),'2025-12-31T21:00:00.000Z');
 assert.equal(followingDay('31.12.2026').toISOString(),'2026-12-31T21:00:00.000Z');
 assert.deepEqual(quickPeriod('previous',new Date('2026-01-02T00:00:00Z')),['01.12.2025','31.12.2025']);
});

test('поиск ГАР точный с учётом типа, е/ё и одноимённых деревень',()=>{
 const [town]=findSettlements('  Г.   КОЛОГРИВ ');
 assert.equal(town.name,'Кологрив');
 assert.equal(getSettlement(town.id).guid,town.guid);
 assert.deepEqual(findSettlements('город Кологрив'),[town]);
 assert.deepEqual(findSettlements('с. Кологрив'),[]);
 assert.deepEqual(findSettlements('Калагрив'),[]);
 assert.ok(findSettlements('д Ефимово').length>1);
 assert.deepEqual(findSettlements('Ефимово'),findSettlements('Ёфимово'));
});

test('локальные вложения распознаются по содержимому',()=>{
 assert.equal(identifyMedia(Buffer.from('<html>file</html>')),null);
 assert.equal(identifyMedia(Buffer.from([0xff,0xd8,0xff,0xe0])),'jpg');
 assert.equal(identifyMedia(Buffer.alloc(10*1024*1024+1)),null);
});

test('регион проживания распознаётся по полному имени, сокращению и опечаткам',()=>{
 for(const [input,name,approximate] of [
  ['Республика Татарстан','Республика Татарстан',false],['  ТАТАРСТАН  ','Республика Татарстан',false],
  ['костромская','Костромская область',false],['костромская обл.','Костромская область',false],
  ['подмосковье','Московская область',false],['питер','Санкт-Петербург',false],
  ['лен область','Ленинградская область',false],['башкирия','Республика Башкортостан',false],
  ['татарстн','Республика Татарстан',true],['кострамская область','Костромская область',true],
  ['Хабаровский край','Хабаровский край',false]
 ]){
  assert.deepEqual(findResidenceRegions(input),{matches:[name],approximate},input);
 }
 assert.deepEqual(findResidenceRegions('Москов').matches.sort(),['Москва','Московская область']);
 assert.deepEqual(findResidenceRegions('Алтай').matches.sort(),['Алтайский край','Республика Алтай']);
 assert.deepEqual(findResidenceRegions('Кёмёровская область'),findResidenceRegions('Кемеровская область'));
 for(const input of ['123456','абвгд','%@#','Татарстан 🐈',''])assert.deepEqual(findResidenceRegions(input).matches,[],input);
});

test('поиск места жительства использует только выбранный регион и различает одноимённые места',()=>{
 const region='Республика Татарстан';
 assert.equal(findResidenceSettlements(region,'г.казань').matches[0].name,'Казань');
 assert.equal(findResidenceSettlements(region,'п.г.т. Алексеевское').matches[0].type,'пгт');
 assert.equal(findResidenceSettlements(region,'Казн').matches.length,0);
 assert.equal(findResidenceSettlements(region,'Казаньь').approximate,true);
 assert.equal(findResidenceSettlements(region,'Высокая Гора').matches.length,2);
 assert.equal(findResidenceSettlements(region,'с. Высокая Гора').matches.length,1);
 assert.deepEqual(findResidenceSettlements(region,'Кострома').matches,[]);
 assert.equal(findResidenceSettlements('Костромская область','Кострома').matches[0].name,'Кострома');
});

test('почта принимает ASCII и проверяет точки, доменные метки и длину',()=>{
 const valid=['ivan@gmail.com','petrov@mail.ru','ivan.petrov@yandex.ru','ivan_petrov@example.com','user123@mail.ru',
  'user+work@example.com','user-name@example.com','USER123@EXAMPLE.COM','user@sub.example.com',' user@example.com ',
  'user@xn--e1afmkfd.xn--p1ai'];
 const characters=['ыы@фыа.com','иван@gmail.com','ivan@почта.ru','ivан@gmail.com','ivan@маil.ru','😊@gmail.com',
  'user\t@gmail.com','user@gmail.com\n','user@éxample.com'];
 const format=['ivan@gmail','ivan.gmail.com','ivan@@gmail.com','@gmail.com','ivan@','ivan petrov@gmail.com',
  'ivan..petrov@gmail.com','.ivan@gmail.com','ivan.@gmail.com','ivan@gmail..com','ivan@-gmail.com','ivan@gmail-.com',
  'ivan@gmail_com.ru','ivan(),@gmail.com','user@127.0.0.1','user@xn--.ru','a'.repeat(65)+'@gmail.com','','   '];
 for(const email of valid)assert.equal(emailValid(email),true,email);
 for(const email of characters)assert.equal(emailError(email),'characters',email);
 for(const email of format)assert.equal(emailError(email),'format',email);
});
