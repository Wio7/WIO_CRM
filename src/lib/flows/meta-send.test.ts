import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { baseFalsa } from '@/lib/pruebas/base-falsa'

const mocks = vi.hoisted(() => ({ db: null as unknown, enviarPorMeta: vi.fn(), whatsapp: vi.fn() }))
vi.mock('./admin-client', () => ({ supabaseAdmin: () => mocks.db as SupabaseClient }))
vi.mock('@/lib/meta-messaging', async (original) => ({
  ...(await original<typeof import('@/lib/meta-messaging')>()),
  enviarPorMeta: mocks.enviarPorMeta,
}))
vi.mock('@/lib/whatsapp/meta-api', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/meta-api')>()),
  sendMediaMessage: mocks.whatsapp,
}))

import { engineSendMedia, engineSendText } from './meta-send'

beforeEach(() => {
  mocks.enviarPorMeta.mockReset().mockResolvedValue('mid-foto')
  mocks.whatsapp.mockReset()
})

it('el texto de la IA sale por la página que recibió el mensaje', async () => {
  const { db } = baseFalsa({
    conversations: [{ id: 'conv', account_id: 'cuenta', contact_id: 'c1', channel: 'messenger', meta_page_id: 'PAG2' }],
    contacts: [{ id: 'c1', account_id: 'cuenta', messenger_psid: 'ANA' }],
    messages: [],
  })
  mocks.db = db
  await engineSendText({ accountId: 'cuenta', userId: 'u', conversationId: 'conv', contactId: 'c1', text: 'Hola' })
  expect(mocks.enviarPorMeta).toHaveBeenCalledWith(db, expect.objectContaining({ paginaId: 'PAG2', texto: 'Hola' }))
})

describe('fotos de la IA y de los flujos', () => {
  it.each(['instagram', 'messenger'])('por %s salen por esa red, no por WhatsApp', async (canal) => {
    const { db, tablas } = baseFalsa({
      conversations: [{ id: 'conv', account_id: 'cuenta', contact_id: 'c1', channel: canal, meta_page_id: 'PAG2' }],
      contacts: [{ id: 'c1', account_id: 'cuenta', phone: '', messenger_psid: 'ANA', instagram_id: 'ANA' }],
      messages: [],
    })
    mocks.db = db
    await engineSendMedia({ accountId: 'cuenta', userId: 'u', conversationId: 'conv', contactId: 'c1', kind: 'image', link: 'https://x/casa.jpg', caption: 'La fachada' })
    expect(mocks.enviarPorMeta).toHaveBeenCalledWith(db, {
      accountId: 'cuenta', canal, destinatarioId: 'ANA', texto: 'La fachada', adjunto: { tipo: 'image', url: 'https://x/casa.jpg' }, paginaId: 'PAG2',
    })
    expect(mocks.whatsapp).not.toHaveBeenCalled()
    expect(tablas.messages[0]).toMatchObject({
      sender_type: 'bot', content_type: 'image', content_text: 'La fachada', media_url: 'https://x/casa.jpg', message_id: 'mid-foto', channel: canal,
    })
    expect(tablas.conversations[0].last_message_text).toBe('La fachada')
  })
})
