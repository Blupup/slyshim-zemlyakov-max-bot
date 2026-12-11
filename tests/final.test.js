
import test from 'node:test';
import assert from 'node:assert/strict';
import {feedbackMetrics,timeMetrics,quickPeriod} from '../bot/queries.js';
import {reportFilename,runReportBatch} from '../bot/report-jobs.js';
import {formatDate} from '../bot/pure.js';

test('точные сроки, медиана и отдельные исходы оценки',()=>{
 const created_at=new Date('2026-12-10T12:00:00Z');
 const timings=[3_000,120_000,120_000,691_200_000].map(ms=>({status:'closed',created_at,answered_at:new Date(+created_at+ms)}));
 const invalid=[{status:'rejected',created_at,answered_at:new Date(+created_at+100)},
  {status:'closed',created_at,answered_at:new Date(+created_at-100)},{status:'answered',created_at}];
 const even=timeMetrics([...timings,...invalid]);
 assert.deepEqual(even,{count:4,average:(691_200_000+243_000)/4,median:120_000,minimum:3_000,maximum:691_200_000});
 assert.equal(timeMetrics(timings.slice(0,3)).median,120_000);
 assert.equal(timeMetrics(timings.slice(0,1)).minimum,3000);
 assert.equal(timeMetrics(invalid).average,null);
 const feedback=feedbackMetrics([
  {status:'closed',rating:'satisfied'},{status:'closed',rating:'unsatisfied'},{status:'answered'},
  {status:'closed',delivered:true,rating_declined_at:created_at},{status:'closed',delivered:true,rating_expired_at:created_at},
  {status:'closed',delivered:true},{status:'rejected'},{status:'new'}
 ]);
 assert.equal(feedback.delivered,6);
 assert.equal(feedback.positive+feedback.negative+feedback.waiting+feedback.declined+feedback.expired+feedback.unknown,6);
 assert.equal(feedback.satisfaction,50);
 assert.equal(feedback.coverage,33.3);
});

test('имя отчёта, содержание и период используют московскую дату',()=>{
 for(const [stamp,visible,filename] of [
  ['2026-12-10T20:59:00Z','10.12.2026','2026-12-10'],
  ['2026-12-10T21:01:00Z','11.12.2026','2026-12-11'],
  ['2026-11-30T21:01:00Z','01.12.2026','2026-12-01'],
  ['2026-12-31T21:01:00Z','01.01.2027','2027-01-01']
 ]){
  const formedAt=new Date(stamp);
  assert.ok(formatDate(formedAt).startsWith(visible));
  assert.equal(quickPeriod('today',formedAt)[0],visible);
  assert.match(reportFilename('summary-pdf',{formedAt,reportId:'case'}),new RegExp(filename+'-case'));
 }
});

test('частичная ошибка пакета сохраняет уже отправленные части и форматы',async()=>{
 const delivered=[];
 const build=async()=>[Buffer.from('1'),Buffer.from('2'),Buffer.from('3')];
 const first=await runReportBatch({items:[{type:'summary-pdf'},{type:'detail-pdf'},{type:'statistics'}],build,
  deliver:async(type,buf,index)=>{
   if(type==='detail-pdf'&&index===1)throw new Error('test delivery');
   delivered.push([type,index]);
  }});
 assert.deepEqual(first.completed,['summary-pdf','statistics']);
 assert.deepEqual(first.failed,[{type:'detail-pdf',next:1,stage:'delivery'}]);
 const second=await runReportBatch({items:first.failed,build,deliver:async(type,buf,index)=>delivered.push([type,index])});
 assert.deepEqual(second.completed,['detail-pdf']);
 assert.equal(delivered.filter(x=>x[0]==='detail-pdf'&&x[1]===0).length,1);
});

