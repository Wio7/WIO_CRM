import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { MENSAJE_BORRADO } from '@/lib/channels'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_type?: string | null
  content_text: string | null
}

/** Archivos que la IA tiene que ver en el hilo, aunque no sean texto. */
const TIPOS_CON_ARCHIVO = ['image', 'video', 'document', 'audio'] as const
const NOMBRE_DEL_ARCHIVO: Record<string, string> = {
  image: 'una foto',
  video: 'un video',
  document: 'un documento',
  audio: 'un audio',
}

/**
 * Un archivo del hilo como una línea que el modelo entiende. Sin esto la IA
 * no sabía qué fotos o videos ya se habían mandado y los repetía, o no se
 * enteraba de que el cliente mandó una foto (Broker Home, 2026-12-20).
 */
export function archivoEnTexto(m: DbMessage): string {
  const que = NOMBRE_DEL_ARCHIVO[m.content_type ?? ''] ?? 'un archivo'
  const detalle = m.content_text?.trim()
  if (m.sender_type === 'customer') {
    return detalle ? `[El cliente envió ${que}: ${detalle}]` : `[El cliente envió ${que}]`
  }
  return detalle ? `[Ya enviado al cliente: ${que} — ${detalle}]` : `[Ya enviado al cliente: ${que}]`
}

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Non-text messages (media,
 * templates, interactive) are excluded — they carry no text to model.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_type, content_text')
    .eq('conversation_id', conversationId)
    .in('content_type', ['text', ...TIPOS_CON_ARCHIVO])
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as DbMessage[]).reverse()
  return rows
    .filter((m) => m.content_text !== MENSAJE_BORRADO)
    .map((m) => {
      const esTexto = !m.content_type || m.content_type === 'text'
      const content = esTexto ? (m.content_text ?? '').trim() : archivoEnTexto(m)
      return { role: m.sender_type === 'customer' ? 'user' : 'assistant', content } as ChatMessage
    })
    .filter((m) => m.content)
}
