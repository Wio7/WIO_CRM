import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { MENSAJE_BORRADO } from '@/lib/channels'
import { buildConversationContext } from './context'
import { decidirTurno } from './turno'

describe('la IA y los mensajes borrados', () => {
  it('no lee el aviso de borrado como si lo hubiera escrito el cliente', async () => {
    const chain = {
      from: () => chain, select: () => chain, eq: () => chain, in: () => chain, order: () => chain,
      limit: async () => ({ data: [
        { sender_type: 'customer', content_type: 'text', content_text: MENSAJE_BORRADO },
        { sender_type: 'customer', content_type: 'text', content_text: 'Hola' },
      ], error: null }),
    }
    expect(await buildConversationContext(chain as unknown as SupabaseClient, 'c')).toEqual([{ role: 'user', content: 'Hola' }])
  })

  it('si el cliente borró su último mensaje mientras pensaba, no contesta', () => {
    const cuando = '2026-12-24T15:00:00Z'
    expect(decidirTurno([{ sender_type: 'customer', created_at: cuando, content_text: MENSAJE_BORRADO }],
      { ahora: Date.parse(cuando) + 5000, clienteVisto: cuando })).toBe('borrado')
  })
})
