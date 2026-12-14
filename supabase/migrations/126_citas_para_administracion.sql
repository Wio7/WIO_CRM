-- 126: Administración y Gerencia ven TODAS las citas con el nombre y el celular del cliente,
-- como el dueño en la Golden App (Bryce, 2026-12-14).
--
-- Por qué una función y no abrir contacts: contacts_select (084) solo deja ver contactos al
-- admin de la cuenta; abrir la tabla entera a Administración mostraría todos los contactos del
-- CRM. Esta función entrega solo lo de cada cita (nombre y celular), y solo a quien puede.
--
-- Quién puede: dueño o Gerencia (is_owner_or_gerencia), o un miembro con área administracion,
-- contabilidad o gerencia en su perfil (igual que cash_panel_access, 092).

BEGIN;

CREATE OR REPLACE FUNCTION public.citas_de_la_cuenta(p_desde timestamptz, p_hasta timestamptz)
RETURNS TABLE (
  id uuid, user_id uuid, contact_id uuid, starts_at timestamptz, minutes smallint,
  kind text, status text, room text, notes text, created_by text,
  cliente text, celular text, atiende text, area text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Inicia sesión.' USING ERRCODE = '42501'; END IF;
  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta <= p_desde OR p_hasta - p_desde > interval '400 days' THEN
    RAISE EXCEPTION 'Rango de fechas no válido.' USING ERRCODE = '22023';
  END IF;

  SELECT pr.account_id INTO v_cuenta FROM public.profiles pr WHERE pr.user_id = auth.uid() LIMIT 1;
  IF v_cuenta IS NULL OR NOT (
       public.is_owner_or_gerencia(v_cuenta)
       OR (public.is_account_member(v_cuenta, 'agent') AND EXISTS (
             SELECT 1 FROM public.profiles p
              WHERE p.user_id = auth.uid() AND p.account_id = v_cuenta
                AND p.area IN ('administracion', 'contabilidad', 'gerencia')))
     ) THEN
    RAISE EXCEPTION 'Sin acceso a las citas de la cuenta.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT a.id, a.user_id, a.contact_id, a.starts_at, a.minutes, a.kind, a.status, a.room, a.notes, a.created_by,
           c.name, c.phone, pf.full_name, pf.area
      FROM public.appointments a
      LEFT JOIN public.contacts c ON c.id = a.contact_id AND c.account_id = a.account_id
      LEFT JOIN public.profiles pf ON pf.user_id = a.user_id AND pf.account_id = a.account_id
     WHERE a.account_id = v_cuenta
       AND a.starts_at >= p_desde AND a.starts_at < p_hasta
     ORDER BY a.starts_at
     LIMIT 3000;
END;
$$;

REVOKE ALL ON FUNCTION public.citas_de_la_cuenta(timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.citas_de_la_cuenta(timestamptz, timestamptz) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
