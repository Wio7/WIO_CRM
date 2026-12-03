-- 119 · Caja chica (2026-12-03): los 3 dueños registran en todas las cajas y Celeste
-- es cajera de las 4 cajas (Golden Habitat, La Jato, Cafetería, Restaurante).
-- Pedido de Bryce: entró con brycebueno20 a Administración > Caja chica y le salía
-- "Solo lectura". Causa: la base solo deja registrar al dueño oficial de la cuenta o
-- a quien está anotado como cajero de ESA caja, y una regla vieja dejaba a cada
-- persona en una sola caja.
-- Solo agrega permisos (no borra movimientos). Se puede correr varias veces.
-- Cómo usarlo: SQL Editor de WioSuite > pegar todo > Run. Al final sale una tabla
-- con lo que quedó por persona y caja.

BEGIN;

-- 1) Una persona ya puede estar en varias cajas (antes solo en una).
DROP INDEX IF EXISTS public.cash_company_members_one_box;

-- 2) Los 3 dueños como dueños de caja de Golden Habitat (como Eric desde la 078).
INSERT INTO public.cash_owners(account_id, user_id, granted_by)
SELECT a.id, u.id, a.owner_user_id
  FROM public.accounts a
  JOIN auth.users u ON lower(u.email) IN ('brycebueno20@gmail.com', 'kevinpamo16@gmail.com', 'escalante_2010@hotmail.com')
  JOIN public.profiles p ON p.user_id = u.id AND p.account_id = a.id
 WHERE a.id = 'd74b5dfd-2999-4e2c-9a0e-10b3d540898b'
ON CONFLICT DO NOTHING;

-- 3) Dueños y Celeste como CAJEROS de las 4 cajas (no de las cajas privadas de los
--    dueños, como Efectivo Eric). Así registran aunque la base no tome en cuenta la lista de dueños.
INSERT INTO public.cash_company_members(company_id, user_id, role)
SELECT c.id, u.id, 'cashier'
  FROM public.cash_companies c
  JOIN auth.users u ON lower(u.email) IN ('brycebueno20@gmail.com', 'kevinpamo16@gmail.com', 'escalante_2010@hotmail.com',
                                         'administracion@goldenhabitatinmobiliaria.com.pe')
  JOIN public.profiles p ON p.user_id = u.id AND p.account_id = c.account_id
 WHERE c.account_id = 'd74b5dfd-2999-4e2c-9a0e-10b3d540898b'
   AND NOT COALESCE(c.solo_duenos, false)
   AND (c.id = c.account_id OR c.name IN ('Cafetería', 'Restaurante', 'La Jato · Hacienda'))
ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'cashier';

-- 4) En Administración, quien es cajera de una caja también la ve (antes solo veía
--    la principal). Se cambia solo si la función viva es la de la 110.
DO $$
DECLARE v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.cash_panel_companies(uuid)');
  IF v_md5 NOT IN ('6e85c9072373947235bd4729b8da259d', '635e08bc1ccdf1f9a76ac9d9211e4dcd') THEN
    RAISE NOTICE 'NO CAMBIADA cash_panel_companies (huella %): avisar a Aurex', v_md5;
    RETURN;
  END IF;
  EXECUTE $f$
CREATE OR REPLACE FUNCTION public.cash_panel_companies(p_account uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $b$
  -- 110_administracion_fase4: las cajas solo_duenos (Efectivo Eric) solo las ven los dueños de caja.
  -- 119: las demás cajas también las ve quien es cajera o lectora de esa caja.
  SELECT c.id FROM public.cash_companies c
   WHERE c.account_id = p_account
     AND CASE WHEN c.solo_duenos
              THEN EXISTS (SELECT 1 FROM public.cash_owners o
                            WHERE o.account_id = p_account AND o.user_id = auth.uid())
                   OR public.cash_company_role(c.id) = 'owner'
              ELSE public.is_owner_or_gerencia(p_account)
                   OR c.id = p_account
                   OR public.cash_company_role(c.id) IS NOT NULL
         END;
$b$;
$f$;
  ALTER FUNCTION public.cash_panel_companies(uuid) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.cash_panel_companies(uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.cash_panel_companies(uuid) TO authenticated;
END $$;

COMMIT;

-- 5) Resultado: una fila por persona y caja.
SELECT u.email AS correo,
       p.account_role AS rol_en_cuenta,
       p.area,
       c.name AS caja,
       COALESCE(m.role, '—') AS rol_en_caja,
       EXISTS (SELECT 1 FROM public.cash_owners o WHERE o.account_id = c.account_id AND o.user_id = u.id) AS duenio_de_caja,
       CASE WHEN p.account_role = 'owner' OR m.role IN ('cashier', 'owner') THEN 'PUEDE REGISTRAR' ELSE 'solo lectura' END AS resultado
  FROM auth.users u
  JOIN public.profiles p ON p.user_id = u.id AND p.account_id = 'd74b5dfd-2999-4e2c-9a0e-10b3d540898b'
  JOIN public.cash_companies c ON c.account_id = p.account_id AND NOT COALESCE(c.solo_duenos, false)
  LEFT JOIN public.cash_company_members m ON m.company_id = c.id AND m.user_id = u.id
 WHERE lower(u.email) IN ('brycebueno20@gmail.com', 'kevinpamo16@gmail.com', 'escalante_2010@hotmail.com',
                          'administracion@goldenhabitatinmobiliaria.com.pe')
 ORDER BY u.email, c.name;
