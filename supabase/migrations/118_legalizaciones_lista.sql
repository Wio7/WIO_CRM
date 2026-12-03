-- 118: lista de legalizaciones pagadas (pedido de Celeste, 2026-11-30; Bryce 2026-12-01).
-- Solo LEE contrato_legalizaciones (102): fecha, proyecto, lote, cliente, monto y quien la
-- registro. No cambia tablas ni permisos de escritura. Se corre en el SQL Editor de Supabase.

CREATE OR REPLACE FUNCTION public.legalizaciones_lista(p_anio integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_anio integer := COALESCE(p_anio, extract(year FROM (now() AT TIME ZONE 'America/Lima'))::integer);
  v_items jsonb;
BEGIN
  PERFORM public.flujo_exigir(ARRAY['administracion', 'gerencia'], 'Solo administración o gerencia');
  IF public.flujo_cuenta() IS DISTINCT FROM public.gh_entregas_cuenta() THEN
    RAISE EXCEPTION 'Sin permiso para ver las legalizaciones' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', l.id, 'fecha', l.fecha, 'proyecto', s.proyecto, 'lote', s.lote,
           'cliente_nombre', s.cliente_nombre, 'monto_centimos', l.monto_centimos,
           'comprobante', l.comprobante, 'nota', l.nota, 'registrada_por', l.registrada_por_nombre)
         ORDER BY l.fecha DESC, l.created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM public.contrato_legalizaciones l
    JOIN public.gh_lotes_solicitudes s ON s.id = l.solicitud
   WHERE l.account_id = public.flujo_cuenta()
     AND extract(year FROM l.fecha) = v_anio;
  RETURN jsonb_build_object('anio', v_anio, 'items', v_items);
END;
$$;

REVOKE ALL ON FUNCTION public.legalizaciones_lista(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.legalizaciones_lista(integer) TO authenticated;

-- Revision (como administracion o gerencia devuelve la lista del ano):
-- SELECT public.legalizaciones_lista(2026);
