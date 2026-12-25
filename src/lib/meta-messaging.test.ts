import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({ ia: vi.fn(), aviso: vi.fn() }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: mocks.ia }))
vi.mock('@/lib/push/send', () => ({ notifyConversation: mocks.aviso }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s }))

import { MENSAJE_BORRADO } from './channels'
import { borrarDelCrm, enviarPorMeta, eventosDeMensajes, procesarEventoMeta } from './meta-messaging'
import { baseFalsa, type Fila, type Tablas } from './pruebas/base-falsa'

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

describe('borrar desde la bandeja', () => {
  it('vacía el mensaje y conserva su id de Meta, para que un reintento no lo reviva', async () => {
    const { db, tablas } = baseFalsa(datos())
    expect(await borrarDelCrm(db, 'cuenta', 'm1')).toBe('ok')
    expect(tablas.messages[0]).toMatchObject({ content_text: MENSAJE_BORRADO, media_url: null, message_id: 'mid-1' })
    expect(tablas.conversations[0].last_message_text).toBe(MENSAJE_BORRADO)
  })
  it('no borra de otra cuenta', async () => {
    const { db, tablas } = baseFalsa(datos())
    expect(await borrarDelCrm(db, 'otra', 'm1')).toBe('no_encontrado')
    expect(tablas.messages[0].content_text).toBe('Hola')
  })
  it('no toca WhatsApp', async () => {
    const d = datos()
    d.messages[0].channel = 'whatsapp'
    const { db, tablas } = baseFalsa(d)
    expect(await borrarDelCrm(db, 'cuenta', 'm1')).toBe('canal')
    expect(tablas.messages[0].content_text).toBe('Hola')
  })
  it('avisa si la base no dejó cambiarlo (solo lectura)', async () => {
    const { db } = baseFalsa(datos(), { soloLectura: ['messages'] })
    expect(await borrarDelCrm(db, 'cuenta', 'm1')).toBe('sin_permiso')
  })
})

describe('varias páginas en una cuenta', () => {
  const dos = () => {
    const d = datos()
    d.meta_pages = [
      { account_id: 'cuenta', page_id: 'PAG', instagram_id: 'IG', page_access_token: 'tok-1', is_active: true },
      { account_id: 'cuenta', page_id: 'PAG2', instagram_id: 'IG2', page_access_token: 'tok-2', is_active: true },
    ]
    return d
  }
  const urls = () => {
    const lista: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (lista.push(url), { ok: true, status: 200, json: async () => ({ message_id: 'mid-x' }) })))
    return lista
  }
  afterEach(() => vi.unstubAllGlobals())

  it.each(['instagram', 'messenger'] as const)('%s: contesta desde la página que recibió el mensaje', async (canal) => {
    const lista = urls()
    await enviarPorMeta(baseFalsa(dos()).db, { accountId: 'cuenta', canal, destinatarioId: 'ANA', texto: 'Hola', paginaId: 'PAG2' })
    expect(lista).toHaveLength(1)
    expect(lista[0]).toContain('/PAG2/messages?access_token=tok-2')
  })
  it('si esa página se desconectó, lo dice y no contesta desde otra', async () => {
    const lista = urls()
    const d = dos()
    d.meta_pages[1].is_active = false
    await expect(enviarPorMeta(baseFalsa(d).db, { accountId: 'cuenta', canal: 'messenger', destinatarioId: 'ANA', texto: 'Hola', paginaId: 'PAG2' })).rejects.toThrow(/página por la que escribió/)
    expect(lista).toHaveLength(0)
  })
  it('un hilo antiguo, sin página anotada, sigue saliendo como hasta hoy', async () => {
    const lista = urls()
    await enviarPorMeta(baseFalsa(dos()).db, { accountId: 'cuenta', canal: 'messenger', destinatarioId: 'ANA', texto: 'Hola', paginaId: null })
    expect(lista[0]).toContain('/PAG/messages')
  })
  it.each([['page', 'PAG2'], ['instagram', 'IG2']])('al entrar un mensaje (%s) anota su página, antes de que conteste la IA', async (object, id) => {
    const { db, tablas } = baseFalsa(dos())
    let alContestar: unknown
    mocks.ia.mockImplementation(async () => { alContestar = tablas.conversations[0].meta_page_id })
    await entregar(db, { object, entry: [{ id, messaging: [{ sender: { id: 'ANA' }, recipient: { id }, timestamp: AHORA, message: { mid: 'mid-9', text: 'Hola' } }] }] })
    expect(tablas.conversations[0].meta_page_id).toBe('PAG2')
    expect(alContestar).toBe('PAG2')
  })
  it('si el negocio escribe primero, el hilo nuevo también queda con su página', async () => {
    const d = dos()
    d.conversations = []
    const { db, tablas } = baseFalsa(d)
    await entregar(db, { object: 'page', entry: [{ id: 'PAG2', messaging: [{ sender: { id: 'PAG2' }, recipient: { id: 'ANA' }, timestamp: AHORA, message: { mid: 'eco-9', text: 'Hola', is_echo: true } }] }] })
    expect(tablas.conversations[0].meta_page_id).toBe('PAG2')
  })
})

describe('enviar fotos', () => {
  const conToken = () => {
    const d = datos()
    d.meta_pages[0].page_access_token = 'tok'
    return baseFalsa(d).db
  }
  const espiar = (...respuestas: { ok: boolean; cuerpo: unknown }[]) => {
    const cuerpos: { recipient: unknown; message: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: { body: string }) => {
      cuerpos.push(JSON.parse(init.body))
      const r = respuestas.shift() ?? { ok: true, cuerpo: { message_id: 'mid-x' } }
      return { ok: r.ok, status: r.ok ? 200 : 400, json: async () => r.cuerpo }
    }))
    return cuerpos
  }
  afterEach(() => vi.unstubAllGlobals())
  const foto = { tipo: 'image', url: 'https://x/casa.jpg' }

  it.each(['instagram', 'messenger'] as const)('%s: manda la foto y después su texto', async (canal) => {
    const cuerpos = espiar()
    expect(await enviarPorMeta(conToken(), { accountId: 'cuenta', canal, destinatarioId: 'ANA', texto: 'La fachada', adjunto: foto })).toBe('mid-x')
    expect(cuerpos.map((c) => c.message)).toEqual([
      { attachment: { type: 'image', payload: { url: 'https://x/casa.jpg' } } },
      { text: 'La fachada' },
    ])
  })
  it('si Meta rechaza la foto, dice por qué y no manda el texto suelto', async () => {
    const cuerpos = espiar({ ok: false, cuerpo: { error: { message: 'formato inválido' } } })
    await expect(enviarPorMeta(conToken(), { accountId: 'cuenta', canal: 'instagram', destinatarioId: 'ANA', texto: 'x', adjunto: foto })).rejects.toThrow('formato inválido')
    expect(cuerpos).toHaveLength(1)
  })
  it('Instagram no acepta WebP: lo dice antes de llamar a Meta', async () => {
    const cuerpos = espiar()
    await expect(enviarPorMeta(conToken(), { accountId: 'cuenta', canal: 'instagram', destinatarioId: 'ANA', adjunto: { tipo: 'image', url: 'https://x/casa.webp?v=1' } })).rejects.toThrow(/JPG o PNG/)
    expect(cuerpos).toHaveLength(0)
  })
})
