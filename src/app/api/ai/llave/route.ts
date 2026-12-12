// ============================================================
// /api/ai/llave — la clave de OpenAI/Anthropic del cliente, desde su app
//
//   GET                 → { ok, tiene_llave, propia, proveedor }
//   POST { llave }      → { ok }   (dueño o administrador)
//
// Para Broker Home (2026-12-12): Julio paga su propia clave y la pega en
// "Mis WhatsApp e IA". Solo cambia la llave: el prompt, el modelo y los
// interruptores de la IA quedan como estaban (el POST de /api/ai/config
// reescribe todo y desde la app no se debe tocar). La llave se prueba con
// el proveedor antes de guardarla y se guarda cifrada; nunca se devuelve.
// ============================================================

import { NextResponse } from "next/server";

import { getRequestAuth } from "@/lib/supabase/request-auth";
import { corsPreflight, withCors } from "@/lib/cors";
import { encrypt } from "@/lib/whatsapp/encryption";
import { validateAiCredentials } from "@/lib/ai/validate";
import { AiError, type AiProvider } from "@/lib/ai/types";
import { esLlavePropia, llaveConForma } from "@/lib/ai/llave-propia";

export function OPTIONS(request: Request) {
  return corsPreflight(request);
}

const responder = (request: Request, cuerpo: Record<string, unknown>, status = 200) =>
  withCors(request, NextResponse.json(cuerpo, { status }));

async function quien(request: Request) {
  const { supabase, user } = await getRequestAuth(request);
  if (!user) return { error: responder(request, { ok: false, motivo: "Tu sesión venció. Vuelve a entrar." }, 401) };
  const { data: perfil } = await supabase
    .from("profiles")
    .select("account_id, account_role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!perfil?.account_id) return { error: responder(request, { ok: false, motivo: "Tu usuario no pertenece a ninguna cuenta." }, 403) };
  return {
    supabase,
    accountId: perfil.account_id as string,
    jefe: ["owner", "admin"].includes(perfil.account_role as string),
  };
}

export async function GET(request: Request) {
  const q = await quien(request);
  if ("error" in q) return q.error;
  const { data, error } = await q.supabase
    .from("ai_configs")
    .select("provider, api_key")
    .eq("account_id", q.accountId)
    .maybeSingle();
  if (error) {
    console.error("[ai/llave GET]", error.message);
    return responder(request, { ok: false, motivo: "No se pudo leer la configuración de tu asistente." }, 500);
  }
  return responder(request, {
    ok: true,
    tiene_llave: Boolean(data?.api_key),
    propia: esLlavePropia(data?.api_key),
    proveedor: data?.provider ?? "openai",
  });
}

export async function POST(request: Request) {
  const q = await quien(request);
  if ("error" in q) return q.error;
  if (!q.jefe) return responder(request, { ok: false, motivo: "Solo el dueño o un administrador cambia la clave del asistente." }, 403);

  const body = await request.json().catch(() => null);
  const llave = typeof body?.llave === "string" ? body.llave.trim() : "";

  const { data: actual, error: errorLectura } = await q.supabase
    .from("ai_configs")
    .select("id, provider, model, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation")
    .eq("account_id", q.accountId)
    .maybeSingle();
  if (errorLectura) {
    console.error("[ai/llave POST] lectura", errorLectura.message);
    return responder(request, { ok: false, motivo: "No se pudo leer la configuración de tu asistente." }, 500);
  }
  if (!actual) return responder(request, { ok: false, motivo: "Tu asistente todavía no está creado. Pídele a Wio que lo active." }, 409);

  const proveedor = actual.provider as AiProvider;
  if (!llaveConForma(llave, proveedor)) {
    const ejemplo = proveedor === "anthropic" ? "sk-ant-…" : "sk-…";
    return responder(request, { ok: false, motivo: `Esa clave no parece válida. Debe empezar con ${ejemplo} y no llevar espacios.` }, 400);
  }

  try {
    await validateAiCredentials({
      provider: proveedor,
      model: actual.model,
      apiKey: llave,
      systemPrompt: actual.system_prompt,
      isActive: actual.is_active,
      autoReplyEnabled: actual.auto_reply_enabled,
      autoReplyMaxPerConversation: actual.auto_reply_max_per_conversation,
      embeddingsApiKey: null,
    });
  } catch (err) {
    if (err instanceof AiError) {
      return responder(request, { ok: false, motivo: `${proveedor === "anthropic" ? "Anthropic" : "OpenAI"} no aceptó la clave: ${err.message}` }, 400);
    }
    console.error("[ai/llave POST] validación", err);
    return responder(request, { ok: false, motivo: "No se pudo probar la clave. Inténtalo de nuevo en un minuto." }, 502);
  }

  const { error } = await q.supabase
    .from("ai_configs")
    .update({ api_key: encrypt(llave), updated_at: new Date().toISOString() })
    .eq("id", actual.id)
    .eq("account_id", q.accountId);
  if (error) {
    console.error("[ai/llave POST] guardado", error.message);
    return responder(request, { ok: false, motivo: "No se pudo guardar la clave." }, 500);
  }
  return responder(request, { ok: true });
}
