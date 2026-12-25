// ============================================================
// Messenger e Instagram: recibir y contestar (053).
//
// Las dos redes usan la misma API de Meta ("Send API") con el token de la
// página conectada en 037. La diferencia es de dónde viene el mensaje:
//   · Messenger → el webhook trae `object: 'page'` y el id de la página.
//   · Instagram → trae `object: 'instagram'` y el id de la cuenta de IG,
//     que se busca en `meta_pages.instagram_id`.
//
// Quien escribe no tiene celular: se lo reconoce por su id en esa red
// (`contacts.messenger_psid` / `contacts.instagram_id`).
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { decrypt } from "@/lib/whatsapp/encryption";
import { insertarMensaje, actualizarConversacion, MENSAJE_BORRADO, type Canal } from "@/lib/channels";
import { notifyConversation } from "@/lib/push/send";
import { dispatchInboundToAiReply } from "@/lib/ai/auto-reply";

const GRAPH = "https://graph.facebook.com/v21.0";

export type CanalMeta = Extract<Canal, "messenger" | "instagram">;

export interface EventoMensaje {
  /** entrante: escribe el cliente · eco: contestó el negocio fuera del CRM · borrado: alguien lo anuló. */
  tipo: "entrante" | "eco" | "borrado";
  canal: CanalMeta;
  /** Página (Messenger) o cuenta de Instagram que recibió el mensaje. */
  destinoId: string;
  /** La persona del otro lado, escriba ella o el negocio. */
  clienteId: string;
  mid: string;
  texto: string | null;
  adjunto: { tipo: string; url: string } | null;
  cuando: number;
}

interface Pagina {
  account_id: string;
  page_id: string;
  page_access_token: string | null;
  is_active: boolean;
}

/** Saca los mensajes de una entrega del webhook de Meta (Messenger o Instagram). */
export function eventosDeMensajes(body: {
  object?: string;
  entry?: { id?: string; messaging?: unknown[] }[];
}): EventoMensaje[] {
  const canal: CanalMeta | null = body?.object === "page" ? "messenger" : body?.object === "instagram" ? "instagram" : null;
  if (!canal || !Array.isArray(body.entry)) return [];
  const out: EventoMensaje[] = [];
  for (const entry of body.entry) {
    for (const raw of entry.messaging ?? []) {
      const ev = raw as {
        sender?: { id?: string };
        recipient?: { id?: string };
        timestamp?: number;
        message?: { mid?: string; text?: string; is_echo?: boolean; is_deleted?: boolean; app_id?: string | number; attachments?: { type?: string; payload?: { url?: string } }[] };
      };
      if (!ev.message?.mid || !ev.sender?.id) continue;
      const destinoId = entry.id ?? (ev.message.is_echo ? ev.sender.id : ev.recipient?.id) ?? "";
      // En un eco escribe el negocio: el cliente es el id que no es el suyo.
      const clienteId = ev.message.is_echo
        ? [ev.recipient?.id, ev.sender.id].find((id) => id && id !== destinoId)
        : ev.sender.id;
      if (!clienteId) continue;
      const tipo = ev.message.is_deleted ? "borrado" : ev.message.is_echo ? "eco" : "entrante";
      // Lo que mandó el propio CRM ya se guardó al enviarlo.
      if (tipo === "eco" && ev.message.app_id && String(ev.message.app_id) === process.env.META_APP_ID) continue;
      const a = ev.message.attachments?.[0];
      out.push({
        tipo,
        canal,
        destinoId,
        clienteId,
        mid: ev.message.mid,
        texto: ev.message.text ?? null,
        adjunto: a?.payload?.url ? { tipo: a.type ?? "file", url: a.payload.url } : null,
        cuando: ev.timestamp ?? Date.now(),
      });
    }
  }
  return out;
}

