-- ============================================================
-- 122_costos_obra.sql — Costos de obra por casa y por proyecto (Contabilidad de Golden Habitat)
-- WIO_CRM main. Correr en el SQL Editor de wioCRM (WioSuite).
--
-- Pedido de Luisin (entrevista del 2026-11-28): registrar los gastos de obra y a qué casa o
-- proyecto van, y ver el costo por casa (ej. redes de agua de Puesta del Sol 1). La contabilidad
-- formal la lleva un contador externo; esto es el control interno.
--
-- Qué crea:
--   1. obra_costos — un gasto de obra (fecha, proyecto, casa o "General", categoría, detalle,
--      proveedor, comprobante, monto). RLS sin políticas ni GRANT: solo por las funciones.
--   2. Funciones (solo authenticated; rol con flujo_exigir de la 101):
--        obra_costos_lista(desde, hasta)   leer: contabilidad, administración y dueños/gerencia
--        obra_costo_guardar(id, datos)      crear o editar (los mismos)
--        obra_costo_anular(id, motivo)      anular con motivo (no se borra)
--      Otra cuenta o área: 42501. Cada escritura deja huella en erp_audit_events (flujo_audit).
--
-- Requiere 084, 099, 100 y 101 (se detiene con un mensaje claro si falta algo).
-- No reemplaza ninguna función existente. Idempotente: se puede volver a correr.
-- ============================================================
BEGIN;

DO $$
DECLARE
  v_faltan text;
BEGIN
  SELECT string_agg(t, ', ') INTO v_faltan
    FROM unnest(ARRAY['flujo_exigir(text[],text)', 'flujo_rol()', 'flujo_cuenta()', 'flujo_nombre()',
                      'flujo_audit(text,text,text,text,jsonb)', 'flujo_texto(text,text,integer,integer)',
                      'flujo_app(text)', 'gh_entregas_cuenta()']) AS t
   WHERE to_regprocedure('public.' || t) IS NULL;
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALTAN_FUNCIONES_PARA_LA_122: % (aplicar antes 084, 099, 100 y 101)', v_faltan;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.obra_costos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  fecha date NOT NULL,
  proyecto text NOT NULL,
  casa text NOT NULL DEFAULT 'General',
  categoria text NOT NULL DEFAULT 'otros'
    CHECK (categoria IN ('materiales', 'mano_de_obra', 'servicios', 'maquinaria', 'transporte', 'otros')),
  detalle text NOT NULL,
  proveedor text,
  comprobante text,
  monto numeric(12,2) NOT NULL CHECK (monto > 0),
  moneda text NOT NULL DEFAULT 'PEN' CHECK (moneda IN ('PEN', 'USD')),
  creado_por uuid REFERENCES auth.users(id),
  creado_por_nombre text,
  created_at timestamptz NOT NULL DEFAULT now(),
  editado_por_nombre text,
  updated_at timestamptz,
  anulado_at timestamptz,
  anulado_por_nombre text,
  anulado_motivo text
);
CREATE INDEX IF NOT EXISTS obra_costos_cuenta_fecha_idx ON public.obra_costos(account_id, fecha DESC);
ALTER TABLE public.obra_costos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.obra_costos FROM PUBLIC, anon, authenticated;

-- Quién puede (interna, sin GRANT): contabilidad, administración y dueños/gerencia de Golden Habitat.
CREATE OR REPLACE FUNCTION public.obra_costos_acceso()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid;
BEGIN
  PERFORM public.flujo_exigir(ARRAY['contabilidad', 'administracion', 'gerencia'], 'Solo contabilidad, administración o gerencia');
  v_cuenta := public.flujo_cuenta();
  IF v_cuenta IS NULL OR v_cuenta IS DISTINCT FROM public.gh_entregas_cuenta() THEN
    RAISE EXCEPTION 'Sin permiso para los costos de obra' USING ERRCODE = '42501';
  END IF;
  RETURN v_cuenta;
END;
$$;

CREATE OR REPLACE FUNCTION public.obra_costos_lista(p_desde date, p_hasta date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.obra_costos_acceso();
BEGIN
  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde THEN
    RAISE EXCEPTION 'Rango de fechas no válido' USING ERRCODE = '22023';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', o.id, 'fecha', o.fecha, 'proyecto', o.proyecto, 'casa', o.casa, 'categoria', o.categoria,
      'detalle', o.detalle, 'proveedor', o.proveedor, 'comprobante', o.comprobante, 'monto', o.monto,
      'moneda', o.moneda, 'creado_por', o.creado_por_nombre, 'creado_at', o.created_at,
      'editado_por', o.editado_por_nombre, 'anulado', o.anulado_at IS NOT NULL,
      'anulado_motivo', o.anulado_motivo, 'anulado_por', o.anulado_por_nombre
    ) ORDER BY o.fecha DESC, o.created_at DESC)
    FROM (SELECT * FROM public.obra_costos x
           WHERE x.account_id = v_cuenta AND x.fecha BETWEEN p_desde AND p_hasta
           ORDER BY x.fecha DESC, x.created_at DESC LIMIT 5000) o
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.obra_costo_guardar(p_id uuid, p_datos jsonb)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.obra_costos_acceso();
  v_rol text := public.flujo_rol();
  v_d jsonb := coalesce(p_datos, '{}'::jsonb);
  v_fecha date;
  v_monto numeric;
  v_moneda text := upper(coalesce(nullif(btrim(v_d ->> 'moneda'), ''), 'PEN'));
  v_categoria text := coalesce(nullif(btrim(v_d ->> 'categoria'), ''), 'otros');
  v_id uuid;
