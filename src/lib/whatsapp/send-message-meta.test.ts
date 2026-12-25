import { expect, it, vi } from 'vitest'
import { baseFalsa } from '@/lib/pruebas/base-falsa'

const mocks = vi.hoisted(() => ({ enviarPorMeta: vi.fn(async () => 'mid-1') }))
vi.mock('@/lib/meta-messaging', async (original) => ({
  ...(await original<typeof import('@/lib/meta-messaging')>()),
  enviarPorMeta: mocks.enviarPorMeta,
}))

import { sendMessageToConversation } from './send-message'

it('lo que contesta el equipo sale por la página que recibió el mensaje', async () => {
  const { db } = baseFalsa({
    conversations: [{ id: 'conv', account_id: 'cuenta', channel: 'messenger', meta_page_id: 'PAG2', contact: { id: 'c1', messenger_psid: 'ANA' } }],
    messages: [],
  })
  await sendMessageToConversation(db, 'cuenta', { conversationId: 'conv', messageType: 'text', contentText: 'Hola' })
  expect(mocks.enviarPorMeta).toHaveBeenCalledWith(db, expect.objectContaining({ paginaId: 'PAG2', texto: 'Hola' }))
})
