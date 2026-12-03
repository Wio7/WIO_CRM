-- ============================================================
-- 117_ventas_administracion.sql — Reporte de ventas (lotes vendidos) en Administración de Golden Habitat
-- WIO_CRM main. Correr en el SQL Editor de wioCRM (WioSuite).
--
-- Pedido de Celeste (2026-11-30): el reporte de ventas que arma Sara (REPORTE VENTAS SARA.xlsx, una hoja
-- por mes) tiene que estar en su perfil de Administración, no solo la caja. Ella agrega las ventas.
-- No se usa gh_lotes_solicitudes (Ventas de Gerencia): pide DNI y teléfono y cambia el estado de los lotes.
-- Esta tabla es solo el reporte: no toca lotes, planes ni clientes.
--
-- Qué crea:
--   1. admin_ventas — una fila por lote vendido: fecha, empresa, proyecto, Mz, Lt, cliente (solo el nombre,
--      sin DNI ni celular), asesor, supervisor, modalidad, precio, separación, inicial pagada, recaudado,
--      canal, contrato (firmado / falta firmar), contrato en oficina, notas.
--      RLS sin políticas ni GRANT (patrón de la 116): todo pasa por funciones SECURITY DEFINER.
--   2. Funciones (solo authenticated; el rol lo resuelve flujo_exigir de la 101):
--        ventas_lista(anio)          leer las ventas de un año + qué años hay: dueños/gerencia y administración
--        venta_guardar(id, datos)    crear o editar
--        venta_activar(id, activo)   anular o reactivar (una venta no se borra)
--      Contabilidad y las demás áreas: nada (42501). Otra cuenta: nada (42501).
--      Cada escritura deja huella en erp_audit_events (flujo_audit).
--   3. admin_ventas.origen: hoja y fila del reporte de Sara ("ENERO-26 fila 4") para que la carga sea
--      idempotente; las ventas creadas en la app lo tienen vacío.
--
-- Requiere (se detiene con un mensaje claro si falta algo): 084, 099, 100 y 101. No depende de la 116.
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
    RAISE EXCEPTION 'FALTAN_TABLAS_PARA_LA_117: % (aplicar antes 092 y 099)', v_faltan;
  END IF;

  SELECT string_agg(t, ', ') INTO v_faltan
    FROM unnest(ARRAY['flujo_exigir(text[],text)', 'flujo_rol()', 'flujo_cuenta()',
                      'flujo_audit(text,text,text,text,jsonb)', 'flujo_texto(text,text,integer,integer)',
                      'flujo_app(text)', 'gh_entregas_cuenta()', 'is_owner_or_gerencia(uuid)']) AS t
   WHERE to_regprocedure('public.' || t) IS NULL;
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALTAN_FUNCIONES_PARA_LA_117: % (aplicar antes 084, 099, 100 y 101)', v_faltan;
  END IF;
END
$$;