BEGIN
  BEGIN
    v_fecha := (v_d ->> 'fecha')::date;
    v_monto := round((v_d ->> 'monto')::numeric, 2);
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Fecha o monto no válidos' USING ERRCODE = '22023';
  END;
  IF v_fecha IS NULL OR v_fecha > (now() AT TIME ZONE 'America/Lima')::date + 1 THEN
    RAISE EXCEPTION 'La fecha es obligatoria y no puede ser futura' USING ERRCODE = '22023';
  END IF;
  IF v_monto IS NULL OR v_monto <= 0 OR v_monto > 10000000 THEN
    RAISE EXCEPTION 'El monto debe ser mayor que cero' USING ERRCODE = '22023';
  END IF;
  IF v_moneda NOT IN ('PEN', 'USD') THEN
    RAISE EXCEPTION 'Moneda no válida' USING ERRCODE = '22023';
  END IF;
  IF v_categoria NOT IN ('materiales', 'mano_de_obra', 'servicios', 'maquinaria', 'transporte', 'otros') THEN
    RAISE EXCEPTION 'Categoría no válida' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.obra_costos (account_id, fecha, proyecto, casa, categoria, detalle, proveedor, comprobante,
                                    monto, moneda, creado_por, creado_por_nombre)
    VALUES (v_cuenta, v_fecha,
            public.flujo_texto(v_d ->> 'proyecto', 'El proyecto', 1, 80),
            coalesce(nullif(public.flujo_texto(v_d ->> 'casa', 'La casa', 0, 60), ''), 'General'),
            v_categoria,
            public.flujo_texto(v_d ->> 'detalle', 'El detalle', 1, 300),
            nullif(public.flujo_texto(v_d ->> 'proveedor', 'El proveedor', 0, 120), ''),
            left(nullif(btrim(coalesce(v_d ->> 'comprobante', '')), ''), 60),
            v_monto, v_moneda, auth.uid(), public.flujo_nombre())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.obra_costos o
       SET fecha = v_fecha,
           proyecto = public.flujo_texto(v_d ->> 'proyecto', 'El proyecto', 1, 80),
           casa = coalesce(nullif(public.flujo_texto(v_d ->> 'casa', 'La casa', 0, 60), ''), 'General'),
           categoria = v_categoria,
           detalle = public.flujo_texto(v_d ->> 'detalle', 'El detalle', 1, 300),
           proveedor = nullif(public.flujo_texto(v_d ->> 'proveedor', 'El proveedor', 0, 120), ''),
           comprobante = left(nullif(btrim(coalesce(v_d ->> 'comprobante', '')), ''), 60),
           monto = v_monto, moneda = v_moneda,
           editado_por_nombre = public.flujo_nombre(), updated_at = now()
     WHERE o.id = p_id AND o.account_id = v_cuenta AND o.anulado_at IS NULL
    RETURNING o.id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'No existe o está anulado' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  PERFORM public.flujo_audit(public.flujo_app(v_rol), CASE WHEN p_id IS NULL THEN 'creo' ELSE 'edito' END,
                             'obra_costo', v_id::text, jsonb_build_object('monto', v_monto, 'moneda', v_moneda));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.obra_costo_anular(p_id uuid, p_motivo text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cuenta uuid := public.obra_costos_acceso();
  v_rol text := public.flujo_rol();
  v_motivo text := public.flujo_texto(p_motivo, 'El motivo', 3, 300);
BEGIN
  UPDATE public.obra_costos
     SET anulado_at = now(), anulado_por_nombre = public.flujo_nombre(), anulado_motivo = v_motivo
   WHERE id = p_id AND account_id = v_cuenta AND anulado_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe o ya está anulado' USING ERRCODE = 'P0002';
  END IF;
  PERFORM public.flujo_audit(public.flujo_app(v_rol), 'anulo', 'obra_costo', p_id::text, jsonb_build_object('motivo', v_motivo));
END;
$$;

REVOKE ALL ON FUNCTION public.obra_costos_acceso() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.obra_costos_lista(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.obra_costo_guardar(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.obra_costo_anular(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obra_costos_lista(date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.obra_costo_guardar(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.obra_costo_anular(uuid, text) TO authenticated;

COMMIT;

-- Comprobación: debe salir 3 funciones y la tabla.
SELECT 'obra_costos' AS que, to_regclass('public.obra_costos') IS NOT NULL AS ok
UNION ALL SELECT 'obra_costos_lista', to_regprocedure('public.obra_costos_lista(date,date)') IS NOT NULL
UNION ALL SELECT 'obra_costo_guardar', to_regprocedure('public.obra_costo_guardar(uuid,jsonb)') IS NOT NULL
UNION ALL SELECT 'obra_costo_anular', to_regprocedure('public.obra_costo_anular(uuid,text)') IS NOT NULL;
