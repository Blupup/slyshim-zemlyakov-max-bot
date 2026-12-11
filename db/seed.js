import db from './index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INITIAL_CATEGORIES = [
 ['Городские события и инфраструктура', ['Информирование о событиях','Предложения по организации','Жалобы на мероприятия (шум, перекрытия, мусор)']],
 ['Дороги и транспорт', ['Ямы, выбоины и ремонт','Ливневая канализация','Тротуары, остановки, переходы','Общественный транспорт']],
 ['Благоустройство и общественные пространства', ['Парки, скверы и дворы','Детские и спортивные площадки','Уличное освещение','Скамейки, урны, ограждения']],
 ['ЖКХ и коммунальные сети', ['Отопление, водоснабжение и электричество','Качество горячей воды','Мусор и контейнерные площадки']],
 ['Строительство и земельные вопросы', ['Шум от строительства','Ограждение стройплощадок','Самовольные постройки','Нарушения при благоустройстве']],
 ['Экология и зелёные насаждения', ['Вырубка и гибель деревьев','Несанкционированные свалки','Загрязнение, запахи и выбросы']],
 ['Правонарушения и безопасность', ['Общественный порядок','ПДД и парковка','Вандализм','Незаконная торговля и реклама','Животные и безопасность']],
 ['Социальная инфраструктура и городские сервисы', ['Школы, детсады, поликлиники и учреждения','МФЦ, госуслуги и порталы','Культура и спорт']],
];

export async function runSeed({bootstrapAdmins=true}={}) {
 const dir=path.dirname(fileURLToPath(import.meta.url));
 const initialPlaceRules=[
  [],['street',null,'street','transit'],['park',null,'lighting'],['utility_building','utility_building','waste']
 ];
 const sql=await fs.readFile(path.join(dir,'schema.sql'),'utf8');
 const migrationDir=path.join(dir,'migrations');
 const migrations=(await fs.readdir(migrationDir)).filter(name=>/^\d+-.+\.sql$/.test(name)).sort();
 const client=await db.connect();
 try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(4242892)');
  await client.query(sql);
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT now())');
  for(const name of migrations){
   const registered=await client.query('SELECT 1 FROM schema_migrations WHERE name=$1',[name]);
   if(registered.rowCount)continue;
   await client.query(await fs.readFile(path.join(migrationDir,name),'utf8'));
   await client.query('INSERT INTO schema_migrations(name) VALUES($1)',[name]);
  }
  await client.query("INSERT INTO settings(key,value) VALUES ('response_days','30'),('reaction_hours','24'),('rating_days','7') ON CONFLICT DO NOTHING");
  const {rows:[result]}=await client.query('SELECT COUNT(*)::int AS total FROM categories');
  if(result.total===0){
   for(const [i,[name,subs]] of INITIAL_CATEGORIES.entries()){
    const {rows:[category]}=await client.query('INSERT INTO categories(name,sort_order) VALUES($1,$2) RETURNING id',[name,i]);
    for(const [j,sub] of subs.entries())await client.query('INSERT INTO categories(name,parent_id,sort_order,location_rule) VALUES($1,$2,$3,$4)',
     [sub,category.id,j,initialPlaceRules[i]?.[j]??null]);
   }
  }
  // Bootstrap administrators only by explicit IDs supplied at deployment.
  for(const maxId of (bootstrapAdmins?process.env.ADMIN_MAX_IDS||'':'').split(',').map(x=>x.trim()).filter(x=>/^\d+$/.test(x))){
   await client.query(`INSERT INTO users(max_id,role,role_assigned_at) VALUES($1,'admin',now())
    ON CONFLICT(max_id) DO UPDATE SET role='admin',role_assigned_at=now()`,[maxId]);
  }
  await client.query('COMMIT');
 } catch(error) {
  await client.query('ROLLBACK');
  throw error;
 } finally {client.release();}
 console.log('✓ PostgreSQL: схема, категории и настройки готовы');
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 await runSeed(); await db.end();
}
