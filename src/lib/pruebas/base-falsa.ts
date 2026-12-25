// Solo para pruebas.
import { vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

export type Fila = Record<string, unknown>
export type Tablas = Record<string, Fila[]>

/** Base en memoria con lo justo de supabase-js que usa este módulo. */
export function baseFalsa(tablas: Tablas, { soloLectura = [] as string[] } = {}) {
  let n = 0
  const consulta = (tabla: string) => {
    const filtros: ((f: Fila) => boolean)[] = []
    let orden: { col: string; asc: boolean } | null = null
    let tope = Infinity
    let cambios: Fila | null = null
    let nueva: Fila | null = null
    const correr = () => {
      const filas = (tablas[tabla] ??= [])
      if (nueva) {
        const fila = { id: `${tabla}-${++n}`, ...nueva }
        filas.push(fila)
        return [fila]
      }
      let r = filas.filter((f) => filtros.every((p) => p(f)))
      if (cambios && soloLectura.includes(tabla)) return []
      if (cambios) r.forEach((f) => Object.assign(f, cambios))
      if (orden) {
        const { col, asc } = orden
        r = [...r].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
      }
      return r.slice(0, tope)
    }
    const q = {
      select: () => q,
      insert: (f: Fila) => ((nueva = f), q),
      update: (c: Fila) => ((cambios = c), q),
      eq: (c: string, v: unknown) => (filtros.push((f) => f[c] === v), q),
      neq: (c: string, v: unknown) => (filtros.push((f) => f[c] !== v), q),
      is: (c: string, v: unknown) => (filtros.push((f) => (f[c] ?? null) === v), q),
      gte: (c: string, v: string) => (filtros.push((f) => String(f[c]) >= v), q),
      order: (col: string, o?: { ascending?: boolean }) => ((orden = { col, asc: o?.ascending !== false }), q),
      limit: (k: number) => ((tope = k), q),
      maybeSingle: async () => ({ data: correr()[0] ?? null, error: null }),
      single: async () => ({ data: correr()[0] ?? null, error: null }),
      then: (ok: (r: { data: Fila[]; error: null }) => unknown) => Promise.resolve({ data: correr(), error: null }).then(ok),
    }
    return q
  }
  const rpc = vi.fn(async (_: string, a: { p_account: string; p_user: string; p_contact: string }) => {
    const c = { id: 'conv-nueva', account_id: a.p_account, user_id: a.p_user, contact_id: a.p_contact, unread_count: 0 }
    ;(tablas.conversations ??= []).push(c)
    return { data: c, error: null }
  })
  return { db: { from: consulta, rpc } as unknown as SupabaseClient, rpc, tablas }
}
