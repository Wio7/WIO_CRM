import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ buscar: vi.fn(), estado: vi.fn(), guardado: [] as { tabla: string; fila: Record<string, unknown> }[] }))
const db = {
  from: (tabla: string) => {
    const q = {
      upsert: async (fila: Record<string, unknown>) => { m.guardado.push({ tabla, fila }); return { error: null } },
      select: () => q,
      update: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: { account_role: 'owner' } }),
    }
    return q
  },
}
vi.mock('@/lib/auth/account', () => ({ requireRole: async () => ({ supabase: db, accountId: 'cuenta', userId: 'u' }) }))
vi.mock('@/lib/auth/invitations', () => ({ getBaseUrl: () => 'https://crm.test' }))
vi.mock('@/lib/cors', () => ({ origenPermitido: () => true }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => db }))
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: () => 'cifrado' }))
vi.mock('@/lib/meta-leads/oauth', async (original) => ({
  ...(await original<typeof import('@/lib/meta-leads/oauth')>()),
  exchangeCodeForToken: async () => ({ access_token: 'corto' }),
  exchangeForLongLivedToken: async () => ({ access_token: 'largo' }),
  fetchMe: async () => ({ id: '1', name: 'Bryce' }),
  verifyState: () => 'cuenta',
  verifyStateCompleto: m.estado,
  buscarPaginas: m.buscar,
}))
import { GET } from './route'

const volver = async () => new URL((await GET(new Request('https://crm.test/api/meta/oauth/callback?code=c&state=s'))).headers.get('location')!)
const conexion = () => m.guardado.find((g) => g.tabla === 'meta_connections')!.fila

beforeEach(() => {
  m.guardado.length = 0
  m.estado.mockReset().mockReturnValue({ accountId: 'cuenta', desdeApp: null })
  m.buscar.mockReset().mockResolvedValue({ paginas: [{ id: '111', name: 'Wio', access_token: 't' }], motivo: null })
})

describe('GET /api/meta/oauth/callback', () => {
  it('con páginas no avisa nada', async () => {
    const q = (await volver()).searchParams
    expect(q.get('pages')).toBe('1')
    expect(q.get('warning')).toBeNull()
    expect(conexion().last_error).toBeNull()
  })
  it.each(['sin_permiso', 'sin_acceso', 'sin_lista'])('sin páginas (%s) avisa y lo deja guardado', async (motivo) => {
    m.buscar.mockResolvedValue({ paginas: [], motivo })
    const q = (await volver()).searchParams
    expect(q.get('pages')).toBe('0')
    expect(q.get('warning')).toBeTruthy()
    expect(conexion().last_error).toBe(q.get('warning'))
  })
  it('desde la app de un cliente, sin páginas no dice que quedó conectado', async () => {
    m.estado.mockReturnValue({ accountId: 'cuenta', desdeApp: { volver: 'https://app.test/#/conectar', userId: 'u' } })
    m.buscar.mockResolvedValue({ paginas: [], motivo: 'sin_acceso' })
    const url = (await volver()).toString()
    expect(new URLSearchParams(url.split('?')[1]).get('meta_error')).toContain('página')
    expect(url).not.toContain('meta=ok')
  })
})
