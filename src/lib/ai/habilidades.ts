// ============================================================
// Habilidades de la asistente, con interruptor por cuenta (2026-12-13).
//
// Pedido de Bryce para Broker Home: que el dueño prenda o apague desde su
// app lo que la asistente puede hacer con los clientes. Todas son columnas
// de `accounts`; tres ya existían (058, 059) y "mover etapas" es la 125.
// Solo se exponen estas claves: la app nunca escribe un nombre de columna.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

export const HABILIDADES = {
  agendar: 'ai_books_appointments',
  seguimiento: 'ai_follows_up',
  etapas: 'ai_moves_stages',
  sigue_si_escriben: 'ai_stops_only_on_button',
} as const

export type ClaveHabilidad = keyof typeof HABILIDADES

export function esClaveHabilidad(x: unknown): x is ClaveHabilidad {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(HABILIDADES, x)
}

/** Fila de `accounts` → { clave: bool }. Si falta "etapas" (125 sin correr), cuenta como prendida, igual que antes. */
export function habilidadesDeFila(fila: Record<string, unknown>): Record<ClaveHabilidad, boolean> {
  return {
    agendar: fila.ai_books_appointments === true,
    seguimiento: fila.ai_follows_up === true,
    etapas: fila.ai_moves_stages !== false,
    sigue_si_escriben: fila.ai_stops_only_on_button === true,
  }
}

/**
 * ¿La IA puede mover la etapa del cliente en esta cuenta? Nunca lanza: si la
 * 125 no se corrió o la base falla, sigue como siempre (sí).
 */
export async function iaMueveEtapas(db: SupabaseClient, accountId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('accounts').select('ai_moves_stages').eq('id', accountId).maybeSingle()
    if (error || !data) return true
    return (data as { ai_moves_stages?: boolean | null }).ai_moves_stages !== false
  } catch {
    return true
  }
}

/**
 * ¿La IA de esta cuenta agenda por llamada (127)? En vez de ofrecer horas,
 * le dice al cliente que en breve lo llaman para agendar. Nunca lanza: si la
 * 127 no se corrió o la base falla, sigue como siempre (no).
 */
export async function iaAgendaPorLlamada(db: SupabaseClient, accountId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('accounts').select('ai_agenda_por_llamada').eq('id', accountId).maybeSingle()
    if (error || !data) return false
    return (data as { ai_agenda_por_llamada?: boolean | null }).ai_agenda_por_llamada === true
  } catch {
    return false
  }
}
