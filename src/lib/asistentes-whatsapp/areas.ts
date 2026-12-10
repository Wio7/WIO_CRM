// ============================================================
// Asistentes por área de Golden por WhatsApp: Administración, Cobranzas,
// Gerencia, Marketing y Técnica (Legal y Golden App tienen los suyos).
//
// Cada uno usa las MISMAS funciones de la base que la página de su área,
// con la sesión de la persona (sesion.ts): la base decide qué ve, igual
// que en la página. Por WhatsApp sólo se consulta; registrar, aprobar o
// editar sigue siendo en la página (el asistente lo dice).
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

export type Area = "administracion" | "cobranzas" | "gerencia" | "marketing" | "tecnica";

export const AREAS: readonly Area[] = ["administracion", "cobranzas", "gerencia", "marketing", "tecnica"];

/** El rol de la base (flujo_rol) → el asistente de área que le toca. */
export function areaDelRol(rol: string | null | undefined): Area | null {
  if (rol === "administracion" || rol === "contabilidad") return "administracion";
  if (rol === "cobranzas" || rol === "gerencia" || rol === "marketing" || rol === "tecnica") return rol;
  return null;
}

export interface ContextoArea {
  db: SupabaseClient;
  nombre: string;
}

type Herramienta = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

interface Llamada {
  /** Función de la base que llama (la misma que usa la página). */
  rpc: string;
  descripcion: string;
  /** Parámetros que el asistente puede dar (JSON schema de cada uno). */
  params?: Record<string, Record<string, unknown>>;
  /** Arma los argumentos de la función a partir de lo que dio el asistente. */
  args?: (a: Record<string, unknown>) => Record<string, unknown>;
}

