// ============================================================
// GET /api/v1/messages/{id}/media — download the file attached to a
// message (scope: messages:read).
//
// The message is resolved through its conversation, which must belong
// to the key's account — a foreign or unknown id → 404. The file is
// streamed straight from Meta (audio and PDFs can exceed the buffered
// response limit). Meta drops webhook media after 7 days → 404.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  getLineForConversation,
  LineUnavailableError,
} from '@/lib/whatsapp/lines';
import { getMediaUrl } from '@/lib/whatsapp/meta-api';

const MEDIA_ID = /^\/api\/whatsapp\/media\/(\d+)(?:\?|$)/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'messages:read');
    const { id } = await params;
    if (!UUID.test(id)) return fail('not_found', 'Message not found', 404);

    const { data: message, error } = await ctx.supabase
      .from('messages')
      .select('media_url, conversation_id, conversations!inner(account_id)')
      .eq('id', id)
      .eq('conversations.account_id', ctx.accountId)
      .maybeSingle();
    if (error) {
      console.error('[api/v1/messages/media] lookup error:', error);
      return fail('internal', 'Failed to read message', 500);
    }
    if (!message) return fail('not_found', 'Message not found', 404);

    const mediaId = MEDIA_ID.exec(message.media_url ?? '')?.[1];
    if (!mediaId) {
      return fail('not_found', 'This message has no downloadable file', 404);
    }

    const line = await getLineForConversation(
      ctx.supabase,
      message.conversation_id
    );
    if (!line || line.account_id !== ctx.accountId) {
      return fail('not_found', 'WhatsApp line not found', 404);
    }
    const accessToken = decrypt(line.access_token);

    let media: { url: string; mimeType: string };
    try {
      media = await getMediaUrl({ mediaId, accessToken });
    } catch (err) {
      console.error('[api/v1/messages/media] Meta lookup failed:', err);
      return fail('not_found', 'File no longer available at WhatsApp', 404);
    }
    const file = await fetch(media.url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!file.ok || !file.body) {
      console.error('[api/v1/messages/media] download failed:', file.status);
      return fail('internal', 'Failed to download file', 502);
    }

    return new Response(file.body, {
      headers: {
        'Content-Type': media.mimeType,
        'Content-Disposition': 'attachment',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    if (err instanceof LineUnavailableError) {
      return fail('internal', 'WhatsApp line unavailable', 503);
    }
    return toApiErrorResponse(err);
  }
}
