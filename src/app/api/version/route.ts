// GET /api/version — el sello de la versión publicada (next.config). Lo usa el botón
// "Actualizar app" para saber si la pestaña abierta quedó vieja. No lleva datos ni sesión.

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? null },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