const hoyLima = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date());
const anio = (a: Record<string, unknown>) => Number(a.anio) || Number(hoyLima().slice(0, 4));
const mes = (a: Record<string, unknown>) => {
  const m = String(a.mes ?? "").match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-01` : `${hoyLima().slice(0, 7)}-01`;
};
const haceDias = (n: number) => {
  const d = new Date(`${hoyLima()}T12:00:00-05:00`);
  d.setDate(d.getDate() - n);
  return d.toISOString().slice(0, 10);
};

const P_ANIO = { anio: { type: "integer", description: "Año, por ejemplo 2026. Si no lo dicen, el actual." } };
const P_MES = { mes: { type: "string", description: "Mes como AAAA-MM, por ejemplo 2026-12. Si no lo dicen, el actual." } };

// Las llamadas, una vez cada una; cada área elige las suyas.
const L: Record<string, Llamada> = {
  solicitudes_recibidas: {
    rpc: "area_envios_lista",
    descripcion: "Las solicitudes y envíos que otras áreas le mandaron a esta área (pedidos, vouchers, aprobaciones), con su estado.",
    args: () => ({ p_caja: "recibidos" }),
  },
  solicitudes_enviadas: {
    rpc: "area_envios_lista",
    descripcion: "Las solicitudes y envíos que esta área mandó a otras, con su estado (si ya las atendieron).",
    args: () => ({ p_caja: "enviados" }),
  },
  caja_del_mes: {
    rpc: "cash_area_snapshot",
    descripcion: "Caja Ica / cuentas de la empresa en un mes: saldos, abonos, pagos y lo que falta validar.",
    params: { empresa: { type: "string", enum: ["golden", "dream"], description: "Golden o Dream. Si no lo dicen, golden." }, ...P_MES },
    args: (a) => ({ p_company: a.empresa === "dream" ? "dream" : "golden", p_month: mes(a) }),
  },
  recaudo_del_anio: {
    rpc: "gh_recaudo_lista",
    descripcion: "La cobranza mes a mes del año (lo recaudado por proyecto y mes).",
    params: P_ANIO,
    args: (a) => ({ p_anio: anio(a) }),
  },
  recaudo_anual_cobranzas: {
    rpc: "cobranzas_recaudo_anual",
    descripcion: "Lo cobrado en el año, mes a mes, como lo ve Cobranzas.",
    params: P_ANIO,
    args: (a) => ({ p_year: anio(a) }),
  },
  recaudo_por_cuenta: {
    rpc: "gerencia_recaudo_por_cuenta",
    descripcion: "Lo recaudado en un mes separado por cuenta bancaria y empresa.",
    params: P_MES,
    args: (a) => {
      const [y, m] = mes(a).split("-");
      return { p_year: Number(y), p_month: Number(m) };
    },
  },
  clientes_y_cuotas: {
    rpc: "legal_lectura_cobranzas",
    descripcion: "Los clientes con cronograma: lote, cuotas pagadas y pendientes, atraso y monto. Sirve para buscar a un cliente por nombre o DNI.",
    params: { solo_atraso: { type: "boolean", description: "true para ver sólo los que están atrasados." } },
    args: (a) => ({ p_solo_atraso: a.solo_atraso === true }),
  },
  ventas_recientes: {
    rpc: "legal_lectura_ventas",
    descripcion: "Las ventas y separaciones recientes: cliente, lote, proyecto, monto, asesor y estado.",
    params: { dias: { type: "integer", description: "Cuántos días hacia atrás. Por defecto 90." } },
    args: (a) => ({ p_desde: haceDias(Math.min(Number(a.dias) || 90, 800)) }),
  },
  cartas_por_enviar: {
    rpc: "cartas_por_enviar",
    descripcion: "Los clientes a los que toca enviar carta de cobranza (por atraso).",
  },
  legalizaciones: {
    rpc: "legalizaciones_lista",
    descripcion: "Las legalizaciones de firmas del año y su estado.",
    params: P_ANIO,
    args: (a) => ({ p_anio: anio(a) }),
  },
  pedidos_tecnica: {
    rpc: "tecnica_pedidos_lista",
    descripcion: "Las compras y pedidos de Técnica (obra, mantenimiento) en un rango de fechas, con monto y estado.",
    params: { dias: { type: "integer", description: "Cuántos días hacia atrás. Por defecto 30." } },
    args: (a) => ({ p_estado: null, p_desde: haceDias(Math.min(Number(a.dias) || 30, 400)), p_hasta: hoyLima() }),
  },
  stock_almacen: {
    rpc: "tecnica_almacen_stock",
    descripcion: "Lo que hay en el almacén de Técnica: material, cantidad y dónde está.",
  },
  mis_solicitudes_tecnica: {
    rpc: "mis_solicitudes",
    descripcion: "Las solicitudes de Técnica (compras, caja chica, permisos) y en qué estado están.",
    args: () => ({ p_kind: null, p_estado: null, p_limit: 30, p_offset: 0 }),
  },
  resumen_marketing: {
    rpc: "marketing_summary",
    descripcion: "Resumen de marketing del mes: leads, citas, ventas, inversión y costo por lead.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
  leads_del_mes: {
    rpc: "marketing_leads",
    descripcion: "Los leads del mes con su origen (campaña, red social), asesor y en qué quedaron.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
  inversion_marketing: {
    rpc: "marketing_inversion_lista",
    descripcion: "Lo invertido en publicidad en el mes, por campaña y plataforma.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
};

interface DefArea {
  marca: string;
  boton: string;
  nombre: string;
  queHace: string;
  pagina: string;
  llamadas: string[];
}

export const DEF_AREAS: Record<Area, DefArea> = {
  administracion: {
    marca: "🧾 Administración",
    boton: "🧾 Administración",
    nombre: "Golden Administración",
    queHace: "Caja Ica, la cobranza del año, ventas, legalizaciones, compras de Técnica y los pedidos de las otras áreas",
    pagina: "la página de Administración",
    llamadas: [
      "caja_del_mes", "recaudo_del_anio", "ventas_recientes", "clientes_y_cuotas", "legalizaciones",
      "pedidos_tecnica", "stock_almacen", "solicitudes_recibidas", "solicitudes_enviadas",
    ],
  },
  cobranzas: {
    marca: "💰 Cobranzas",
    boton: "💰 Cobranzas",
    nombre: "Golden Cobranzas",
    queHace: "clientes y sus cuotas, quién está atrasado, cartas por enviar, lo cobrado en el año y lo que pediste a otras áreas",
    pagina: "la página de Cobranzas",
    llamadas: ["clientes_y_cuotas", "cartas_por_enviar", "recaudo_anual_cobranzas", "solicitudes_recibidas", "solicitudes_enviadas"],
  },
  gerencia: {
    marca: "📊 Gerencia",
    boton: "📊 Gerencia",
    nombre: "Golden Gerencia",
    queHace:
      "todas las áreas: lo que espera tu aprobación, Caja Ica, la cobranza (por cuenta, del año, atrasos y cartas), ventas, legalizaciones, marketing y Técnica",
    pagina: "la página de Gerencia o la del área",
    // Gerencia ve todas las áreas: todas las herramientas.
    llamadas: Object.keys(L),
  },
  marketing: {
    marca: "📣 Marketing",
    boton: "📣 Marketing",
    nombre: "Golden Marketing",
    queHace: "el resumen del mes, los leads, la inversión en publicidad y lo que pediste a otras áreas",
    pagina: "la página de Marketing",
    llamadas: ["resumen_marketing", "leads_del_mes", "inversion_marketing", "solicitudes_enviadas", "solicitudes_recibidas"],
  },
  tecnica: {
    marca: "🔧 Técnica",
    boton: "🔧 Técnica",
    nombre: "Golden Técnica",
    queHace: "tus solicitudes (compras, caja chica), los pedidos, el almacén y lo que te enviaron otras áreas",
    pagina: "la página de Técnica",
    llamadas: ["mis_solicitudes_tecnica", "pedidos_tecnica", "stock_almacen", "solicitudes_recibidas", "solicitudes_enviadas"],
  },
};

export function herramientasArea(area: Area): Herramienta[] {
  return DEF_AREAS[area].llamadas.map((n) => ({
    type: "function",
    function: {
      name: n,
      description: L[n].descripcion,
      parameters: { type: "object", properties: L[n].params ?? {}, additionalProperties: false },
    },
  }));
}

export function instruccionesArea(area: Area, ctx: ContextoArea): string {
  const d = DEF_AREAS[area];
  const ahora = new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", dateStyle: "full", timeStyle: "short" }).format(new Date());
  return [
    `Eres ${d.nombre}, el asistente del área por WhatsApp de Golden Habitat. Hablas con ${ctx.nombre}. Ahora en Lima es ${ahora}.`,
    `Ayudas con ${d.queHace}. Usas los mismos datos que ${d.pagina}.`,
    "Reglas:",
    "- Usa SIEMPRE las herramientas para cifras, clientes, lotes y estados. Nunca inventes datos. Si una herramienta da error de permiso, di que eso no lo ve su área.",
    `- Por WhatsApp sólo se consulta. Si piden registrar, aprobar, editar o enviar algo, explica en una línea dónde se hace en ${d.pagina}.`,
    "- Responde corto para el celular: listas con '- ', montos con su moneda (S/ o US$), *negrita* (un asterisco) sólo para lo importante.",
    area === "gerencia"
      ? "- Eres la vista GENERAL: da resúmenes, totales, comparaciones y alertas de todas las áreas, no listas largas. Para el detalle, sugiere entrar al asistente del área (/administracion, /cobranzas, /marketing, /tecnica, /legal) o pedírtelo expresamente."
      : "- Eres la vista en DETALLE de tu área: da la información completa y minuciosa (cada cliente, monto, fecha, estado y responsable que traiga la herramienta). Si es muy larga, da primero los totales y luego el detalle por partes.",
    "- Cuida los datos personales: da el DNI o el teléfono de un cliente sólo si lo piden.",
  ].join("\n");
}

const MAX_JSON = 14_000;

/** Recorta lo que devuelve la base para no pasar de lo que la IA puede leer. */
export function recortarDatos(datos: unknown): unknown {
  const texto = JSON.stringify(datos ?? null);
  if (texto.length <= MAX_JSON) return datos;
  if (Array.isArray(datos)) {
    let n = datos.length;
    while (n > 1 && JSON.stringify(datos.slice(0, n)).length > MAX_JSON) n = Math.floor(n / 2);
    return { total: datos.length, mostrando: n, filas: datos.slice(0, n) };
  }
  return { aviso: "Respuesta muy larga, recortada.", datos: texto.slice(0, MAX_JSON) };
}

export function ejecutorArea(area: Area, ctx: ContextoArea) {
  const permitidas = new Set(DEF_AREAS[area].llamadas);
  return async (nombre: string, argumentos: string): Promise<unknown> => {
    if (!permitidas.has(nombre)) return { error: `Herramienta desconocida: ${nombre}` };
    let a: Record<string, unknown> = {};
    try {
      a = argumentos ? JSON.parse(argumentos) : {};
    } catch {
      return { error: "Argumentos inválidos." };
    }
    const ll = L[nombre];
    const { data, error } = await ctx.db.rpc(ll.rpc, ll.args ? ll.args(a) : {});
    if (error) return { error: error.message };
    return recortarDatos(data);
  };
}

export function saludoArea(area: Area, nombre: string): string {
  const d = DEF_AREAS[area];
  return `Hola, ${nombre}. Soy ${d.nombre}: ${d.queHace}. ¿Qué necesitas? (también por nota de voz)`;
}
