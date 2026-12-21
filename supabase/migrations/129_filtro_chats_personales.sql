-- ============================================================
-- 129_filtro_chats_personales.sql — solo entran los leads validados
--
-- Piloto de una oficina inmobiliaria: cada asesor conecta su WhatsApp por QR
-- y sus chats personales NO deben guardarse. En las cuentas que lo activen, una
-- línea personal solo guarda chats de números que estén en su lista:
--   · los que la oficina le derivó (se agregan solos al asignarle el chat), y
--   · los que el propio asesor agrega.
-- El servidor descarta lo demás ANTES de crear contacto, chat o mensaje.
--
--   1. accounts.filtrar_personales: apagado por defecto. Las cuentas actuales
--      y sus líneas personales siguen exactamente igual.
--   2. whatsapp_config.solo_validados: se fija al conectar la línea y después no
--      cambia (si se pudiera prender luego, la oficina vería chats viejos).
--   3. leads_validados: la lista de cada asesor.
--   4. En una línea filtrada la oficina (dueño y admin) lee los chats, porque
--      todos son de leads validados. Las líneas sin filtro siguen privadas.
--   5. deals: en esas cuentas el asesor ve solo los negocios de sus clientes.
--
-- Requiere 116. Idempotente. La corre el dueño una vez en el SQL editor.
-- ============================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1 y 2. Interruptores
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS filtrar_personales BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS solo_validados BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.fijar_filtro_personal()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.solo_validados := NEW.line_kind = 'personal'
      AND COALESCE((SELECT filtrar_personales FROM accounts WHERE id = NEW.account_id), false);
  ELSE
    NEW.solo_validados := OLD.solo_validados;
    -- Una línea personal no se vuelve del negocio: abriría sus chats a todos.
    IF OLD.line_kind = 'personal' THEN
      NEW.line_kind := 'personal';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS fijar_filtro_personal ON public.whatsapp_config;
CREATE TRIGGER fijar_filtro_personal BEFORE INSERT OR UPDATE ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.fijar_filtro_personal();

-- 3. Lista de leads validados
CREATE TABLE IF NOT EXISTS public.leads_validados (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  asesor_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  telefono TEXT NOT NULL CHECK (telefono ~ '^[1-9][0-9]{7,14}$'),
  nombre TEXT CHECK (char_length(nombre) <= 120),
  origen TEXT NOT NULL DEFAULT 'asesor' CHECK (origen IN ('oficina', 'asesor')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, asesor_id, telefono)
);

