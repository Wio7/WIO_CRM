import { describe, it, expect } from 'vitest'
import { decidirTurno, VENTANA_HUMANO_MS } from './turno'

const AHORA = Date.parse('2026-12-18T16:00:30Z')
const hace = (ms: number) => new Date(AHORA - ms).toISOString()

describe('le toca a la IA (chats reales de Broker Home)', () => {
  it('Julio le está escribiendo a Leo: la IA no se mete', () => {
    const filas = [
      { sender_type: 'customer', created_at: hace(10_000), content_text: 'A consultar no se si acuerda' },
      { sender_type: 'agent', created_at: hace(5 * 60_000), content_text: 'me confirma su visita guiada hoy a las 4 pm?' },
    ]
    expect(decidirTurno(filas, { ahora: AHORA })).toBe('humano_activo')
  })

  it('pasado el rato, o si después habló la IA, responde', () => {
    expect(decidirTurno([
      { sender_type: 'customer', created_at: hace(1000) },
      { sender_type: 'agent', created_at: hace(VENTANA_HUMANO_MS + 1000), content_text: 'hola' },
    ], { ahora: AHORA })).toBe('responder')
    expect(decidirTurno([
      { sender_type: 'customer', created_at: hace(1000) },
      { sender_type: 'bot', created_at: hace(60_000) },
      { sender_type: 'agent', created_at: hace(120_000), content_text: 'hola' },
    ], { ahora: AHORA })).toBe('responder')
  })

  it('el aviso "Te dejo con la asistente virtual" no la calla', () => {
    expect(decidirTurno([
      { sender_type: 'customer', created_at: hace(1000) },
      { sender_type: 'agent', created_at: hace(30_000), content_text: 'Te dejo con la asistente virtual de Broker Home, que te responde…' },
    ], { ahora: AHORA })).toBe('responder')
  })

  it('dos mensajes seguidos del cliente: solo contesta la respuesta del último', () => {
    const visto = hace(5000) // "Ayer vine"
    const filas = [
      { sender_type: 'customer', created_at: hace(2000) }, // "A consultar no se si acuerda"
      { sender_type: 'customer', created_at: visto },
    ]
    expect(decidirTurno(filas, { ahora: AHORA, clienteVisto: visto })).toBe('llego_otro')
    expect(decidirTurno(filas, { ahora: AHORA, clienteVisto: hace(2000) })).toBe('responder')
  })

  it('si otra respuesta ya salió para ese mensaje, no se repite', () => {
    const visto = hace(5000)
    expect(decidirTurno([
      { sender_type: 'bot', created_at: hace(1000) },
      { sender_type: 'customer', created_at: visto },
    ], { ahora: AHORA, clienteVisto: visto })).toBe('ya_respondido')
  })
})
