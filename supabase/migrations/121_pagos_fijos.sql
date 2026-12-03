-- Corrida en WioSuite como "116" (pagos fijos) el 2026-11-30. Renumerada a 121 en el repo porque main ya tenia 116_whatsapp_personal_ia.
-- ============================================================
-- 116_pagos_fijos.sql — Pagos fijos del mes (recordatorios) para Administración de Golden Habitat
-- WIO_CRM main. Correr en el SQL Editor de wioCRM (WioSuite).
--
-- Pedido de Celeste (2026-11-30): hoy avisa por un grupo de WhatsApp los pagos fijos del mes
-- (préstamos, alquileres, cisterna, luz, agua, teléfonos) y los dueños mandan el comprobante.
-- Quiere verlos en la app con recordatorio, número de cuenta/suministro, monto y quién paga.
--
-- Qué crea:
--   1. admin_pagos_fijos      — el pago fijo (qué, cuándo, cuánto, quién lo paga, cuándo vence el contrato).
--   2. admin_pagos_fijos_mes  — una fila por pago fijo y mes cuando se pagó (UNIQUE pago_fijo_id + mes).
--      Las dos tablas llevan RLS y NO tienen políticas ni GRANT: nadie lee ni escribe directo
--      (mismo patrón que contrato_verificaciones de la 110). Todo pasa por funciones SECURITY DEFINER.
--   3. Funciones (solo authenticated; el rol lo resuelve flujo_exigir de la 101):
--        pagos_fijos_lista(mes)                     leer: dueños/gerencia y área administración
--        pago_fijo_guardar(id, datos)               crear o editar: administración y dueños/gerencia
--        pago_fijo_activar(id, activo)              desactivar o reactivar
--        pago_fijo_pagar(id, mes, fecha, monto, nota)  marcar pagado (o corregir el pago del mes)
--        pago_fijo_deshacer(id, mes)                deshacer el pago del mes
--      Contabilidad y las demás áreas: nada (42501). Otra cuenta: nada (42501).
--      Cada escritura deja huella en erp_audit_events (flujo_audit, sin números de cuenta en el detalle).
--   4. admin_pagos_fijos.origen: texto opcional con la fila de la hoja de origen ("ALQUILERES fila 5")
--      para que la carga inicial sea idempotente aunque después se edite el concepto.
--      pagado_el y monto_pagado pueden ser NULL: es "pagado, pero sin fecha o monto registrado" (carga inicial).
--      comprobante_path queda reservado: esta versión de la app todavía no sube comprobantes.
--
-- Requiere (se detiene con un mensaje claro si falta algo): 084 (is_owner_or_gerencia), 099 (erp_audit_log),
-- 100 (gh_entregas_cuenta) y 101 (flujo_*).
-- No reemplaza ninguna función existente: no hay huella que comprobar.
--
-- Idempotente — se puede volver a correr.
-- ============================================================
BEGIN;

-- ============================================================
-- 0. Guardas
-- ============================================================
DO $$
DECLARE
  v_faltan text;
BEGIN
  SELECT string_agg(t, ', ') INTO v_faltan
    FROM unnest(ARRAY['accounts', 'profiles', 'erp_audit_events']) AS t
   WHERE to_regclass('public.' || t) IS NULL;
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALTAN_TABLAS_PARA_LA_116: % (aplicar antes 092 y 099)', v_faltan;
  END IF;

  SELECT string_agg(t, ', ') INTO v_faltan
    FROM unnest(ARRAY['flujo_exigir(text[],text)', 'flujo_rol()', 'flujo_cuenta()', 'flujo_nombre()',
                      'flujo_audit(text,text,text,text,jsonb)', 'flujo_texto(text,text,integer,integer)',
                      'flujo_app(text)', 'gh_entregas_cuenta()', 'is_owner_or_gerencia(uuid)']) AS t
   WHERE to_regprocedure('public.' || t) IS NULL;
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALTAN_FUNCIONES_PARA_LA_116: % (aplicar antes 084, 099, 100 y 101)', v_faltan;
  END IF;
END
$$;

