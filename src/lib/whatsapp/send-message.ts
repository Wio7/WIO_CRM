// ============================================================
// Outbound message send — the core that both the dashboard's
// `/api/whatsapp/send` route and the public `/api/v1/messages`
// endpoint call.
//
// Given a conversation and message params, this:
//   1. validates the params for the message type,
//   2. loads the conversation + contact + WhatsApp config,
//   3. sends to Meta (with phone-variant retry + contact auto-fix),
//   4. persists the message + updates the conversation,
//   5. pauses any active Flow run for the contact (agent stepped in).
//
// It is transport-agnostic: it takes a `SupabaseClient` and an
// `accountId` and throws `SendMessageError` on failure. The callers
// own auth, rate-limiting, body parsing, and mapping the error to
// their respective response shapes (internal `{ error }` vs the v1
// envelope). Behaviour is identical to the original inline route —
// this is a straight extraction so the public endpoint can reuse it
// without duplicating ~250 lines of Meta plumbing.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  sendTextMessage,
  sendTemplateMessage,
  sendMediaMessage,
  sendLocationMessage,
  type MediaKind,
} from '@/lib/whatsapp/meta-api';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption';
import { getLineById, getPrimaryLine, LineUnavailableError } from '@/lib/whatsapp/lines';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { notifyClient } from '@/lib/push/send';
import {
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import { destinoDeContacto } from '@/lib/whatsapp/destino';
import type { MessageTemplate } from '@/types';
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard';
import { canalDe, insertarMensaje } from '@/lib/channels';
import { enviarPorMeta, idEnRed } from '@/lib/meta-messaging';
import { enviarCorreo } from '@/lib/gmail';

export const MEDIA_KINDS = ['image', 'video', 'document', 'audio'] as const;
export const VALID_MESSAGE_TYPES = [
  'text',
  'template',
  'location',
  ...MEDIA_KINDS,
] as const;

/** Ubicación nativa de WhatsApp (tarjeta de mapa que se toca y abre Maps). */
export interface UbicacionMensaje {
  latitude: number;
  longitude: number;
  name?: string | null;
  address?: string | null;
}

/** Texto guardado en `messages.content_text`: el mismo formato que las ubicaciones que llegan. */
export function textoDeUbicacion(u: UbicacionMensaje): string {
  return [u.name, u.address, `${u.latitude},${u.longitude}`].filter(Boolean).join(' - ');
}

const enlaceMaps = (u: UbicacionMensaje) =>
  `https://www.google.com/maps/search/?api=1&query=${u.latitude},${u.longitude}`;

/**
 * Typed failure with a machine `code` and a suggested HTTP `status`.
 * Callers map it to their own response shape (`toErrorResponse` for
 * the dashboard route, the v1 envelope for the public endpoint).
 */
export class SendMessageError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.status = status;
  }
}

export interface SendMessageParams {
  conversationId: string;
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  /** Legacy positional body params (only used if messageParams.body unset). */
  templateParams?: string[];
  /** Structured template params (header/body/buttons). */
  templateMessageParams?: unknown;
  replyToMessageId?: string | null;
  /** Solo con messageType 'location'. */
  location?: UbicacionMensaje | null;
}

export interface SendMessageResult {
  /** Our `messages.id` (the persisted row). */
  messageId: string;
  /** Meta's `wamid` for the delivered message. */
  whatsappMessageId: string;
}

/**
 * Send a message in an existing conversation and persist it.
 *
 * `db` may be an RLS-scoped user client (dashboard) or the service-
 * role client (public API) — every query is filtered by `accountId`
 * either way, so tenancy holds regardless of which client is passed.
 */
/**
 * Validate the message-shape params (type, required content, caption
 * cap) independently of any DB state, throwing `SendMessageError` on a
 * bad payload. Exported so a caller can reject a malformed request
 * *before* it finds-or-creates a contact/conversation — otherwise an
 * invalid payload leaves an orphan empty conversation behind. The send
 * core calls this too, so validation can't be skipped.
 */