async function paginaDe(db: SupabaseClient, canal: CanalMeta, destinoId: string): Promise<Pagina | null> {
  const { data } = await db
    .from("meta_pages")
    .select("account_id, page_id, page_access_token, is_active")
    .eq(canal === "messenger" ? "page_id" : "instagram_id", destinoId)
    .maybeSingle();
  return (data as Pagina | null) ?? null;
}

async function nombreEnMeta(canal: CanalMeta, id: string, token: string): Promise<string | null> {
  const campos = canal === "messenger" ? "first_name,last_name" : "name,username";
  try {
    const res = await fetch(`${GRAPH}/${id}?fields=${campos}&access_token=${encodeURIComponent(token)}`);
    if (!res.ok) return null;
    const j = (await res.json()) as { first_name?: string; last_name?: string; name?: string; username?: string };
    return [j.first_name, j.last_name].filter(Boolean).join(" ") || j.name || (j.username ? `@${j.username}` : null);
  } catch {
    return null;
  }
}

const TIPO_ADJUNTO: Record<string, string> = { image: "image", video: "video", audio: "audio", file: "document" };

/**
 * Anota la página que recibió el mensaje: por ella se contesta (130). Va
 * aparte: sin la 130 la columna no existe y no debe tumbar lo demás.
 */
async function anotarPagina(db: SupabaseClient, conversationId: string, pageId: string): Promise<void> {
  const { error } = await db.from("conversations").update({ meta_page_id: pageId }).eq("id", conversationId);
  if (error) console.warn("[meta messaging] could not save the page of the conversation:", error.message);
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Atiende un evento del webhook. `esperaMs` es lo que se espera a que el CRM
 * termine de guardar algo que Meta avisa casi al mismo tiempo.
 */
export async function procesarEventoMeta(db: SupabaseClient, ev: EventoMensaje, esperaMs = 4000): Promise<void> {
  const pagina = await paginaDe(db, ev.canal, ev.destinoId);
  if (!pagina || !pagina.is_active) {
    console.info(`[meta messaging] ${ev.canal} ${ev.destinoId} no está conectada o está pausada`);
    return;
  }
  const token = pagina.page_access_token ? decrypt(pagina.page_access_token) : null;

  const { data: cuenta } = await db.from("accounts").select("owner_user_id").eq("id", pagina.account_id).maybeSingle();
  if (!cuenta?.owner_user_id) return;

  if (ev.tipo === "borrado") return borrarMensaje(db, pagina.account_id, ev.mid, esperaMs);
  // El eco de un envío del CRM puede llegar antes de que el CRM lo guarde. Si
  // entrara primero, la base descartaría el original (079) y el envío fallaría.
  if (ev.tipo === "eco") await esperar(esperaMs);

  // El mismo mensaje puede llegar dos veces (reintentos de Meta).
  const { data: repetido } = await db.from("messages").select("id").eq("message_id", ev.mid).limit(1);
  if (repetido?.length) return;

  const columna = ev.canal === "messenger" ? "messenger_psid" : "instagram_id";
  let { data: contacto } = await db
    .from("contacts")
    .select("id, name")
    .eq("account_id", pagina.account_id)
    .eq(columna, ev.clienteId)
    .maybeSingle();

  if (!contacto) {
    const nombre = (token && (await nombreEnMeta(ev.canal, ev.clienteId, token))) || (ev.canal === "messenger" ? "Cliente de Messenger" : "Cliente de Instagram");
    const { data: nuevo, error } = await db
      .from("contacts")
      .insert({
        account_id: pagina.account_id,
        user_id: cuenta.owner_user_id,
        phone: "",
        name: nombre,
        [columna]: ev.clienteId,
        lead_source: ev.canal === "messenger" ? "facebook" : "instagram",
      })
      .select("id, name")
      .single();
    if (error) {
      // Carrera con otra entrega: el índice único ya lo tiene.
      const { data: otra } = await db.from("contacts").select("id, name").eq("account_id", pagina.account_id).eq(columna, ev.clienteId).maybeSingle();
      if (!otra) {
        console.error("[meta messaging] could not create contact:", error.message);
        return;
      }
      contacto = otra;
    } else {
      contacto = nuevo;
    }
  }
  if (!contacto) return;

  if (ev.tipo === "eco") {
    return guardarEco(db, ev, { accountId: pagina.account_id, userId: cuenta.owner_user_id, contactId: contacto.id, pageId: pagina.page_id });
  }

  let { data: conv } = await db
    .from("conversations")
    .select("id, unread_count, assigned_agent_id")
    .eq("account_id", pagina.account_id)
    .eq("contact_id", contacto.id)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!conv) {
    const { data: nueva, error } = await db
      .from("conversations")
      .insert({ account_id: pagina.account_id, user_id: cuenta.owner_user_id, contact_id: contacto.id })
      .select("id, unread_count, assigned_agent_id")
      .single();
    if (error || !nueva) {
      console.error("[meta messaging] could not open conversation:", error?.message);
      return;
    }
    conv = nueva;
  }
  if (!conv) return;
  await anotarPagina(db, conv.id, pagina.page_id);

  const tipo = ev.adjunto ? TIPO_ADJUNTO[ev.adjunto.tipo] ?? "document" : "text";
  await insertarMensaje(db, {
    conversation_id: conv.id,
    sender_type: "customer",
    content_type: tipo,
    content_text: ev.texto,
    media_url: ev.adjunto?.url ?? null,
    message_id: ev.mid,
    status: "delivered",
    created_at: new Date(ev.cuando).toISOString(),
    channel: ev.canal,
  }, "id");

  const resumen = ev.texto || (tipo === "image" ? "📷 Foto" : "📎 Adjunto");
  await actualizarConversacion(
    db,
    conv.id,
    {
      last_message_text: resumen,
      last_message_at: new Date().toISOString(),
      unread_count: (conv.unread_count || 0) + 1,
      updated_at: new Date().toISOString(),
      status: "open",
    },
    ev.canal,
  );

  await notifyConversation(db, {
    accountId: pagina.account_id,
    conversationId: conv.id,
    assignedAgentId: conv.assigned_agent_id ?? null,
    title: `${contacto.name || "Cliente"} · ${ev.canal === "messenger" ? "Messenger" : "Instagram"}`,
    body: resumen,
  }).catch(() => {});

  // La IA contesta 24/7 por WhatsApp y por la app; por Messenger e
  // Instagram callaba, y ahí llega la gente de las campañas. Sale por el
  // mismo canal por el que entró (`engineSendText` mira el canal de la
  // conversación) y nunca lanza: si falla, el mensaje ya quedó guardado.
  await dispatchInboundToAiReply({
    accountId: pagina.account_id,
    conversationId: conv.id,
    contactId: contacto.id,
    configOwnerUserId: cuenta.owner_user_id,
  });
}

