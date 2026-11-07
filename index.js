import 'dotenv/config';
import {runSeed} from './db/seed.js';
import bot,{flushNotifications} from './bot/bot.js';
import {runPeriodic} from './bot/service.js';

await runSeed();
const tick=async()=>{
 try{await runPeriodic();await flushNotifications();}
 catch(e){console.error('Периодическая обработка:',e);}
};
await tick();
setInterval(tick,Math.max(30_000,Number(process.env.JOB_INTERVAL_MS)||300_000)).unref();

// Retain the existing project's MAX polling recovery with exponential backoff.
async function runBot(){let delay=2000;
 for(;;){const start=Date.now();
  try{await bot.start();console.warn('Опрос MAX остановился. Повторное подключение.');}
  catch(e){console.error('MAX недоступен:',e?.message||e);}
  bot.stop();if(Date.now()-start>60000)delay=2000;
  await new Promise(r=>setTimeout(r,delay));delay=Math.min(60000,delay*2);
 }
}
runBot().catch(e=>{console.error(e);process.exitCode=1;});
process.on('unhandledRejection',e=>console.error('Неперехваченная ошибка:',e));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{bot.stop();process.exit(0);});
console.log('🤖 Слышим земляков: бот MAX запущен');
