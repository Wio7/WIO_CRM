// ============================================================
// CORS for first-party apps that live on another origin.
//
// The Golden App (golden 3d) is a static site on its own domain that
// reads the shared inbox straight from Supabase (RLS-scoped to the
// advisor) and calls a handful of dashboard routes — send, media —
// with the advisor's Supabase access token. Browsers only allow that
// cross-origin call when the route answers with CORS headers.
//
// Allow-listed, never `*`: set APP_CORS_ORIGINS to a comma-separated
// list of exact origins (scheme + host [+ port], no trailing slash).
//
// Las apps de los clientes de Wio viven en subdominios del dominio
// propio (golden.wiocompany.com, broker.wiocompany.com...) y entran
// siempre, sin sumar cada una a mano en Vercel. Solo subdominios de
// wiocompany.com, que es nuestro: nadie de afuera puede publicar ahí.
// ============================================================

const DOMINIO_PROPIO = 'wiocompany.com';

// Apps propias en vercel.app que piden el relevo de sesión hacia otra app.
// Administración abre Golden Caja para registrar la caja chica; Gerencia y
// Cobranzas llaman a los avisos al celular (/api/golden/aviso-*); Golden Legal
// abre las otras apps desde su selector "Mis áreas" (2026-12-02).
const APPS_PROPIAS = [
  'https://administracion-golden.vercel.app',
  'https://gerencia-golden.vercel.app',
  'https://cobranzasgolden.vercel.app',
  'https://contabilidad-golden.vercel.app',
  'https://golden-legal.vercel.app',
  // App de Susan (asesora inmobiliaria), se queda en su dominio de Vercel (2026-12-05).
  'https://app-susan.vercel.app',
  // Panel del equipo de Xdel Barbershop: pregunta /api/cuenta/estado (2026-12-13).
  'https://barbershop-xdel.vercel.app',
  // App de prueba de Mónica Tejada Inmobiliaria, en su dominio de Vercel (2026-12-17).
  'https://app-monica-tejada.vercel.app',
  // Tienda y panel OmniLife de Grupo Aphaen: bandeja de WhatsApp, Mis redes y Asistente IA (2026-12-18).
  'https://grupo-aphaen.vercel.app',
];

function allowedOrigins(): string[] {
  return (process.env.APP_CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** https://<algo>.wiocompany.com, sin puerto ni ruta. */
function esSubdominioPropio(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.origin === origin &&
    url.port === '' &&
    url.hostname.endsWith(`.${DOMINIO_PROPIO}`)
  );
}

export function origenPermitido(origin: string | null): boolean {
  return (
    !!origin &&
    (APPS_PROPIAS.includes(origin) || allowedOrigins().includes(origin) || esSubdominioPropio(origin))
  );
}

/** CORS headers for this request, or `{}` if its origin isn't allowed. */
export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !origenPermitido(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/** Copy the CORS headers onto a response the route already built. */
export function withCors<T extends Response>(request: Request, response: T): T {
  for (const [key, value] of Object.entries(corsHeaders(request))) {
    response.headers.set(key, value);
  }
  return response;
}

/** Answer a CORS preflight (`OPTIONS`). */
export function corsPreflight(request: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}
