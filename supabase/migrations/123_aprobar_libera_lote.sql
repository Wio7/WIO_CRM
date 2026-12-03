-- ============================================================
-- 123_aprobar_libera_lote.sql — Aprobar "Liberar lote" en Gerencia deja el lote libre solo
-- WIO_CRM main. Correr en el SQL Editor de wioCRM (WioSuite).
--
-- Decisión de Bryce (2026-12-03): cuando Gerencia aprueba una solicitud 'liberacion_lote'
-- (la 115: Cobranzas la pide desde Morosos), el lote se libera sin otro paso.
--
-- Qué hace (no reemplaza ninguna función existente; agrega un trigger):
--   Antes de guardar la solicitud como 'aprobada':
--     1. Busca el lote del plan (payment_plans.unit_id -> real_estate_units + proyecto) en el
--        catálogo gh_lotes_estado, con la misma equivalencia de nombres que el Plano de Legal.
--     2. Si el lote está solicitado, separado o vendido: lo pone 'libre', cierra una solicitud de
--        separación pendiente y deja una fila 'liberada' (motivo falta_pago) en gh_lotes_historial.
--     3. Si el plan está 'activo' lo pasa a 'suspendido' (deja de salir como moroso por cobrar).
--     4. Agrega el resultado a la nota de la resolución, para que Gerencia y Cobranzas lo vean:
--        "Lote liberado en el catálogo (colinas-1 A-1)" o "No se encontró ... liberarlo a mano".
--   Si algo falla al liberar, la aprobación igual se guarda y la nota dice que hay que hacerlo a mano.
--   Rechazar no cambia nada.
--
-- Requiere 098 (catálogo), 101 (gerencia_solicitudes) y 115. Idempotente: se puede volver a correr.
-- Casos: CRM WIO\traspaso-catalogo\probar-123.mjs (PGlite).
-- ============================================================
BEGIN;

DO $$
DECLARE
  v_faltan text;
BEGIN
  SELECT string_agg(t, ', ') INTO v_faltan
    FROM unnest(ARRAY['gerencia_solicitudes', 'gh_lotes_estado', 'gh_lotes_historial', 'gh_lotes_solicitudes',
                      'payment_plans', 'real_estate_units', 'real_estate_projects']) AS t
   WHERE to_regclass('public.' || t) IS NULL;
  IF v_faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALTAN_TABLAS_PARA_LA_123: % (aplicar antes 098, 101 y 115)', v_faltan;
  END IF;
END
$$;

