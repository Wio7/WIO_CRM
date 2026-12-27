import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  texto: vi.fn(async () => ({ messageId: 'w' })),
  plantilla: vi.fn(async () => ({ messageId: 'w' })),
  push: vi.fn(async () => 1),
  personas: [] as Record<string, unknown>[],
  area: null as string | null,
  aprobada: false,
  hilo: [] as { content: string }[],
}))
vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: async () => ({ data: h.personas, error: null }),
    from: (t: string) => {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'match', 'gte', 'limit']) q[m] = () => q
      q.maybeSingle = async () => ({ data: { area: h.area }, error: null })
      q.insert = async (f: { content: string }) => (h.hilo.push(f), { error: null })
      q.then = (r: (v: unknown) => void) =>
        r({ data: t === 'message_templates' ? (h.aprobada ? [{ language: 'es_PE' }] : []) : [...h.hilo], error: null })
      return q
    },
  }),
}))
vi.mock('@/lib/push/send', () => ({ notifyUsers: h.push }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }))
vi.mock('@/lib/whatsapp/lines', () => ({ getPrimaryLine: async () => ({ phone_number_id: 'pn', access_token: 'tok' }) }))
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTextMessage: h.texto, sendTemplateMessage: h.plantilla }))
vi.mock('@/lib/asistentes-whatsapp/sesion', () => ({ clienteDeLaPersona: async () => ({}) }))
vi.mock('@/lib/asistentes-whatsapp/pendientes', () => ({
  PAGINA_GERENCIA: 'https://x',
  diaDeGerencia: async () => ({}),
  textoDelDia: (_d: unknown, s: string) => `${s} lista`,
  lineaDelDia: () => '2 abonos por validar',
}))

import { GET } from './route'

const corre = (clave = 'secret') =>
  GET(new Request('http://localhost/x', { headers: { authorization: `Bearer ${clave}` } }))
const persona = (ultimo: string | null) => ({ account_id: 'a', user_id: 'eric', name: 'Eric', phone: '51900000001', last_inbound_at: ultimo })

describe('GET /api/golden/pendientes-del-dia', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = 'secret'
    Object.assign(h, { personas: [persona(new Date().toISOString())], area: null, aprobada: false, hilo: [] })
  })
  it('sin la clave no manda nada', async () => {
    expect((await corre('otra')).status).toBe(401)
    expect(h.texto).not.toHaveBeenCalled()
  })
  it('dentro de las 24 horas manda la lista, y una segunda corrida no la repite', async () => {
    expect(await (await corre()).json()).toMatchObject({ enviados: 1 })
    expect(h.texto).toHaveBeenCalledWith(expect.objectContaining({ to: '51900000001', text: expect.stringContaining('Buenos días, Eric') }))
    expect(await (await corre()).json()).toMatchObject({ enviados: 0, ya_enviados: 1 })
    expect(h.texto).toHaveBeenCalledTimes(1)
  })
  it('fuera de las 24 horas usa la plantilla aprobada', async () => {
    Object.assign(h, { personas: [persona(null)], aprobada: true })
    expect(await (await corre()).json()).toMatchObject({ con_plantilla: 1 })
    expect(h.plantilla).toHaveBeenCalledWith(expect.objectContaining({ language: 'es_PE', params: ['Eric', '2 abonos por validar'] }))
    expect(h.push).not.toHaveBeenCalled()
  })
  it('sin plantilla avisa por push; sin equipos lo cuenta como no llegó', async () => {
    h.personas = [persona(null)]
    h.push.mockResolvedValueOnce(0)
    expect(await (await corre()).json()).toMatchObject({ no_llego: 1 })
    expect(await (await corre()).json()).toMatchObject({ por_push: 1 })
    expect(h.texto).not.toHaveBeenCalled()
  })
  it('una cuenta de otra área no recibe lo de Gerencia', async () => {
    h.area = 'legal'
    await corre()
    expect(h.texto).not.toHaveBeenCalled()
  })
})
