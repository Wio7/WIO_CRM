// ============================================================
// /api/cuenta/estado — ¿la cuenta del usuario sigue activa?
//
//   GET → { ok, activa }
//
// La RLS de `accounts` esconde la fila a sus miembros cuando la cuenta
// está inactiva, así que el navegador no puede leer el estado solo. Esta
// ruta lo lee con la llave de servicio y devuelve únicamente un booleano.
// La usa la app para cerrar la sesión en cuanto el dueño de la
// plataforma desactiva la cuenta (y el login, para no dejar entrar).
// ============================================================

import { NextResponse } from "next/server";

import { supabaseAdmin } from "@/lib/ai/admin-client";
import { getRequestAuth } from "@/lib/supabase/request-auth";
import { corsPreflight, withCors } from "@/lib/cors";

export const dynamic = "force-dynamic";

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

const responder = (request: Request, cuerpo: Record<string, unknown>, status = 200) =>
  withCors(request, NextResponse.json(cuerpo, { status, headers: { "Cache-Control": "no-store" } }));

export async function GET(request: Request) {
  const { supabase, user } = await getRequestAuth(request);
  if (!user) return responder(request, { ok: false, motivo: "Sin sesión." }, 401);

  const admin = supabaseAdmin();
  const [{ data: plataforma }, { data: perfil }] = await Promise.all([
    admin.from("platform_admins").select("user_id").eq("user_id", user.id).maybeSingle(),
    supabase.from("profiles").select("account_id").eq("user_id", user.id).maybeSingle(),
  ]);
  // El dueño de la plataforma nunca queda fuera.
  if (plataforma) return responder(request, { ok: true, activa: true });
  if (!perfil?.account_id) return responder(request, { ok: true, activa: true });

  const { data: cuenta, error } = await admin
    .from("accounts")
    .select("status")
    .eq("id", perfil.account_id)
    .maybeSingle();
  if (error) {
    console.error("[cuenta/estado]", error.message);
    return responder(request, { ok: false, motivo: "No se pudo leer la cuenta." }, 500);
  }
  return responder(request, { ok: true, activa: cuenta?.status !== "inactive" });
}
