-- Brújula, migration 0014: every house takes part.
-- Forward only. Santiago, 2026-12-02: «dejémoslo por default, en todos los puntos habilitado».
--
-- Until now no store was a pilot store until an admin marked it (0001, 0008), so in a fresh
-- database «Pide y recoge» offered no house and the counter could register nothing. From here on
-- every store is one: the ones that exist now, and any store added later unless the panel says
-- otherwise. `active` still decides which houses are open (Cartagena stays closed); an admin can
-- still take a store out of the pilot from the panel.
-- The runner wraps this file in one transaction.

ALTER TABLE stores ALTER COLUMN pilot SET DEFAULT true;

UPDATE stores SET pilot = true WHERE pilot = false;
