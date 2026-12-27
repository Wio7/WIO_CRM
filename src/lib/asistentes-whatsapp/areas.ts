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
  rpc?: string;
  /** Para lo que no es una sola función: devuelve los datos o lanza el error. */
  leer?: (ctx: ContextoArea, a: Record<string, unknown>, area: Area | "legal") => Promise<unknown>;
  /** La lista se puede filtrar por texto (cliente, lote, DNI…): agrega el parámetro "buscar". */
  buscar?: boolean;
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

const P_DIAS = (n: number) => ({ dias: { type: "integer", description: `Cuántos días hacia atrás. Por defecto ${n}.` } });
const desdeDias = (a: Record<string, unknown>, n: number, tope = 400) => haceDias(Math.min(Number(a.dias) || n, tope));
const anioYMes = (a: Record<string, unknown>) => {
  const [y, m] = mes(a).split("-");
  return { p_year: Number(y), p_month: Number(m) };
};
const texto = (v: unknown) => {
  const s = typeof v === "string" ? v.trim().slice(0, 80) : "";
  return s || null;
};

async function rpc(ctx: ContextoArea, nombre: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await ctx.db.rpc(nombre, args);
  if (error) throw new Error(error.message);
  return data;
}

const sinTildes = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

/** Filas donde salen todas las palabras buscadas, en cualquier campo y orden. */
function filtrar(filas: unknown[], buscar: unknown): unknown[] {
  const palabras = sinTildes(texto(buscar) ?? "").split(/\s+/).filter(Boolean);
  if (!palabras.length) return filas;
  return filas.filter((f) => {
    const t = sinTildes(JSON.stringify(f));
    return palabras.every((p) => t.includes(p));
  });
}

type FilaCartera = {
  planId?: string;
  cliente?: string | null;
  moneda?: string | null;
  pendiente?: number | null;
  vencidas?: number | null;
  montoVencido?: number | null;
};

const PAGINA = 1000;
/** Supabase entrega de a 1000 filas: las junta todas. */
export async function todas<T>(pedir: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const filas: T[] = [];
  for (let i = 0; ; i += PAGINA) {
    const { data, error } = await pedir(i, i + PAGINA - 1);
    if (error) throw new Error(error.message);
    const tanda = (data ?? []) as T[];
    filas.push(...tanda);
    if (tanda.length < PAGINA) return filas;
  }
}

/**
 * La cartera con la forma de legal_lectura_cobranzas. Esa función no admite a
 * Cobranzas: su página lee las tablas con su sesión, y aquí se hace igual.
 */
async function cartera(ctx: ContextoArea, area: Area | "legal"): Promise<FilaCartera[]> {
  if (area !== "cobranzas") {
    const r = (await rpc(ctx, "legal_lectura_cobranzas", { p_solo_atraso: false })) as { items?: FilaCartera[] } | null;
    return r?.items ?? [];
  }
  type Plan = {
    id: string;
    contact: { name: string | null; dni: string | null } | null;
    unit: { code: string | null; manzana: string | null; lote_number: string | null; project: { name: string | null } | null } | null;
  };
  type Saldo = {
    plan_id: string;
    status: string;
    currency: string | null;
    monthly_amount: number | null;
    installments_count: number | null;
    paid_count: number | null;
    pending_amount: number | null;
    overdue_count: number | null;
    overdue_amount: number | null;
    next_due_date: string | null;
  };
  const [planes, saldos] = await Promise.all([
    todas<Plan>((d, h) =>
      ctx.db
        .from("payment_plans")
        .select("id, contact:contacts(name, dni), unit:real_estate_units(code, manzana, lote_number, project:real_estate_projects(name))")
        .not("status", "in", "(cancelado,pagado)")
        .order("id")
        .range(d, h),
    ),
    todas<Saldo>((d, h) =>
      ctx.db
        .from("payment_plan_balances")
        .select(
          "plan_id, status, currency, monthly_amount, installments_count, paid_count, pending_amount, overdue_count, overdue_amount, next_due_date",
        )
        .not("status", "in", "(cancelado,pagado)")
        .order("plan_id")
        .range(d, h),
    ),
  ]);
  const plan = new Map(planes.map((p) => [p.id, p]));
  return saldos
    .map((s) => {
      const p = plan.get(s.plan_id);
      return {
        planId: s.plan_id,
        cliente: p?.contact?.name ?? null,
        dni: p?.contact?.dni ?? null,
        proyecto: p?.unit?.project?.name ?? null,
        manzana: p?.unit?.manzana ?? null,
        lote: p?.unit?.lote_number ?? null,
        codigo: p?.unit?.code ?? null,
        estado: s.status,
        moneda: s.currency,
        cuotaMensual: s.monthly_amount,
        cuotas: s.installments_count,
        pagadas: s.paid_count,
        pendiente: s.pending_amount,
        vencidas: s.overdue_count,
        montoVencido: s.overdue_amount,
        proximoVencimiento: s.next_due_date,
      };
    })
    .sort((x, y) => (Number(y.montoVencido) || 0) - (Number(x.montoVencido) || 0));
}

