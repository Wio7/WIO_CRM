import { describe, expect, it } from 'vitest'
import { iaPermitida, iaPrendidaEnElHilo } from './interruptores'

describe('iaPermitida', () => {
  it('WhatsApp sigue el interruptor de su línea', () => {
    expect(iaPermitida({ channel: 'whatsapp', line_ai_enabled: true }, null)).toBe(true)
    expect(iaPermitida({ channel: 'whatsapp', line_ai_enabled: false }, null)).toBe(false)
    expect(iaPermitida({ channel: null, line_ai_enabled: false }, null)).toBe(false)
  })
  it('sin dato de la línea, la IA sigue como antes', () => {
    expect(iaPermitida({ channel: 'whatsapp', line_ai_enabled: null }, null)).toBe(true)
  })
  it('Instagram y Messenger por separado', () => {
    const meta = { ai_instagram: false, ai_messenger: true }
    expect(iaPermitida({ channel: 'instagram', line_ai_enabled: null }, meta)).toBe(false)
    expect(iaPermitida({ channel: 'messenger', line_ai_enabled: null }, meta)).toBe(true)
    expect(iaPermitida({ channel: 'instagram', line_ai_enabled: null }, null)).toBe(true)
  })
  it('la app y el correo no tienen interruptor', () => {
    const meta = { ai_instagram: false, ai_messenger: false }
    expect(iaPermitida({ channel: 'app', line_ai_enabled: false }, meta)).toBe(true)
  })
})

describe('iaPrendidaEnElHilo', () => {
  it('si la base falla, no apaga la IA', async () => {
    const db = { from: () => { throw new Error('caída') } }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await iaPrendidaEnElHilo(db as any, 'a', 'c')).toBe(true)
  })
})
