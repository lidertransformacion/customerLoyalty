-- The real houses of Colombia, as libertariocoffee.com lists them (read 2026-12-01).
-- The four of the pilot (zona-g, calle-93, calle-85, usaquen) already exist and keep their ids.
-- None is a pilot store: an admin turns that on from the panel. Cartagena is listed but closed
-- (active = false) until it launches; Medellín opens with Bogotá.

INSERT INTO stores (id, name, city, market, timezone, sort_order, active) VALUES
  ('calle-109',      'Calle 109',            'Bogotá',    'CO', 'America/Bogota', 50,  true),
  ('calle-122',      'Calle 122 Flagship',   'Bogotá',    'CO', 'America/Bogota', 60,  true),
  ('specialized',    'Specialized Calle 122','Bogotá',    'CO', 'America/Bogota', 70,  true),
  ('adidas',         'adidas Brand Center',  'Bogotá',    'CO', 'America/Bogota', 80,  true),
  ('calle-79',       'Calle 79',             'Bogotá',    'CO', 'America/Bogota', 90,  true),
  ('calle-140',      'Calle 140',            'Bogotá',    'CO', 'America/Bogota', 100, true),
  ('salitre',        'Salitre',              'Bogotá',    'CO', 'America/Bogota', 110, true),
  ('ciudad-del-rio', 'Ciudad del Río',       'Medellín',  'CO', 'America/Bogota', 200, true),
  ('laureles',       'Laureles',             'Medellín',  'CO', 'America/Bogota', 210, true),
  ('manila',         'Manila',               'Medellín',  'CO', 'America/Bogota', 220, true),
  ('provenza',       'Provenza',             'Medellín',  'CO', 'America/Bogota', 230, true),
  ('getsemani',      'Getsemaní',            'Cartagena', 'CO', 'America/Bogota', 300, false)
ON CONFLICT (id) DO NOTHING;
