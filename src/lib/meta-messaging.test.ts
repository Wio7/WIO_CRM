import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({ ia: vi.fn(), aviso: vi.fn() }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: mocks.ia }))
vi.mock('@/lib/push/send', () => ({ notifyConversation: mocks.aviso }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))

import { MENSAJE_BORRADO } from './channels'
import { eventosDeMensajes, procesarEventoMeta } from './meta-messaging'

type Fila = Record<string, unknown>
type Tablas = Record<string, Fila[]>

/** Base en memoria con lo justo de supabase-js que usa este módulo. */
function baseFalsa(tablas: Tablas) {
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

const AHORA = Date.parse('2026-12-24T15:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

const datos = (): Tablas => ({
  accounts: [{ id: 'cuenta', owner_user_id: 'duena' }],
  meta_pages: [{ account_id: 'cuenta', page_id: 'PAG', instagram_id: 'IG', page_access_token: null, is_active: true }],
  contacts: [{ id: 'c1', account_id: 'cuenta', name: 'Ana', messenger_psid: 'ANA', instagram_id: 'ANA' }],
  conversations: [{ id: 'conv', account_id: 'cuenta', contact_id: 'c1', unread_count: 2, channel: 'instagram', last_message_text: 'Hola', last_message_at: iso(AHORA - 60_000) }],
  messages: [{ id: 'm1', conversation_id: 'conv', sender_type: 'customer', content_type: 'image', content_text: 'Hola', media_url: 'https://x/foto.jpg', message_id: 'mid-1', created_at: iso(AHORA - 60_000) }],
})

const entrega = (message: Fila, { object = 'instagram', sender = 'IG', recipient = 'ANA' } = {}) => ({
  object,
  entry: [{ id: object === 'page' ? 'PAG' : 'IG', messaging: [{ sender: { id: sender }, recipient: { id: recipient }, timestamp: AHORA, message }] }],
})

async function entregar(db: SupabaseClient, cuerpo: ReturnType<typeof entrega>) {
  for (const ev of eventosDeMensajes(cuerpo)) await procesarEventoMeta(db, ev, 0)
}

beforeEach(() => {
  vi.stubEnv('META_APP_ID', '999')
  vi.useFakeTimers({ now: AHORA, toFake: ['Date'] })
  mocks.ia.mockReset().mockResolvedValue(undefined)
  mocks.aviso.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('respuestas desde el celular', () => {
  it.each(['instagram', 'page'])('lo contestado fuera del CRM (%s) entra como mensaje del equipo', async (object) => {
    const { db, tablas } = baseFalsa(datos())
    await entregar(db, entrega({ mid: 'eco-1', text: 'Te espero a las 5', is_echo: true, app_id: 26390203743090 }, { object, sender: object === 'page' ? 'PAG' : 'IG' }))
    expect(tablas.messages.at(-1)).toMatchObject({
      conversation_id: 'conv', sender_type: 'agent', content_text: 'Te espero a las 5', message_id: 'eco-1',
      source: 'phone_app', status: 'sent', channel: object === 'page' ? 'messenger' : 'instagram', created_at: iso(AHORA),
    })
    expect(tablas.conversations[0]).toMatchObject({ last_message_text: 'Te espero a las 5', last_message_at: iso(AHORA) })
  })

  it('no suma no leídos, no avisa ni despierta a la IA', async () => {
    const { db, tablas } = baseFalsa(datos())
    await entregar(db, entrega({ mid: 'eco-1', text: 'Listo', is_echo: true }))
    expect(tablas.messages).toHaveLength(2)
    expect(tablas.conversations[0].unread_count).toBe(2)
    expect(mocks.aviso).not.toHaveBeenCalled()
    expect(mocks.ia).not.toHaveBeenCalled()
  })

  it('reconoce al cliente aunque Meta ponga los ids al revés', () => {
    expect(eventosDeMensajes(entrega({ mid: 'e', text: 'x', is_echo: true }, { sender: 'ANA', recipient: 'IG' }))[0]).toMatchObject({ tipo: 'eco', clienteId: 'ANA' })
  })

  it('ignora el eco de lo que mandó el propio CRM', () => {
    expect(eventosDeMensajes(entrega({ mid: 'e', text: 'x', is_echo: true, app_id: 999 }))).toEqual([])
    expect(eventosDeMensajes(entrega({ mid: 'e', text: 'x', is_echo: true, app_id: '999' }))).toEqual([])
  })

  it('sin app_id, no duplica un mensaje ya guardado con el mismo mid', async () => {
    const d = datos()
    d.messages.push({ id: 'm2', conversation_id: 'conv', sender_type: 'bot', content_text: 'Hola Ana', message_id: 'mid-ia', created_at: iso(AHORA) })
    const { db, tablas } = baseFalsa(d)
    await entregar(db, entrega({ mid: 'mid-ia', text: 'Hola Ana', is_echo: true }))
    expect(tablas.messages).toHaveLength(2)
  })

  it('sin app_id, no duplica el texto que salió junto a un adjunto con otro mid', async () => {
    const d = datos()
    d.messages.push({ id: 'm2', conversation_id: 'conv', sender_type: 'agent', content_type: 'image', content_text: 'El plano', message_id: 'mid-foto', created_at: iso(AHORA - 3_000) })
    const { db, tablas } = baseFalsa(d)
    await entregar(db, entrega({ mid: 'mid-pie', text: 'El plano', is_echo: true }))
    expect(tablas.messages).toHaveLength(2)
  })

  it('si el negocio escribe primero, abre el hilo en silencio y en su canal', async () => {
    const d = datos()
    d.contacts = []
    d.conversations = []
    const { db, rpc, tablas } = baseFalsa(d)
    await entregar(db, entrega({ mid: 'eco-1', text: 'Hola Beto', is_echo: true }, { recipient: 'BETO' }))
    expect(tablas.contacts[0]).toMatchObject({ instagram_id: 'BETO', account_id: 'cuenta' })
    expect(rpc).toHaveBeenCalledWith('coexistence_conversation', expect.objectContaining({ p_account: 'cuenta' }))
    expect(tablas.conversations[0]).toMatchObject({ channel: 'instagram', last_message_text: 'Hola Beto' })
    expect(tablas.messages.at(-1)).toMatchObject({ conversation_id: 'conv-nueva', content_text: 'Hola Beto' })
  })

  it('un eco atrasado no pisa el último mensaje del hilo', async () => {
    const d = datos()
    d.conversations[0].last_message_at = iso(AHORA + 5_000)
    const { db, tablas } = baseFalsa(d)
    await entregar(db, entrega({ mid: 'eco-1', text: 'Tarde', is_echo: true }))
    expect(tablas.messages).toHaveLength(2)
    expect(tablas.conversations[0].last_message_text).toBe('Hola')
  })
})

describe('mensajes borrados', () => {
  const borrado = entrega({ mid: 'mid-1', is_deleted: true }, { sender: 'ANA', recipient: 'IG' })

  it('quita el texto y el archivo, y deja constancia en el hilo y en la lista', async () => {
    const { db, tablas } = baseFalsa(datos())
    await entregar(db, borrado)
    expect(tablas.messages).toHaveLength(1)
    expect(tablas.messages[0]).toMatchObject({ content_type: 'text', content_text: MENSAJE_BORRADO, media_url: null })
    expect(tablas.conversations[0]).toMatchObject({ last_message_text: MENSAJE_BORRADO, unread_count: 2 })
    expect(mocks.ia).not.toHaveBeenCalled()
  })

  it('si no era el último mensaje, la lista no cambia', async () => {
    const d = datos()
    d.messages.push({ id: 'm2', conversation_id: 'conv', sender_type: 'agent', content_text: 'Claro', message_id: 'mid-2', created_at: iso(AHORA) })
    d.conversations[0].last_message_text = 'Claro'
    const { db, tablas } = baseFalsa(d)
    await entregar(db, borrado)
    expect(tablas.messages[0].content_text).toBe(MENSAJE_BORRADO)
    expect(tablas.conversations[0].last_message_text).toBe('Claro')
  })

  it('no toca mensajes de otra cuenta', async () => {
    const d = datos()
    d.conversations[0].account_id = 'otra'
    const { db, tablas } = baseFalsa(d)
    await entregar(db, borrado)
    expect(tablas.messages[0].content_text).toBe('Hola')
  })
})

describe('mensajes del cliente', () => {
  it('siguen entrando, suman no leídos y despiertan a la IA', async () => {
    const { db, tablas } = baseFalsa(datos())
    await entregar(db, entrega({ mid: 'mid-9', text: '¿Precio?' }, { sender: 'ANA', recipient: 'IG' }))
    expect(tablas.messages.at(-1)).toMatchObject({ sender_type: 'customer', content_text: '¿Precio?', channel: 'instagram' })
    expect(tablas.conversations[0].unread_count).toBe(3)
    expect(mocks.ia).toHaveBeenCalledOnce()
  })
})