-- ============================================================
-- 1. Tablas
-- ============================================================
CREATE TABLE IF NOT EXISTS public.admin_pagos_fijos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  concepto    text NOT NULL CHECK (length(btrim(concepto)) BETWEEN 1 AND 120),
  categoria   text NOT NULL DEFAULT 'otro' CHECK (categoria IN ('prestamo', 'alquiler', 'servicio', 'telefono', 'otro')),
  empresa     text CHECK (empresa IS NULL OR empresa IN ('golden', 'dream', 'personal')),
  dia_pago    smallint CHECK (dia_pago IS NULL OR dia_pago BETWEEN 1 AND 31),
  referencia  text CHECK (referencia IS NULL OR length(referencia) <= 80),
  monto       numeric(12,2) CHECK (monto IS NULL OR monto >= 0),
  quien_paga  text NOT NULL CHECK (quien_paga IN ('duenos', 'leandro', 'caja_chica')),
  vence_el    date,
  activo      boolean NOT NULL DEFAULT true,
  notas       text CHECK (notas IS NULL OR length(notas) <= 500),
  origen      text CHECK (origen IS NULL OR length(origen) <= 120),
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_pagos_fijos_por_cuenta
  ON public.admin_pagos_fijos (account_id, activo, dia_pago);
CREATE UNIQUE INDEX IF NOT EXISTS admin_pagos_fijos_origen_unico
  ON public.admin_pagos_fijos (account_id, origen) WHERE origen IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.admin_pagos_fijos_mes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  pago_fijo_id     uuid NOT NULL REFERENCES public.admin_pagos_fijos(id) ON DELETE CASCADE,
  mes              date NOT NULL CHECK (mes = date_trunc('month', mes)::date),
  pagado_el        date,
  monto_pagado     numeric(12,2) CHECK (monto_pagado IS NULL OR monto_pagado >= 0),
  comprobante_path text,
  nota             text CHECK (nota IS NULL OR length(nota) <= 500),
  registrado_por   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pago_fijo_id, mes)
);
CREATE INDEX IF NOT EXISTS admin_pagos_fijos_mes_por_cuenta
  ON public.admin_pagos_fijos_mes (account_id, mes);

ALTER TABLE public.admin_pagos_fijos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_pagos_fijos_mes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_pagos_fijos FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.admin_pagos_fijos_mes FROM PUBLIC, anon, authenticated;
-- Sin políticas y sin GRANT: solo se llega por las funciones de abajo.

-- ============================================================
-- 2. Ayudante interno: quién puede (sin GRANT)
-- ============================================================
-- Administración y dueños/gerencia de la cuenta Golden Habitat. Devuelve la cuenta.
CREATE OR REPLACE FUNCTION public.pagos_fijos_acceso()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  PERFORM public.flujo_exigir(ARRAY['administracion', 'gerencia'], 'Solo administración o gerencia');
  v_cuenta := public.flujo_cuenta();
  IF v_cuenta IS NULL OR v_cuenta IS DISTINCT FROM public.gh_entregas_cuenta() THEN
    RAISE EXCEPTION 'Sin permiso para los pagos fijos' USING ERRCODE = '42501';
  END IF;
  RETURN v_cuenta;
END;
$$;

-- Primer día del mes de una fecha; el mes es obligatorio.
CREATE OR REPLACE FUNCTION public.pagos_fijos_mes(p_mes date)
RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF p_mes IS NULL THEN
    RAISE EXCEPTION 'Falta el mes' USING ERRCODE = '22023';
  END IF;
  RETURN date_trunc('month', p_mes)::date;
END;
$$;

-- ============================================================
-- 3. Lectura
-- ============================================================
-- Devuelve TODOS los pagos fijos de la cuenta (activos o no) con el pago de ese mes si lo hay.
-- Qué toca pagar en el mes (contrato vigente, activo, etc.) lo decide la app (pagos-fijos.ts).
CREATE OR REPLACE FUNCTION public.pagos_fijos_lista(p_mes date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.pagos_fijos_acceso();
  v_mes    date := public.pagos_fijos_mes(p_mes);
BEGIN
  RETURN jsonb_build_object(
    'mes', to_char(v_mes, 'YYYY-MM'),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', f.id, 'concepto', f.concepto, 'categoria', f.categoria, 'empresa', f.empresa,
               'dia_pago', f.dia_pago, 'referencia', f.referencia, 'monto', f.monto, 'quien_paga', f.quien_paga,
               'vence_el', f.vence_el, 'activo', f.activo, 'notas', f.notas, 'created_at', f.created_at,
               'pago', CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object(
                         'id', m.id, 'pagado_el', m.pagado_el, 'monto_pagado', m.monto_pagado,
                         'nota', m.nota, 'comprobante_path', m.comprobante_path) END)
             ORDER BY f.dia_pago NULLS LAST, f.concepto, f.id)
        FROM public.admin_pagos_fijos f
        LEFT JOIN public.admin_pagos_fijos_mes m ON m.pago_fijo_id = f.id AND m.mes = v_mes
       WHERE f.account_id = v_cuenta
    ), '[]'::jsonb));
