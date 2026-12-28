import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { processCoexistenceChange } from './coexistence-sync-handler'
import { seGuarda } from './leads-validados'

const linea = { id: 'L', account_id: 'ofi', user_id: 'ana', owner_user_id: 'ana', line_kind: 'personal', solo_validados: true, access_token: 'x' }
vi.mock('./encryption', () => ({ decrypt: () => 'token' }))

function base(validados: string[], config: Record<string, unknown> = linea, falla = false) {
  const consultas: string[] = []
  const from = (tabla: string) => {
    consultas.push(tabla)
    const f: Record<string, unknown> = {}
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (k: string, v: unknown) => { f[k] = v; return tabla === 'whatsapp_config' ? Promise.resolve({ data: [config], error: null }) : q },
      maybeSingle: async () => falla ? { data: null, error: { message: 'caída' } }
        : { data: f.account_id === 'ofi' && f.asesor_id === 'ana' && validados.includes(f.telefono as string) ? { id: '1' } : null, error: null },
    }
    return q
  }
  const rpc = vi.fn(async () => ({ data: null, error: null }))
  return { db: { from, rpc } as unknown as SupabaseClient, consultas, rpc }
}

describe('seGuarda', () => {
  it('solo guarda los números de la lista de su dueño', async () => {
    const { db } = base(['51911111111'])
    expect(await seGuarda(db, linea, '+51 911 111 111')).toBe(true)
    expect(await seGuarda(db, linea, '51999999999')).toBe(false)
  })
  it('ante la duda no guarda: sin número, sin dueño o con la base caída', async () => {
    expect(await seGuarda(base(['']).db, linea, '')).toBe(false)
    expect(await seGuarda(base(['51911111111']).db, { ...linea, owner_user_id: null }, '51911111111')).toBe(false)
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    expect(await seGuarda(base(['51911111111'], linea, true).db, linea, '51911111111')).toBe(false)
  })
  it('las líneas del negocio y las personales sin filtro no consultan nada', async () => {
    const { db, consultas } = base([])
    expect(await seGuarda(db, { ...linea, line_kind: 'negocio' }, '51999999999')).toBe(true)
    expect(await seGuarda(db, { ...linea, solo_validados: undefined }, '51999999999')).toBe(true)
    expect(consultas).toEqual([])
  })
})

describe('coexistencia en una línea filtrada', () => {
  const metadata = { phone_number_id: 'pn', display_phone_number: '51900000000' }
  const eco = (to: string) => ({ id: 'w' + to, from: '51900000000', to, timestamp: '1700000000', type: 'text', text: { body: 'hola' } })
  const deps = () => ({ findContact: vi.fn(async () => ({ contact: { id: 'c' } })), findConversation: vi.fn(async () => ({ conversation: { id: 'v' } })) })

  it('lo que el asesor escribe desde su celular a un personal no crea nada; a un lead sí', async () => {
    const { db, rpc } = base(['51911111111']); const d = deps()
    await processCoexistenceChange(db, 'smb_message_echoes', { metadata, message_echoes: [eco('51999999999'), eco('51911111111')] }, d)
    expect(d.findContact.mock.calls).toEqual([['ofi', 'ana', '51911111111']])
    expect(rpc).toHaveBeenCalledTimes(1)
  })
  it('la agenda y el historial del teléfono nunca se guardan, ni de un lead', async () => {
    const { db, rpc, consultas } = base(['51911111111']); const d = deps()
    await processCoexistenceChange(db, 'smb_app_state_sync', { metadata, state_sync: [{ type: 'contact', action: 'add', contact: { phone_number: '51911111111', full_name: 'X' } }] }, d)
    await processCoexistenceChange(db, 'history', { metadata, history: [{ threads: [{ id: '51911111111', messages: [eco('51911111111')] }] }] }, d)
    expect(d.findContact).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(consultas).toEqual(['whatsapp_config', 'whatsapp_config'])
  })
})
