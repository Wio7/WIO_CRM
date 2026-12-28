import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { appDeLogin, appLoginPath, isProtectedPath, safeNextPath } from '@/lib/app-paths'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  // Cada app (Cobranzas, Administración) tiene su login dentro de su scope; con
  // sesión abierta vuelve a la ruta pedida o, sin ella, a la app (no al ERP).
  const appHome = appDeLogin(request.nextUrl.pathname)
  if (user && appHome) {
    const url = request.nextUrl.clone()
    url.pathname = safeNextPath(request.nextUrl.searchParams.get('next'), appHome)
    url.search = ''
    return withRefreshedCookies(NextResponse.redirect(url))
  }
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = safeNextPath(request.nextUrl.searchParams.get('next'))
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  // Cada app puede tener su propio login (appLoginPath); su login y su
  // manifiesto se abren sin sesión (isProtectedPath los deja fuera).
  if (!user && isProtectedPath(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = appLoginPath(request.nextUrl.pathname)
    url.search = ''
    url.searchParams.set('next', request.nextUrl.pathname)
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // The Golden App calls send/media from another origin with a Bearer
  // access token instead of cookies (and its CORS preflight carries no
  // credentials at all). These routes verify the token themselves.
  // Hasta 2026-11-21 solo estaban send y media: las plantillas del chat
  // (templates/disponibles) y la foto del negocio (profile-photo) daban 401
  // desde la app de Broker Home antes de llegar a la ruta.
  const bearerRoutes = [
    '/api/whatsapp/send',
    '/api/whatsapp/media/',
    '/api/whatsapp/templates/disponibles',
    '/api/whatsapp/profile-photo',
    '/api/whatsapp/calidad',
    '/api/whatsapp/plantillas',
    // 116: franjas de WhatsApp, IA por canal y conectar el WhatsApp personal.
    '/api/whatsapp/mis-lineas',
    '/api/whatsapp/embedded-signup',
  ]
  const viaBearer =
    (request.method === 'OPTIONS' ||
      request.headers.get('authorization')?.startsWith('Bearer ')) &&
    bearerRoutes.some((path) => request.nextUrl.pathname.startsWith(path))

  // API routes that need auth (not webhooks)
  if (!user && !viaBearer && request.nextUrl.pathname.startsWith('/api/whatsapp/') &&
      !request.nextUrl.pathname.includes('/webhook')) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/version|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
