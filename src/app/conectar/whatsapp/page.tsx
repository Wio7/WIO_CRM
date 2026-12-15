import type { Metadata } from 'next'
import { origenDeLaApp } from '@/lib/conectar/origen'
import { ConectarWhatsApp } from './conectar'

export const metadata: Metadata = { title: 'Conectar WhatsApp', robots: { index: false } }
export const dynamic = 'force-dynamic'

/**
 * GET /conectar/whatsapp?origen=<origen de la app>
 * Ventana que abren las apps de clientes para el alta de WhatsApp con Meta.
 * Sin sesión: solo entrega el código de Meta a la app (que lo canjea con la suya).
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ origen?: string }> }) {
  const { origen } = await searchParams
  return <ConectarWhatsApp origen={origenDeLaApp(origen)} />
}