/** Los totales de TODA la lista: el detalle se recorta, la suma no. */
function resumenCartera(filas: FilaCartera[]) {
  const por_moneda: Record<string, { pendiente: number; vencido: number }> = {};
  for (const f of filas) {
    const m = (por_moneda[f.moneda ?? "PEN"] ??= { pendiente: 0, vencido: 0 });
    m.pendiente += Number(f.pendiente) || 0;
    m.vencido += Number(f.montoVencido) || 0;
  }
  for (const m of Object.values(por_moneda)) {
    m.pendiente = Math.round(m.pendiente * 100) / 100;
    m.vencido = Math.round(m.vencido * 100) / 100;
  }
  return { contratos: filas.length, con_atraso: filas.filter((f) => Number(f.vencidas) > 0).length, por_moneda };
}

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
    descripcion:
      "La caja chica de un mes: saldo, ingresos, gastos y movimientos (los montos terminados en Cents vienen en céntimos: divide entre 100). Trae la lista de cajas que la persona puede ver.",
    params: {
      caja: { type: "string", description: "Nombre de la caja (Golden Habitat, Cafetería, Restaurante, La Jato…). Si no lo dicen, la principal." },
      ...P_MES,
    },
    leer: async (ctx, a) => {
      type Foto = { companyId: string; companies?: { id: string; name: string }[] };
      const principal = (await rpc(ctx, "cash_area_snapshot", { p_company: null, p_month: mes(a) })) as Foto;
      if (!texto(a.caja)) return principal;
      const [caja] = filtrar(principal.companies ?? [], a.caja) as { id: string; name: string }[];
      if (!caja) return { error: "No encontré esa caja.", cajas: (principal.companies ?? []).map((c) => c.name) };
      return caja.id === principal.companyId ? principal : rpc(ctx, "cash_area_snapshot", { p_company: caja.id, p_month: mes(a) });
    },
  },
  gastos_por_proyecto: {
    rpc: "cash_management_panel",
    descripcion: "Los gastos de caja chica del mes por proyecto, rubro y caja, y lo que falta clasificar (montos en céntimos: divide entre 100).",
    params: P_MES,
    args: (a) => ({ p_month: mes(a), p_company: null }),
  },
  // Citas de toda la cuenta (Bryce, 2026-12-14; igual que la sección Citas de Administración):
  // asesores en la Golden App, clientes desde su app y visitas de postventa. Tabla appointments (049),
  // con la sesión de la persona: la base decide qué ve (el nombre del cliente solo si puede ver contactos).
  citas: {
    descripcion:
      "Las citas agendadas en la empresa (asesores, clientes y postventa): fecha y hora de Lima, tipo (visita, llamada, videollamada), cliente, quién atiende y su área, estado (agendada, cumplida, cancelada o 'pasó sin marcar') y notas. Por defecto, de hoy a 7 días.",
    params: {
      desde: { type: "string", description: "Primer día AAAA-MM-DD. Por defecto hoy." },
      hasta: { type: "string", description: "Último día AAAA-MM-DD. Por defecto 7 días después de 'desde'." },
      estado: { type: "string", enum: ["agendada", "cumplida", "cancelada", "sin_marcar"], description: "Solo ese estado. 'sin_marcar' = agendadas cuya hora ya pasó." },
    },
    buscar: true,
    leer: async (ctx, a) => {
      const dia = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      const desde = dia(a.desde) ?? hoyLima();
      const mas = (f: string, n: number) => new Date(Date.parse(`${f}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      const hasta = dia(a.hasta) ?? mas(desde, 6);
      const { data, error } = await ctx.db
        .from("appointments")
        .select("id, user_id, contact_id, starts_at, minutes, kind, status, created_by, notes, contacts(name)")
        .gte("starts_at", `${desde}T05:00:00Z`)
        .lt("starts_at", `${mas(hasta, 1)}T05:00:00Z`)
        .order("starts_at")
        .limit(1000);
      if (error) throw new Error(error.message);
      const filas = (data ?? []) as unknown as { user_id: string; contact_id: string | null; starts_at: string; minutes: number; kind: string; status: string; created_by: string; notes: string | null; contacts: { name: string | null } | null }[];
      const ids = [...new Set(filas.map((f) => f.user_id))];
      const { data: perfiles } = ids.length
        ? await ctx.db.from("profiles").select("user_id, full_name, email, area").in("user_id", ids)
        : { data: [] };
      const quien = new Map(((perfiles ?? []) as { user_id: string; full_name: string | null; email: string | null; area: string | null }[]).map((p) => [p.user_id, p]));
      const ahora = Date.now();
      const citas = filas
        .map((f) => {
          const lima = new Date(Date.parse(f.starts_at) - 5 * 3_600_000).toISOString();
          const p = quien.get(f.user_id);
          const sinMarcar = f.status === "agendada" && Date.parse(f.starts_at) < ahora;
          return {
            fecha: lima.slice(0, 10),
            hora: lima.slice(11, 16),
            minutos: f.minutes,
            tipo: f.kind,
            estado: sinMarcar ? "pasó sin marcar" : f.status,
            cliente: f.contacts?.name ?? (f.contact_id ? "(sin permiso para ver el nombre)" : "sin cliente"),
            atiende: p?.full_name || p?.email || "del equipo",
            area: p?.area ?? null,
            agendo: f.created_by === "cliente" ? "el cliente" : "el equipo",
            notas: f.notes ?? "",
          };
        })
        .filter((c) => !a.estado || (a.estado === "sin_marcar" ? c.estado === "pasó sin marcar" : c.estado === a.estado));
      const lista = filtrar(citas, a.buscar) as typeof citas;
      const cuenta = (e: string) => lista.filter((c) => c.estado === e).length;
      return {
        desde,
        hasta,
        total: lista.length,
        agendadas: cuenta("agendada"),
        cumplidas: cuenta("cumplida"),
        canceladas: cuenta("cancelada"),
        sin_marcar: cuenta("pasó sin marcar"),
        items: lista,
      };
    },
  },
  ventas_del_anio: {
    rpc: "ventas_lista",
    descripcion:
      "El reporte de ventas del año de Administración (el de Sara): fecha, cliente, lote, asesor, supervisor, modalidad, precio, separación, inicial, recaudado, canal y contrato. Para el 'reporte del mes' filtra por la fecha de ese mes y da cada venta con esas columnas y el total (las liberadas no suman).",
    params: P_ANIO,
    args: (a) => ({ p_anio: anio(a) }),
    buscar: true,
  },
  pagos_fijos: {
    rpc: "pagos_fijos_lista",
    descripcion: "Los pagos fijos del mes (servicios, alquileres, préstamos): cuánto, cuándo vencen, y cuáles ya se pagaron.",
    params: P_MES,
    args: (a) => ({ p_mes: mes(a) }),
    buscar: true,
  },
  costos_de_obra: {
    rpc: "obra_costos_lista",
    descripcion: "Los costos de obra por proyecto, casa, categoría y proveedor.",
    params: P_DIAS(30),
    args: (a) => ({ p_desde: desdeDias(a, 30), p_hasta: hoyLima() }),
    buscar: true,
  },
  comisiones: {
    rpc: "comisiones_lista",
    descripcion: "Las reglas de comisión de asesores y supervisores, y si están aprobadas.",
    buscar: true,
  },
  planilla: {
    rpc: "planilla_lista",
    descripcion: "La planilla del mes: personal, área, sueldo, bonos, descuentos, adelantos y si ya se pagó.",
    params: P_MES,
    args: (a) => ({ p_mes: mes(a) }),
    buscar: true,
  },
  contratos_en_firma: {
    rpc: "contratos_en_firma_lista",
    descripcion: "Los contratos que están por firmar o en verificación.",
    args: () => ({ p_limit: 100, p_offset: 0 }),
    buscar: true,
  },
  encargos_de_gerencia: {
    rpc: "delegaciones_lista",
    descripcion: "Lo que Gerencia encargó a Administración y en qué estado está.",
    args: () => ({ p_estado: null, p_limit: 50, p_offset: 0 }),
  },
  ventas_entregadas: {
    rpc: "entregas_lista",
    descripcion: "Las ventas entregadas y si ya tienen su plan de pagos creado.",
    args: () => ({ p_estado: null, p_limit: 100, p_offset: 0 }),
    buscar: true,
  },
  cartas_notariales: {
    descripcion: "Las cartas notariales: cliente, lote, cuotas vencidas, y si están por firmar, firmadas, enviadas o anuladas.",
    leer: (ctx, _a, area) =>
      area === "legal"
        ? rpc(ctx, "legal_cartas_lista", { p_estado: null })
        : rpc(ctx, "cartas_notariales_lista", { p_estado: null, p_limit: 200, p_offset: 0 }),
    buscar: true,
  },
  cronogramas: {
    rpc: "legal_schedule_list",
    descripcion: "Los cronogramas guardados por Legal: cliente, proyecto, manzana, lote, si es sin interés o método francés y quién lo hizo.",
    buscar: true,
  },
  ficha_cliente: {
    descripcion:
      "Todo lo de UN cliente: separaciones, expediente, cronogramas, cuotas, pagos, gestiones, casos y visitas. Busca por nombre, DNI, celular o lote. Si hay varios, devuelve la lista para preguntar cuál es.",
    params: { buscar: { type: "string", description: "Nombre, DNI, celular o lote del cliente." } },
    leer: async (ctx, a) => {
      const q = texto(a.buscar);
      if (!q) return { error: "Falta el nombre, DNI o lote del cliente." };
      const hallados = ((await rpc(ctx, "legal_consulta_buscar", { p_q: q })) ?? []) as { id: string }[];
      if (!hallados.length) return { error: "No encontré a ese cliente." };
      return hallados.length === 1 ? rpc(ctx, "legal_consulta_ficha", { p_contact: hallados[0].id }) : { varios_clientes: hallados };
    },
  },
  separaciones: {
    rpc: "gh_separaciones_panel",
    descripcion: "Las separaciones vigentes: cliente, lote, asesor, monto, etapa, y el estado del expediente y del contrato.",
    buscar: true,
  },
  liberaciones: {
    rpc: "legal_liberaciones_lista",
    descripcion: "Los pedidos de liberar un lote por falta de pago, quién los pidió, si se aprobaron y su carta.",
    buscar: true,
  },
  archivo_cargos: {
    rpc: "legal_archivo_cargos",
    descripcion: "El archivo de cargos: cartas enviadas con su cargo y evidencias, por cliente o lote.",
    params: { cliente: { type: "string", description: "Nombre, DNI o lote. Vacío para ver todo." } },
    args: (a) => ({ p_buscar: texto(a.cliente) }),
  },
  fichas_pedidas_a_tecnica: {
    rpc: "legal_fichas_pedidos_lista",
    descripcion: "Las fichas técnicas que Legal le pidió a Técnica y si ya las entregaron.",
    buscar: true,
  },
  comisiones_por_asesor: {
    rpc: "legal_consulta_comisiones",
    descripcion: "Las comisiones por mes y asesor.",
    params: P_DIAS(90),
    args: (a) => ({ p_desde: desdeDias(a, 90, 600), p_hasta: hoyLima() }),
  },
  postventa: {
    rpc: "legal_lectura_postventa",
    descripcion: "Los casos de postventa (reclamos y pedidos de clientes) y su estado.",
    params: P_DIAS(90),
    args: (a) => ({ p_desde: desdeDias(a, 90, 800), p_hasta: hoyLima() }),
    buscar: true,
  },
  estado_de_cuenta: {
    descripcion:
      "El estado de cuenta de UN cliente: cada cuota con su fecha, monto y si está pagada o vencida, y sus pagos. Busca por nombre, DNI o lote.",
    params: { buscar: { type: "string", description: "Nombre, DNI o lote del cliente." } },
    leer: async (ctx, a, area) => {
      if (!texto(a.buscar)) return { error: "Falta el nombre, DNI o lote del cliente." };
      const planes = filtrar(await cartera(ctx, area), a.buscar) as FilaCartera[];
      if (!planes.length) return { error: "No encontré a ese cliente con cronograma vigente." };
      if (planes.length > 3) return { varios_clientes: planes.slice(0, 20), total: planes.length };
      const ids = planes.map((p) => p.planId);
      const [cuotas, pagos] = await Promise.all([
        ctx.db.from("installments").select("plan_id, number, amount, due_date, status").in("plan_id", ids).order("number"),
        ctx.db
          .from("installment_payments")
          .select("plan_id, amount, method, reference, paid_on, voided_at")
          .in("plan_id", ids)
          .order("paid_on", { ascending: false }),
      ]);
      if (cuotas.error) throw new Error(cuotas.error.message);
      if (pagos.error) throw new Error(pagos.error.message);
      return { contratos: planes, cuotas: cuotas.data, pagos: pagos.data };
    },
  },
  pagos_recibidos: {
    descripcion: "Los pagos de cuotas registrados en los últimos días: cliente, lote, monto, medio y fecha, con el total por moneda.",
    params: P_DIAS(7),
    leer: async (ctx, a) => {
      type Pago = { amount: number; voided_at: string | null; plan: { currency: string | null } | null };
      const pagos = await todas<Pago>((d, h) =>
        ctx.db
          .from("installment_payments")
          .select(
            "id, amount, method, reference, paid_on, voided_at, installment:installments(number), plan:payment_plans(currency, contact:contacts(name), unit:real_estate_units(code))",
          )
          .gte("paid_on", desdeDias(a, 7))
          .lte("paid_on", hoyLima())
          .order("paid_on", { ascending: false })
          .order("id")
          .range(d, h),
      );
      const items = filtrar(pagos, a.buscar) as Pago[];
      const total_por_moneda: Record<string, number> = {};
      for (const p of items) {
        if (p.voided_at) continue;
        const m = p.plan?.currency ?? "PEN";
        total_por_moneda[m] = Math.round(((total_por_moneda[m] ?? 0) + Number(p.amount)) * 100) / 100;
      }
      return { total_por_moneda, items };
    },
    buscar: true,
  },
  gestiones_de_cobranza: {
    descripcion: "Las gestiones de cobranza (llamadas, WhatsApp, visitas) con su resultado, y las promesas de pago con su fecha y monto.",
    params: P_DIAS(30),
    leer: async (ctx, a) => ({
      items: await todas((d, h) =>
        ctx.db
          .from("collection_actions")
          .select("id, channel, result, promise_date, promise_amount, note, created_at, contact:contacts(name, dni)")
          .gte("created_at", `${desdeDias(a, 30)}T00:00:00-05:00`)
          .order("created_at", { ascending: false })
          .order("id")
          .range(d, h),
      ),
    }),
    buscar: true,
  },
  promociones: {
    rpc: "promociones_lista",
    descripcion: "Las promociones y sorteos para clientes, con su estado y ganadores.",
    args: () => ({ p_estado: null, p_limit: 50, p_offset: 0 }),
  },
  mis_solicitudes: {
    rpc: "mis_solicitudes",
    descripcion: "Lo que esta área le pidió a Gerencia (compras, aprobaciones, cambios de plan) y en qué estado está.",
    args: () => ({ p_kind: null, p_estado: null, p_limit: 50, p_offset: 0 }),
  },
  resumen_tecnica: {
    rpc: "tecnica_resumen",
    descripcion: "El resumen de Técnica del mes: pedidos, gasto y pendientes.",
    params: P_MES,
    args: (a) => {
      const { p_year, p_month } = anioYMes(a);
      return { p_anio: p_year, p_mes: p_month };
    },
  },
  movimientos_almacen: {
    rpc: "tecnica_almacen_lista",
    descripcion: "Lo que entró, salió o se prestó del almacén de Técnica, y a quién.",
    params: P_DIAS(30),
    args: (a) => ({ p_desde: desdeDias(a, 30), p_hasta: hoyLima() }),
    buscar: true,
  },
  fichas_tecnicas: {
    rpc: "tecnica_fichas_lista",
    descripcion: "Las fichas técnicas hechas y firmadas, por cliente, proyecto o lote.",
    args: () => ({ p_q: null }),
    buscar: true,
  },
  proveedores: {
    rpc: "tecnica_proveedores_lista",
    descripcion: "Los proveedores de Técnica con sus datos y precios.",
    buscar: true,
  },
  fichas_que_pide_legal: {
    rpc: "tecnica_pedidos_legal_lista",
    descripcion: "Las fichas técnicas que Legal le pidió a Técnica y faltan atender.",
    buscar: true,
  },
  calendario_marketing: {
    descripcion:
      "El calendario de publicaciones: título, red, formato, fecha, estado (borrador, en revisión, aprobada, devuelta, publicada) y nota de revisión.",
    params: P_MES,
    leer: async (ctx, a) => {
      const desde = mes(a);
      const [y, m] = desde.split("-").map(Number);
      const hasta = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
      const { data, error } = await ctx.db
        .from("marketing_pieces")
        .select("id, title, network, format, scheduled_on, status, review_note, published_at")
        .gte("scheduled_on", desde)
        .lt("scheduled_on", hasta)
        .order("scheduled_on");
      if (error) throw new Error(error.message);
      return data;
    },
    buscar: true,
  },
  tareas_marketing: {
    descripcion: "Las tareas del equipo de Marketing: qué es, para cuándo y si está por hacer, en curso o lista.",
    leer: async (ctx) => {
      const { data, error } = await ctx.db
        .from("marketing_tasks")
        .select("title, kind, status, due_on, notes, created_at")
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      return data;
    },
    buscar: true,
  },
  resumen_gerencia: {
    rpc: "gerencia_resumen",
    descripcion: "El resumen general del mes para Gerencia: cobrado, meta, cartera, ventas, caja y alertas.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
  por_aprobar: {
    rpc: "gerencia_solicitudes_lista",
    descripcion: "Lo que espera la aprobación de Gerencia: liberaciones, compras, promociones, cambios de plan.",
    args: () => ({ p_estado: "pendiente", p_kind: null, p_limit: 100, p_offset: 0 }),
  },
  tecnica_por_aprobar: {
    rpc: "tecnica_por_aprobar",
    descripcion: "Los pedidos de Técnica que esperan la aprobación de Gerencia.",
  },
  reporte_de_ventas: {
    rpc: "gerencia_reporte_ventas",
    descripcion: "El reporte de ventas del mes para Gerencia, por proyecto, asesor y supervisor.",
    params: P_MES,
    args: anioYMes,
  },
  metas: {
    rpc: "gerencia_goals",
    descripcion: "Las metas del mes que puso Gerencia.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
  embudo_marketing: {
    rpc: "gerencia_marketing_embudo",
    descripcion: "El embudo de marketing del mes: inversión, leads, cuántos separaron, por asesor, y costo por lead y por separación.",
    params: P_MES,
    args: (a) => ({ p_month: mes(a) }),
  },
  separaciones_por_vencer: {
    rpc: "gh_separaciones_por_vencer",
    descripcion: "Las separaciones de lotes que están por vencer.",
    params: { dias: { type: "integer", description: "Que vencen en los próximos N días. Por defecto 7." } },
    args: (a) => ({ p_dias: Math.min(Number(a.dias) || 7, 60) }),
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
    args: anioYMes,
  },
  clientes_y_cuotas: {
    descripcion:
      "Los clientes con cronograma: lote, cuotas pagadas y pendientes, atraso y monto, de mayor a menor deuda vencida. El resumen trae los totales de todos, aunque el detalle venga recortado.",
    params: {
      solo_atraso: { type: "boolean", description: "true para ver sólo los que están atrasados." },
      buscar: { type: "string", description: "Nombre, DNI, proyecto o lote." },
    },
    leer: async (ctx, a, area) => {
      const filas = (filtrar(await cartera(ctx, area), a.buscar) as FilaCartera[]).filter(
        (f) => a.solo_atraso !== true || Number(f.vencidas) > 0,
      );
      return { resumen: resumenCartera(filas), items: filas.map((f) => ({ ...f, planId: undefined })) };
    },
  },
  ventas_recientes: {
    rpc: "legal_lectura_ventas",
    descripcion: "Las ventas y separaciones recientes: cliente, lote, proyecto, monto, asesor y estado.",
    params: { dias: { type: "integer", description: "Cuántos días hacia atrás. Por defecto 90." } },
    args: (a) => ({ p_desde: desdeDias(a, 90, 800), p_hasta: hoyLima() }),
    buscar: true,
  },
  cartas_por_enviar: {
    rpc: "cartas_por_enviar",
    descripcion: "Los clientes a los que toca enviar carta de cobranza (por atraso).",
    buscar: true,
  },
  legalizaciones: {
    rpc: "legalizaciones_lista",
    descripcion: "Las legalizaciones de firmas del año y su estado.",
    buscar: true,
    params: P_ANIO,
    args: (a) => ({ p_anio: anio(a) }),
  },
  pedidos_tecnica: {
    rpc: "tecnica_pedidos_lista",
    descripcion: "Las compras y pedidos de Técnica (obra, mantenimiento) en un rango de fechas, con monto y estado.",
    params: { dias: { type: "integer", description: "Cuántos días hacia atrás. Por defecto 30." } },
    args: (a) => ({ p_estado: null, p_desde: desdeDias(a, 30), p_hasta: hoyLima() }),
    buscar: true,
  },
  stock_almacen: {
    rpc: "tecnica_almacen_stock",
    descripcion: "Lo que hay en el almacén de Técnica: material, cantidad y dónde está.",
    buscar: true,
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
    buscar: true,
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
    queHace:
      "caja chica, la cobranza del año, ventas (y el reporte del mes como el de Sara), las citas que se agendan en la empresa, pagos fijos, planilla, comisiones, costos de obra, contratos y cartas, legalizaciones, compras de Técnica y los pedidos de las otras áreas",
    pagina: "la página de Administración",
    llamadas: [
      "caja_del_mes",
      "gastos_por_proyecto",
      "citas",
      "recaudo_del_anio",
      "recaudo_por_cuenta",
      "ventas_del_anio",
      "ventas_recientes",
      "clientes_y_cuotas",
      "pagos_fijos",
      "planilla",
      "comisiones",
      "costos_de_obra",
      "contratos_en_firma",
      "cronogramas",
      "cartas_notariales",
      "legalizaciones",
      "ventas_entregadas",
      "encargos_de_gerencia",
      "pedidos_tecnica",
      "stock_almacen",
      "fichas_tecnicas",
      "solicitudes_recibidas",
      "solicitudes_enviadas",
    ],
  },
  cobranzas: {
    marca: "💰 Cobranzas",
    boton: "💰 Cobranzas",
    nombre: "Golden Cobranzas",
    queHace:
      "clientes y sus cuotas, estados de cuenta, quién está atrasado, pagos recibidos, gestiones y promesas, cartas, lo cobrado en el año, promociones y lo que pediste a otras áreas. También registro pagos con su voucher, gestiones y promesas",
    pagina: "la página de Cobranzas",
    llamadas: [
      "clientes_y_cuotas",
      "estado_de_cuenta",
      "pagos_recibidos",
      "gestiones_de_cobranza",
      "cartas_por_enviar",
      "cartas_notariales",
      "recaudo_anual_cobranzas",
      "recaudo_por_cuenta",
      "promociones",
      "mis_solicitudes",
      "solicitudes_recibidas",
      "solicitudes_enviadas",
    ],
  },
  gerencia: {
    marca: "📊 Gerencia",
    boton: "📊 Gerencia",
    nombre: "Golden Gerencia",
    queHace:
      "todas las áreas: lo que espera tu aprobación, Caja Ica, la cobranza (por cuenta, del año, atrasos y cartas), ventas, legalizaciones, marketing y Técnica. También puedes aprobar o rechazar desde aquí",
    pagina: "la página de Gerencia o la del área",
    // Gerencia ve todas las áreas: todas las herramientas.
    llamadas: Object.keys(L),
  },
  marketing: {
    marca: "📣 Marketing",
    boton: "📣 Marketing",
    nombre: "Golden Marketing",
    queHace:
      "el resumen del mes, los leads, la inversión en publicidad, el calendario de publicaciones y las tareas del equipo. También creo tareas y publicaciones",
    pagina: "la página de Marketing",
    llamadas: [
      "resumen_marketing",
      "leads_del_mes",
      "inversion_marketing",
      "calendario_marketing",
      "tareas_marketing",
      "solicitudes_enviadas",
      "solicitudes_recibidas",
    ],
  },
  tecnica: {
    marca: "🔧 Técnica",
    boton: "🔧 Técnica",
    nombre: "Golden Técnica",
    queHace:
      "el resumen del mes, tus solicitudes (compras, caja chica), los pedidos, el almacén, las fichas técnicas, los proveedores y lo que te enviaron otras áreas",
    pagina: "la página de Técnica",
    llamadas: [
      "resumen_tecnica",
      "mis_solicitudes_tecnica",
      "pedidos_tecnica",
      "stock_almacen",
      "movimientos_almacen",
      "fichas_tecnicas",
      "fichas_que_pide_legal",
      "proveedores",
      "solicitudes_recibidas",
      "solicitudes_enviadas",
    ],
  },
};

/** Lo que la página de Legal consulta, además de lo propio de legal.ts. */
export const LLAMADAS_LEGAL: readonly string[] = [
  "ficha_cliente",
  "separaciones",
  "cronogramas",
  "ventas_recientes",
  "clientes_y_cuotas",
  "cartas_notariales",
  "liberaciones",
  "archivo_cargos",
  "fichas_pedidas_a_tecnica",
  "postventa",
  "comisiones_por_asesor",
  "solicitudes_recibidas",
  "solicitudes_enviadas",
];

const P_BUSCAR = { buscar: { type: "string", description: "Filtra por texto: cliente, DNI, lote, proyecto, concepto…" } };

export function herramientasDe(llamadas: readonly string[]): Herramienta[] {
  return llamadas.map((n) => ({
    type: "function",
    function: {
      name: n,
      description: L[n].descripcion,
      parameters: {
        type: "object",
        properties: { ...L[n].params, ...(L[n].buscar ? P_BUSCAR : {}) },
        additionalProperties: false,
      },
    },
  }));
}

export function herramientasArea(area: Area): Herramienta[] {
  return herramientasDe(DEF_AREAS[area].llamadas);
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
    ...(area === "administracion" || area === "gerencia"
      ? [
          // Celeste, 2026-12-14: así se clasifica hoy la caja chica.
          "- Caja chica: el rubro 'otros' se llama *General* (almuerzos, guardianía, pagos a proveedores, útiles de oficina; el detalle va en el concepto). Legal = legalizaciones y cartas notariales. 'tramite' y 'proveedores' son de gastos viejos: ya no se usan. Si eligieron \"Otra área\", el concepto empieza con esa área (ej. \"Seguridad: compra de candado\"). Solo Obra lleva proyecto, casa o lugar; las demás áreas son gasto general. El motivo solo es obligatorio en gastos de más de S/ 500 y en devoluciones.",
        ]
      : []),
  ].join("\n");
}

const MAX_JSON = 11_000;

/**
 * Prepara lo que devuelve la base para que la IA pueda leerlo: las listas se
 * recortan por el final y siempre va el total real, para que no cuente de menos.
 */
export function recortarDatos(datos: unknown): unknown {
  if (Array.isArray(datos)) {
    if (JSON.stringify(datos).length <= MAX_JSON) return datos;
    let n = datos.length;
    while (n > 1 && JSON.stringify(datos.slice(0, n)).length > MAX_JSON) n = Math.floor(n / 2);
    return { total: datos.length, mostrando: n, filas: datos.slice(0, n) };
  }
  const items = (datos as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return datos; // run.ts recorta el resto sin romper el JSON
  // El "total" de la base (listas por páginas) manda sobre lo que vino en esta página.
  const r = { total: items.length, ...(datos as object), items };
  while (r.items.length > 1 && JSON.stringify(r).length > MAX_JSON) r.items = r.items.slice(0, Math.floor(r.items.length / 2));
  return r.items.length < items.length ? { ...r, mostrando: r.items.length } : r;
}

/** Ejecuta las llamadas de un área con la sesión de la persona. */
export function ejecutorDe(llamadas: readonly string[], ctx: ContextoArea, area: Area | "legal") {
  const permitidas = new Set(llamadas);
  return async (nombre: string, argumentos: string): Promise<unknown> => {
    if (!permitidas.has(nombre)) return { error: `Herramienta desconocida: ${nombre}` };
    let a: Record<string, unknown> = {};
    try {
      a = argumentos ? JSON.parse(argumentos) : {};
    } catch {
      return { error: "Argumentos inválidos." };
    }
    const ll = L[nombre];
    try {
      let datos = ll.leer ? await ll.leer(ctx, a, area) : await rpc(ctx, ll.rpc!, ll.args ? ll.args(a) : {});
      if (ll.buscar && texto(a.buscar)) {
        if (Array.isArray(datos)) datos = filtrar(datos, a.buscar);
        else if (Array.isArray((datos as { items?: unknown } | null)?.items)) {
          const items = filtrar((datos as { items: unknown[] }).items, a.buscar);
          datos = { ...(datos as object), items, total: items.length };
        }
      }
      return recortarDatos(datos);
    } catch (err) {
      // Queda en los registros: un permiso o un parámetro malo no debe pasar en silencio.
      console.error(`[equipo] ${area}/${nombre}:`, err);
      return { error: err instanceof Error ? err.message : "No se pudo consultar." };
    }
  };
}

export function ejecutorArea(area: Area, ctx: ContextoArea) {
  return ejecutorDe(DEF_AREAS[area].llamadas, ctx, area);
}

export function saludoArea(area: Area, nombre: string): string {
  const d = DEF_AREAS[area];
  return `Hola, ${nombre}. Soy ${d.nombre}: ${d.queHace}. ¿Qué necesitas? (también por nota de voz)`;
}
