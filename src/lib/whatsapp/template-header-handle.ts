import { uploadResumableMedia } from '@/lib/whatsapp/meta-api'
import type { TemplatePayload } from '@/lib/whatsapp/template-validators'

/**
 * Meta requires an `example.header_handle` (from the Resumable Upload
 * API) to create/edit a template with an IMAGE or DOCUMENT (PDF) header — a plain public
 * URL is not accepted at creation time. This helper turns the template's
 * `header_media_url` (whether the user uploaded a file or pasted a link)
 * into a handle and writes it onto the payload, so both the upload path
 * and the legacy URL path actually succeed.
 *
 * No-op unless the header is an image or a PDF that has a URL but no
 * handle yet. Video handles can follow the same shape.
 */

// Meta's image-header sample limits.
const IMAGE_MAX_BYTES = 5 * 1024 * 1024
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png']

export async function ensureImageHeaderHandle(
  payload: TemplatePayload,
  accessToken: string,
): Promise<void> {
  const isDocument = payload.header_type === 'document'
  if (payload.header_type !== 'image' && !isDocument) return
  if (payload.header_handle) return // already have one
  if (!payload.header_media_url) return // validator already requires url-or-handle

  const appId = process.env.META_APP_ID
  if (!appId) {
    throw new Error(
      `${isDocument ? 'Document' : 'Image'}-header templates need META_APP_ID set (used for Meta’s Resumable Upload). Add it to your environment, or remove the header.`,
    )
  }

  // Fetch the sample image bytes (works for our uploaded chat-media URL
  // and for a manually-pasted public link).
  let res: Response
  try {
    res = await fetch(payload.header_media_url)
  } catch {
    throw new Error('Could not fetch the header file URL. Make sure it is publicly reachable.')
  }
  if (!res.ok) {
    throw new Error(`Header file URL returned ${res.status}. It must be publicly reachable.`)
  }

  if (isDocument) {
    payload.header_handle = await uploadPdfSample(res, appId, accessToken)
    return
  }

  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  if (contentType && !ALLOWED_IMAGE_TYPES.includes(contentType)) {
    throw new Error(`Header image must be JPEG or PNG (got ${contentType}).`)
  }

  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.byteLength === 0) {
    throw new Error('Header image is empty.')
  }
  if (bytes.byteLength > IMAGE_MAX_BYTES) {
    throw new Error(
      `Header image is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB — Meta's limit is 5 MB.`,
    )
  }

  const mimeType = ALLOWED_IMAGE_TYPES.includes(contentType) ? contentType : 'image/jpeg'
  const fileName = mimeType === 'image/png' ? 'header.png' : 'header.jpg'

  const { handle } = await uploadResumableMedia({
    appId,
    accessToken,
    fileName,
    mimeType,
    bytes,
  })
  payload.header_handle = handle
}

// Same ceiling as the bucket the sample is uploaded to.
const PDF_MAX_BYTES = 16 * 1024 * 1024

async function uploadPdfSample(res: Response, appId: string, accessToken: string): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer())
  // Checked by content: a link that answers with an HTML page is the usual mistake.
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('Header document must be a PDF.')
  }
  if (bytes.byteLength > PDF_MAX_BYTES) {
    throw new Error('Header document is over 16 MB.')
  }
  const { handle } = await uploadResumableMedia({
    appId,
    accessToken,
    fileName: 'header.pdf',
    mimeType: 'application/pdf',
    bytes,
  })
  return handle
}
