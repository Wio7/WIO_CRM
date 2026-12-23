import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  requireApiKey: vi.fn(),
  getLine: vi.fn(),
  getMediaUrl: vi.fn(),
  maybeSingle: vi.fn(),
  eq: vi.fn(),
}));
vi.mock('@/lib/auth/api-context', () => ({ requireApiKey: m.requireApiKey }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'token' }));
vi.mock('@/lib/whatsapp/meta-api', () => ({ getMediaUrl: m.getMediaUrl }));
vi.mock('@/lib/whatsapp/lines', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/lines')>()),
  getLineForConversation: m.getLine,
}));

import { forbidden } from '@/lib/api/v1/respond';
import { GET } from './route';

const ID = '11111111-2222-3333-4444-555555555555';
const call = (id = ID) =>
  GET(new Request(`https://x.test/api/v1/messages/${id}/media`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  const query = {
    select: () => query,
    eq: (...a: unknown[]) => (m.eq(...a), query),
    maybeSingle: m.maybeSingle,
  };
  m.requireApiKey.mockResolvedValue({
    accountId: 'acc',
    supabase: { from: () => query },
  });
  m.maybeSingle.mockResolvedValue({
    data: { media_url: '/api/whatsapp/media/987', conversation_id: 'c1' },
    error: null,
  });
  m.getLine.mockResolvedValue({ account_id: 'acc', access_token: 'enc' });
  m.getMediaUrl.mockResolvedValue({ url: 'https://meta.test/f', mimeType: 'audio/ogg' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('sonido')));
});

describe('GET /api/v1/messages/{id}/media', () => {
  it('streams the file, scoped to the account of the key', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/ogg');
    expect(await res.text()).toBe('sonido');
    expect(m.requireApiKey).toHaveBeenCalledWith(expect.anything(), 'messages:read');
    expect(m.eq).toHaveBeenCalledWith('conversations.account_id', 'acc');
    expect(m.getMediaUrl).toHaveBeenCalledWith({ mediaId: '987', accessToken: 'token' });
  });

  it('404s on a foreign message or a malformed id without calling Meta', async () => {
    m.maybeSingle.mockResolvedValue({ data: null, error: null });
    expect((await call()).status).toBe(404);
    expect((await call('nope')).status).toBe(404);
    expect(m.getMediaUrl).not.toHaveBeenCalled();
  });

  it.each([null, 'https://evil.test/a', '/api/whatsapp/media/../x'])(
    'never fetches a non-WhatsApp url (%s)',
    async (media_url) => {
      m.maybeSingle.mockResolvedValue({ data: { media_url, conversation_id: 'c1' }, error: null });
      expect((await call()).status).toBe(404);
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it('404s when Meta already dropped the file', async () => {
    m.getMediaUrl.mockRejectedValue(new Error('expired'));
    expect((await call()).status).toBe(404);
  });

  it('403s without the scope', async () => {
    m.requireApiKey.mockRejectedValue(forbidden('no'));
    expect((await call()).status).toBe(403);
  });
});
