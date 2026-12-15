// ============================================================
// Página única de conexión con Meta (2026-12-15).
//
// Cada app de cliente (broker.wiocompany.com, dulmo-app, ...) tenía que
// estar anotada por su dominio en la app WIO.CRM de Meta para poder abrir
// el alta de WhatsApp. Ahora la ventana de Meta se abre SIEMPRE desde el
// CRM (/conectar/whatsapp) y el código vuelve a la app que la abrió por
// postMessage, solo a su origen. Así hay un solo dominio registrado.
// ============================================================

import { origenPermitido } from '@/lib/cors'

/** El origen de la app que abrió la ventana, solo si es uno permitido (https o localhost). */
export function origenDeLaApp(crudo: string | null | undefined): string | null {
  if (!crudo) return null
  try {
    const u = new URL(crudo)
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !local) return null
    return origenPermitido(u.origin) ? u.origin : null
  } catch {
    return null
  }
}

/** Tipo del aviso que la ventana del CRM le manda a la app. */
export const AVISO_CONECTAR = 'WIO_CONECTAR_WHATSAPP'
