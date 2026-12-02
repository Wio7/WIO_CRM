// ============================================================
// /api/whatsapp/mis-lineas — las franjas de WhatsApp y dónde responde la IA
//
//   GET   → { ok, lineas: [...], instagram, messenger, puedeEditarNegocio }
//   PATCH { line_id, ai_enabled }          → prende/apaga la IA en una línea
//   PATCH { canal: 'instagram'|'messenger', ai_enabled } → idem en Meta
//
// Para la app de Broker Home (pedido de Bryce, 2026-12-02). Cada persona ve
// las líneas del negocio y SOLO su propia línea personal (116). Las líneas
// del negocio, Instagram y Messenger los cambia el dueño o un admin; la
// línea personal, solo su dueño. Nunca devuelve tokens.
// ============================================================

import { NextResponse } from "next/server";

import { getRequestAuth } from "@/lib/supabase/request-auth";
import { corsPreflight, withCors } from "@/lib/cors";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { lineasVisibles, type Linea } from "@/lib/whatsapp/mis-lineas";

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

const responder = (request: Request, cuerpo: Record<string, unknown>, status = 200) =>
  withCors(request, NextResponse.json(cuerpo, { status }));

const COLUMNAS =
  "id, line_name, line_kind, owner_user_id, ai_enabled, is_primary, status, disconnected_at, connection_type, history_sync_status";

async function quien(request: Request) {
  const { supabase, user } = await getRequestAuth(request);
  if (!user) return null;
  const { data: perfil } = await supabase
    .from("profiles")
    .select("account_id, account_role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!perfil?.account_id) return null;
  const rol = String(perfil.account_role ?? "");
  return { userId: user.id, accountId: perfil.account_id as string, esJefe: rol === "owner" || rol === "admin" };
}

export async function GET(request: Request) {
  const yo = await quien(request);
  if (!yo) return responder(request, { ok: false, motivo: "Tu sesión venció. Vuelve a entrar." }, 401);
  const db = supabaseAdmin();
  const [{ data: lineas, error }, { data: ia }] = await Promise.all([
    db.from("whatsapp_config").select(COLUMNAS).eq("account_id", yo.accountId).order("sort_order", { ascending: true }),
    db.from("ai_configs").select("ai_instagram, ai_messenger").eq("account_id", yo.accountId).maybeSingle(),
  ]);
  if (error) {
    return responder(request, { ok: false, motivo: "Falta activar esta función en el CRM (migración 116)." }, 503);
  }
  return responder(request, {
    ok: true,
    lineas: lineasVisibles((lineas ?? []) as Linea[], yo.userId),
    instagram: ia?.ai_instagram !== false,
    messenger: ia?.ai_messenger !== false,
    puedeEditarNegocio: yo.esJefe,
    // Públicos (los usa el botón de Meta); la app no tiene que repetirlos.
    meta: {
      appId: process.env.NEXT_PUBLIC_META_APP_ID ?? null,
      configId: process.env.NEXT_PUBLIC_META_ES_CONFIG_ID ?? null,
    },
  });
}

export async function PATCH(request: Request) {
  const yo = await quien(request);
  if (!yo) return responder(request, { ok: false, motivo: "Tu sesión venció. Vuelve a entrar." }, 401);
  const cuerpo = await request.json().catch(() => null);
  if (!cuerpo || typeof cuerpo.ai_enabled !== "boolean") {
    return responder(request, { ok: false, motivo: "Falta decir si la IA se prende o se apaga." }, 400);
  }
  const db = supabaseAdmin();

  if (cuerpo.canal === "instagram" || cuerpo.canal === "messenger") {
    if (!yo.esJefe) return responder(request, { ok: false, motivo: "Solo el dueño o un administrador cambia esto." }, 403);
    const columna = cuerpo.canal === "instagram" ? "ai_instagram" : "ai_messenger";
    const { data, error } = await db
      .from("ai_configs")
      .update({ [columna]: cuerpo.ai_enabled })
      .eq("account_id", yo.accountId)
      .select("account_id");
    if (error) return responder(request, { ok: false, motivo: "No se pudo guardar. Intenta de nuevo." }, 500);
    if (!data?.length) return responder(request, { ok: false, motivo: "Esta cuenta todavía no tiene asistente de IA." }, 404);
    return responder(request, { ok: true });
  }

  if (typeof cuerpo.line_id !== "string") {
    return responder(request, { ok: false, motivo: "Falta la línea." }, 400);
  }
  const { data: linea } = await db
    .from("whatsapp_config")
    .select("id, line_kind, owner_user_id")
    .eq("id", cuerpo.line_id)
    .eq("account_id", yo.accountId)
    .maybeSingle();
  if (!linea) return responder(request, { ok: false, motivo: "No encontramos esa línea." }, 404);
  const puede = linea.line_kind === "personal" ? linea.owner_user_id === yo.userId : yo.esJefe;
  if (!puede) {
    return responder(request, {
      ok: false,
      motivo: linea.line_kind === "personal" ? "Solo su dueño cambia su WhatsApp personal." : "Solo el dueño o un administrador cambia esto.",
    }, 403);
  }
  const { error } = await db.from("whatsapp_config").update({ ai_enabled: cuerpo.ai_enabled }).eq("id", linea.id);
  if (error) return responder(request, { ok: false, motivo: "No se pudo guardar. Intenta de nuevo." }, 500);
  return responder(request, { ok: true });
}
