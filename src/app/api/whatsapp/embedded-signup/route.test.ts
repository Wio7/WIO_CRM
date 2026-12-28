import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { requireRole, ForbiddenError } from '@/lib/auth/account'

const state = vi.hoisted(() => ({ claimed: false, conflict: false, rows: [] as Array<Record<string, unknown>>, saved: {} as Record<string, unknown>, upsertOptions: null as unknown, syncFailure: false, reserved: true, linea: null as Record<string, unknown> | null }))
const mocks = vi.hoisted(() => ({ connect: vi.fn(), sync: vi.fn() }))
vi.mock('@/lib/auth/account', () => {
  class UnauthorizedError extends Error { status = 401 }
  class ForbiddenError extends Error { status = 403 }
  return { requireRole: vi.fn(), UnauthorizedError, ForbiddenError }
})
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: () => 'encrypted-token' }))
vi.mock('@/lib/whatsapp/embedded-signup', () => ({ embeddedSignupApi: () => mocks, SignupError: class extends Error {} }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: () => {
  if (state.linea) return database().from()
  const b = { select: () => b, eq: () => b, neq: () => b, maybeSingle: async () => ({ data: state.claimed ? { account_id: 'other' } : null, error: null }) }
  return b
} }) }))
function database() {
  return { from: () => {
    let updating = false
    let otraCuenta = false
    const b = {
      select: () => updating ? Promise.resolve({ data: state.reserved ? [{ account_id: 'account' }] : [], error: null }) : b,
      eq: () => b, is: () => b,
      neq: () => { otraCuenta = true; return b },
      maybeSingle: async () => ({ data: otraCuenta ? null : state.linea, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: updating ? null : state.rows, error: null }),
      upsert: async (row: Record<string, unknown>, options: unknown) => { state.saved = row; state.upsertOptions = options; return { error: state.conflict ? { code: '23505' } : null } },
      update: (row: Record<string, unknown>) => { Object.assign(state.saved, row); updating = true; return b },
    }
    return b
  } }
}
const body = { code: 'code', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', phone_number_id: '123', waba_id: '456' }
const request = (payload: unknown = body) => new Request('http://localhost/api/whatsapp/embedded-signup', { method: 'POST', body: JSON.stringify(payload) })
beforeEach(() => {
  vi.clearAllMocks()
  state.claimed = false; state.conflict = false; state.rows = []; state.saved = {}; state.upsertOptions = null; state.reserved = true; state.linea = null
  vi.stubEnv('META_APP_ID', 'app'); vi.stubEnv('META_APP_SECRET', 'secret')
  vi.mocked(requireRole).mockResolvedValue({ supabase: database(), accountId: 'account', userId: 'user' } as unknown as Awaited<ReturnType<typeof requireRole>>)
  mocks.connect.mockResolvedValue({ token: 'secret-token', phone_number_id: '123', waba_id: '456', phone: { is_on_biz_app: true, platform_type: 'CLOUD_API' } })
  mocks.sync.mockResolvedValue(undefined)
})
afterEach(() => vi.unstubAllEnvs())
describe('POST embedded-signup', () => {
  it('exige admin', async () => {
    vi.mocked(requireRole).mockRejectedValueOnce(new ForbiddenError())
    expect((await POST(request())).status).toBe(403)
    expect(requireRole).toHaveBeenCalledWith('admin')
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('rechaza datos incompletos', async () => expect((await POST(request({ code: 'x' }))).status).toBe(400))
  it('rechaza variables ausentes antes de Graph', async () => {
    vi.stubEnv('META_APP_SECRET', '')
    expect((await POST(request())).status).toBe(503)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('devuelve 409 antes de Graph para otra cuenta', async () => {
    state.claimed = true
    expect((await POST(request())).status).toBe(409)
    expect(mocks.connect).not.toHaveBeenCalled()
  })
  it('devuelve 409 también ante conflicto concurrente', async () => {
    state.conflict = true
    expect((await POST(request())).status).toBe(409)
    expect(mocks.sync).not.toHaveBeenCalled()
  })
  it('guarda cifrado y solicita contactos antes del historial', async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(state.saved).toMatchObject({ access_token: 'encrypted-token', connection_type: 'coexistence', status: 'connected', account_id: 'account', user_id: 'user' })
    expect(mocks.sync.mock.calls.map(c => c[2])).toEqual(['smb_app_state_sync', 'history'])
    expect(await response.json()).toMatchObject({ registered: true, registration_skipped: false })
  })
  it('fallo de sync no falla conexión y se guarda sin secretos', async () => {
    mocks.sync.mockRejectedValue(new Error('secret-token'))
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(state.saved.last_signup_error).toContain('historial')
    expect(JSON.stringify(state.saved)).not.toContain('secret-token')
  })
  it('no repite sync reservado y conserva las reservas', async () => {
    state.reserved = false
    state.rows = [{ phone_number_id: '123', sort_order: 0 }]
    await POST(request())
    expect(mocks.sync).not.toHaveBeenCalled()
  })
  it('resuelve el número cuando el evento de Meta no lo trae', async () => {
    mocks.connect.mockResolvedValue({ token: 'secret-token', phone_number_id: '999', waba_id: '888', phone: { is_on_biz_app: true } })
    const response = await POST(request({ code: 'code', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' }))
    expect(response.status).toBe(200)
    expect(state.saved).toMatchObject({ phone_number_id: '999', waba_id: '888', connection_type: 'coexistence' })
  })
  it('embedded queda pendiente sin sincronizar', async () => {
    const response = await POST(request({ ...body, event: 'FINISH' }))
    expect(await response.json()).toMatchObject({ registered: false, registration_skipped: true })
    expect(mocks.sync).not.toHaveBeenCalled()
  })
  it('reconectar limpia disconnected_at', async () => {
    state.rows = [{ phone_number_id: '123', sort_order: 0, registered_at: null }]
    await POST(request())
    expect(state.saved).toHaveProperty('disconnected_at', null)
  })
  it('upsert por phone_number_id, no por account_id', async () => {
    await POST(request())
    expect(state.upsertOptions).toEqual({ onConflict: 'phone_number_id' })
  })
  it('primer número de la cuenta queda como línea principal', async () => {
    await POST(request())
    expect(state.saved).toMatchObject({ is_primary: true, sort_order: 0 })
  })
  it('un número nuevo, incluso en una cuenta de una sola línea, agrega una línea no principal al final', async () => {
    state.rows = [{ phone_number_id: '111', sort_order: 0, registered_at: null }]
    expect((await POST(request())).status).toBe(200)
    expect(state.saved).toMatchObject({ phone_number_id: '123', account_id: 'account', is_primary: false, sort_order: 1 })
  })
  it('reconectar el mismo número actualiza en sitio sin tocar nombre, principal ni orden', async () => {
    state.rows = [{ phone_number_id: '123', sort_order: 3, registered_at: 'before', last_signup_error: null }]
    expect((await POST(request({ ...body, event: 'FINISH' }))).status).toBe(200)
    for (const k of ['is_primary', 'line_name', 'sort_order', 'area', 'logo_url']) expect(state.saved).not.toHaveProperty(k)
    expect(state.saved).toMatchObject({ phone_number_id: '123', registered_at: 'before' })
  })
  it('número reclamado por otra cuenta: 409 sin escribir', async () => {
    state.claimed = true
    expect((await POST(request())).status).toBe(409)
    expect(state.saved).toEqual({})
  })
  it('línea personal filtrada (129): conecta sin pedir la agenda ni el historial del asesor', async () => {
    state.linea = { line_kind: 'personal', solo_validados: true }
    expect((await POST(request({ ...body, personal: true }))).status).toBe(200)
    expect(state.saved).toMatchObject({ line_kind: 'personal', owner_user_id: 'user', ai_enabled: false })
    expect(mocks.sync).not.toHaveBeenCalled()
  })
  it('línea personal sin filtro: sigue pidiendo agenda e historial', async () => {
    state.linea = { line_kind: 'personal' }
    expect((await POST(request({ ...body, personal: true }))).status).toBe(200)
    expect(mocks.sync.mock.calls.map(c => c[2])).toEqual(['smb_app_state_sync', 'history'])
  })
})
