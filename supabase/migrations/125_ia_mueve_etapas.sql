-- ============================================================
-- 125_ia_mueve_etapas.sql — interruptor para que la IA mueva etapas
--
-- Desde la 100 la IA pasa al cliente a "En seguimiento" o "Perdido" según
-- lo que dice. Ahora el dueño puede apagarlo desde su app (Mis WhatsApp e
-- IA > Habilidades de la asistente). Nace PRENDIDO: nadie cambia de
-- comportamiento al correr esto. Idempotente.
-- ============================================================

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS ai_moves_stages BOOLEAN NOT NULL DEFAULT true;

COMMENT ON COLUMN accounts.ai_moves_stages IS
  'La IA puede pasar al cliente a "En seguimiento" o "Perdido" según la conversación.';
