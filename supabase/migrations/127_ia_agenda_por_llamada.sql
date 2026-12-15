-- ============================================================
-- 127_ia_agenda_por_llamada.sql — la IA no ofrece horas: avisa que llaman
--
-- Pedido de Julio (Broker Home, 2026-12-15): los clientes se confundían
-- cuando la asistente les proponía horarios y terminaban sin agendar. Con
-- esto la IA ya no ofrece ni pide horas: le dice al cliente que en breve lo
-- llaman para agendar, y el asesor agenda en la llamada. Nace APAGADO para
-- todas las cuentas. Solo se prende en la de Julio. Idempotente.
-- ============================================================

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS ai_agenda_por_llamada BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN accounts.ai_agenda_por_llamada IS
  'La IA no ofrece horarios: avisa que un asesor llama en breve para agendar en la llamada.';

-- Cuenta de Julio Palli (Broker Home): agenda por llamada, sin agenda de la IA.
UPDATE accounts
   SET ai_agenda_por_llamada = true,
       ai_books_appointments = false
 WHERE id = 'd495a2dc-6d3b-43a1-8841-ab5a1f5a27fe';
