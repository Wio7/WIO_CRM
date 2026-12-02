-- ============================================================
-- 116_whatsapp_personal_ia.sql — WhatsApp personal del asesor e IA por canal
--
-- Pedido de Bryce (2026-12-02) para la app de Broker Home: el asesor conecta
-- su propio WhatsApp Business por QR (coexistencia de Meta) y en la app ve
-- dos franjas, "WhatsApp asistente" (la línea del negocio) y "WhatsApp
-- personal". Además elige dónde responde la IA: cada WhatsApp, Instagram y
-- Messenger por separado.
--
--   1. whatsapp_config: line_kind ('negocio' | 'personal'), owner_user_id
--      (dueño de la línea personal) y ai_enabled (la IA responde en esa
--      línea). Todo lo que ya existe queda 'negocio' con la IA prendida:
--      nada cambia para las cuentas actuales.
--   2. ai_configs: ai_instagram y ai_messenger (prendidas por defecto, como hoy).
--   3. Una línea personal solo la ve su dueño: ni el dueño de la cuenta ni
--      gerencia. conversations_select / messages_select / conversations_update
--      miran primero si el hilo es de una línea personal.
--   4. Los hilos nuevos de una línea personal nacen asignados a su dueño
--      (trigger que corre antes del reparto, por orden alfabético).
--
-- Requiere 103 (líneas por cuenta). Idempotente. La corre el dueño una vez en
-- el SQL editor de Supabase.
-- ============================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Líneas personales e IA por línea
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS line_kind TEXT NOT NULL DEFAULT 'negocio',
  ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ai_enabled BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_line_kind_check;
ALTER TABLE public.whatsapp_config
  ADD CONSTRAINT whatsapp_config_line_kind_check
  CHECK (line_kind IN ('negocio', 'personal'));

-- Una línea personal nunca es la principal de la cuenta.
ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_personal_no_principal;
ALTER TABLE public.whatsapp_config
  ADD CONSTRAINT whatsapp_config_personal_no_principal
  CHECK (line_kind = 'negocio' OR NOT is_primary);

-- 2. IA por canal de Meta
ALTER TABLE public.ai_configs
  ADD COLUMN IF NOT EXISTS ai_instagram BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ai_messenger BOOLEAN NOT NULL DEFAULT true;

-- 3. Privacidad de la línea personal
-- Dueño de la línea si es personal; NULL si es del negocio o no hay línea.
-- (Si el dueño se borró, owner_user_id queda NULL y nadie la ve.)
CREATE OR REPLACE FUNCTION public.linea_personal(p_line UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.whatsapp_config
     WHERE id = p_line AND line_kind = 'personal'
  );
$$;

CREATE OR REPLACE FUNCTION public.es_mi_linea_personal(p_line UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.whatsapp_config
     WHERE id = p_line AND line_kind = 'personal'
       AND owner_user_id IS NOT NULL AND owner_user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.linea_personal(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.es_mi_linea_personal(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.linea_personal(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.es_mi_linea_personal(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations FOR SELECT
  USING (
    CASE WHEN line_id IS NOT NULL AND public.linea_personal(line_id)
      THEN public.es_mi_linea_personal(line_id)
      ELSE can_access_conversation(account_id, assigned_agent_id, area)
    END
  );

DROP POLICY IF EXISTS messages_select ON public.messages;
CREATE POLICY messages_select ON public.messages FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = messages.conversation_id
      AND CASE WHEN c.line_id IS NOT NULL AND public.linea_personal(c.line_id)
            THEN public.es_mi_linea_personal(c.line_id)
            ELSE can_access_conversation(c.account_id, c.assigned_agent_id, c.area)
          END
  )
);

DROP POLICY IF EXISTS conversations_update ON public.conversations;
CREATE POLICY conversations_update ON public.conversations FOR UPDATE
  USING (
    CASE WHEN line_id IS NOT NULL AND public.linea_personal(line_id)
      THEN public.es_mi_linea_personal(line_id)
      ELSE can_access_conversation(account_id, assigned_agent_id, 'agent'::account_role_enum)
    END
  )
  WITH CHECK (is_account_member(account_id, 'agent'::account_role_enum));

-- 4. Hilos de una línea personal: siempre de su dueño
CREATE OR REPLACE FUNCTION public.asignar_hilo_personal()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_owner UUID;
BEGIN
  IF NEW.line_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT owner_user_id INTO v_owner
    FROM public.whatsapp_config
   WHERE id = NEW.line_id AND line_kind = 'personal';
  IF v_owner IS NOT NULL THEN
    NEW.assigned_agent_id := v_owner;
    NEW.area := NULL;
  END IF;
  RETURN NEW;
END;
$$;

-- "aa_" corre antes que "assign_new_conversation" (orden alfabético), que
-- respeta un assigned_agent_id ya puesto.
DROP TRIGGER IF EXISTS aa_asignar_hilo_personal ON public.conversations;
CREATE TRIGGER aa_asignar_hilo_personal BEFORE INSERT ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.asignar_hilo_personal();

COMMIT;

NOTIFY pgrst, 'reload schema';
