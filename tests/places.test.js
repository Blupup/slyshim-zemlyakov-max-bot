import test from 'node:test';
import assert from 'node:assert/strict';
import {isSpecific,normalizePlaceText,streetAddress} from '../bot/places.js';
import {formatAuditEvent} from '../bot/audit-view.js';

test('адрес дома распознаёт номер, литеру, корпус и строение',()=>{
 const samples=[
  ['Ленина 7','ул. Ленина, д. 7'],['Ленина, 7','ул. Ленина, д. 7'],
  ['ул. Ленина, д. 7','ул. Ленина, д. 7'],['улица Ленина 7','улица Ленина, д. 7'],
  ['Шагова 121','ул. Шагова, д. 121'],['Войкова 15А','ул. Войкова, д. 15А'],
  ['Свердлова 10/2','ул. Свердлова, д. 10/2'],['Советская 15 корпус 2','ул. Советская, д. 15 корпус 2'],
  ['Мира 7 строение 1','ул. Мира, д. 7 строение 1']
 ];
 for(const [text,expected] of samples){
  assert.equal(streetAddress(normalizePlaceText(text)),expected);
  assert.ok(isSpecific('building',text));
  assert.ok(isSpecific('street',text));
 }
 for(const text of ['Войкова','Школа № 30','Трасса Р-243','Парк 50-летия Победы','Маршрут 33'])
  assert.equal(streetAddress(text),null);
 assert.ok(isSpecific('park','Парк Победы возле главного входа'));
 assert.equal(isSpecific('park','Парк Победы'),false);
 assert.ok(isSpecific('road','Трасса Р-243 км 15'));
 assert.ok(isSpecific('transit','Маршрут 33'));
});

test('аудит показывает фактический номер, без неизвестных статусов и необработанных полей',()=>{
 const date='2026-12-10T12:00:00Z';
 const event=formatAuditEvent({created_at:date,action:'status_changed',entity:'complaints',entity_id:13,
  reg_number:'2026-0427',details:{to:'in_work',from:'unknown',token:'example'}});
 assert.match(event,/Изменён статус обращения\nОбращение №2026-0427\nНовое значение: В работе/);
 assert.doesNotMatch(event,/unknown|token|2026-0013/);
 const legacy=formatAuditEvent({created_at:date,action:'old_engine_event',entity:'responses',entity_id:27});
 assert.match(legacy,/предыдущей версии журнала\nОтвет исполнителя · внутренняя запись №27/);
 assert.doesNotMatch(legacy,/old_engine_event|responses/);
});
