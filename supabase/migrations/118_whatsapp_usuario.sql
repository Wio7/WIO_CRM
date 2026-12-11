-- 118: clientes de WhatsApp con nombre de usuario (BSUID).
--
-- Desde 2026 Meta deja usar un nombre de usuario en WhatsApp. Si el cliente
-- lo usa, el webhook puede llegar sin número (`messages[].from` y
-- `contacts[].wa_id` vacíos) y solo con su id de usuario por negocio
-- (`messages[].from_user_id` / `contacts[].user_id`, ej. "PE.1349120865...").
-- Para contestarle se manda `recipient: <id>` en vez de `to`.
-- https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
--
-- Antes el CRM guardaba a esos clientes con teléfono vacío y no podía
-- responderles ("Contact phone number not found").

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS whatsapp_user_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_whatsapp_user_id
  ON contacts (account_id, whatsapp_user_id)
  WHERE whatsapp_user_id IS NOT NULL;
