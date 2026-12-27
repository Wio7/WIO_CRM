import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/flows/admin-client'
import { notifyUsers } from '@/lib/push/send'
import { decrypt } from '@/lib/whatsapp/encryption'
import { getPrimaryLine } from '@/lib/whatsapp/lines'
import { sendTemplateMessage, sendTextMessage } from '@/lib/whatsapp/meta-api'
import { DEF_AREAS } from '@/lib/asistentes-whatsapp/areas'
import { PAGINA_GERENCIA, diaDeGerencia, lineaDelDia, textoDelDia } from '@/lib/asistentes-whatsapp/pendientes'
import { clienteDeLaPersona } from '@/lib/asistentes-whatsapp/sesion'
import { hoyEnLima, recortar } from '@/lib/asistentes-whatsapp/texto'

/**
 * El mensaje de cada mañana a los dueños (Eric, Leandro) con lo que tienen
 * que hacer: 7:30 am de Lima (Bryce, 2026-12-27).
 *
 * WhatsApp sólo deja mandar texto libre dentro de las 24 horas desde el
 * último mensaje de la persona. Fuera de esa ventana va la plantilla
 * `pendientes_del_dia` si Meta ya la aprobó; si no, sale un aviso push, para
 * que igual se entere.
 *
 * Auth igual que /api/caja/resumen-whatsapp: `x-cron-secret` o el Bearer de
 * Vercel Cron.
 */
export const maxDuration = 60

const VENTANA_MS = 24 * 60 * 60 * 1000
const PLANTILLA = 'pendientes_del_dia'

function secretMatches(supplied: string, expected: string | undefined): boolean {
  if (!expected) return false
  const a = Buffer.from(supplied)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

interface Destinatario {
  account_id: string
  user_id: string
  name: string
  phone: string
  last_inbound_at: string | null
}

export async function GET(request: Request) {
  const headerSecret = process.env.AUTOMATION_CRON_SECRET
  const vercelSecret = process.env.CRON_SECRET
  if (!headerSecret && !vercelSecret) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const bearer = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const authorized =
    secretMatches(request.headers.get('x-cron-secret') ?? '', headerSecret) ||
    secretMatches(bearer, vercelSecret)
  if (!authorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const db = supabaseAdmin()
  const { data, error } = await db.rpc('whatsapp_team_digest_recipients')
  if (error) {
    console.error('[pendientes del día] no se pudo leer a quién mandar:', error.message)
    return NextResponse.json({ error: 'query failed' }, { status: 500 })
  }
  const inicioDelDia = `${hoyEnLima()}T05:00:00.000Z`
  const fecha = new Intl.DateTimeFormat('es-PE', {
    timeZone: 'America/Lima',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date())
  const resultado = { enviados: 0, con_plantilla: 0, por_push: 0, no_llego: 0, ya_enviados: 0, fallidos: 0 }

  await Promise.all(
    ((data ?? []) as Destinatario[]).map(async (d) => {
      try {
        // Una cuenta de otra área que figure como dueña de caja no recibe lo de Gerencia.
        const { data: perfil, error: errPerfil } = await db
          .from('profiles')
          .select('area')
          .eq('user_id', d.user_id)
          .maybeSingle()
        if (errPerfil) throw new Error(errPerfil.message)
        const area = (perfil as { area?: string | null } | null)?.area
        if (area && area !== 'gerencia') return

        const hilo = { account_id: d.account_id, user_id: d.user_id, mode: 'gerencia' }
        const marcaDeEnvio = `(Mensaje de la mañana del ${hoyEnLima()}) `
        const { data: previos, error: errPrevios } = await db
          .from('whatsapp_team_messages')
          .select('content')
          .match(hilo)
          .gte('created_at', inicioDelDia)
        if (errPrevios) throw new Error(errPrevios.message)
        // Si el cron corre dos veces, no se repite.
        if (((previos ?? []) as { content: string }[]).some((m) => m.content.startsWith(marcaDeEnvio))) {
          resultado.ya_enviados += 1
          return
        }

        const dia = await diaDeGerencia(await clienteDeLaPersona(d.user_id), d.user_id)
        const texto = textoDelDia(dia, `Buenos días, ${d.name}. Hoy es ${fecha}.`)
        const linea = await getPrimaryLine(db, d.account_id)
        const numero = linea ? { phoneNumberId: linea.phone_number_id, accessToken: decrypt(linea.access_token) } : null
        const dentroDeVentana =
          !!d.last_inbound_at && Date.now() - new Date(d.last_inbound_at).getTime() < VENTANA_MS

        let salio: 'enviados' | 'con_plantilla' | 'por_push' | null = null
        if (numero && dentroDeVentana) {
          await sendTextMessage({ ...numero, to: d.phone, text: recortar(`${DEF_AREAS.gerencia.marca}\n${texto}`, 4096) })
          salio = 'enviados'
        } else if (numero) {
          const { data: plantillas } = await db
            .from('message_templates')
            .select('language')
            .eq('account_id', d.account_id)
            .eq('name', PLANTILLA)
            .eq('status', 'APPROVED')
            .limit(1)
          const plantilla = (plantillas as { language: string | null }[] | null)?.[0]
          if (plantilla) {
            await sendTemplateMessage({
              ...numero,
              to: d.phone,
              templateName: PLANTILLA,
              language: plantilla.language ?? 'es',
              params: [d.name, lineaDelDia(dia)],
            })
            salio = 'con_plantilla'
          }
        }
        if (!salio) {
          const equipos = await notifyUsers(db, {
            userIds: [d.user_id],
            title: 'Lo que tienes que hacer hoy',
            body: lineaDelDia(dia, 140),
            url: PAGINA_GERENCIA,
            tag: 'golden-pendientes-del-dia',
          })
          if (equipos > 0) salio = 'por_push'
        }
        if (!salio) {
          resultado.no_llego += 1
          console.warn('[pendientes del día] fuera de las 24 h, sin plantilla y sin avisos activados:', d.user_id)
          return
        }
        resultado[salio] += 1
        // Queda en el hilo: el asistente sabe qué le dijo y no se manda dos veces.
        const { error: errHilo } = await db
          .from('whatsapp_team_messages')
          .insert({ ...hilo, role: 'assistant', content: recortar(marcaDeEnvio + texto, 4000) })
        if (errHilo) console.error('[pendientes del día] no se anotó el envío:', errHilo.message)
      } catch (err) {
        resultado.fallidos += 1
        console.error('[pendientes del día] no se pudo mandar a', d.user_id, err)
      }
    }),
  )

  return NextResponse.json({ ok: true, ...resultado })
}
