import test from 'node:test';import assert from 'node:assert/strict';
import {complaintStatus,emailValid,phoneValid,isoDate,numberedLabel,hasRole,STATUSES} from '../bot/pure.js';
import {safeMaxUrl} from '../storage/s3.js';
test('email and phone validation',()=>{
 assert.equal(emailValid('user@example.ru'),true);assert.equal(emailValid('nonsense'),false);
 assert.equal(phoneValid('+7 (999) 123-45-67'),true);assert.equal(phoneValid('hello'),false);
});
test('date and number format',()=>{
 assert.equal(isoDate('2026-09-22 14:30') instanceof Date,true);
 assert.equal(isoDate('2026-90-99'),null);assert.equal(numberedLabel(2026,12),'2026-0012');
});
test('roles and lifecycle',()=>{
 assert.equal(hasRole({is_active:true,role:'moderator'},'moderator','admin'),true);
 assert.equal(hasRole({is_active:false,role:'admin'},'admin'),false);
 for(const s of ['new','rejected','in_work','info_requested','answer_preparing','approved','answered','closed','redirected']) assert.ok(STATUSES[s]);
});
test('этап обращения учитывает принятие и доработку',()=>{
 const pending={status:'in_work',executor_id:'12',executor_accepted_at:null};
 const accepted={...pending,executor_accepted_at:new Date()};
 assert.equal(complaintStatus(pending),'Ожидает принятия в работу');
 assert.equal(complaintStatus(accepted),'В работе');
 assert.equal(complaintStatus({...accepted,response_status:'revision'}),'Ответ требует доработки');
 assert.equal(complaintStatus({...accepted,status:'answer_preparing'}),'Ответ ожидает согласования');
});
test('prevent SSRF in user attachments',()=>{
 assert.equal(safeMaxUrl('http://localhost/private'),null);
 assert.equal(safeMaxUrl('https://evil.com?next=oneme.ru'),null);
 assert.ok(safeMaxUrl('https://i.oneme.ru/abc'));
});
