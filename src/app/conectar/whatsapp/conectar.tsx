'use client'

import { useEffect, useRef, useState } from 'react'
import { META_API_VERSION } from '@/lib/whatsapp/meta-api'
import { parseSignupMessage, type SignupSession } from '@/lib/whatsapp/embedded-signup-session'
import { AVISO_CONECTAR } from '@/lib/conectar/origen'

type FacebookSDK = {
  init(options: object): void
  login(callback: (response: { authResponse?: { code?: string } }) => void, options: object): void
}
declare global { interface Window { FB?: FacebookSDK } }

type Resultado = { ok: true; code: string; sesion: SignupSession } | { ok: false; mensaje: string }

let sdk: Promise<FacebookSDK> | undefined
function cargarSdk(appId: string) {
  if (!sdk) sdk = new Promise<FacebookSDK>((resolver, fallar) => {
    const iniciar = () => {
      if (!window.FB) { fallar(new Error('Meta no cargó.')); return }
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: META_API_VERSION })
      resolver(window.FB)
    }
    if (window.FB) { iniciar(); return }
    const s = document.createElement('script')
    s.src = 'https://connect.facebook.net/es_LA/sdk.js'
    s.async = true
    s.addEventListener('load', iniciar, { once: true })
    s.addEventListener('error', () => { sdk = undefined; fallar(new Error('No se pudo cargar Meta. Revisa tu internet.')) }, { once: true })
    document.head.appendChild(s)
  })
  return sdk
}

export function ConectarWhatsApp({ origen }: { origen: string | null }) {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID
  const configId = process.env.NEXT_PUBLIC_META_ES_CONFIG_ID
  const [listo, setListo] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [mensaje, setMensaje] = useState('')
  const [sinApp, setSinApp] = useState(false)
  const enviado = useRef(false)

  useEffect(() => {
    let vivo = true
    // Todo asíncrono: window.opener solo existe en el navegador.
    Promise.resolve().then(async () => {
      if (!origen || !window.opener) { if (vivo) setSinApp(true); return }
      if (!appId || !configId) { if (vivo) setMensaje('La conexión con Meta todavía no está activa en el CRM.'); return }
      try { await cargarSdk(appId); if (vivo) setListo(true) } catch (e) { if (vivo) setMensaje((e as Error).message) }
    })
    return () => { vivo = false }
  }, [origen, appId, configId])

  /** Le devuelve el resultado a la app (solo a su origen) y cierra la ventana. */
  function devolver(r: Resultado) {
    if (enviado.current || !origen || !window.opener) return
    enviado.current = true
    window.opener.postMessage({ type: AVISO_CONECTAR, ...r }, origen)
    if (r.ok) { setMensaje('Listo. Volviendo a tu app…'); setTimeout(() => window.close(), 400) }
    else { setMensaje(r.mensaje); enviado.current = false; setOcupado(false) }
  }

  function abrirMeta() {
    if (!listo || !window.FB || ocupado) return
    setOcupado(true)
    setMensaje('Completa los pasos en la ventana de Meta.')
    let code: string | null = null
    let sesion: SignupSession | null = null
    let avisoDeError: string | null = null
    let terminado = false
    const terminar = (r: Resultado) => {
      if (terminado) return
      terminado = true
      window.removeEventListener('message', oir)
      clearTimeout(reloj)
      devolver(r)
    }
    const probar = () => { if (code && sesion) terminar({ ok: true, code, sesion }) }
    const oir = (e: MessageEvent) => {
      const r = parseSignupMessage(e.origin, e.data)
      if (!r) return
      // Meta a veces avisa "cancelado" en un paso intermedio y aun así entrega el
      // código al final (caso Julio, 2026-12-12): no cortar, esperar a FB.login.
      if ('error' in r) { avisoDeError = r.error; return }
      sesion = r
      probar()
    }
    const reloj = setTimeout(() => terminar({ ok: false, mensaje: 'La conexión no se completó a tiempo. Inténtalo de nuevo.' }), 10 * 60 * 1000)
    window.addEventListener('message', oir)
    try {
      window.FB.login((resp) => {
        code = resp?.authResponse?.code || null
        if (!code) { terminar({ ok: false, mensaje: avisoDeError || 'Se canceló la conexión en Meta.' }); return }
        // Sin aviso con los datos (pasa en coexistencia), el CRM saca cuenta y
        // número del token (PR 54).
        if (!sesion) setTimeout(() => {
          if (!sesion) { sesion = { event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING' }; probar() }
        }, 8000)
        probar()
      }, {
        config_id: configId, response_type: 'code', override_default_response_type: true,
        extras: { version: 'v5', setup: {}, sessionInfoVersion: '3' },
      })
    } catch {
      terminar({ ok: false, mensaje: 'No se pudo abrir la ventana de Meta. Permite las ventanas emergentes e inténtalo de nuevo.' })
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-6 text-center">
      <h1 className="text-xl font-semibold">Conectar WhatsApp</h1>
      {sinApp ? (
        <p className="text-sm text-muted-foreground">Abre esta ventana desde el botón &quot;Conectar&quot; de tu app.</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            Toca el botón y sigue los pasos de Meta. Si tu número ya está en WhatsApp Business, te va a mostrar un código QR para escanear con el celular.
          </p>
          <button
            type="button"
            onClick={abrirMeta}
            disabled={!listo || ocupado}
            className="rounded-lg bg-[#25D366] px-5 py-3 font-semibold text-white disabled:opacity-50"
          >
            {ocupado ? 'Conectando…' : listo ? 'Abrir Meta' : 'Cargando…'}
          </button>
        </>
      )}
      <p role="status" className="text-sm text-muted-foreground">{mensaje}</p>
    </main>
  )
}