/**
 * Lo que el negocio contestó desde Instagram, Messenger o Business Suite. Entra
 * en silencio, como los ecos de WhatsApp: sin no leídos, avisos ni IA. Al
 * quedar como mensaje del equipo, la IA ve que hay una persona atendiendo.
 */
async function guardarEco(
  db: SupabaseClient,
  ev: EventoMensaje,
  de: { accountId: string; userId: string; contactId: string; pageId: string },
): Promise<void> {
  const { data: previa } = await db
    .from("conversations")
    .select("id, last_message_at")
    .eq("account_id", de.accountId)
    .eq("contact_id", de.contactId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let conv = previa as { id: string; last_message_at: string | null } | null;
  if (!conv) {
    const { data, error } = await db.rpc("coexistence_conversation", {
      p_account: de.accountId,
      p_user: de.userId,
      p_contact: de.contactId,
    });
    if (error || !data) {
      console.error("[meta messaging] could not open echo conversation:", error?.message);
      return;
    }
    conv = data as { id: string; last_message_at: string | null };
    await anotarPagina(db, conv.id, de.pageId);
  }

  // Sin `app_id` no se sabe quién lo mandó. Un adjunto con texto sale del CRM
  // en dos mensajes y solo se guarda el id del primero: se reconoce por el texto.
  if (ev.texto) {
    const { data: propio } = await db
      .from("messages")
      .select("id")
      .eq("conversation_id", conv.id)
      .neq("sender_type", "customer")
      .is("source", null)
      .eq("content_text", ev.texto)
      .gte("created_at", new Date(ev.cuando - 2 * 60_000).toISOString())
      .limit(1);
    if (propio?.length) return;
  }

  const tipo = ev.adjunto ? TIPO_ADJUNTO[ev.adjunto.tipo] ?? "document" : "text";
  const cuando = new Date(ev.cuando).toISOString();
  const texto = ev.texto ?? (ev.adjunto ? null : "[Mensaje no compatible]");
  const { error } = await insertarMensaje(db, {
    conversation_id: conv.id,
    sender_type: "agent",
    content_type: tipo,
    content_text: texto,
    media_url: ev.adjunto?.url ?? null,
    message_id: ev.mid,
    status: "sent",
    created_at: cuando,
    channel: ev.canal,
    source: "phone_app",
  }, "id");
  if (error) {
    console.error("[meta messaging] could not save echo:", error.message);
    return;
  }

  // Un eco atrasado no pisa algo más nuevo.
  if (conv.last_message_at && Date.parse(conv.last_message_at) > ev.cuando) return;
  await actualizarConversacion(
    db,
    conv.id,
    {
      last_message_text: texto || (tipo === "image" ? "📷 Foto" : "📎 Adjunto"),
      last_message_at: cuando,
      updated_at: new Date().toISOString(),
    },
    // El canal de un hilo que ya existe lo decide el cliente, no el eco.
    previa ? undefined : ev.canal,
  );
}

/** Alguien anuló un mensaje: se borra su contenido y queda solo la constancia. */
async function borrarMensaje(db: SupabaseClient, accountId: string, mid: string, esperaMs: number): Promise<void> {
  const buscar = async () => {
    const { data } = await db.from("messages").select("id, conversation_id").eq("message_id", mid).limit(1).maybeSingle();
    return data as { id: string; conversation_id: string } | null;
  };
  let mensaje = await buscar();
  if (!mensaje) {
    await esperar(esperaMs);
    mensaje = await buscar();
  }
  if (!mensaje) return;

  const { data: conv } = await db
    .from("conversations")
    .select("id")
    .eq("id", mensaje.conversation_id)
    .eq("account_id", accountId)
    .maybeSingle();
  if (!conv) return;

  await vaciarMensaje(db, mensaje.id, conv.id);
}

/** Quita texto y archivo. La fila se queda: su id de Meta evita que un reintento lo reviva. */
async function vaciarMensaje(db: SupabaseClient, mensajeId: string, conversationId: string): Promise<boolean> {
  const { data: cambiados, error } = await db
    .from("messages")
    .update({ content_type: "text", content_text: MENSAJE_BORRADO, media_url: null })
    .eq("id", mensajeId)
    .select("id");
  if (error) throw new Error(`No se pudo borrar el mensaje: ${error.message}`);
  // Sin permiso, RLS no da error: simplemente no cambia ninguna fila.
  if (!cambiados?.length) return false;

  const { data: ultimo } = await db
    .from("messages")
    .select("id")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (ultimo?.id === mensajeId) await actualizarConversacion(db, conversationId, { last_message_text: MENSAJE_BORRADO });
  return true;
}

export type ResultadoBorrar = "ok" | "no_encontrado" | "canal" | "sin_permiso";

/**
 * Borra del CRM un mensaje de Messenger o Instagram. Meta no tiene forma de
 * anularlo en la red: la otra persona lo sigue viendo. `db` es el cliente del
 * usuario, así que RLS decide qué hilos puede tocar.
 */
export async function borrarDelCrm(db: SupabaseClient, accountId: string, messageId: string): Promise<ResultadoBorrar> {
  const { data: mensaje } = await db.from("messages").select("*").eq("id", messageId).maybeSingle();
  if (!mensaje) return "no_encontrado";
  const { data: conv } = await db
    .from("conversations")
    .select("*")
    .eq("id", mensaje.conversation_id)
    .eq("account_id", accountId)
    .maybeSingle();
  if (!conv) return "no_encontrado";
  const canal = mensaje.channel ?? conv.channel;
  if (canal !== "messenger" && canal !== "instagram") return "canal";
  return (await vaciarMensaje(db, mensaje.id, conv.id)) ? "ok" : "sin_permiso";
}

/**
 * Contesta por Messenger o Instagram con el token de la página. Devuelve
 * el `mid` que da Meta. Lanza con el mensaje de Meta si lo rechaza (por
 * ejemplo, pasadas las 24 h desde el último mensaje del cliente).
 */
export async function enviarPorMeta(
  db: SupabaseClient,
  args: {
    accountId: string;
    canal: CanalMeta;
    destinatarioId: string;
    texto?: string | null;
    adjunto?: { tipo: string; url: string } | null;
    /** Página que recibió el mensaje (`conversations.meta_page_id`). Vacía en hilos anteriores a la 130. */
    paginaId?: string | null;
  },
): Promise<string> {
  const { data: paginas } = await db
    .from("meta_pages")
    .select("page_id, page_access_token, instagram_id, is_active")
    .eq("account_id", args.accountId)
    .eq("is_active", true);
  const listas = (paginas ?? []).filter((p) => (args.canal === "instagram" ? p.instagram_id : true) && p.page_access_token);
  const pagina = args.paginaId ? listas.find((p) => p.page_id === args.paginaId) : listas[0];
  if (!pagina && listas.length) throw new Error("La página por la que escribió este cliente ya no está conectada. Vuelve a activarla en Ajustes.");
  if (!pagina?.page_access_token) throw new Error(`${args.canal === "messenger" ? "Messenger" : "Instagram"} no está conectado.`);
  const token = decrypt(pagina.page_access_token as string);

  // Instagram solo documenta PNG y JPEG. La bandeja ya convierte al subir;
  // esto cubre las fotos que mandan la IA y los flujos por su URL.
  if (args.canal === "instagram" && args.adjunto?.tipo === "image" && /\.webp(?:[?#]|$)/i.test(args.adjunto.url)) {
    throw new Error("Instagram no acepta fotos WebP: usa JPG o PNG.");
  }

  const mensaje = args.adjunto
    ? {
        attachment: {
          type: args.adjunto.tipo === "image" ? "image" : args.adjunto.tipo === "video" ? "video" : args.adjunto.tipo === "audio" ? "audio" : "file",
          payload: { url: args.adjunto.url },
        },
      }
    : { text: args.texto ?? "" };

  const res = await fetch(`${GRAPH}/${pagina.page_id}/messages?access_token=${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: args.destinatarioId }, messaging_type: "RESPONSE", message: mensaje }),
  });
  const j = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
  if (!res.ok || j.error) throw new Error(j.error?.message ?? `Meta respondió ${res.status}`);

  // Un adjunto con texto sale en dos mensajes: Meta no admite pie de foto.
  if (args.adjunto && args.texto) {
    // La foto ya llegó: si falla el texto, no se da por fallido todo el envío.
    const pie = await fetch(`${GRAPH}/${pagina.page_id}/messages?access_token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: args.destinatarioId }, messaging_type: "RESPONSE", message: { text: args.texto } }),
    }).catch(() => null);
    if (!pie?.ok) console.error("[meta messaging] attachment sent but its text failed:", pie?.status ?? "network");
  }
  return j.message_id ?? "";
}

/** El id del contacto en esa red, si lo tiene. */
export function idEnRed(contacto: { messenger_psid?: string | null; instagram_id?: string | null }, canal: CanalMeta): string | null {
  return (canal === "messenger" ? contacto.messenger_psid : contacto.instagram_id) ?? null;
}