export function validateSendMessageParams(params: {
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  templateName?: string | null;
  location?: UbicacionMensaje | null;
}): void {
  const { messageType, contentText, mediaUrl, templateName, location } = params;

  if (messageType === 'location') {
    const ok = location
      && Number.isFinite(Number(location.latitude)) && Math.abs(Number(location.latitude)) <= 90
      && Number.isFinite(Number(location.longitude)) && Math.abs(Number(location.longitude)) <= 180;
    if (!ok) {
      throw new SendMessageError('bad_request', 'location { latitude, longitude } is required for location messages', 400);
    }
  }

  if (!messageType) {
    throw new SendMessageError('bad_request', 'message_type is required', 400);
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  if (!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
    throw new SendMessageError(
      'bad_request',
      `Unsupported message_type "${messageType}"`,
      400
    );
  }

  if (messageType === 'text' && !contentText) {
    throw new SendMessageError(
      'bad_request',
      'content_text is required for text messages',
      400
    );
  }

  if (messageType === 'template' && !templateName) {
    throw new SendMessageError(
      'bad_request',
      'template_name is required for template messages',
      400
    );
  }

  if (isMediaKind && !mediaUrl) {
    throw new SendMessageError(
      'bad_request',
      `media_url is required for ${messageType} messages`,
      400
    );
  }

  // Meta caps media captions at 1024 chars (audio carries none).
  if (
    isMediaKind &&
    messageType !== 'audio' &&
    typeof contentText === 'string' &&
    contentText.length > 1024
  ) {
    throw new SendMessageError(
      'bad_request',
      'Caption exceeds the 1024-character limit',
      400
    );
  }
}

export async function sendMessageToConversation(
  db: SupabaseClient,
  accountId: string,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const { location } = params;
  let {
    messageType,
    contentText,
  } = params;
  const {
    conversationId,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    templateParams,
    templateMessageParams,
    replyToMessageId,
  } = params;

  if (!conversationId) {
    throw new SendMessageError(
      'bad_request',
      'conversation_id is required',
      400
    );
  }

  validateSendMessageParams({ messageType, contentText, mediaUrl, templateName, location });

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  // Conversation + contact, account-scoped.
  const { data: conversation, error: convError } = await db
    .from('conversations')
    .select('*, contact:contacts(*)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .single();

  if (convError || !conversation) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  const contact = conversation.contact;

  // Messenger o Instagram (053): el contacto no tiene celular, se le
  // contesta por la red por la que escribió.
  const canal = canalDe(conversation);

  // Ubicación: tarjeta nativa solo existe en WhatsApp. En las demás redes
  // (y en la app) sale como texto con el enlace de Maps.
  let ubicacion: UbicacionMensaje | null = null;
  if (messageType === 'location' && location) {
    ubicacion = {
      latitude: Number(location.latitude),
      longitude: Number(location.longitude),
      name: location.name?.trim() || null,
      address: location.address?.trim() || null,
    };
    if (canal !== 'whatsapp') {
      messageType = 'text';
      contentText = [ubicacion.name, ubicacion.address, enlaceMaps(ubicacion)].filter(Boolean).join('\n');
      ubicacion = null;
    } else {
      contentText = textoDeUbicacion(ubicacion);
    }
  }

  // Correo (054): la respuesta sale desde el Gmail conectado, en el hilo.
  if (canal === 'correo' && messageType === 'text') {
    if (!contact?.email) {
      throw new SendMessageError('bad_request', 'Este contacto no tiene correo.', 400);
    }
    let idCorreo: string;
    try {
      idCorreo = await enviarCorreo(db, {
        accountId,
        conversationId,
        para: contact.email,
        texto: contentText ?? '',
      });
    } catch (err) {
      throw new SendMessageError('meta_error', `Gmail: ${err instanceof Error ? err.message : 'error'}`, 502);
    }
    const { data: guardado, error: errGuardado } = await insertarMensaje<{ id: string }>(db, {
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: 'text',
      content_text: contentText || null,
      message_id: idCorreo,
      status: 'sent',
      channel: 'correo',
    });
    if (errGuardado || !guardado) {
      throw new SendMessageError('db_error', errGuardado?.message ?? 'insert failed', 500);
    }
    await db
      .from('conversations')
      .update({
        last_message_text: contentText || '',
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId);
    return { messageId: guardado.id, whatsappMessageId: idCorreo };
  }
  if ((canal === 'messenger' || canal === 'instagram') && messageType !== 'template') {
    const destinatario = contact ? idEnRed(contact, canal) : null;
    if (!destinatario) {
      throw new SendMessageError('bad_request', `Este contacto no tiene id de ${canal}.`, 400);
    }
    // Las páginas conectadas solo las leen los administradores (037), y un
    // asesor también contesta: las lee el servidor. Antes, la base confirma
    // con la sesión de quien escribe que puede escribir en este hilo (sin
    // permiso, RLS no da error: no cambia ninguna fila).
    const { data: permitido } = await db
      .from('conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .select('id');
    if (!permitido?.length) {
      throw new SendMessageError('forbidden', 'No tienes permiso para responder en este chat.', 403);
    }
    let mid: string;
    try {
      mid = await enviarPorMeta(supabaseAdmin(), {
        accountId,
        canal,
        destinatarioId: destinatario,
        texto: contentText ?? null,
        adjunto: mediaUrl ? { tipo: messageType, url: mediaUrl } : null,
        paginaId: conversation.meta_page_id,
      });
    } catch (err) {
      throw new SendMessageError('meta_error', `Meta API error: ${err instanceof Error ? err.message : 'error'}`, 502);
    }
    const { data: guardado, error: errGuardado } = await insertarMensaje<{ id: string }>(db, {
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: messageType,
      content_text: contentText || null,
      media_url: mediaUrl || null,
      message_id: mid || null,
      status: 'sent',
      reply_to_message_id: replyToMessageId || null,
      channel: canal,
    });
    if (errGuardado || !guardado) {
      throw new SendMessageError('db_error', errGuardado?.message ?? 'insert failed', 500);
    }
    await db
      .from('conversations')
      .update({
        last_message_text: contentText || `[${messageType}]`,
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId);
    return { messageId: guardado.id, whatsappMessageId: mid };
  }

  // Número o, si el cliente usa nombre de usuario de WhatsApp y no dejó
  // número, su id de usuario (migración 118).
  const destino = destinoDeContacto(contact);
  if (!destino.ok) {
    throw new SendMessageError(
      'bad_request',
      destino.motivo === 'sin_destino'
        ? 'Contact phone number not found'
        : 'Invalid phone number format',
      400
    );
  }
  const sanitizedPhone = destino.destino;

  // El cliente escribió por la Golden App (050): se le contesta ahí, no
  // por WhatsApp. Es lo que pasa con los clientes de cobranzas, que
  // hablan con Golden sólo desde la app. Las plantillas son cosa de
  // WhatsApp y siguen su camino.
  if (
    canalDe(conversation) === 'app' &&
    messageType !== 'template' &&
    (await leeEnLaApp(db, accountId, contact))
  ) {
    return entregarSoloEnLaApp(db, {
      conversationId,
      contactId: contact.id,
      accountId,
      messageType,
      contentText: contentText ?? undefined,
      mediaUrl: mediaUrl ?? undefined,
      replyToMessageId: replyToMessageId ?? undefined,
    });
  }

  // Línea de WhatsApp de la conversación (la respuesta sale por el mismo
  // número por el que escribió el cliente); sin línea, la principal.
  // Si el hilo tiene line_id y esa línea falla o ya no existe, NO se cae a la
  // principal: saldría desde otro número.
  let config;
  if (conversation.line_id) {
    try {
      config = await getLineById(db, accountId, conversation.line_id);
    } catch (err) {
      if (!(err instanceof LineUnavailableError)) throw err;
      throw new SendMessageError('line_unavailable', err.message, 503);
    }
    if (!config) {
      throw new SendMessageError(
        'line_unavailable',
        'La línea de WhatsApp de esta conversación no está disponible',
        503
      );
    }
  } else {
    config = await getPrimaryLine(db, accountId);
  }

  if (!config) {
    // No WhatsApp number connected. If this contact reads their messages
    // inside the Golden App (they have a DNI and the account's client
    // portal is on), the reply still has somewhere to land: store it and
    // the app shows it. Templates are a WhatsApp concept and have no
    // meaning in the app, so those still fail loudly.
    if (messageType !== 'template' && (await leeEnLaApp(db, accountId, contact))) {
      return entregarSoloEnLaApp(db, {
        conversationId,
        contactId: contact.id,
        accountId,
        messageType,
        contentText: contentText ?? undefined,
        mediaUrl: mediaUrl ?? undefined,
        replyToMessageId: replyToMessageId ?? undefined,
      });
    }
    throw new SendMessageError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400
    );
  }

  const accessToken = decrypt(config.access_token);

  // Self-heal legacy CBC ciphertexts. Fire-and-forget; idempotent.
  if (isLegacyFormat(config.access_token)) {
    void db
      .from('whatsapp_config')
      .update({ access_token: encrypt(accessToken) })
      .eq('id', config.id)
      .then(({ error }: { error: { message: string } | null }) => {
        if (error) {
          console.warn(
            '[send-message] access_token GCM upgrade failed:',
            error.message
          );
        }
      });
  }

  // Resolve the reply target to its Meta message_id. The parent must
  // belong to this same conversation — otherwise a caller could quote
  // messages they can't see by guessing UUIDs.
  let contextMessageId: string | undefined;
  if (replyToMessageId) {
    const { data: parent, error: parentError } = await db
      .from('messages')
      .select('message_id, conversation_id')
      .eq('id', replyToMessageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (parentError || !parent) {
      throw new SendMessageError(
        'bad_request',
        'reply_to_message_id not found in this conversation',
        400
      );
    }
    if (!parent.message_id) {
      console.warn(
        '[send-message] reply target has no Meta message_id; sending without context'
      );
    } else {
      contextMessageId = parent.message_id;
    }
  }

  // Template row (for header + button components). isMessageTemplate
  // guards against a malformed local row crashing the send-builder.
  let templateRow: MessageTemplate | null = null;
  if (messageType === 'template' && templateName) {
    const { data } = await db
      .from('message_templates')
      .select('*')
      .eq('account_id', accountId)
      .eq('name', templateName)
      .eq('language', templateLanguage || 'en_US')
      .maybeSingle();
    if (data && !isMessageTemplate(data)) {
      throw new SendMessageError(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500
      );
    }
    templateRow = data ?? null;
  }

  const attempt = async (phone: string): Promise<string> => {
    if (messageType === 'template') {
      const result = await sendTemplateMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        templateName: templateName!,
        language: templateLanguage || 'en_US',
        template: templateRow ?? undefined,
        messageParams: templateMessageParams ?? undefined,
        params: templateParams || [],
        contextMessageId,
      });
      return result.messageId;
    }
    if (ubicacion) {
      const result = await sendLocationMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        latitude: ubicacion.latitude,
        longitude: ubicacion.longitude,
        name: ubicacion.name || undefined,
        address: ubicacion.address || undefined,
        contextMessageId,
      });
      return result.messageId;
    }
    if (isMediaKind) {
      const result = await sendMediaMessage({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to: phone,
        kind: messageType as MediaKind,
        link: mediaUrl!,
        caption: contentText || undefined,
        filename: filename || undefined,
        contextMessageId,
      });
      return result.messageId;
    }
    const result = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      text: contentText!,
      contextMessageId,
    });
    return result.messageId;
  };

  // Send via Meta — retry across phone-number variants if Meta rejects
  // with "recipient not in allowed list"; persist a working variant
  // back to the contact so the next send goes straight through.
  let waMessageId = '';
  let workingPhone = sanitizedPhone;
  try {
    const variants = destino.variantes;
    let lastError: unknown = null;

    for (const variant of variants) {
      try {
        waMessageId = await attempt(variant);
        workingPhone = variant;
        lastError = null;
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!isRecipientNotAllowedError(message)) {
          throw err;
        }
        lastError = err;
        console.warn(
          `[send-message] variant "${variant}" rejected by Meta, trying next…`
        );
      }
    }

    if (lastError) throw lastError;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unknown Meta API error';
    console.error('[send-message] Meta send failed for all variants:', message);
    throw new SendMessageError('meta_error', `Meta API error: ${message}`, 502);
  }

  if (workingPhone !== sanitizedPhone) {
    console.log(
      `[send-message] Auto-corrected contact phone: ${sanitizedPhone} → ${workingPhone}`
    );
    await db
      .from('contacts')
      .update({ phone: workingPhone })
      .eq('id', contact.id);
  }

  // Persist the sent message. Field names MUST match the messages
  // schema (see 001_initial_schema.sql).
  const { data: messageRecord, error: msgError } = await db
    .from('messages')
    .insert({
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: messageType,
      content_text: contentText || null,
      media_url: mediaUrl || null,
      template_name: templateName || null,
      message_id: waMessageId,
      status: 'sent',
      reply_to_message_id: replyToMessageId || null,
    })
    .select()
    .single();

  if (msgError) {
    console.error('[send-message] error inserting sent message:', msgError);
    throw new SendMessageError(
      'db_error',
      `Message sent to Meta but failed to save to DB: ${msgError.message}`,
      500
    );
  }

  await db
    .from('conversations')
    .update({
      last_message_text: contentText || `[${messageType}]`,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId);

  // Si el cliente lee en la Golden App, que le suene el celular. Es un
  // no-op cuando no tiene la app: no hay suscripciones que buscar.
  try {
    await notifyClient(db, {
      contactId: contact.id,
      title: 'Golden Habitat',
      body: contentText || `[${messageType}]`,
    });
  } catch (err) {
    console.error('[send-message] client push failed:', err);
  }

  // Pause any active Flow run for this contact — the agent stepping in
  // is the strongest "yield, human is here" signal. Best-effort.
  try {
    const { error: pauseErr } = await supabaseAdmin()
      .from('flow_runs')
      .update({
        status: 'paused_by_agent',
        ended_at: new Date().toISOString(),
        end_reason: 'agent_replied',
      })
      .eq('account_id', accountId)
      .eq('contact_id', contact.id)
      .eq('status', 'active');
    if (pauseErr) {
      console.error('[flows] pause-on-agent-send failed:', pauseErr.message);
    }
  } catch (err) {
    console.error(
      '[flows] pause-on-agent-send threw:',
      err instanceof Error ? err.message : err
    );
  }

  return { messageId: messageRecord.id, whatsappMessageId: waMessageId };
}

