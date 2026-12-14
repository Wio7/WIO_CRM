import { describe, expect, it } from 'vitest'

import { esClaveHabilidad, habilidadesDeFila, HABILIDADES } from './habilidades'

describe('habilidades de la asistente', () => {
  it('solo acepta las claves conocidas, nunca un nombre de columna', () => {
    expect(esClaveHabilidad('agendar')).toBe(true)
    expect(esClaveHabilidad('etapas')).toBe(true)
    expect(esClaveHabilidad('ai_books_appointments')).toBe(false)
    expect(esClaveHabilidad('toString')).toBe(false)
    expect(esClaveHabilidad(undefined)).toBe(false)
  })

  it('cada clave apunta a una columna ai_ de accounts', () => {
    for (const col of Object.values(HABILIDADES)) expect(col.startsWith('ai_')).toBe(true)
  })

  it('lee la fila; etapas sin la 125 cuenta como prendida', () => {
    expect(habilidadesDeFila({ ai_books_appointments: true, ai_follows_up: false })).toEqual({
      agendar: true,
      seguimiento: false,
      etapas: true,
      sigue_si_escriben: false,
    })
    expect(habilidadesDeFila({ ai_moves_stages: false }).etapas).toBe(false)
  })
})
