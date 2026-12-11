import { describe, expect, it } from 'vitest'
import { campoDestino, destinoDeContacto, esUsuarioWhatsApp } from './destino'

describe('destino de WhatsApp (118)', () => {
  it('un número va en `to` y un id de usuario en `recipient`', () => {
    expect(campoDestino('51944585122')).toEqual({ to: '51944585122' })
    expect(campoDestino('PE.13491208655302741918')).toEqual({ recipient: 'PE.13491208655302741918' })
    expect(esUsuarioWhatsApp('51944585122')).toBe(false)
  })

  it('prefiere el número cuando el contacto lo tiene', () => {
    const d = destinoDeContacto({ phone: '+51 944 585 122', whatsapp_user_id: 'PE.1' })
    expect(d).toMatchObject({ ok: true, destino: '51944585122', esUsuario: false })
  })

  it('sin número usa el id de usuario, sin variantes', () => {
    const d = destinoDeContacto({ phone: '', whatsapp_user_id: 'PE.13491208655302741918' })
    expect(d).toEqual({ ok: true, destino: 'PE.13491208655302741918', variantes: ['PE.13491208655302741918'], esUsuario: true })
  })

  it('sin número ni id no hay a quién mandar', () => {
    expect(destinoDeContacto({ phone: '' })).toEqual({ ok: false, motivo: 'sin_destino' })
    expect(destinoDeContacto(null)).toEqual({ ok: false, motivo: 'sin_destino' })
  })

  it('un número inválido se rechaza', () => {
    expect(destinoDeContacto({ phone: '12' })).toEqual({ ok: false, motivo: 'telefono_invalido' })
  })
})
