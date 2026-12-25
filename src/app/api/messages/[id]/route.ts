// ============================================================
// DELETE /api/messages/{id} — borra del CRM un mensaje de Messenger o
// Instagram. No lo anula en la red: Meta no ofrece esa opción.
//
// Corre con la sesión del usuario (cookies o Bearer), así que RLS decide
// qué hilos puede tocar.
// ============================================================

import { NextResponse } from "next/server";

import { corsPreflight, withCors } from "@/lib/cors";
import { borrarDelCrm, type ResultadoBorrar } from "@/lib/meta-messaging";
import { getRequestAuth } from "@/lib/supabase/request-auth";

const FALLOS: Record<Exclude<ResultadoBorrar, "ok">, { status: number; error: string }> = {
  no_encontrado: { status: 404, error: "No se encontró el mensaje." },
  canal: { status: 400, error: "Solo se pueden borrar mensajes de Messenger e Instagram." },
  sin_permiso: { status: 403, error: "No tienes permiso para borrar mensajes de este chat." },
};

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const responder = (cuerpo: Record<string, unknown>, status = 200) =>
    withCors(request, NextResponse.json(cuerpo, { status }));

  const { supabase, user } = await getRequestAuth(request);
  if (!user) return responder({ error: "Tu sesión venció. Vuelve a entrar." }, 401);
  const { data: perfil } = await supabase.from("profiles").select("account_id").eq("user_id", user.id).maybeSingle();
  if (!perfil?.account_id) return responder({ error: "Tu usuario no pertenece a ninguna cuenta." }, 403);

  try {
    const { id } = await params;
    const resultado = await borrarDelCrm(supabase, perfil.account_id as string, id);
    if (resultado === "ok") return responder({ ok: true });
    return responder({ error: FALLOS[resultado].error }, FALLOS[resultado].status);
  } catch (err) {
    console.error("[messages/delete]", err instanceof Error ? err.message : err);
    return responder({ error: "No se pudo borrar el mensaje. Inténtalo de nuevo." }, 500);
  }
}
