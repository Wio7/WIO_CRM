-- 120 · Celeste cajera de El Hato (2026-12-03). La 119 buscaba "La Jato · Hacienda"
-- y la caja se llama "El Hato", así que Celeste no quedó en ella. Solo agrega su
-- permiso; se puede correr varias veces. Al final muestra sus cajas y la función
-- de permisos viva (para que Aurex confirme por qué Bryce veía "Solo lectura").

INSERT INTO public.cash_company_members(company_id, user_id, role)
SELECT c.id, u.id, 'cashier'
  FROM public.cash_companies c
  JOIN auth.users u ON lower(u.email) = 'administracion@goldenhabitatinmobiliaria.com.pe'
  JOIN public.profiles p ON p.user_id = u.id AND p.account_id = c.account_id
 WHERE c.account_id = 'd74b5dfd-2999-4e2c-9a0e-10b3d540898b'
   AND c.name = 'El Hato'
ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'cashier';

SELECT c.name AS caja, COALESCE(m.role, '—') AS rol_de_celeste,
       (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public.cash_company_role(uuid)')) AS huella_funcion_permisos
  FROM public.cash_companies c
  LEFT JOIN public.cash_company_members m
    ON m.company_id = c.id
   AND m.user_id = (SELECT id FROM auth.users WHERE lower(email) = 'administracion@goldenhabitatinmobiliaria.com.pe')
 WHERE c.account_id = 'd74b5dfd-2999-4e2c-9a0e-10b3d540898b'
 ORDER BY c.name;
