import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { requireRole, UnauthorizedError, ForbiddenError } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { embeddedSignupApi, SignupError } from '@/lib/whatsapp/embedded-signup'
import { parseSignupSession } from '@/lib/whatsapp/embedded-signup-session'
import { choqueDeLinea } from '@/lib/whatsapp/mis-lineas'
import { lineaFiltrada } from '@/lib/whatsapp/leads-validados'
import { corsPreflight, withCors } from '@/lib/cors'

// La app de Broker Home llama aquí con Bearer desde otro origen (116).
export function OPTIONS(request: Request) {
  return corsPreflight(request)
}

export async function POST(request: Request) {
  return withCors(request, await conectar(request))
}

async function conectar(request: Request) {
  try {
    const body = await request.json().catch(() => null)
    // 116: { personal: true } = el asesor conecta SU WhatsApp Business por QR.
    // Lo puede hacer cualquier miembro; la línea queda suya y solo él la ve.
    const personal = body?.personal === true
    const ctx = await requireRole(personal ? 'agent' : 'admin')
    const { accountId, userId } = ctx
    const session = parseSignupSession(body)
    if (!session || typeof body?.code !== 'string' || !body.code.trim() || body.code.length > 4096) {
      return NextResponse.json({ error: 'Datos de conexión inválidos o incompletos.' }, { status: 400 })
    }
    if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) {
      return NextResponse.json({ error: 'La conexión con Meta no está configurada en el servidor.' }, { status: 503 })
    }
    const admin = createAdminClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
    // Un asesor no puede escribir en whatsapp_config con su sesión (solo admin):
    // su línea personal se guarda con el cliente de servidor, siempre en su cuenta.
    const supabase = personal ? admin : ctx.supabase
    if (personal && session.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
      return NextResponse.json({ error: 'Tu WhatsApp personal se conecta con la app WhatsApp Business: elige el número que ya usas en el celular y escanea el código QR.' }, { status: 400 })
    }
    const isClaimed = async (phoneId: string) => {
      const { data: claimed, error: claimError } = await admin.from('whatsapp_config')
        .select('account_id').eq('phone_number_id', phoneId).neq('account_id', accountId).maybeSingle()
      if (claimError) throw new Error()
      return Boolean(claimed)
    }
    const claimedMessage = { error: 'Este número de WhatsApp ya está conectado a otra cuenta.' }
    if (session.phone_number_id && await isClaimed(session.phone_number_id)) return NextResponse.json(claimedMessage, { status: 409 })
    // La cuenta puede tener varias líneas: se leen todas y luego se elige la del número conectado.
    const { data: accountLines, error: readError } = await supabase.from('whatsapp_config')
      .select('phone_number_id, registered_at, last_signup_error, sort_order, line_kind, owner_user_id, disconnected_at')
      .eq('account_id', accountId)
    if (readError) throw new Error()
    const lines = (accountLines ?? []) as Array<{ phone_number_id: string; registered_at: string | null; last_signup_error: string | null; sort_order: number | null; line_kind?: string | null; owner_user_id?: string | null; disconnected_at?: string | null }>
    const api = embeddedSignupApi()
    const { token, phone, phone_number_id: phoneId, waba_id: wabaId } = await api.connect(body.code, session, process.env.META_APP_ID, process.env.META_APP_SECRET)
    if (!session.phone_number_id && await isClaimed(phoneId)) return NextResponse.json(claimedMessage, { status: 409 })
    const coexistence = session.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
    const existing = lines.find(l => l.phone_number_id === phoneId) ?? null
    const choque = choqueDeLinea(personal, userId, phoneId, lines)
    if (choque) return NextResponse.json({ error: choque }, { status: 409 })
    const now = new Date().toISOString()
    const registeredAt = coexistence ? now : existing ? existing.registered_at : null
    // Número nuevo: línea adicional (no principal) al final, o principal si la cuenta no tenía ninguna.
    // Reconexión del mismo número: se actualiza la fila y se conservan nombre, área, logo y principal.
    const newLineFields = existing ? {} : {
      is_primary: lines.length === 0,
      sort_order: lines.reduce((max, l) => Math.max(max, l.sort_order ?? 0), -1) + 1,
      ...(lines.length === 0 ? {} : { line_name: `Línea ${lines.length + 1}` }),
    }
    // Línea personal: nunca principal, sin área, de su dueño y con la IA apagada al nacer.
    const personalFields = !personal ? {} : {
      line_kind: 'personal', owner_user_id: userId, is_primary: false, area: null,
      ...(existing ? {} : { ai_enabled: false, line_name: `WhatsApp personal${phone.display_phone_number ? ` · ${phone.display_phone_number}` : ''}` }),
    }
    const { error: saveError } = await supabase.from('whatsapp_config').upsert({
      account_id: accountId, user_id: userId, phone_number_id: phoneId,
      waba_id: wabaId, business_id: session.business_id ?? null,
      access_token: encrypt(token), connection_type: coexistence ? 'coexistence' : 'embedded',
      is_on_biz_app: phone.is_on_biz_app ?? null, platform_type: phone.platform_type ?? null,
      status: 'connected', disconnected_at: null, connected_at: now, updated_at: now,
      registered_at: registeredAt, subscribed_apps_at: now, last_registration_error: null,
      // No sobrescribir reservas de sincronización de otra solicitud concurrente.
      ...newLineFields,
      ...personalFields,
    }, { onConflict: 'phone_number_id' })
    // La restricción UNIQUE de 013 también protege dos altas simultáneas.
    if (saveError?.code === '23505') return NextResponse.json({ error: 'El número ya está vinculado a otra cuenta.' }, { status: 409 })
    if (saveError) throw new Error()

    const warnings: string[] = []
    // Línea personal filtrada (129): ni se pide la agenda ni el historial del asesor.
    let filtrada = false
    if (personal) {
      const { data: guardada, error: filtroError } = await supabase.from('whatsapp_config')
        .select('*').eq('account_id', accountId).eq('phone_number_id', phoneId).maybeSingle()
      if (filtroError || !guardada) throw new Error()
      filtrada = lineaFiltrada(guardada)
    }
    if (coexistence && !filtrada) {
      for (const [column, type] of [
        ['contacts_sync_requested_at', 'smb_app_state_sync'],
        ['history_sync_requested_at', 'history'],
      ] as const) {
        // Reservar antes de llamar a Meta evita repetir solicitudes al reconectar o en concurrencia.
        const { data: reserved, error: reserveError } = await supabase.from('whatsapp_config')
          .update({ [column]: new Date().toISOString(), ...(type === 'history' ? { history_sync_status: 'requested' } : {}) })
          .eq('account_id', accountId).eq('phone_number_id', phoneId).is(column, null).select('account_id')
        if (reserveError) { warnings.push(`No se pudo guardar la solicitud de ${type === 'history' ? 'historial' : 'contactos'}.`); continue }
        if (!reserved?.length) continue
        try { await api.sync(phoneId, token, type) }
        catch {
          warnings.push(`No se pudo solicitar la sincronización de ${type === 'history' ? 'historial' : 'contactos'}.`)
          if (type === 'history') await supabase.from('whatsapp_config').update({ history_sync_status: 'failed' })
            .eq('account_id', accountId).eq('phone_number_id', phoneId)
        }
      }
      if (warnings.length) {
        await supabase.from('whatsapp_config').update({ last_signup_error: warnings.join(' ') })
          .eq('account_id', accountId).eq('phone_number_id', phoneId)
      }
    }
    return NextResponse.json({ success: true, saved: true, registered: registeredAt != null,
      registration_skipped: !coexistence && registeredAt == null, phone_info: phone,
      last_signup_error: warnings.join(' ') || (existing ? existing.last_signup_error : null) })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return NextResponse.json({ error: 'Necesitas una sesión de administrador de la cuenta.' }, { status: error.status })
    }
    if (error instanceof SignupError) return NextResponse.json({ error: error.message }, { status: 502 })
    // No registrar excepciones: pueden incluir credenciales del intercambio OAuth.
    return NextResponse.json({ error: 'No se pudo guardar la conexión de WhatsApp.' }, { status: 500 })
  }
}
