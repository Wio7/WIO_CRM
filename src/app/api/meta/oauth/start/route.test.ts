import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({ accountId: 'cuenta' }),
  toErrorResponse: (e: unknown) => { throw e },
}))
import { GET } from './route'

beforeEach(() => {
  vi.stubEnv('META_APP_ID', '999')
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://crm.test')
  vi.stubEnv('META_PEDIR_BUSINESS_MANAGEMENT', '')
})
afterEach(() => vi.unstubAllEnvs())

const permisos = async (consulta = '') => {
  const r = await GET(new Request(`https://crm.test/api/meta/oauth/start${consulta}`))
  return new URL(r.headers.get('location')!).searchParams.get('scope')!.split(',')
}

describe('GET /api/meta/oauth/start', () => {
  it('?solo=mensajes no pide leads_retrieval ni business_management', async () => {
    const p = await permisos('?solo=mensajes')
    expect(p).toEqual(expect.arrayContaining(['pages_messaging', 'instagram_basic', 'instagram_manage_messages']))
    expect(p).not.toContain('leads_retrieval')
    expect(p).not.toContain('business_management')
  })
  it('sin esa opción sigue pidiendo los formularios de anuncios', async () => {
    expect(await permisos()).toContain('leads_retrieval')
  })
})
