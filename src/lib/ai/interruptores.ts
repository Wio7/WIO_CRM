// ============================================================
// Interruptores de la IA por canal (migración 116).
//
// La cuenta elige dónde responde la IA: cada línea de WhatsApp por separado
// (whatsapp_config.ai_enabled), Instagram y Messenger (ai_configs.ai_instagram
// / ai_messenger). Lo que no tiene interruptor (la app, el correo) sigue como
// antes.
//
// Si algo no se puede leer (116 sin correr, una caída de la base) la IA sigue
// como hasta ahora: prendida. Un interruptor que no se pudo leer no debe
// apagar a la asistente de todas las cuentas.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

export type HiloParaIa = {
  channel: string | null
  line_ai_enabled: boolean | null // null = sin línea leída
}

export type InterruptoresMeta = {
  ai_instagram: boolean | null
  ai_messenger: boolean | null
}

/** Pura: ¿la IA puede contestar en este hilo? */
export function iaPermitida(hilo: HiloParaIa, meta: InterruptoresMeta | null): boolean {
  const canal = hilo.channel || 'whatsapp'
  if (canal === 'whatsapp') return hilo.line_ai_enabled !== false
  if (canal === 'instagram') return meta?.ai_instagram !== false
  if (canal === 'messenger') return meta?.ai_messenger !== false
  return true
}

/** Lee el hilo, su línea y los interruptores de la cuenta. Nunca lanza. */
export async function iaPrendidaEnElHilo(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
): Promise<boolean> {
  try {
    const { data: conv, error } = await db
      .from('conversations')
      .select('channel, line_id')
      .eq('id', conversationId)
      .maybeSingle()
    if (error || !conv) return true
    const canal = (conv.channel as string | null) || 'whatsapp'

    if (canal === 'whatsapp') {
      let consulta = db.from('whatsapp_config').select('ai_enabled').eq('account_id', accountId)
      consulta = conv.line_id
        ? consulta.eq('id', conv.line_id as string)
        : consulta.order('is_primary', { ascending: false }).order('sort_order', { ascending: true })
      const { data: linea, error: errLinea } = await consulta.limit(1).maybeSingle()
      if (errLinea || !linea) return true
      return iaPermitida({ channel: canal, line_ai_enabled: linea.ai_enabled as boolean | null }, null)
    }

    if (canal === 'instagram' || canal === 'messenger') {
      const { data: meta, error: errMeta } = await db
        .from('ai_configs')
        .select('ai_instagram, ai_messenger')
        .eq('account_id', accountId)
        .maybeSingle()
      if (errMeta) return true
      return iaPermitida({ channel: canal, line_ai_enabled: null }, (meta as InterruptoresMeta | null) ?? null)
    }
    return true
  } catch {
    return true
  }
}