-- ============================================================
-- 1. Tabla
-- ============================================================
CREATE TABLE IF NOT EXISTS public.admin_ventas (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  fecha               date NOT NULL,
  empresa             text CHECK (empresa IS NULL OR empresa IN ('golden', 'dream', 'terceros')),
  proyecto            text NOT NULL CHECK (length(btrim(proyecto)) BETWEEN 1 AND 80),
  manzana             text CHECK (manzana IS NULL OR length(manzana) <= 10),
  lote                text CHECK (lote IS NULL OR length(lote) <= 10),
  cliente             text NOT NULL CHECK (length(btrim(cliente)) BETWEEN 1 AND 120),
  asesor              text CHECK (asesor IS NULL OR length(asesor) <= 60),
  supervisor          text CHECK (supervisor IS NULL OR length(supervisor) <= 60),
  modalidad           text CHECK (modalidad IS NULL OR modalidad IN ('separacion', 'inicial', 'contado', 'cancelacion')),
  precio              numeric(12,2) CHECK (precio IS NULL OR precio >= 0),
  separacion          numeric(12,2) CHECK (separacion IS NULL OR separacion >= 0),
  inicial_pagada      numeric(12,2) CHECK (inicial_pagada IS NULL OR inicial_pagada >= 0),
  recaudado           numeric(12,2) CHECK (recaudado IS NULL OR recaudado >= 0),
  canal               text CHECK (canal IS NULL OR length(canal) <= 40),
  contrato            text CHECK (contrato IS NULL OR contrato IN ('firmado', 'falta_firmar')),
  contrato_en_oficina boolean NOT NULL DEFAULT false,
  notas               text CHECK (notas IS NULL OR length(notas) <= 500),
  activo              boolean NOT NULL DEFAULT true,
  origen              text CHECK (origen IS NULL OR length(origen) <= 120),
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_ventas_por_cuenta_fecha
  ON public.admin_ventas (account_id, fecha);
CREATE UNIQUE INDEX IF NOT EXISTS admin_ventas_origen_unico
  ON public.admin_ventas (account_id, origen) WHERE origen IS NOT NULL;

ALTER TABLE public.admin_ventas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_ventas FROM PUBLIC, anon, authenticated;
-- Sin políticas y sin GRANT: solo se llega por las funciones de abajo.

-- ============================================================
-- 2. Ayudante interno: quién puede (sin GRANT)
-- ============================================================
-- Administración y dueños/gerencia de la cuenta Golden Habitat. Devuelve la cuenta.
CREATE OR REPLACE FUNCTION public.ventas_acceso()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  PERFORM public.flujo_exigir(ARRAY['administracion', 'gerencia'], 'Solo administración o gerencia');
  v_cuenta := public.flujo_cuenta();
  IF v_cuenta IS NULL OR v_cuenta IS DISTINCT FROM public.gh_entregas_cuenta() THEN
    RAISE EXCEPTION 'Sin permiso para el reporte de ventas' USING ERRCODE = '42501';
  END IF;
  RETURN v_cuenta;
END;
$$;

-- ============================================================
-- 3. Lectura
-- ============================================================
-- Todas las ventas del año (activas y anuladas) y la lista de años con su conteo de ventas activas.
-- Totales, filtros y Excel los arma la app (ventas.ts).
CREATE OR REPLACE FUNCTION public.ventas_lista(p_anio integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.ventas_acceso();
BEGIN
  IF p_anio IS NULL OR p_anio NOT BETWEEN 2000 AND 2100 THEN
    RAISE EXCEPTION 'Indica un año válido' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object(
    'anio', p_anio,
    'anios', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('anio', a.anio, 'n', a.n) ORDER BY a.anio DESC)
        FROM (SELECT extract(year FROM v.fecha)::int AS anio, count(*) FILTER (WHERE v.activo)::int AS n
                FROM public.admin_ventas v
               WHERE v.account_id = v_cuenta
               GROUP BY 1) a
    ), '[]'::jsonb),
    'items', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', v.id, 'fecha', v.fecha, 'empresa', v.empresa, 'proyecto', v.proyecto,
               'manzana', v.manzana, 'lote', v.lote, 'cliente', v.cliente, 'asesor', v.asesor,
               'supervisor', v.supervisor, 'modalidad', v.modalidad, 'precio', v.precio,
               'separacion', v.separacion, 'inicial_pagada', v.inicial_pagada, 'recaudado', v.recaudado,
               'canal', v.canal, 'contrato', v.contrato, 'contrato_en_oficina', v.contrato_en_oficina,
               'notas', v.notas, 'activo', v.activo, 'de_reporte', v.origen IS NOT NULL)
             ORDER BY v.fecha DESC, v.proyecto, v.manzana, v.lote, v.id)
        FROM public.admin_ventas v
       WHERE v.account_id = v_cuenta
         AND v.fecha >= make_date(p_anio, 1, 1) AND v.fecha < make_date(p_anio + 1, 1, 1)
    ), '[]'::jsonb));
END;
$$;

-- ============================================================
-- 4. Crear o editar
-- ============================================================
-- Monto opcional de p_datos: número >= 0 o null. Sin la clave, devuelve p_antes.
CREATE OR REPLACE FUNCTION public.ventas_monto(p_datos jsonb, p_clave text, p_campo text, p_antes numeric)
RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT p_datos ? p_clave THEN
    RETURN p_antes;
  END IF;
  IF jsonb_typeof(p_datos -> p_clave) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_datos -> p_clave) <> 'number' THEN
    RAISE EXCEPTION '% no es un monto válido', p_campo USING ERRCODE = '22023';
  END IF;
  IF (p_datos ->> p_clave)::numeric < 0 OR (p_datos ->> p_clave)::numeric >= 10000000000 THEN
    RAISE EXCEPTION '% no es un monto válido', p_campo USING ERRCODE = '22023';
  END IF;
  RETURN round((p_datos ->> p_clave)::numeric, 2);
END;
$$;