-- Solo dígitos; un celular peruano de 9 cifras lleva el 51, como lo manda Meta.
CREATE OR REPLACE FUNCTION public.telefono_validado(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT CASE WHEN d ~ '^9[0-9]{8}$' THEN '51' || d ELSE d END
  FROM (SELECT regexp_replace(COALESCE(p, ''), '[^0-9]', '', 'g') AS d) x;
$$;

CREATE OR REPLACE FUNCTION public.limpiar_lead_validado()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  NEW.telefono := telefono_validado(NEW.telefono);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS limpiar_lead_validado ON public.leads_validados;
CREATE TRIGGER limpiar_lead_validado BEFORE INSERT OR UPDATE ON public.leads_validados
  FOR EACH ROW EXECUTE FUNCTION public.limpiar_lead_validado();

ALTER TABLE public.leads_validados ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.leads_validados FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.leads_validados TO authenticated;
GRANT ALL ON public.leads_validados TO service_role;

DROP POLICY IF EXISTS leads_validados_select ON public.leads_validados;
CREATE POLICY leads_validados_select ON public.leads_validados FOR SELECT USING (
  is_account_member(account_id, 'admin'::account_role_enum)
  OR (asesor_id = auth.uid() AND is_account_member(account_id, 'agent'::account_role_enum))
);
-- El asesor decide qué chats suyos entran; la oficina agrega solo al derivar
-- (disparador de abajo), así nadie valida un número personal por él.
DROP POLICY IF EXISTS leads_validados_insert ON public.leads_validados;
CREATE POLICY leads_validados_insert ON public.leads_validados FOR INSERT WITH CHECK (
  asesor_id = auth.uid() AND origen = 'asesor'
  AND is_account_member(account_id, 'agent'::account_role_enum)
);
DROP POLICY IF EXISTS leads_validados_delete ON public.leads_validados;
CREATE POLICY leads_validados_delete ON public.leads_validados FOR DELETE USING (
  is_account_member(account_id, 'admin'::account_role_enum)
  OR (asesor_id = auth.uid() AND is_account_member(account_id, 'agent'::account_role_enum))
);

-- La oficina deriva un chat de su número: ese cliente queda validado.
CREATE OR REPLACE FUNCTION public.validar_lead_derivado()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF NEW.assigned_agent_id IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.assigned_agent_id IS NOT DISTINCT FROM OLD.assigned_agent_id)
     OR NOT COALESCE((SELECT filtrar_personales FROM accounts WHERE id = NEW.account_id), false)
     OR (NEW.line_id IS NOT NULL AND linea_personal(NEW.line_id)) THEN
    RETURN NEW;
  END IF;
  INSERT INTO leads_validados (account_id, asesor_id, telefono, nombre, origen)
  SELECT NEW.account_id, NEW.assigned_agent_id, c.phone, left(c.name, 120), 'oficina'
    FROM contacts c
   WHERE c.id = NEW.contact_id AND c.account_id = NEW.account_id
     AND telefono_validado(c.phone) ~ '^[1-9][0-9]{7,14}$'
  ON CONFLICT (account_id, asesor_id, telefono) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Derivar nunca se cae por esto.
  RAISE WARNING 'validar_lead_derivado: %', SQLERRM;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS validar_lead_derivado ON public.conversations;
CREATE TRIGGER validar_lead_derivado AFTER INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.validar_lead_derivado();

REVOKE ALL ON FUNCTION public.fijar_filtro_personal() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validar_lead_derivado() FROM PUBLIC, anon, authenticated;

-- 4. La oficina lee las líneas filtradas; las personales sin filtro, solo su dueño
CREATE OR REPLACE FUNCTION public.puede_leer_linea_personal(p_line UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM whatsapp_config w
     WHERE w.id = p_line AND w.line_kind = 'personal'
       AND ((w.owner_user_id IS NOT NULL AND w.owner_user_id = auth.uid())
            OR (w.solo_validados AND is_account_member(w.account_id, 'admin'::account_role_enum)))
  );
$$;
REVOKE ALL ON FUNCTION public.puede_leer_linea_personal(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.puede_leer_linea_personal(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations FOR SELECT
  USING (
    CASE WHEN line_id IS NOT NULL AND public.linea_personal(line_id)
      THEN public.puede_leer_linea_personal(line_id)
      ELSE can_access_conversation(account_id, assigned_agent_id, area)
    END
  );
DROP POLICY IF EXISTS messages_select ON public.messages;
CREATE POLICY messages_select ON public.messages FOR SELECT USING (
  EXISTS (
    SELECT 1 FROM public.conversations c
    WHERE c.id = messages.conversation_id
      AND CASE WHEN c.line_id IS NOT NULL AND public.linea_personal(c.line_id)
            THEN public.puede_leer_linea_personal(c.line_id)
            ELSE can_access_conversation(c.account_id, c.assigned_agent_id, c.area)
          END
  )
);

-- 5. Embudo: en cuentas con filtro, cada asesor ve lo de sus clientes
CREATE OR REPLACE FUNCTION public.cuenta_filtra_personales(p_account UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT COALESCE((SELECT filtrar_personales FROM accounts WHERE id = p_account), false);
$$;
REVOKE ALL ON FUNCTION public.cuenta_filtra_personales(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cuenta_filtra_personales(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS deals_select ON public.deals;
CREATE POLICY deals_select ON public.deals FOR SELECT USING (
  is_account_member(account_id)
  AND (
    NOT public.cuenta_filtra_personales(account_id)
    OR is_account_member(account_id, 'admin'::account_role_enum)
    OR EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = deals.contact_id)
  )
);

COMMIT;

NOTIFY pgrst, 'reload schema';
