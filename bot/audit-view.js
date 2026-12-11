import db from '../db/index.js';
import {clip,formatDate,ROLES,STATUSES} from './pure.js';

const labels={
 status_changed:'Изменён статус обращения',
 answer_submitted:'Ответ отправлен на согласование',
 answer_returned:'Ответ возвращён на доработку',
 answer_approved:'Ответ согласован',
 answer_rated:'Получена оценка ответа',
 rating_declined:'Гражданин отказался от оценки',
 personal_data_viewed:'Просмотрены персональные данные',
 personal_data_updated:'Обновлены персональные данные',
 executor_accepted:'Исполнитель принял обращение в работу',
 executor_assigned:'Назначен исполнитель',
 executor_declined:'Исполнитель отказался от обращения',
 assignment_waiting:'Обращение направлено на ручное распределение',
 complaint_created:'Создано обращение',
 attachment_saved:'Сохранено вложение',
 moderation_rejected:'Обращение отклонено',
 role_changed:'Изменена роль пользователя',
 user_blocked:'Изменён доступ пользователя',
 route_added:'Добавлен маршрут',
 route_removed:'Удалён маршрут',
 category_created:'Добавлена категория',
 subcategory_created:'Добавлена подкатегория',
 category_renamed:'Изменено название в справочнике',
 category_toggled:'Изменена видимость в справочнике',
 deadline_updated:'Изменён срок ответа',
 reaction_deadline_updated:'Изменён срок первой реакции',
 overdue_escalation:'Зафиксирована просрочка обращения',
 report_export:'Сформированы файлы отчёта',
 report_download:'Скачан отчёт',
 csv_export:'Выгружен CSV',
 report_export_failed:'Ошибка формирования или отправки отчёта',
 report_attachment_unavailable:'Вложение недоступно для отчёта'
};
const objects={complaints:'Обращение',responses:'Ответ исполнителя',users:'Пользователь',categories:'Запись справочника',routing:'Маршрут',settings:'Настройки'};
const display=(table,key)=>Object.hasOwn(table,key)?table[key]:null;
const clean=(value,length=105)=>clip(String(value||'').replace(/[\r\n]+/g,' ').replace(/[*_`[\]<>]/g,'').trim(),length);
const transition=(table,from,to)=>{
 const before=display(table,from),after=display(table,to);
 if(before&&after)return before+' → '+after;
 if(after)return 'Новое значение: '+after;
 if(before)return 'Прежнее значение: '+before;
};
export function formatAuditEvent(row){
 const d=row.details||{};
 const actor=clean(row.actor_name)||display(ROLES,row.actor_role)||(row.actor_id?'Пользователь №'+row.actor_id:'Система');
 const action=row.action==='user_blocked'&&typeof d.active==='boolean'
  ?d.active?'Доступ пользователя восстановлен':'Доступ пользователя заблокирован'
  :display(labels,row.action)||'Действие из предыдущей версии журнала';
 const subject=clean(row.target_name||(['categories','routing'].includes(row.entity)?d.name:null));
 const object=row.reg_number?'Обращение №'+row.reg_number:subject
  ?display(objects,row.entity)+': '+subject
  :row.entity_id?display(objects,row.entity)+' · внутренняя запись №'+row.entity_id
   :row.entity==='settings'?objects.settings:'';
 const executor=clean(row.executor_name);
 return [`**${formatDate(row.created_at)} — ${actor}**`,action,
  display(objects,row.entity)?object:row.entity_id?'Связанная запись №'+row.entity_id:'',
  executor?'Исполнитель: '+executor:'',
  row.action==='status_changed'?transition(STATUSES,d.from,d.to):null,
  row.action==='role_changed'?transition(ROLES,d.from,d.to):null,
  row.action==='category_toggled'&&typeof d.active==='boolean'?(d.active?'Запись показана':'Запись скрыта'):null,
  row.action==='deadline_updated'&&Number.isInteger(d.response_days)?'Срок ответа, дней: '+d.response_days:null,
  row.action==='reaction_deadline_updated'&&Number.isInteger(d.reaction_hours)?'Срок первой реакции, часов: '+d.reaction_hours:null,
  row.action==='answer_rated'&&Number.isInteger(Number(d.rating))&&Number(d.rating)>=1&&Number(d.rating)<=5?'Оценка: '+Number(d.rating):null
 ].filter(Boolean).join('\n');
}

export async function auditPage(requested){
 const size=6;
 // Count and page use the same PostgreSQL statement and snapshot.
 const result=await db.one(`WITH count_rows AS (SELECT count(*)::int AS total FROM audit_log),
  page_info AS (SELECT total, greatest(1, (total + $1::int - 1) / $1::int) AS pages FROM count_rows),
  bounds AS (SELECT *, LEAST($2::bigint, pages - 1)::int AS page FROM page_info),
  audit_rows AS (SELECT * FROM audit_log ORDER BY id DESC LIMIT $1 OFFSET (SELECT page * $1 FROM bounds))
  SELECT total,pages,page,COALESCE((SELECT json_agg(row_to_json(result) ORDER BY result.id DESC) FROM (
   SELECT a.*,coalesce(actor.full_name,actor.display_name) AS actor_name,c.reg_number,
    coalesce(cat.name,target.full_name,target.display_name) AS target_name,
    coalesce(executor.full_name,executor.display_name) AS executor_name
   FROM audit_rows a
   LEFT JOIN responses r ON a.entity='responses' AND a.entity_id=r.id
   LEFT JOIN complaints c ON c.id=CASE WHEN a.entity='complaints' THEN a.entity_id ELSE r.complaint_id END
   LEFT JOIN categories cat ON a.entity IN ('categories','routing') AND a.entity_id=cat.id
   LEFT JOIN users actor ON a.actor_id=actor.id
   LEFT JOIN users target ON a.entity='users' AND a.entity_id=target.id
   LEFT JOIN users executor ON executor.id=CASE WHEN a.details->>'executor_id' ~ '^[0-9]{1,18}$'
    THEN (a.details->>'executor_id')::bigint END
  ) result),'[]'::json) AS rows FROM bounds`,[size,requested]);
 return result;
}
