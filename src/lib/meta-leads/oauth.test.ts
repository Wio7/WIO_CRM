import { afterEach, describe, expect, it, vi } from 'vitest'
import { scopesDelLogin, subscribePageToApp } from './oauth'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('business_management en el login', () => {
  it('no se pide mientras el permiso no esté agregado en Meta', () => {
    vi.stubEnv('META_PEDIR_BUSINESS_MANAGEMENT', '')
    expect(scopesDelLogin()).not.toContain('business_management')
  })
  it('se pide al encender META_PEDIR_BUSINESS_MANAGEMENT', () => {
    vi.stubEnv('META_PEDIR_BUSINESS_MANAGEMENT', '1')
    expect(scopesDelLogin()).toContain('business_management')
    expect(scopesDelLogin(true)).toContain('business_management')
  })
})

describe('subscribePageToApp', () => {
  const camposPedidos = (respuestas: boolean[]) => {
    const pedidos: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: { body: URLSearchParams }) => {
      pedidos.push(init.body.get('subscribed_fields')!)
      const ok = respuestas.shift() ?? true
      return { ok, status: ok ? 200 : 400, json: async () => (ok ? { success: true } : { error: { message: 'no' } }) }
    }))
    return pedidos
  }
  it('pide los ecos de Messenger', async () => {
    const pedidos = camposPedidos([true])
    expect(await subscribePageToApp('PAG', 't')).toEqual({ messaging: true })
    expect(pedidos).toEqual(['leadgen,messages,messaging_postbacks,message_echoes'])
  })
  it('sin leads_retrieval, los sigue pidiendo', async () => {
    const pedidos = camposPedidos([false, true])
    expect(await subscribePageToApp('PAG', 't')).toEqual({ messaging: true })
    expect(pedidos[1]).toBe('messages,messaging_postbacks,message_echoes')
  })
})