-- p_id NULL = crear. p_datos: objeto con fecha, empresa, proyecto, manzana, lote, cliente, asesor, supervisor,
-- modalidad, precio, separacion, inicial_pagada, recaudado, canal, contrato, contrato_en_oficina, notas.
-- En una edición lo que no venga se queda como estaba; un null explícito borra lo opcional.
-- Si no se manda recaudado, se calcula como separación + inicial pagada. Devuelve el id.
CREATE OR REPLACE FUNCTION public.venta_guardar(p_id uuid, p_datos jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.ventas_acceso();
  v_rol    text := public.flujo_rol();
  v_d      jsonb := COALESCE(p_datos, '{}'::jsonb);
  v_old    public.admin_ventas;
  v_nuevo  boolean := p_id IS NULL;
  v_hoy    date := (now() AT TIME ZONE 'America/Lima')::date;
  v_fecha  date;
  v_empresa text;
  v_proyecto text;
  v_mz text;
  v_lt text;
  v_cliente text;
  v_asesor text;
  v_super text;
  v_modalidad text;
  v_precio numeric(12,2);
  v_sep numeric(12,2);
  v_ini numeric(12,2);
  v_rec numeric(12,2);
  v_canal text;
  v_contrato text;
  v_oficina boolean;
  v_notas text;
  v_id uuid;
BEGIN
  IF jsonb_typeof(v_d) <> 'object' THEN
    RAISE EXCEPTION 'Los datos deben ser un objeto' USING ERRCODE = '22023';
  END IF;

  IF NOT v_nuevo THEN
    SELECT * INTO v_old FROM public.admin_ventas v WHERE v.id = p_id AND v.account_id = v_cuenta FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'La venta no existe' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Fecha (obligatoria, no futura).
  IF v_d ? 'fecha' THEN
    IF jsonb_typeof(v_d -> 'fecha') <> 'string' THEN
      RAISE EXCEPTION 'Falta la fecha de la venta' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_fecha := (v_d ->> 'fecha')::date;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'La fecha de la venta no es válida' USING ERRCODE = '22023';
    END;
  ELSE
    v_fecha := v_old.fecha;
  END IF;
  IF v_fecha IS NULL THEN
    RAISE EXCEPTION 'Falta la fecha de la venta' USING ERRCODE = '22023';
  END IF;
  IF v_fecha > v_hoy THEN
    RAISE EXCEPTION 'La fecha de la venta no puede ser futura' USING ERRCODE = '22023';
  END IF;

  v_empresa := CASE WHEN v_d ? 'empresa' THEN NULLIF(v_d ->> 'empresa', '') ELSE v_old.empresa END;
  IF v_empresa IS NOT NULL AND v_empresa NOT IN ('golden', 'dream', 'terceros') THEN
    RAISE EXCEPTION 'La empresa debe ser Golden, Dream o terceros' USING ERRCODE = '22023';
  END IF;

  v_proyecto := CASE WHEN v_d ? 'proyecto' THEN public.flujo_texto(v_d ->> 'proyecto', 'El proyecto', 1, 80) ELSE v_old.proyecto END;
  IF v_proyecto IS NULL THEN
    RAISE EXCEPTION 'Falta el proyecto' USING ERRCODE = '22023';
  END IF;
  v_cliente := CASE WHEN v_d ? 'cliente' THEN public.flujo_texto(v_d ->> 'cliente', 'El cliente', 1, 120) ELSE v_old.cliente END;
  IF v_cliente IS NULL THEN
    RAISE EXCEPTION 'Falta el nombre del cliente' USING ERRCODE = '22023';
  END IF;

  v_mz := CASE WHEN v_d ? 'manzana' THEN upper(public.flujo_texto(v_d ->> 'manzana', 'La manzana', 0, 10)) ELSE v_old.manzana END;
  v_lt := CASE WHEN v_d ? 'lote' THEN upper(public.flujo_texto(v_d ->> 'lote', 'El lote', 0, 10)) ELSE v_old.lote END;
  v_asesor := CASE WHEN v_d ? 'asesor' THEN public.flujo_texto(v_d ->> 'asesor', 'El asesor', 0, 60) ELSE v_old.asesor END;
  v_super := CASE WHEN v_d ? 'supervisor' THEN public.flujo_texto(v_d ->> 'supervisor', 'El supervisor', 0, 60) ELSE v_old.supervisor END;
  v_canal := CASE WHEN v_d ? 'canal' THEN public.flujo_texto(v_d ->> 'canal', 'El canal', 0, 40) ELSE v_old.canal END;
  v_notas := CASE WHEN v_d ? 'notas' THEN public.flujo_texto(v_d ->> 'notas', 'La nota', 0, 500) ELSE v_old.notas END;

  v_modalidad := CASE WHEN v_d ? 'modalidad' THEN NULLIF(v_d ->> 'modalidad', '') ELSE v_old.modalidad END;
  IF v_modalidad IS NOT NULL AND v_modalidad NOT IN ('separacion', 'inicial', 'contado', 'cancelacion') THEN
    RAISE EXCEPTION 'La modalidad debe ser separación, inicial, contado o cancelación' USING ERRCODE = '22023';
  END IF;
  v_contrato := CASE WHEN v_d ? 'contrato' THEN NULLIF(v_d ->> 'contrato', '') ELSE v_old.contrato END;
  IF v_contrato IS NOT NULL AND v_contrato NOT IN ('firmado', 'falta_firmar') THEN
    RAISE EXCEPTION 'El contrato debe estar firmado o por firmar' USING ERRCODE = '22023';
  END IF;

  IF v_d ? 'contrato_en_oficina' THEN
    IF jsonb_typeof(v_d -> 'contrato_en_oficina') <> 'boolean' THEN
      RAISE EXCEPTION 'Contrato en oficina es sí o no' USING ERRCODE = '22023';
    END IF;
    v_oficina := (v_d ->> 'contrato_en_oficina')::boolean;
  ELSE
    v_oficina := COALESCE(v_old.contrato_en_oficina, false);
  END IF;

  v_precio := public.ventas_monto(v_d, 'precio', 'El precio', v_old.precio);
  v_sep := public.ventas_monto(v_d, 'separacion', 'La separación', v_old.separacion);
  v_ini := public.ventas_monto(v_d, 'inicial_pagada', 'La inicial pagada', v_old.inicial_pagada);
  IF v_d ? 'recaudado' THEN
    v_rec := public.ventas_monto(v_d, 'recaudado', 'Lo recaudado', NULL);
  ELSIF v_d ? 'separacion' OR v_d ? 'inicial_pagada' OR v_nuevo THEN
    v_rec := CASE WHEN v_sep IS NULL AND v_ini IS NULL THEN NULL ELSE COALESCE(v_sep, 0) + COALESCE(v_ini, 0) END;
  ELSE
    v_rec := v_old.recaudado;
  END IF;

  IF v_nuevo THEN
    INSERT INTO public.admin_ventas
      (account_id, fecha, empresa, proyecto, manzana, lote, cliente, asesor, supervisor, modalidad, precio,
       separacion, inicial_pagada, recaudado, canal, contrato, contrato_en_oficina, notas, created_by)
    VALUES (v_cuenta, v_fecha, v_empresa, v_proyecto, v_mz, v_lt, v_cliente, v_asesor, v_super, v_modalidad, v_precio,
            v_sep, v_ini, v_rec, v_canal, v_contrato, v_oficina, v_notas, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.admin_ventas
       SET fecha = v_fecha, empresa = v_empresa, proyecto = v_proyecto, manzana = v_mz, lote = v_lt,
           cliente = v_cliente, asesor = v_asesor, supervisor = v_super, modalidad = v_modalidad,
           precio = v_precio, separacion = v_sep, inicial_pagada = v_ini, recaudado = v_rec, canal = v_canal,
           contrato = v_contrato, contrato_en_oficina = v_oficina, notas = v_notas, updated_at = now()
     WHERE id = p_id
    RETURNING id INTO v_id;
  END IF;

  -- La huella no lleva el nombre del cliente: proyecto y lote alcanzan para ubicarla.
  PERFORM public.flujo_audit(public.flujo_app(v_rol), CASE WHEN v_nuevo THEN 'creo' ELSE 'edito' END,
    'venta', v_id::text,
    jsonb_build_object('fecha', v_fecha, 'proyecto', v_proyecto, 'manzana', v_mz, 'lote', v_lt,
                       'precio', v_precio, 'recaudado', v_rec, 'contrato_en_oficina', v_oficina));
  RETURN v_id;
END;
$$;

-- ============================================================
-- 5. Anular o reactivar
-- ============================================================
CREATE OR REPLACE FUNCTION public.venta_activar(p_id uuid, p_activo boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.ventas_acceso();
  v_rol    text := public.flujo_rol();
  v_v      public.admin_ventas;
BEGIN
  IF p_activo IS NULL THEN
    RAISE EXCEPTION 'Indica si la venta queda activa o anulada' USING ERRCODE = '22023';
  END IF;
  UPDATE public.admin_ventas
     SET activo = p_activo, updated_at = now()
   WHERE id = p_id AND account_id = v_cuenta
  RETURNING * INTO v_v;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La venta no existe' USING ERRCODE = '22023';
  END IF;
  PERFORM public.flujo_audit(public.flujo_app(v_rol), CASE WHEN p_activo THEN 'edito' ELSE 'anulo' END, 'venta', p_id::text,
    jsonb_build_object('proyecto', v_v.proyecto, 'manzana', v_v.manzana, 'lote', v_v.lote, 'activo', p_activo));
END;
$$;

-- ============================================================
-- 6. Permisos
-- ============================================================
DO $$
DECLARE
  f text;
BEGIN
  -- Internas: sin ningún GRANT.
  FOREACH f IN ARRAY ARRAY['public.ventas_acceso()', 'public.ventas_monto(jsonb,text,text,numeric)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
  -- Publicadas: solo authenticated (el rol lo exige cada función).
  FOREACH f IN ARRAY ARRAY[
    'public.ventas_lista(integer)',
    'public.venta_guardar(uuid,jsonb)',
    'public.venta_activar(uuid,boolean)']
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
