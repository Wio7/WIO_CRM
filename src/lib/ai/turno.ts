/**
 * ¿Le toca hablar a la IA? (Broker Home, 2026-12-20, chats reales de Julio)
 *
 * - Julio le escribía a Leo sin tocar el botón "Yo" y la IA se metía en
 *   medio ("Te espero el jueves a las 7"). Si una persona del equipo
 *   escribió hace poco y nadie más habló después, la IA espera.
 * - El cliente mandó dos mensajes seguidos y la IA respondió dos veces,
 *   con respuestas que se contradecían. Se espera un momento y, si llegó
 *   otro mensaje del cliente o ya se le respondió, esta respuesta se calla:
 *   la del último mensaje contesta todo junto.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { MENSAJE_BORRADO } from '@/lib/channels'

/** Una persona del equipo escribió hace menos de esto: la IA no se mete. */
export const VENTANA_HUMANO_MS = 15 * 60_000

/** Espera para juntar los mensajes que el cliente manda seguidos. */
export function esperaRafagaMs(): number {
  const raw = Number(process.env.AI_ESPERA_RAFAGA_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : 4000
}

/** El aviso automático de "Te dejo con la asistente" no cuenta como humano. */
const ES_TRASPASO_A_LA_IA = /^Te dejo con la asistente virtual/i

export interface FilaDelHilo {
  sender_type: string
  created_at: string
  content_text?: string | null
}

export type Turno = 'responder' | 'humano_activo' | 'llego_otro' | 'ya_respondido' | 'borrado'

/**
 * Pura. `filas`: últimos mensajes del hilo, del más nuevo al más viejo.
 * `clienteVisto`: fecha del último mensaje del cliente cuando empezó esta
 * respuesta (null en la primera mirada).
 */
export function decidirTurno(
  filas: FilaDelHilo[],
  { ahora, clienteVisto = null }: { ahora: number; clienteVisto?: string | null },
): Turno {
  const t = (f: FilaDelHilo) => Date.parse(f.created_at)
  const ultimoCliente = filas.find((f) => f.sender_type === 'customer')

  // El cliente anuló lo último que escribió: no hay nada que contestar.
  if (ultimoCliente?.content_text === MENSAJE_BORRADO) return 'borrado'

  if (clienteVisto) {
    if (ultimoCliente && t(ultimoCliente) > Date.parse(clienteVisto)) return 'llego_otro'
    if (filas.some((f) => f.sender_type === 'bot' && t(f) > Date.parse(clienteVisto))) return 'ya_respondido'
  }

  // Lo último que dijo el negocio antes del cliente, ¿fue una persona hace poco?
  const ultimoNegocio = filas.find((f) => f.sender_type !== 'customer')
  if (
    ultimoNegocio &&
    ultimoNegocio.sender_type === 'agent' &&
    !ES_TRASPASO_A_LA_IA.test((ultimoNegocio.content_text ?? '').trim()) &&
    ahora - t(ultimoNegocio) < VENTANA_HUMANO_MS
  ) {
    return 'humano_activo'
  }
  return 'responder'
}

/** Lee el hilo y decide. Ante un error de lectura, responde (como antes). */
export async function turnoDeLaIa(
  db: SupabaseClient,
  conversationId: string,
  clienteVisto: string | null = null,
): Promise<{ turno: Turno; ultimoCliente: string | null }> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, created_at, content_text')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(15)
  if (error || !data) return { turno: 'responder', ultimoCliente: clienteVisto }
  const filas = data as FilaDelHilo[]
  return {
    turno: decidirTurno(filas, { ahora: Date.now(), clienteVisto }),
    ultimoCliente: filas.find((f) => f.sender_type === 'customer')?.created_at ?? clienteVisto,
  }
}
