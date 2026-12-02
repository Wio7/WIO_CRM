import { describe, expect, it } from 'vitest'
import { lineasVisibles, type Linea } from './mis-lineas'

const base: Linea = {
  id: 'x', line_name: 'Principal', line_kind: 'negocio', owner_user_id: null, ai_enabled: true,
  is_primary: true, status: 'connected', disconnected_at: null, connection_type: 'embedded', history_sync_status: null,
}

describe('lineasVisibles', () => {
  const lineas: Linea[] = [
    { ...base, id: 'p-julio', line_name: 'Personal Julio', line_kind: 'personal', owner_user_id: 'julio', ai_enabled: false, is_primary: false },
    { ...base, id: 'negocio' },
    { ...base, id: 'p-ana', line_name: 'Personal Ana', line_kind: 'personal', owner_user_id: 'ana', is_primary: false },
    { ...base, id: 'vieja', is_primary: false, disconnected_at: '2026-11-01' },
  ]

  it('cada uno ve el negocio y solo su personal, asistente primero', () => {
    const v = lineasVisibles(lineas, 'julio')
    expect(v.map((l) => l.id)).toEqual(['negocio', 'p-julio'])
    expect(v[0].tipo).toBe('asistente')
    expect(v[1]).toMatchObject({ tipo: 'personal', ia: false })
  })

  it('el dueño de la cuenta tampoco ve el personal de otro', () => {
    expect(lineasVisibles(lineas, 'dueno').map((l) => l.id)).toEqual(['negocio'])
  })

  it('una línea vieja (116 sin correr) cuenta como asistente con IA', () => {
    const v = lineasVisibles([{ ...base, line_kind: null, ai_enabled: null }], 'x')
    expect(v[0]).toMatchObject({ tipo: 'asistente', ia: true })
  })
})

import { choqueDeLinea } from './mis-lineas'

describe('choqueDeLinea', () => {
  const lineas = [
    { phone_number_id: 'negocio', line_kind: 'negocio' },
    { phone_number_id: 'p-ana', line_kind: 'personal', owner_user_id: 'ana' },
  ]
  it('el número del negocio no pasa a personal', () => {
    expect(choqueDeLinea(true, 'julio', 'negocio', lineas)).toMatch(/negocio/)
  })
  it('el personal de otro no se toma; el propio se reconecta', () => {
    expect(choqueDeLinea(true, 'julio', 'p-ana', lineas)).toMatch(/otra persona/)
    expect(choqueDeLinea(true, 'ana', 'p-ana', lineas)).toBeNull()
  })
  it('un solo personal en uso por asesor', () => {
    expect(choqueDeLinea(true, 'ana', 'otro', lineas)).toMatch(/Ya tienes/)
    expect(choqueDeLinea(true, 'julio', 'nuevo', lineas)).toBeNull()
  })
  it('el admin no convierte un personal en línea del negocio', () => {
    expect(choqueDeLinea(false, 'dueno', 'p-ana', lineas)).toMatch(/personal/)
  })
})

import { nombreDeLinea } from './mis-lineas'

describe('número y nombre interno', () => {
  it('pone el número que le pasan y null si no lo hay', () => {
    const v = lineasVisibles([{ ...base, id: 'n' }, { ...base, id: 'm', is_primary: false }], 'x', { n: '+51 944 585 122' })
    expect(v.map((l) => l.numero)).toEqual(['+51 944 585 122', null])
  })

  it('limpia el nombre y rechaza vacío, largo o no texto', () => {
    expect(nombreDeLinea('  Mi   personal ')).toBe('Mi personal')
    expect(nombreDeLinea('   ')).toBeNull()
    expect(nombreDeLinea('x'.repeat(41))).toBeNull()
    expect(nombreDeLinea(7)).toBeNull()
  })
})
