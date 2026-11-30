-- ============================================================
-- 115_liberacion_lote.sql — Cobranzas pide a Gerencia liberar un lote (tipo nuevo 'liberacion_lote')
-- WIO_CRM, por PR (main protegido). Correr en el SQL Editor de wioCRM (WioSuite).
--
-- Pedido (revision con la administradora, 2026-11-28; decision de Bryce 2026-11-30): enlazar
-- morosos con Leandro (Gerencia) de forma simple, porque el decide con Cobranzas si se libera
-- un lote. Cobranzas manda desde Morosos una solicitud "Liberar lote" con el cliente, el lote,
-- lo vencido y los dias de atraso; Gerencia la aprueba o la rechaza en Aprobar.
--
-- Qué cambia (REEMPLAZA 3 funciones de la 112; no toca tablas salvo el CHECK del tipo):
--   1. Tipo 'liberacion_lote' en el CHECK de gerencia_solicitudes.kind (se reemplaza la
--      restricción conservando los 7 tipos de la 112).
--   2. flujo_solicitudes_pagina y gerencia_solicitudes_conteo admiten el tipo nuevo
--      (por_kind pasa a tener 8 claves; las anteriores no cambian).
--   3. solicitud_crear: cobranzas y gerencia pueden crear 'liberacion_lote'. Las demás áreas
--      quedan EXACTAMENTE como estaban.
--   Aprobar NO libera nada solo: queda registrado quién aprobó y cuándo (gerencia_solicitud_resolver
--   es genérico). Liberar el lote en el catálogo sigue siendo un paso aparte (Legal/Marketing).
--
-- Requiere la 112 viva (la migración se detiene si las 3 funciones no llevan su marca).
-- Casos: CRM WIO\traspaso-catalogo\probar-115.mjs (PGlite, con 101, 102, 111 y 112 reales).
-- Idempotente — se puede volver a correr.
-- ============================================================
BEGIN;

-- ============================================================
-- 0. Guardas: las funciones que se reemplazan deben ser las de la 112 (o esta misma)
-- ============================================================
DO $$
DECLARE
  f text;
  v_src text;
BEGIN
  IF to_regclass('public.gerencia_solicitudes') IS NULL THEN
    RAISE EXCEPTION 'FALTA_GERENCIA_SOLICITUDES: aplicar antes la 101 y la 112';
  END IF;
  FOREACH f IN ARRAY ARRAY[
    'flujo_solicitudes_pagina(uuid,text,text,uuid,text,integer,integer)',
    'solicitud_crear(text,text,text,jsonb,text)',
    'gerencia_solicitudes_conteo()']
  LOOP
    IF to_regprocedure('public.' || f) IS NULL THEN
      RAISE EXCEPTION 'FALTA_FUNCION_PARA_LA_115: public.% (aplicar antes la 101 y la 112)', f;
    END IF;
    SELECT p.prosrc INTO v_src FROM pg_proc p WHERE p.oid = to_regprocedure('public.' || f);
    IF position('112_tecnica_solicitudes' IN v_src) = 0 AND position('115_liberacion_lote' IN v_src) = 0 THEN
      RAISE EXCEPTION 'NO_ES_LA_112: public.% no lleva la marca de la 112; la base se desvía del repo. NO aplicar la 115 hasta revisarla.', f;
    END IF;
  END LOOP;
END
$$;

-- ============================================================
-- 1. Tipo nuevo 'liberacion_lote' en el CHECK de gerencia_solicitudes.kind
-- ============================================================
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN SELECT con.conname, pg_get_constraintdef(con.oid) AS def
             FROM pg_constraint con
            WHERE con.conrelid = 'public.gerencia_solicitudes'::regclass AND con.contype = 'c'
              AND pg_get_constraintdef(con.oid) LIKE '%validacion_abono%'
  LOOP
    IF c.def NOT LIKE '%liberacion_lote%' THEN
      EXECUTE format('ALTER TABLE public.gerencia_solicitudes DROP CONSTRAINT %I', c.conname);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint con
                  WHERE con.conrelid = 'public.gerencia_solicitudes'::regclass AND con.contype = 'c'
                    AND pg_get_constraintdef(con.oid) LIKE '%liberacion_lote%') THEN
    ALTER TABLE public.gerencia_solicitudes
      ADD CONSTRAINT gerencia_solicitudes_kind_check
      CHECK (kind IN ('validacion_abono', 'carta_no_adeudo', 'promocion', 'compra_obra', 'modificacion_plan', 'otro', 'presupuesto', 'liberacion_lote'));
  END IF;
END
$$;

