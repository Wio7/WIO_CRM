import { isValidE164, phoneVariants, sanitizePhoneForMeta } from './phone-utils'

// A quién se le manda un mensaje de WhatsApp (migración 118).
//
// Lo normal es el número. Un cliente con nombre de usuario de WhatsApp puede
// llegar sin número, solo con su id de usuario por negocio (BSUID, ej.
// "PE.13491208655302741918"); a ese se le escribe con `recipient` en vez de
// `to`. https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids

/** El id de usuario de Meta tiene letras ("PE.123…"); un número, solo dígitos. */
export function esUsuarioWhatsApp(destino: string): boolean {
  return /[A-Za-z]/.test(destino)
}

/** El campo del cuerpo de Meta: `to` para un número, `recipient` para un id de usuario. */
export function campoDestino(destino: string): { to: string } | { recipient: string } {
  return esUsuarioWhatsApp(destino) ? { recipient: destino } : { to: destino }
}

export type DestinoContacto =
  | { ok: true; destino: string; variantes: string[]; esUsuario: boolean }
  | { ok: false; motivo: 'sin_destino' | 'telefono_invalido' }

/**
 * El destino de un contacto: su número (con las variantes que Meta a veces
 * pide) o, si no tiene número, su id de usuario de WhatsApp.
 */
export function destinoDeContacto(contacto: {
  phone?: string | null
  whatsapp_user_id?: string | null
} | null | undefined): DestinoContacto {
  const telefono = contacto?.phone?.trim()
  if (telefono) {
    const limpio = sanitizePhoneForMeta(telefono)
    if (!isValidE164(limpio)) return { ok: false, motivo: 'telefono_invalido' }
    return { ok: true, destino: limpio, variantes: phoneVariants(limpio), esUsuario: false }
  }
  const usuario = contacto?.whatsapp_user_id?.trim()
  if (usuario) return { ok: true, destino: usuario, variantes: [usuario], esUsuario: true }
  return { ok: false, motivo: 'sin_destino' }
}
