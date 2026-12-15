// ============================================================
// /api/ai/habilidades — qué puede hacer la asistente con los clientes
//
//   GET                       → { ok, habilidades: { agendar, seguimiento, etapas, sigue_si_escriben }, puedeEditar }
//   PATCH { clave, activa }   → { ok }   (dueño o administrador; "agendar" apagado = por llamada, 127)
//
// Para la app de Broker Home (pedido de Bryce, 2026-12-13): interruptores
// por habilidad en "Mis WhatsApp e IA". Solo toca la cuenta de quien llama
// y solo las columnas de `HABILIDADES`.
// ============================================================

import { NextResponse } from "next/server";

import { getRequestAuth } from "@/lib/supabase/request-auth";
import { corsPreflight, withCors } from "@/lib/cors";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { HABILIDADES, esClaveHabilidad, habilidadesDeFila } from "@/lib/ai/habilidades";

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

const responder = (request: Request, cuerpo: Record<string, unknown>, status = 200) =>
  withCors(request, NextResponse.json(cuerpo, { status }));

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
  return { accountId: perfil.account_id as string, esJefe: rol === "owner" || rol === "admin" };
}

export async function GET(request: Request) {
  const yo = await quien(request);
  if (!yo) return responder(request, { ok: false, motivo: "Tu sesión venció. Vuelve a entrar." }, 401);
  const db = supabaseAdmin();
  const columnas = Object.values(HABILIDADES);
  let { data, error } = await db.from("accounts").select(columnas.join(", ")).eq("id", yo.accountId).maybeSingle();
  if (error) {
    // Sin la 125 todavía: se leen las otras tres y "etapas" sale prendida.
    ({ data, error } = await db
      .from("accounts")
      .select(columnas.filter((c) => c !== HABILIDADES.etapas).join(", "))
      .eq("id", yo.accountId)
      .maybeSingle());
  }
  if (error || !data) {
    console.error("[ai/habilidades GET]", error?.message);
    return responder(request, { ok: false, motivo: "No se pudo leer tu asistente. Intenta de nuevo." }, 500);
  }
  return responder(request, {
    ok: true,
    habilidades: habilidadesDeFila(data as unknown as Record<string, unknown>),
    puedeEditar: yo.esJefe,
  });
}

export async function PATCH(request: Request) {
  const yo = await quien(request);
  if (!yo) return responder(request, { ok: false, motivo: "Tu sesión venció. Vuelve a entrar." }, 401);
  if (!yo.esJefe) return responder(request, { ok: false, motivo: "Solo el dueño o un administrador cambia esto." }, 403);
  const cuerpo = (await request.json().catch(() => null)) as { clave?: unknown; activa?: unknown } | null;
  const clave = cuerpo?.clave;
  if (!esClaveHabilidad(clave) || typeof cuerpo?.activa !== "boolean") {
    return responder(request, { ok: false, motivo: "Falta decir qué habilidad y si se prende o se apaga." }, 400);
  }
  const columna = HABILIDADES[clave];
  const activa = cuerpo!.activa as boolean;
  const db = supabaseAdmin();
  // Agendar tiene dos modos (Bryce, 2026-12-15): prendido, la IA agenda en el
  // calendario; apagado, avisa "te vamos a llamar para agendar" (127). Si la
  // 127 no se corrió todavía, se guarda solo la habilidad.
  let { error } = await db
    .from("accounts")
    .update(clave === "agendar" ? { [columna]: activa, ai_agenda_por_llamada: !activa } : { [columna]: activa })
    .eq("id", yo.accountId);
  if (error && clave === "agendar" && /ai_agenda_por_llamada/.test(error.message)) {
    ({ error } = await db.from("accounts").update({ [columna]: activa }).eq("id", yo.accountId));
  }
  if (error) {
    console.error("[ai/habilidades PATCH]", columna, error.message);
    const falta = columna === HABILIDADES.etapas && /column/i.test(error.message);
    return responder(
      request,
      { ok: false, motivo: falta ? "Falta activar esta opción en el CRM (migración 125)." : "No se pudo guardar. Intenta de nuevo." },
      falta ? 503 : 500,
    );
  }
  return responder(request, { ok: true });
}