-- ============================================================
-- 2. Página de solicitudes (ayudante interno): admite el tipo nuevo
-- ============================================================
CREATE OR REPLACE FUNCTION public.flujo_solicitudes_pagina(
  p_cuenta uuid, p_estado text, p_kind text, p_user uuid, p_area text, p_limit integer, p_offset integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  -- 115_liberacion_lote
  v_total integer;
  v_items jsonb;
  v_lim   integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_off   integer := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF p_estado IS NOT NULL AND p_estado NOT IN ('pendiente', 'aprobada', 'rechazada', 'delegada', 'cancelada') THEN
    RAISE EXCEPTION 'Estado no válido' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('validacion_abono', 'carta_no_adeudo', 'promocion', 'compra_obra', 'modificacion_plan', 'otro', 'presupuesto', 'liberacion_lote') THEN
    RAISE EXCEPTION 'Tipo de solicitud no válido' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_total FROM public.gerencia_solicitudes s
   WHERE s.account_id = p_cuenta
     AND (p_estado IS NULL OR s.estado = p_estado)
     AND (p_kind IS NULL OR s.kind = p_kind)
     AND (p_user IS NULL OR s.solicitado_por = p_user OR s.solicitado_area = p_area);
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', t.id, 'kind', t.kind, 'estado', t.estado, 'entity_type', t.entity_type, 'entity_id', t.entity_id,
           'resumen', t.resumen, 'nota', t.nota, 'solicitado_por_nombre', t.solicitado_por_nombre,
           'solicitado_area', t.solicitado_area, 'created_at', t.created_at,
           'resuelta_por_nombre', t.resuelta_por_nombre, 'resuelta_at', t.resuelta_at,
           'nota_resolucion', t.nota_resolucion, 'delegacion_id', t.delegacion_id)
         ORDER BY t.created_at DESC, t.id), '[]'::jsonb)
    INTO v_items
    FROM (SELECT s.* FROM public.gerencia_solicitudes s
           WHERE s.account_id = p_cuenta
             AND (p_estado IS NULL OR s.estado = p_estado)
             AND (p_kind IS NULL OR s.kind = p_kind)
             AND (p_user IS NULL OR s.solicitado_por = p_user OR s.solicitado_area = p_area)
           ORDER BY s.created_at DESC, s.id
           LIMIT v_lim OFFSET v_off) t;
  RETURN jsonb_build_object('items', v_items, 'total', v_total);
END;
$$;

ALTER FUNCTION public.flujo_solicitudes_pagina(uuid,text,text,uuid,text,integer,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.flujo_solicitudes_pagina(uuid,text,text,uuid,text,integer,integer) FROM PUBLIC, anon, authenticated;

-- ============================================================
-- 3. Crear y contar
-- ============================================================
CREATE OR REPLACE FUNCTION public.solicitud_crear(
  p_kind text, p_entity_type text, p_entity_id text, p_resumen jsonb, p_nota text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  -- 115_liberacion_lote
  v_rol text;
  v_ok  text[];
  v_id  uuid;
BEGIN
  v_rol := public.flujo_exigir(ARRAY['gerencia', 'cobranzas', 'administracion', 'contabilidad', 'tecnica'],
                               'Tu área no puede crear solicitudes');
  IF p_kind IS NULL OR p_kind NOT IN ('validacion_abono', 'carta_no_adeudo', 'promocion', 'compra_obra', 'modificacion_plan', 'otro', 'presupuesto', 'liberacion_lote') THEN
    RAISE EXCEPTION 'Tipo de solicitud no válido' USING ERRCODE = '22023';
  END IF;
  v_ok := CASE v_rol
            WHEN 'gerencia' THEN ARRAY['validacion_abono', 'carta_no_adeudo', 'promocion', 'compra_obra', 'modificacion_plan', 'otro', 'presupuesto', 'liberacion_lote']
            WHEN 'cobranzas' THEN ARRAY['validacion_abono', 'carta_no_adeudo', 'promocion', 'modificacion_plan', 'liberacion_lote']
            WHEN 'administracion' THEN ARRAY['validacion_abono', 'compra_obra', 'otro']
            WHEN 'contabilidad' THEN ARRAY['otro']
            WHEN 'tecnica' THEN ARRAY['presupuesto', 'compra_obra', 'otro']
            ELSE ARRAY[]::text[]
          END;
  IF NOT (p_kind = ANY (v_ok)) THEN
    RAISE EXCEPTION 'Tu área no puede crear solicitudes de este tipo' USING ERRCODE = '42501';
  END IF;
  SELECT i.sol_id INTO v_id FROM public.flujo_solicitud_insertar(p_kind, p_entity_type, p_entity_id, p_resumen, p_nota) i;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.gerencia_solicitudes_conteo()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  -- 115_liberacion_lote
  v_cuenta uuid;
BEGIN
  PERFORM public.flujo_exigir(ARRAY['gerencia'], 'Solo gerencia');
  v_cuenta := public.flujo_cuenta();
  RETURN jsonb_build_object(
    'pendientes', (SELECT count(*) FROM public.gerencia_solicitudes s WHERE s.account_id = v_cuenta AND s.estado = 'pendiente'),
    'por_kind', (SELECT jsonb_object_agg(k.kind, (SELECT count(*) FROM public.gerencia_solicitudes s
                                                    WHERE s.account_id = v_cuenta AND s.estado = 'pendiente' AND s.kind = k.kind))
                   FROM unnest(ARRAY['validacion_abono', 'carta_no_adeudo', 'promocion', 'compra_obra', 'modificacion_plan', 'otro', 'presupuesto', 'liberacion_lote']) AS k(kind)));
END;
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.solicitud_crear(text,text,text,jsonb,text)',
    'public.gerencia_solicitudes_conteo()']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$$;

COMMIT;