-- Clave de lote como el Plano de Legal: "MZ A"/"07" -> "A-7"; sin manzana "-26".
CREATE OR REPLACE FUNCTION public.gh_clave_lote(p_mz text, p_lote text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT btrim(regexp_replace(upper(coalesce(p_mz, '')), '^\s*(MZ\.?|MANZANA)\s*', ''))
         || '-' ||
         regexp_replace(btrim(regexp_replace(upper(coalesce(p_lote, '')), '^\s*(LT\.?|LOTE)\s*', '')), '^0+(?=\d)', '');
$$;

-- Clave de un id del catálogo ("H-26" -> "H-26", "L-001" -> "-1" cuando el proyecto no usa manzanas).
CREATE OR REPLACE FUNCTION public.gh_clave_id_catalogo(p_id text, p_sin_manzana boolean)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
           WHEN p_sin_manzana THEN public.gh_clave_lote('', regexp_replace(p_id, '^L-', ''))
           WHEN position('-' IN p_id) = 0 THEN public.gh_clave_lote('', p_id)
           ELSE public.gh_clave_lote(split_part(p_id, '-', 1), substr(p_id, position('-' IN p_id) + 1))
         END;
$$;

-- Proyecto del catálogo según el nombre del proyecto en la cartera (igual que PROYECTOS_PLANO de Legal).
CREATE OR REPLACE FUNCTION public.gh_proyecto_catalogo(p_nombre text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE btrim(coalesce(p_nombre, ''))
           WHEN 'Las Colinas del Este — Etapa I' THEN 'colinas-1'
           WHEN 'Las Colinas del Este — Etapa II' THEN 'colinas-2'
           WHEN 'Las Colinas del Este 3' THEN 'colinas-3'
           WHEN 'Las Colinas del Este — Etapa III' THEN 'colinas-3'
           WHEN 'Las Colinas del Este 4 — Etapa IX' THEN 'colinas-4'
           WHEN 'Puesta del Sol — Etapa I' THEN 'puesta-del-sol-1'
           WHEN 'Puesta del Sol' THEN 'puesta-del-sol'
           WHEN 'Puesta del Sol — Etapas 2, 3, 4 y 5' THEN 'puesta-del-sol'
           WHEN 'Condominio Vista Mar' THEN 'vista-mar'
           WHEN 'Vista Mar' THEN 'vista-mar'
           WHEN 'Los Eucaliptos' THEN 'eucaliptos'
         END;
$$;

CREATE OR REPLACE FUNCTION public.gh_liberacion_al_aprobar()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_plan_id uuid;
  v_proy_nombre text;
  v_mz text;
  v_lt text;
  v_proyecto text;
  v_sin_mz boolean;
  v_clave text;
  v_lote text;
  v_cuantos integer;
  v_actual text;
  v_quien text;
  v_resultado text;
BEGIN
  IF NEW.kind <> 'liberacion_lote' OR NEW.estado <> 'aprobada' OR OLD.estado = 'aprobada' THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_quien := coalesce(NEW.resuelta_por_nombre, 'Gerencia');
    IF NEW.entity_type <> 'plan' OR NEW.entity_id !~ '^[0-9a-fA-F-]{36}$' THEN
      v_resultado := 'No se liberó solo: la solicitud no trae el plan. Liberar el lote a mano en la Golden App.';
    ELSE
      v_plan_id := NEW.entity_id::uuid;
      SELECT rp.name, ru.manzana, ru.lote_number::text
        INTO v_proy_nombre, v_mz, v_lt
        FROM payment_plans pp
        JOIN real_estate_units ru ON ru.id = pp.unit_id
        JOIN real_estate_projects rp ON rp.id = ru.project_id
       WHERE pp.id = v_plan_id AND pp.account_id = NEW.account_id;

      v_proyecto := public.gh_proyecto_catalogo(v_proy_nombre);
      IF v_proyecto IS NULL THEN
        v_resultado := format('No se liberó solo: el proyecto "%s" no está en el catálogo. Liberar el lote a mano.', coalesce(v_proy_nombre, 'sin proyecto'));
      ELSE
        SELECT NOT EXISTS (SELECT 1 FROM gh_lotes_estado e WHERE e.proyecto = v_proyecto AND e.lote NOT LIKE 'L-%')
          INTO v_sin_mz;
        v_clave := public.gh_clave_lote(CASE WHEN v_sin_mz THEN '' ELSE v_mz END, v_lt);
        SELECT count(*), min(e.lote) INTO v_cuantos, v_lote
          FROM gh_lotes_estado e
         WHERE e.proyecto = v_proyecto AND public.gh_clave_id_catalogo(e.lote, v_sin_mz) = v_clave;

        IF v_cuantos <> 1 THEN
          v_resultado := format('No se liberó solo: %s lotes coinciden con %s en %s. Liberar el lote a mano.',
                                v_cuantos, v_clave, v_proyecto);
        ELSE
          SELECT estado INTO v_actual FROM gh_lotes_estado
           WHERE proyecto = v_proyecto AND lote = v_lote FOR UPDATE;
          IF v_actual NOT IN ('solicitado', 'separado', 'vendido') THEN
            v_resultado := format('El lote %s de %s ya estaba %s en el catálogo.', v_lote, v_proyecto, v_actual);
          ELSE
            PERFORM set_config('gh.manual', '1', true);
            UPDATE gh_lotes_estado
               SET estado = 'libre', separado_desde = NULL, actualizado = now(), actualizado_por = v_quien
             WHERE proyecto = v_proyecto AND lote = v_lote;
            IF v_actual = 'solicitado' THEN
              UPDATE gh_lotes_solicitudes
                 SET estado = 'rechazada', motivo_rechazo = 'falta_pago: liberado por Gerencia',
                     resuelta = now(), resuelta_por = v_quien
               WHERE proyecto = v_proyecto AND lote = v_lote AND estado = 'pendiente';
            END IF;
            PERFORM set_config('gh.manual', '0', true);
            INSERT INTO gh_lotes_historial (proyecto, lote, tipo, estado_antes, estado_despues, motivo, detalle, por)
            VALUES (v_proyecto, v_lote, 'liberada', v_actual, 'libre', 'falta_pago',
                    left('Aprobado por Gerencia desde Cobranzas (solicitud ' || NEW.id::text || ')', 500), v_quien);
            v_resultado := format('Lote %s de %s liberado en el catálogo (antes: %s).', v_lote, v_proyecto, v_actual);
          END IF;
        END IF;
      END IF;

      UPDATE payment_plans SET status = 'suspendido', updated_at = now()
       WHERE id = v_plan_id AND account_id = NEW.account_id AND status = 'activo';
      IF FOUND THEN
        v_resultado := v_resultado || ' Plan de pagos suspendido.';
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('gh.manual', '0', true);
    v_resultado := 'No se pudo liberar solo (' || left(SQLERRM, 200) || '). Liberar el lote a mano en la Golden App.';
  END;

  NEW.nota_resolucion := left(concat_ws(' · ', nullif(btrim(coalesce(NEW.nota_resolucion, '')), ''), v_resultado), 1000);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.gh_liberacion_al_aprobar() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS gerencia_solicitud_libera_lote ON public.gerencia_solicitudes;
CREATE TRIGGER gerencia_solicitud_libera_lote
  BEFORE UPDATE OF estado ON public.gerencia_solicitudes
  FOR EACH ROW
  WHEN (NEW.kind = 'liberacion_lote' AND NEW.estado = 'aprobada' AND OLD.estado IS DISTINCT FROM 'aprobada')
  EXECUTE FUNCTION public.gh_liberacion_al_aprobar();

COMMIT;

-- Comprobación: debe salir true. Y cuántas liberaciones ya aprobadas quedaron sin liberar (antes de la 123).
SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'gerencia_solicitud_libera_lote') AS trigger_listo,
       (SELECT count(*) FROM public.gerencia_solicitudes WHERE kind = 'liberacion_lote' AND estado = 'aprobada') AS aprobadas_antes;