END;
$$;

-- ============================================================
-- 4. Crear o editar
-- ============================================================
-- p_id NULL = crear. p_datos: objeto con concepto, categoria, empresa, dia_pago, referencia, monto,
-- quien_paga, vence_el, notas. En una edición lo que no venga se queda como estaba; un null explícito
-- borra los campos opcionales. Devuelve el id.
CREATE OR REPLACE FUNCTION public.pago_fijo_guardar(p_id uuid, p_datos jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.pagos_fijos_acceso();
  v_rol    text := public.flujo_rol();
  v_d      jsonb := COALESCE(p_datos, '{}'::jsonb);
  v_old    public.admin_pagos_fijos;
  v_nuevo  boolean := p_id IS NULL;
  v_concepto text;
  v_categoria text;
  v_empresa text;
  v_dia smallint;
  v_ref text;
  v_monto numeric(12,2);
  v_quien text;
  v_vence date;
  v_notas text;
  v_id uuid;
BEGIN
  IF jsonb_typeof(v_d) <> 'object' THEN
    RAISE EXCEPTION 'Los datos deben ser un objeto' USING ERRCODE = '22023';
  END IF;

  IF NOT v_nuevo THEN
    SELECT * INTO v_old FROM public.admin_pagos_fijos f WHERE f.id = p_id AND f.account_id = v_cuenta FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El pago fijo no existe' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Tipos antes de convertir nada.
  IF v_d ? 'dia_pago' AND jsonb_typeof(v_d -> 'dia_pago') NOT IN ('number', 'null') THEN
    RAISE EXCEPTION 'El día de pago es un número del 1 al 31' USING ERRCODE = '22023';
  END IF;
  IF v_d ? 'monto' AND jsonb_typeof(v_d -> 'monto') NOT IN ('number', 'null') THEN
    RAISE EXCEPTION 'El monto debe ser un número' USING ERRCODE = '22023';
  END IF;
  IF v_d ? 'vence_el' AND jsonb_typeof(v_d -> 'vence_el') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'La fecha de vencimiento no es válida' USING ERRCODE = '22023';
  END IF;

  v_concepto := CASE WHEN v_d ? 'concepto'
                     THEN public.flujo_texto(v_d ->> 'concepto', 'El concepto', 1, 120)
                     ELSE v_old.concepto END;
  IF v_concepto IS NULL THEN
    RAISE EXCEPTION 'Falta el concepto' USING ERRCODE = '22023';
  END IF;

  v_categoria := COALESCE(NULLIF(v_d ->> 'categoria', ''), v_old.categoria, 'otro');
  IF v_categoria NOT IN ('prestamo', 'alquiler', 'servicio', 'telefono', 'otro') THEN
    RAISE EXCEPTION 'La categoría debe ser préstamo, alquiler, servicio, teléfono u otro' USING ERRCODE = '22023';
  END IF;

  v_empresa := CASE WHEN v_d ? 'empresa' THEN NULLIF(v_d ->> 'empresa', '') ELSE v_old.empresa END;
  IF v_empresa IS NOT NULL AND v_empresa NOT IN ('golden', 'dream', 'personal') THEN
    RAISE EXCEPTION 'La empresa debe ser Golden, Dream o personal' USING ERRCODE = '22023';
  END IF;

  IF v_d ? 'dia_pago' THEN
    IF jsonb_typeof(v_d -> 'dia_pago') = 'number' THEN
      IF (v_d ->> 'dia_pago')::numeric <> trunc((v_d ->> 'dia_pago')::numeric)
         OR (v_d ->> 'dia_pago')::numeric NOT BETWEEN 1 AND 31 THEN
        RAISE EXCEPTION 'El día de pago es un número del 1 al 31' USING ERRCODE = '22023';
      END IF;
      v_dia := (v_d ->> 'dia_pago')::smallint;
    ELSE
      v_dia := NULL;
    END IF;
  ELSE
    v_dia := v_old.dia_pago;
  END IF;

  -- La referencia (cuenta, suministro, línea) lleva números largos a propósito: no pasa por flujo_texto.
  IF v_d ? 'referencia' THEN
    v_ref := NULLIF(btrim(COALESCE(v_d ->> 'referencia', '')), '');
    IF length(v_ref) > 80 THEN
      RAISE EXCEPTION 'La cuenta o suministro no puede pasar de 80 caracteres' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_ref := v_old.referencia;
  END IF;

  IF v_d ? 'monto' THEN
    IF jsonb_typeof(v_d -> 'monto') = 'number' THEN
      IF (v_d ->> 'monto')::numeric < 0 OR (v_d ->> 'monto')::numeric >= 10000000000 THEN
        RAISE EXCEPTION 'El monto no es válido' USING ERRCODE = '22023';
      END IF;
      v_monto := round((v_d ->> 'monto')::numeric, 2);
    ELSE
      v_monto := NULL;
    END IF;
  ELSE
    v_monto := v_old.monto;
  END IF;

  v_quien := COALESCE(NULLIF(v_d ->> 'quien_paga', ''), v_old.quien_paga);
  IF v_quien IS NULL OR v_quien NOT IN ('duenos', 'leandro', 'caja_chica') THEN
    RAISE EXCEPTION 'Indica quién paga: los dueños, Leandro o la caja chica' USING ERRCODE = '22023';
  END IF;

  IF v_d ? 'vence_el' THEN
    IF jsonb_typeof(v_d -> 'vence_el') = 'string' AND btrim(v_d ->> 'vence_el') <> '' THEN
      BEGIN
        v_vence := (v_d ->> 'vence_el')::date;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'La fecha de vencimiento no es válida' USING ERRCODE = '22023';
      END;
    ELSE
      v_vence := NULL;
    END IF;
  ELSE
    v_vence := v_old.vence_el;
  END IF;

  v_notas := CASE WHEN v_d ? 'notas' THEN public.flujo_texto(v_d ->> 'notas', 'La nota', 0, 500) ELSE v_old.notas END;

  IF v_nuevo THEN
    INSERT INTO public.admin_pagos_fijos
      (account_id, concepto, categoria, empresa, dia_pago, referencia, monto, quien_paga, vence_el, notas, created_by)
    VALUES (v_cuenta, v_concepto, v_categoria, v_empresa, v_dia, v_ref, v_monto, v_quien, v_vence, v_notas, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.admin_pagos_fijos
       SET concepto = v_concepto, categoria = v_categoria, empresa = v_empresa, dia_pago = v_dia,
           referencia = v_ref, monto = v_monto, quien_paga = v_quien, vence_el = v_vence,
           notas = v_notas, updated_at = now()
     WHERE id = p_id
    RETURNING id INTO v_id;
  END IF;

  PERFORM public.flujo_audit(public.flujo_app(v_rol), CASE WHEN v_nuevo THEN 'creo' ELSE 'edito' END,
    'pago_fijo', v_id::text,
    jsonb_build_object('concepto', v_concepto, 'categoria', v_categoria, 'quien_paga', v_quien,
                       'dia_pago', v_dia, 'monto', v_monto));
  RETURN v_id;
END;
$$;

-- ============================================================
-- 5. Desactivar o reactivar
-- ============================================================
CREATE OR REPLACE FUNCTION public.pago_fijo_activar(p_id uuid, p_activo boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.pagos_fijos_acceso();
  v_rol    text := public.flujo_rol();
  v_concepto text;
BEGIN
  IF p_activo IS NULL THEN
    RAISE EXCEPTION 'Indica si queda activo o no' USING ERRCODE = '22023';
  END IF;
  UPDATE public.admin_pagos_fijos
     SET activo = p_activo, updated_at = now()
   WHERE id = p_id AND account_id = v_cuenta
  RETURNING concepto INTO v_concepto;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El pago fijo no existe' USING ERRCODE = '22023';
  END IF;
  PERFORM public.flujo_audit(public.flujo_app(v_rol), 'edito', 'pago_fijo', p_id::text,
    jsonb_build_object('concepto', v_concepto, 'activo', p_activo));
END;
$$;

-- ============================================================
-- 6. Marcar pagado / deshacer
-- ============================================================
-- p_mes: cualquier día del mes (se usa el primero). p_fecha: cuándo se pagó (no puede ser futura, hora de Lima).
-- p_monto: lo pagado; si viene NULL se usa el del pago fijo, y si tampoco tiene se pide. Si el mes ya tenía
-- pago, lo corrige (no duplica).
CREATE OR REPLACE FUNCTION public.pago_fijo_pagar(
  p_id uuid, p_mes date, p_fecha date, p_monto numeric DEFAULT NULL, p_nota text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.pagos_fijos_acceso();
  v_rol    text := public.flujo_rol();
  v_mes    date := public.pagos_fijos_mes(p_mes);
  v_f      public.admin_pagos_fijos;
  v_monto  numeric(12,2);
  v_nota   text := public.flujo_texto(p_nota, 'La nota', 0, 500);
  v_hoy    date := (now() AT TIME ZONE 'America/Lima')::date;
  v_antes  boolean;
  v_id     uuid;
BEGIN
  SELECT * INTO v_f FROM public.admin_pagos_fijos f WHERE f.id = p_id AND f.account_id = v_cuenta FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El pago fijo no existe' USING ERRCODE = '22023';
  END IF;
  IF p_fecha IS NULL THEN
    RAISE EXCEPTION 'Falta la fecha de pago' USING ERRCODE = '22023';
  END IF;
  IF p_fecha > v_hoy THEN
    RAISE EXCEPTION 'La fecha de pago no puede ser futura' USING ERRCODE = '22023';
  END IF;
  IF p_monto IS NOT NULL AND (p_monto < 0 OR p_monto >= 10000000000) THEN
    RAISE EXCEPTION 'El monto no es válido' USING ERRCODE = '22023';
  END IF;
  v_monto := round(COALESCE(p_monto, v_f.monto), 2);
  IF v_monto IS NULL THEN
    RAISE EXCEPTION 'Indica el monto pagado' USING ERRCODE = '22023';
  END IF;

  v_antes := EXISTS (SELECT 1 FROM public.admin_pagos_fijos_mes m WHERE m.pago_fijo_id = p_id AND m.mes = v_mes);
  INSERT INTO public.admin_pagos_fijos_mes (account_id, pago_fijo_id, mes, pagado_el, monto_pagado, nota, registrado_por)
  VALUES (v_cuenta, p_id, v_mes, p_fecha, v_monto, v_nota, auth.uid())
  ON CONFLICT (pago_fijo_id, mes) DO UPDATE
    SET pagado_el = EXCLUDED.pagado_el, monto_pagado = EXCLUDED.monto_pagado,
        nota = EXCLUDED.nota, registrado_por = EXCLUDED.registrado_por
  RETURNING id INTO v_id;

  PERFORM public.flujo_audit(public.flujo_app(v_rol), CASE WHEN v_antes THEN 'edito' ELSE 'creo' END,
    'pago_fijo_mes', v_id::text,
    jsonb_build_object('concepto', v_f.concepto, 'mes', to_char(v_mes, 'YYYY-MM'),
                       'pagado_el', p_fecha, 'monto_pagado', v_monto));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.pago_fijo_deshacer(p_id uuid, p_mes date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.pagos_fijos_acceso();
  v_rol    text := public.flujo_rol();
  v_mes    date := public.pagos_fijos_mes(p_mes);
  v_concepto text;
  v_pid    uuid;
BEGIN
  SELECT f.concepto INTO v_concepto FROM public.admin_pagos_fijos f WHERE f.id = p_id AND f.account_id = v_cuenta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'El pago fijo no existe' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.admin_pagos_fijos_mes m
   WHERE m.pago_fijo_id = p_id AND m.mes = v_mes AND m.account_id = v_cuenta
  RETURNING m.id INTO v_pid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ese mes no tiene pago registrado' USING ERRCODE = '22023';
  END IF;
  PERFORM public.flujo_audit(public.flujo_app(v_rol), 'anulo', 'pago_fijo_mes', v_pid::text,
    jsonb_build_object('concepto', v_concepto, 'mes', to_char(v_mes, 'YYYY-MM')));
END;
$$;

-- ============================================================
-- 7. Permisos
-- ============================================================
DO $$
DECLARE
  f text;
BEGIN
  -- Internas: sin ningún GRANT.
  FOREACH f IN ARRAY ARRAY['public.pagos_fijos_acceso()', 'public.pagos_fijos_mes(date)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  -- Publicadas: solo authenticated (el rol lo exige cada función).
  FOREACH f IN ARRAY ARRAY[
    'public.pagos_fijos_lista(date)',
    'public.pago_fijo_guardar(uuid,jsonb)',
    'public.pago_fijo_activar(uuid,boolean)',
    'public.pago_fijo_pagar(uuid,date,date,numeric,text)',
    'public.pago_fijo_deshacer(uuid,date)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END
$$;

COMMIT;

-- PostgREST lee el esquema nuevo sin reiniciar.
NOTIFY pgrst, 'reload schema';
