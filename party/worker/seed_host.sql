-- Keith's own dish. created_at is early so it stays first on the menu.
INSERT INTO rsvps (id, edit_key, name, coming, kind, item, tease, allergens, avoid, created_at, updated_at)
SELECT 'host-keith', lower(hex(randomblob(16))), 'Keith', 'yes', 'Dish',
       'Chanterelle and shallot pappardelle',
       'A close friend taught me this in her East Bay kitchen.',
       'gluten, egg, dairy', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM rsvps WHERE id = 'host-keith');