/**
 * ¿Este contacto lee sus mensajes dentro de la Golden App?
 *
 * Es lo que autoriza a guardar una respuesta sin mandarla por WhatsApp:
 * tiene DNI (con lo que entra a la app, migración 044) y su cuenta tiene
 * el portal de clientes encendido (045). Si no, el mensaje no llegaría a
 * ninguna parte y el asesor tiene que enterarse.
 */
async function leeEnLaApp(
  db: SupabaseClient,
  accountId: string,
  contact: { dni?: string | null },
): Promise<boolean> {
  if (!contact?.dni) return false;
  const { data, error } = await db
    .from('accounts')
    .select('client_portal_enabled')
    .eq('id', accountId)
    .maybeSingle();
  if (error) {
    console.error('[send-message] client portal lookup failed:', error.message);
    return false;
  }
  return !!data?.client_portal_enabled;
}

/**
 * Guarda la respuesta del asesor sin pasar por Meta. Mismo registro que
 * un envío normal salvo `message_id`, que queda vacío porque no hay
 * mensaje de WhatsApp al que corresponda. Cuando conecten el número, los
 * envíos vuelven solos al camino de siempre.
 */
async function entregarSoloEnLaApp(
  db: SupabaseClient,
  args: {
    conversationId: string;
    contactId: string;
    accountId: string;
    messageType: string;
    contentText?: string;
    mediaUrl?: string;
    replyToMessageId?: string;
  },
): Promise<SendMessageResult> {
  const { data: messageRecord, error: msgError } = await insertarMensaje<{ id: string }>(db, {
    conversation_id: args.conversationId,
    sender_type: 'agent',
    content_type: args.messageType,
    content_text: args.contentText || null,
    media_url: args.mediaUrl || null,
    message_id: null,
    status: 'sent',
    reply_to_message_id: args.replyToMessageId || null,
    channel: 'app',
  });

  if (msgError || !messageRecord) {
    console.error('[send-message] in-app delivery insert failed:', msgError);
    throw new SendMessageError('db_error', msgError?.message ?? 'insert failed', 500);
  }

  await db
    .from('conversations')
    .update({
      last_message_text: args.contentText || `[${args.messageType}]`,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.conversationId);

  try {
    await notifyClient(db, {
      contactId: args.contactId,
      title: 'Golden Habitat',
      body: args.contentText || `[${args.messageType}]`,
    });
  } catch (err) {
    console.error('[send-message] client push failed:', err);
  }

  return { messageId: messageRecord.id, whatsappMessageId: '' };
}
