ALTER TABLE categories ADD COLUMN IF NOT EXISTS location_rule text;

ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_place_type_check;
ALTER TABLE complaints ADD CONSTRAINT complaints_place_type_check
 CHECK (place_type IN ('street','park','road','building','other','transit'));

-- Identify standard subcategories by their original names once. After this
-- migration, the rule follows the category row through renames and reordering.
UPDATE categories sub
SET location_rule = rules.rule
FROM categories parent, (VALUES
 ('ЖКХ и коммунальные сети','Качество горячей воды','utility_building'),
 ('ЖКХ и коммунальные сети','Отопление, водоснабжение и электричество','utility_building'),
 ('ЖКХ и коммунальные сети','Мусор и контейнерные площадки','waste'),
 ('Дороги и транспорт','Ямы, выбоины и ремонт','street'),
 ('Дороги и транспорт','Тротуары, остановки, переходы','street'),
 ('Дороги и транспорт','Общественный транспорт','transit'),
 ('Благоустройство и общественные пространства','Парки, скверы и дворы','park'),
 ('Благоустройство и общественные пространства','Уличное освещение','lighting')
) AS rules(parent_name, sub_name, rule)
WHERE sub.parent_id=parent.id AND parent.name=rules.parent_name
  AND sub.name=rules.sub_name AND sub.location_rule IS NULL;
