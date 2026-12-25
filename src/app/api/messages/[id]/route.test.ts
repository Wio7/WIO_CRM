import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ auth: vi.fn(), borrar: vi.fn() }))
vi.mock('@/lib/supabase/request-auth', () => ({ getRequestAuth: m.auth }))
vi.mock('@/lib/meta-messaging', () => ({ borrarDelCrm: m.borrar }))
import { DELETE } from './route'

const perfil = (account_id: string | null) => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: account_id ? { account_id } : null }) }) }) }),
})
const pedir = () => DELETE(new Request('https://x/api/messages/m1', { method: 'DELETE' }), { params: Promise.resolve({ id: 'm1' }) })

beforeEach(() => {
  m.borrar.mockReset().mockResolvedValue('ok')
  m.auth.mockReset().mockResolvedValue({ supabase: perfil('cuenta'), user: { id: 'u' } })
})

describe('DELETE /api/messages/[id]', () => {
  it('sin sesión no borra', async () => {
    m.auth.mockResolvedValue({ supabase: perfil(null), user: null })
    expect((await pedir()).status).toBe(401)
    expect(m.borrar).not.toHaveBeenCalled()
  })
  it('borra dentro de la cuenta de quien lo pide', async () => {
    const r = await pedir()
    expect(r.status).toBe(200)
    expect(m.borrar).toHaveBeenCalledWith(expect.anything(), 'cuenta', 'm1')
  })
  it.each([['no_encontrado', 404], ['canal', 400], ['sin_permiso', 403]])('%s → %i con motivo', async (resultado, estado) => {
    m.borrar.mockResolvedValue(resultado)
    const r = await pedir()
    expect(r.status).toBe(estado)
    expect((await r.json()).error).toBeTruthy()
  })
})
