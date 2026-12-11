import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import db from './index.js';
import {runSeed} from './seed.js';
import * as service from '../bot/service.js';
import {findSettlements} from '../bot/settlements.js';
import {assignmentVersion} from '../bot/pure.js';

export const demoPeople=[
 {id:'10001',name:'Тестовый пользователь',username:'citizen_test',role:'citizen'},
 {id:'10002',name:'Нина Озерина',username:'citizen_nina_demo',role:'citizen',registered:true},
 {id:'10003',name:'Олег Берестов',username:'citizen_oleg_demo',role:'citizen',registered:true},
 {id:'20001',name:'Марина Ветрова',username:'moderator_test',role:'moderator'},
 {id:'30001',name:'Илья Луговой',username:'executor_test',role:'executor',specialty:'Дороги и транспорт'},
 {id:'30002',name:'Вера Ясенева',username:'executor_services_demo',role:'executor',specialty:'ЖКХ и коммунальные сети'},
 {id:'30003',name:'Роман Соснов',username:'executor_parks_demo',role:'executor',specialty:'Благоустройство и общественные пространства'},
 {id:'90001',name:'Дарья Мирная',username:'admin_test',role:'admin'}
];

export async function ensureDemoPeople(){
 if(process.env.LOCAL_SIMULATOR!=='1')throw new Error('Для демонстрационных данных требуется LOCAL_SIMULATOR=1 и отдельная база.');
 for(const person of demoPeople){
  await db.query(`INSERT INTO users(max_id,display_name,username,role,role_assigned_at,full_name,phone,email,address,consent_at)
   VALUES($1,$2,$3,$4,now(),$5,$6,$7,$8,CASE WHEN $5::text IS NULL THEN NULL ELSE now() END)
   ON CONFLICT(max_id) DO NOTHING`,[person.id,person.name,person.username,person.role,
    person.registered?person.name:null,person.registered?'+700000'+person.id:null,
    person.registered?`${person.username}@example.invalid`:null,person.registered?'Костромская область, Кострома':null]);
 }
}

const demoCases=[
 ['10002','Кологрив','Дороги и транспорт','Ямы, выбоины и ремонт','После осадков образовалась выбоина у остановки.','rated',8],
 ['10003','Шарья','ЖКХ и коммунальные сети','Качество горячей воды','В учебном доме снизилась температура горячей воды.','active',2],
 ['10002','Буй','Благоустройство и общественные пространства','Уличное освещение','Возле сквера не работает пешеходное освещение.','revision',4],
 ['10003','Галич','Экология и зелёные насаждения','Несанкционированные свалки','У лесной дороги появился строительный мусор.','waiting',3],
 ['10002','Нерехта','Дороги и транспорт','Ямы, выбоины и ремонт','У выезда с учебной улицы повреждено дорожное покрытие.','new',0],
 ['10003','Мантурово','ЖКХ и коммунальные сети','Мусор и контейнерные площадки','Повторная учебная заявка без новой информации.','rejected',12],
 ['10002','Кострома','Благоустройство и общественные пространства','Парки, скверы и дворы','Повреждено покрытие дорожки учебного сквера.','answered',45],
 ['10003','Волгореченск','Дороги и транспорт','Тротуары, остановки, переходы','Разметка на учебном переходе почти не видна.','overdue',34]
];

