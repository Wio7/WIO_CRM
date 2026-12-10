-- 155_asistentes_por_area (2026-12-10)
-- Asistentes de WhatsApp por área de Golden (Administración, Cobranzas,
-- Gerencia, Marketing, Técnica; Legal y Golden App ya existían).
-- 1) Los modos nuevos en las tablas del asistente del equipo (075).
-- 2) Teléfonos del equipo: varios números pueden entrar con una misma cuenta
--    (cuentas de área compartidas), cada uno con el nombre de la persona.
-- 3) whatsapp_team_member mira primero esa tabla.
-- 4) Los números se cargan aparte, fuera del repositorio.
-- Se puede correr más de una vez.

BEGIN;

-- 1. Modos nuevos.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tabla, c.conname
      FROM pg_constraint c
     WHERE c.contype = 'c'
       AND c.conrelid IN ('public.whatsapp_team_sessions'::regclass, 'public.whatsapp_team_messages'::regclass)
       AND pg_get_constraintdef(c.oid) ILIKE '%mode%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tabla, r.conname);
  END LOOP;
END $$;

ALTER TABLE public.whatsapp_team_sessions ADD CONSTRAINT whatsapp_team_sessions_mode_check
  CHECK (mode IS NULL OR mode IN ('caja', 'app', 'legal', 'cliente',
                                  'administracion', 'cobranzas', 'gerencia', 'marketing', 'tecnica'));
ALTER TABLE public.whatsapp_team_messages ADD CONSTRAINT whatsapp_team_messages_mode_check
  CHECK (mode IN ('caja', 'app', 'legal', 'administracion', 'cobranzas', 'gerencia', 'marketing', 'tecnica'));

-- 2. Teléfonos del equipo (últimos 9 dígitos, celular de Perú).
CREATE TABLE IF NOT EXISTS public.whatsapp_team_phones (
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  phone      text NOT NULL CHECK (phone ~ '^\d{9}$'),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  nombre     text NOT NULL CHECK (length(trim(nombre)) BETWEEN 1 AND 60),
  creado     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, phone)
);
ALTER TABLE public.whatsapp_team_phones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_team_phones FROM PUBLIC, anon, authenticated;

-- 3. Quién escribe: primero la tabla de teléfonos, después el teléfono del perfil (075).
CREATE OR REPLACE FUNCTION public.whatsapp_team_member(p_account uuid, p_phone text)
RETURNS TABLE (user_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH n AS (SELECT right(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), 9) AS tel)
  SELECT x.user_id, x.name FROM (
    SELECT t.user_id, t.nombre AS name, 0 AS orden
      FROM public.whatsapp_team_phones t, n
     WHERE t.account_id = p_account AND t.phone = n.tel AND length(n.tel) = 9
       AND EXISTS (SELECT 1 FROM public.whatsapp_team_accounts a WHERE a.account_id = p_account)
    UNION ALL
    SELECT p.user_id, COALESCE(NULLIF(split_part(trim(p.full_name), ' ', 1), ''), p.email), 1
      FROM public.profiles p, n
     WHERE EXISTS (SELECT 1 FROM public.whatsapp_team_accounts t WHERE t.account_id = p_account)
       AND length(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g')) >= 9
       AND right(regexp_replace(COALESCE(p.phone, ''), '\D', '', 'g'), 9) = n.tel
       AND (p.account_id = p_account
         OR EXISTS (SELECT 1 FROM public.cash_owners o WHERE o.account_id = p_account AND o.user_id = p.user_id))
  ) x
  ORDER BY x.orden,
           EXISTS (SELECT 1 FROM public.cash_owners o WHERE o.account_id = p_account AND o.user_id = x.user_id) DESC,
           x.user_id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.whatsapp_team_member(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_team_member(uuid, text) TO service_role;

-- 4. Los numeros del equipo se cargan aparte (no van al repositorio).

COMMIT;

NOTIFY pgrst, 'reload schema';

