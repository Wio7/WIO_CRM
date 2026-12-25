import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buscarPaginas } from './oauth'

beforeEach(() => {
  vi.stubEnv('META_APP_ID', '999')
  vi.stubEnv('META_APP_SECRET', 'secreto-app')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Respuesta = { data?: unknown; error?: { message: string }; [k: string]: unknown }

/** Meta de mentira: responde según la ruta y anota lo que se le pidió. */
function meta(rutas: Record<string, Respuesta>) {
  const pedidos: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const ruta = new URL(url).pathname.replace(/^\/v[\d.]+\//, '')
    pedidos.push(ruta)
    const r = rutas[ruta] ?? { error: { message: `sin ruta ${ruta}` } }
    return { ok: !r.error, status: r.error ? 400 : 200, json: async () => r }
  }))
  return pedidos
}
const permisos = (...granular_scopes: { scope: string; target_ids?: unknown[] }[]) => ({ data: { granular_scopes } })
const WIO = { id: '111', name: 'Wio Company Ai', access_token: 'tok-pagina' }

describe('buscarPaginas', () => {
  it('si Meta lista páginas, no busca nada más', async () => {
    const pedidos = meta({ 'me/accounts': { data: [WIO] } })
    expect(await buscarPaginas('t')).toEqual({ paginas: [WIO], motivo: null })
    expect(pedidos).toEqual(['me/accounts'])
  })

  it('con la lista vacía, abre directamente la página autorizada', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'pages_show_list', target_ids: ['111'] }), '111': WIO })
    expect(await buscarPaginas('t')).toEqual({ paginas: [WIO], motivo: null })
  })

  it('no confunde la cuenta de Instagram con una página ni repite ids', async () => {
    const pedidos = meta({
      'me/accounts': { data: [] },
      debug_token: permisos(
        { scope: 'pages_show_list', target_ids: ['111'] },
        { scope: 'pages_messaging', target_ids: ['111'] },
        { scope: 'instagram_basic', target_ids: ['222'] },
      ),
      '111': WIO,
    })
    await buscarPaginas('t')
    expect(pedidos).toEqual(['me/accounts', 'debug_token', '111'])
  })

  it('una página que falla no tumba a las demás', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'pages_show_list', target_ids: ['333', '111'] }), '111': WIO })
    expect(await buscarPaginas('t')).toEqual({ paginas: [WIO], motivo: null })
  })

  it('una página sin token no sirve: avisa que falta acceso', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'pages_show_list', target_ids: ['111'] }), '111': { id: '111', name: 'Wio' } })
    expect(await buscarPaginas('t')).toEqual({ paginas: [], motivo: 'sin_acceso' })
  })

  it('distingue el permiso que no se dio', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'instagram_basic', target_ids: ['222'] }) })
    expect(await buscarPaginas('t')).toEqual({ paginas: [], motivo: 'sin_permiso' })
  })

  it('permiso para todas, sin ids: no hay qué abrir', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'pages_show_list' }) })
    expect(await buscarPaginas('t')).toEqual({ paginas: [], motivo: 'sin_lista' })
  })

  it('si Meta no deja consultar los permisos, no rompe la conexión', async () => {
    meta({ 'me/accounts': { data: [] }, debug_token: { error: { message: 'no' } } })
    expect(await buscarPaginas('t')).toEqual({ paginas: [], motivo: 'sin_lista' })
  })

  it('un fallo de me/accounts se sigue mostrando como error', async () => {
    meta({ 'me/accounts': { error: { message: 'sesión vencida' } } })
    await expect(buscarPaginas('t')).rejects.toThrow('sesión vencida')
  })

  it('los avisos del servidor no llevan tokens ni la clave de la app', async () => {
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => {})
    meta({ 'me/accounts': { data: [] }, debug_token: permisos({ scope: 'pages_show_list', target_ids: ['333'] }) })
    await buscarPaginas('tok-persona')
    const texto = JSON.stringify(avisos.mock.calls)
    expect(texto).toContain('333')
    expect(texto).not.toMatch(/tok-persona|secreto-app/)
  })
})
