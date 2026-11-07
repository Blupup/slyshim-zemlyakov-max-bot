import test from 'node:test';import assert from 'node:assert/strict';
import {toCsv,csvCell} from '../bot/export.js';
test('CSV quoting and unicode',()=>{
 assert.equal(csvCell('a,"b"'),`"a,""b"""`);
 assert.ok(toCsv([{Номер:'2026-0001',Категория:'Дороги, транспорт'}],['Номер','Категория']).includes('"Дороги, транспорт"'));
});
test('CSV formula injection neutralized',()=>{
 assert.equal(csvCell('=SUM(A1)'),`"'=SUM(A1)"`);
});