export async function seedDemo(){
 await ensureDemoPeople();
 const lock=await db.connect();
 try {
  await lock.query('SELECT pg_advisory_lock(4242894)');
  const people=Object.fromEntries(await Promise.all(demoPeople.map(async person=>[person.id,await service.findUser(person.id)])));
  const activeMatches=demoPeople.every(person=>people[person.id]?.role===person.role&&people[person.id].is_active);
  if(!activeMatches)throw new Error('Демонстрационные роли отличаются от исходных. Используйте отдельную базу для подготовки примеров.');
  const marker=await db.one("SELECT value FROM settings WHERE key='demo_routes_initialized'");
  if(!marker){
   for(const person of demoPeople.filter(person=>person.specialty)){
    await db.query(`INSERT INTO routing(subcategory_id,executor_id)
     SELECT sub.id,$1 FROM categories sub JOIN categories cat ON cat.id=sub.parent_id WHERE cat.name=$2
     ON CONFLICT DO NOTHING`,[people[person.id].id,person.specialty]);
   }
   await db.query("INSERT INTO settings(key,value) VALUES ('demo_routes_initialized','1') ON CONFLICT DO NOTHING");
  }
  const moderator=people['20001'];
  for(const [index,[citizenId,place,category,subcategory,description,target,daysAgo]] of demoCases.entries()){
   const citizen=people[citizenId];
   const title='Учебный пример. '+description;
   const key=`demo_case_${index+1}`;
   if(await db.one('SELECT 1 FROM settings WHERE key=$1',[key]))continue;
   let complaint=await db.one('SELECT * FROM complaints WHERE citizen_id=$1 AND description=$2',[citizen.id,title]);
   if(!complaint){
    const region=findSettlements('г. '+place)[0];
    const ids=await db.one(`SELECT cat.id AS category_id,sub.id AS subcategory_id FROM categories sub
     JOIN categories cat ON cat.id=sub.parent_id WHERE cat.name=$1 AND sub.name=$2`,[category,subcategory]);
    if(!ids||!region)throw new Error(`Не найден справочник для демонстрационного примера ${place} / ${subcategory}`);
    complaint=await service.createComplaint(citizen,{...ids,description:title,settlement_id:region.id,
     landmark:'Учебный ориентир',incident_at:new Date(Date.now()-(daysAgo*24+1)*3600000).toISOString()});
    await db.query(`UPDATE complaints SET created_at=created_at-$2::int*interval '1 day',
     due_at=due_at-$2::int*interval '1 day' WHERE id=$1`,[complaint.id,daysAgo]);
   }
   if(complaint.status==='new'&&target==='rejected'){
    await service.rejectComplaint(complaint.id,moderator,'Учебный пример повторного обращения.');
   }else if(target!=='new'&&target!=='rejected'){
    if(complaint.status==='new')complaint=await service.approveComplaint(complaint.id,moderator);
    if(['rated','answered','revision'].includes(target)){
     const last=await service.latestResponse(complaint.id);
     if(complaint.status==='in_work'&&!last){
      const executor=Object.values(people).find(person=>person.id===complaint.executor_id);
      if(!executor)throw new Error('Для учебного ответа требуется настроенный исполнитель');
      if(!complaint.executor_accepted_at)await service.acceptComplaint(complaint.id,executor,assignmentVersion(complaint));
      await service.submitAnswer(complaint.id,executor,'Обращение рассмотрено. Для учебного объекта запланирована проверка на месте.');
      complaint=await service.complaint(complaint.id);
     }
     if(complaint.status==='answer_preparing'){
      if(target==='revision')await service.returnAnswer(complaint.id,moderator,'Укажите срок проверки и ответственного.');
      else await service.approveAnswer(complaint.id,moderator);
     }
     if(target==='rated'){
      await service.markAnswerDelivered(complaint.id);
      if((await service.complaint(complaint.id)).status==='answered')await service.rateAnswer(complaint.id,citizen,'satisfied');
     }
    }
   }
   await db.query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT DO NOTHING',[key,complaint.id]);
  }
  console.log('Демонстрационные пользователи, маршруты и обращения подготовлены.');
 } finally {
  await lock.query('SELECT pg_advisory_unlock(4242894)');
  lock.release();
 }
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try {
  if(process.env.LOCAL_SIMULATOR!=='1')throw new Error('Команда доступна только в LOCAL_SIMULATOR=1');
  await runSeed({bootstrapAdmins:false});
  await seedDemo();
 } finally {await db.end();}
}

