-- ============================================================
-- 130_pagina_de_la_conversacion.sql — por qué página escribió el cliente
--
-- Una cuenta puede tener varias páginas de Facebook / cuentas de Instagram
-- conectadas (meta_pages, 037). La respuesta tiene que salir por la misma que
-- recibió el mensaje: el id del cliente en Meta es de esa página.
--
-- NULL = hilo anterior a esta migración o de otro canal. Se llena solo con el
-- siguiente mensaje del cliente.
--
-- Idempotente — se puede volver a correr.
-- ============================================================

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS meta_page_id text;

COMMENT ON COLUMN conversations.meta_page_id IS
  'Página de Facebook (meta_pages.page_id) que recibió el último mensaje de Messenger o Instagram; por ella se contesta.';

NOTIFY pgrst, 'reload schema';
