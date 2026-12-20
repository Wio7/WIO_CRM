/**
 * Fotos, videos y PDF que la IA puede MANDAR como archivo por WhatsApp
 * (Broker Home, 2026-12-20: la IA pegaba enlaces y repetía la ficha; Bryce
 * pidió que sea más acertada con lo que entrega y cómo lo entrega).
 *
 * La IA pide un archivo con el sello `[[ENVIAR:<url>]]`. Solo se envía si esa
 * URL está en la lista permitida de la cuenta: la que publica su app
 * (`/ia-medios.json`) o las que el equipo escribió en sus instrucciones o en
 * "Enseñar a mi IA". Nada que venga del cliente puede colarse.
 */

export type TipoDeMedio = 'image' | 'video' | 'document'

/** Cuentas cuya app publica su lista de fotos y videos para la IA. */
const LISTA_DE_LA_APP: Record<string, string> = {
  // Broker Home (golden-julio, vite plugin `mediosIa`).
  'd495a2dc-6d3b-43a1-8841-ab5a1f5a27fe': 'https://broker.wiocompany.com/ia-medios.json',
}

interface ArchivoDeLaApp {
  tipo?: string
  titulo?: string
  url?: string
}
interface ProyectoDeLaApp {
  nombre?: string
  archivos?: ArchivoDeLaApp[]
  enlaces?: { titulo?: string; url?: string }[]
}

export interface MediosDeLaCuenta {
  /** Sección para el prompt (vacía si no hay nada que mandar). */
  texto: string
  /** URL → título, de todo lo que se puede mandar como archivo. */
  permitidos: Map<string, string>
}

const EXTENSION: Array<[RegExp, TipoDeMedio]> = [
  [/\.(?:jpe?g|png|webp)$/i, 'image'],
  [/\.(?:mp4|3gp)$/i, 'video'],
  [/\.pdf$/i, 'document'],
]

/** Pura: qué tipo de archivo es por su extensión (sin la query), o null. */
export function tipoDeMedio(url: string): TipoDeMedio | null {
  let ruta: string
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:') return null
    ruta = u.pathname
  } catch {
    return null
  }
  for (const [re, tipo] of EXTENSION) if (re.test(ruta)) return tipo
  return null
}

/** Pura: URLs de fotos, videos o PDF escritas en un texto del equipo. */
export function urlsDeMedios(texto: string | null | undefined): string[] {
  const halladas = String(texto ?? '').match(/https:\/\/[^\s<>"')\]]+/g) ?? []
  return [...new Set(halladas.map((u) => u.replace(/[.,;:!?]+$/, '')))].filter((u) => tipoDeMedio(u))
}

/** Pura: de la lista de la app a la sección del prompt y la lista permitida. */
export function mediosEnTexto(
  proyectos: ProyectoDeLaApp[],
  extras: string[] = [],
): MediosDeLaCuenta {
  const permitidos = new Map<string, string>()
  const lineas: string[] = []
  for (const p of proyectos ?? []) {
    const archivos = (p.archivos ?? []).filter((a) => a.url && tipoDeMedio(a.url))
    const enlaces = (p.enlaces ?? []).filter((e) => e.url && /^https:\/\//.test(e.url))
    if (!archivos.length && !enlaces.length) continue
    lineas.push(`${p.nombre ?? 'Proyecto'}:`)
    for (const a of archivos) {
      const titulo = a.titulo?.trim() || 'Archivo'
      permitidos.set(a.url!, titulo)
      const que = a.tipo === 'video' ? 'video' : tipoDeMedio(a.url!) === 'document' ? 'PDF' : 'foto'
      lineas.push(`- ${que} «${titulo}»: [[ENVIAR:${a.url}]]`)
    }
    for (const e of enlaces) lineas.push(`- enlace (se escribe en el texto, no es archivo) «${e.titulo ?? 'Enlace'}»: ${e.url}`)
  }
  const sueltos = extras.filter((u) => !permitidos.has(u))
  if (sueltos.length) {
    lineas.push('Otros archivos del equipo:')
    for (const u of sueltos) {
      permitidos.set(u, 'Archivo del equipo')
      lineas.push(`- ${tipoDeMedio(u) === 'video' ? 'video' : tipoDeMedio(u) === 'document' ? 'PDF' : 'foto'}: [[ENVIAR:${u}]]`)
    }
  }
  return { texto: lineas.join('\n'), permitidos }
}

const CACHE_MS = 10 * 60_000
const cache = new Map<string, { hasta: number; proyectos: ProyectoDeLaApp[] }>()

async function listaDeLaApp(accountId: string): Promise<ProyectoDeLaApp[]> {
  const url = LISTA_DE_LA_APP[accountId]
  if (!url) return []
  const guardada = cache.get(accountId)
  if (guardada && guardada.hasta > Date.now()) return guardada.proyectos
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000), cache: 'no-store' })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const json = (await r.json()) as { proyectos?: ProyectoDeLaApp[] }
    const proyectos = Array.isArray(json.proyectos) ? json.proyectos : []
    cache.set(accountId, { hasta: Date.now() + CACHE_MS, proyectos })
    return proyectos
  } catch (err) {
    console.warn('[ai medios] no se pudo leer la lista de la app:', err instanceof Error ? err.message : err)
    return guardada?.proyectos ?? []
  }
}

/**
 * Lo que esta cuenta puede mandar: la lista de su app más los archivos que el
 * equipo escribió en sus instrucciones o en lo que le enseñó a la IA.
 */
export async function mediosDeLaCuenta(
  accountId: string,
  textosDelEquipo: Array<string | null | undefined>,
): Promise<MediosDeLaCuenta> {
  const proyectos = await listaDeLaApp(accountId)
  const extras = [...new Set(textosDelEquipo.flatMap((t) => urlsDeMedios(t)))]
  return mediosEnTexto(proyectos, extras)
}
