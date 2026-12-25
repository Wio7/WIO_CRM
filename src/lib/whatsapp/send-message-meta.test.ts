import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { baseFalsa } from '@/lib/pruebas/base-falsa'

const mocks = vi.hoisted(() => ({ enviarPorMeta: vi.fn(async () => 'mid-1'), servidor: { es: 'servidor' } as unknown }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => mocks.servidor as SupabaseClient }))
vi.mock('@/lib/meta-messaging', async (original) => ({
  ...(await original<typeof import('@/lib/meta-messaging')>()),
  enviarPorMeta: mocks.enviarPorMeta,
}))

import { sendMessageToConversation } from './send-message'

const tablas = () => ({
  conversations: [{ id: 'conv', account_id: 'cuenta', channel: 'messenger', meta_page_id: 'PAG2', contact: { id: 'c1', messenger_psid: 'ANA' } }],
  messages: [],
})
const mensaje = { conversationId: 'conv', messageType: 'text', contentText: 'Hola' }

beforeEach(() => mocks.enviarPorMeta.mockClear())

describe('contestar por Messenger o Instagram', () => {
  // meta_pages solo la leen los administradores: la lee el servidor, no el asesor.
  it('un asesor contesta, por la página que recibió el mensaje', async () => {
    const { db, tablas: t } = baseFalsa(tablas())
    await sendMessageToConversation(db, 'cuenta', mensaje)
    expect(mocks.enviarPorMeta).toHaveBeenCalledWith(mocks.servidor, expect.objectContaining({ accountId: 'cuenta', paginaId: 'PAG2', texto: 'Hola' }))
    expect(t.messages[0]).toMatchObject({ content_text: 'Hola', message_id: 'mid-1' })
  })
  it('quien no puede escribir en ese chat no manda nada', async () => {
    const { db } = baseFalsa(tablas(), { soloLectura: ['conversations'] })
    await expect(sendMessageToConversation(db, 'cuenta', mensaje)).rejects.toMatchObject({ status: 403 })
    expect(mocks.enviarPorMeta).not.toHaveBeenCalled()
  })
  it('el chat de otra cuenta no existe para quien escribe', async () => {
    const { db } = baseFalsa(tablas())
    await expect(sendMessageToConversation(db, 'otra', mensaje)).rejects.toMatchObject({ status: 404 })
    expect(mocks.enviarPorMeta).not.toHaveBeenCalled()
  })
})
