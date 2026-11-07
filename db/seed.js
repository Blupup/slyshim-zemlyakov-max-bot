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

export async function runSeed() {
 const sql = await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)),'schema.sql'),'utf8');
 await db.query(sql);
 await db.query("INSERT INTO settings(key,value) VALUES ('response_days','30'),('reaction_hours','24'),('rating_days','7') ON CONFLICT DO NOTHING");
 const count = await db.one('SELECT COUNT(*)::int AS total FROM categories');
 if (count.total === 0) {
  for (const [i,[name,subs]] of INITIAL_CATEGORIES.entries()) {
   const c = await db.one('INSERT INTO categories(name,sort_order) VALUES($1,$2) RETURNING id',[name,i]);
   for (const [j,sub] of subs.entries()) await db.query('INSERT INTO categories(name,parent_id,sort_order) VALUES($1,$2,$3)',[sub,c.id,j]);
  }
 }
 // Bootstrap administrators only by explicit IDs supplied at deployment.
 for (const maxId of (process.env.ADMIN_MAX_IDS || '').split(',').map(x=>x.trim()).filter(x=>/^\d+$/.test(x))) {
  await db.query(`INSERT INTO users(max_id,role,role_assigned_at) VALUES($1,'admin',now())
   ON CONFLICT(max_id) DO UPDATE SET role='admin',role_assigned_at=now()`,[maxId]);
 }
 console.log('✓ PostgreSQL: схема, категории и настройки готовы');
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 await runSeed(); await db.end();
}
