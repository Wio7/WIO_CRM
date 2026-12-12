// ============================================================
// Pagos de cuotas por WhatsApp, en el asistente de 💰 Cobranzas.
//
// Pedido de Sthefany (Cobranzas, 2026-12-11) y aprobado por Bryce el
// 2026-12-12: cuando están fuera de la oficina mandan la foto del voucher
// con el cliente, proyecto, manzana, lote y cuota, y el pago queda
// registrado. Los dos métodos van a la par: la página sigue igual.
//
// Cómo va:
//   1. Llega la foto: se guarda en el bucket privado client-docs con la
//      sesión de la persona (equipo.ts) y la IA lee monto, fecha, banco y
//      número de operación (leerVoucher).
//   2. El asistente busca la cuota (buscar_cuota) y arma un borrador
//      (proponer_pago). Nada se guarda todavía.
//   3. Sólo el botón "Sí, guardar" registra el pago, con la MISMA función
//      que la página (register_installment_payment) y con la sesión de la
//      persona: la base aplica sus reglas (saldo de la cuota, plan activo,
//      pagos de más de 7 días sólo dueño o Gerencia).
// ============================================================

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { credenciales } from "@/lib/assistant/run";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

/** Medios con los que paga la cartera (leyenda de colores de Cobranzas, 2026-11-25). */
export const MEDIOS = ["Caja Ica", "Interbank", "BBVA", "BCP", "Transferencia", "Yape", "Plin", "Efectivo"] as const;

const hoyLima = (ahora = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(ahora);
const norm = (t: unknown) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
const fechaValida = (t: unknown): t is string => typeof t === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t) && !Number.isNaN(Date.parse(t));

// ------------------------------------------------------------ el voucher

export interface LecturaVoucher {
  esVoucher: boolean;
  monto: number | null;
  moneda: "PEN" | "USD" | null;
  fecha: string | null;
  banco: string | null;
  operacion: string | null;
  titular: string | null;
}

/** Deja lo que devolvió la IA en una forma segura (nada inventado pasa como dato). */
export function limpiarLectura(x: unknown): LecturaVoucher {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const monto = typeof o.monto === "number" ? o.monto : Number(String(o.monto ?? "").replace(/[^\d.]/g, ""));
  const texto = (v: unknown, max = 60) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const moneda = norm(o.moneda);
  return {
    esVoucher: o.es_voucher !== false,
    monto: Number.isFinite(monto) && monto > 0 ? Math.round(monto * 100) / 100 : null,
    moneda: moneda === "usd" || moneda.includes("dolar") ? "USD" : moneda === "pen" || moneda.includes("sol") ? "PEN" : null,
    fecha: fechaValida(o.fecha) ? (o.fecha as string) : null,
    banco: texto(o.banco),
    operacion: texto(o.operacion, 40),
    titular: texto(o.titular, 80),
  };
}

const PROMPT_VOUCHER = [
  "Lee este comprobante de pago peruano (voucher de banco, Caja Ica, Yape, Plin o transferencia).",
  "Devuelve SOLO un JSON con: es_voucher (true/false), monto (número, sin símbolo), moneda (PEN o USD),",
  "fecha (AAAA-MM-DD, la fecha de la operación), banco (Caja Ica, Interbank, BBVA, BCP, Yape, Plin u otro),",
  "operacion (número de operación o código), titular (quien pagó, si aparece).",
  "Si un dato no se ve claro, ponlo en null. No adivines.",
].join(" ");

/** La IA lee el voucher. Si falla, devuelve todo vacío: el asistente pregunta los datos. */
export async function leerVoucher(o: { db: SupabaseClient; accountId: string; archivo: Buffer; mime: string }): Promise<LecturaVoucher> {
  const vacia = limpiarLectura({});
  const llave = await credenciales(o.db, o.accountId);
  if (!llave) return vacia;
  const datos = `data:${o.mime};base64,${o.archivo.toString("base64")}`;
  const adjunto =
    o.mime === "application/pdf"
      ? { type: "file", file: { filename: "voucher.pdf", file_data: datos } }
      : { type: "image_url", image_url: { url: datos } };
  try {
    const res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${llave.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.VOUCHER_MODEL?.trim() || llave.model,
        messages: [{ role: "user", content: [{ type: "text", text: PROMPT_VOUCHER }, adjunto] }],
        response_format: { type: "json_object" },
        max_completion_tokens: 400,
      }),
      signal: AbortSignal.timeout(40_000),
    });
    if (!res.ok) {
      console.error("[cobros] no se pudo leer el voucher:", res.status, (await res.text().catch(() => "")).slice(0, 300));
      return vacia;
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return limpiarLectura(JSON.parse(data.choices?.[0]?.message?.content ?? "{}"));
  } catch (err) {
    console.error("[cobros] no se pudo leer el voucher:", err);
    return vacia;
  }
}

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "application/pdf": "pdf" };
export const TIPOS_VOUCHER = Object.keys(EXT);

/** Ruta del voucher en client-docs: la carpeta de la cuenta (042) y una subcarpeta propia. */
export function rutaVoucher(accountId: string, mime: string, ahora = new Date()): string {
  return `account-${accountId}/whatsapp-cobranzas/${hoyLima(ahora)}-${randomUUID()}.${EXT[mime] ?? "jpg"}`;
}

/** Sólo se aceptan vouchers que subió este asistente para esta cuenta (el modelo no puede apuntar a otro archivo). */
export function esRutaDeWhatsApp(ruta: unknown, accountId: string): ruta is string {
  return (
    typeof ruta === "string" &&
    ruta.startsWith(`account-${accountId}/whatsapp-cobranzas/`) &&
    /^[\w/.-]+$/.test(ruta) &&
    !ruta.includes("..")
  );
}

/** Lo que el asistente recibe cuando llega una foto. */
export function mensajeDelVoucher(ruta: string, l: LecturaVoucher, escrito: string): string {
  const dato = (v: string | number | null) => (v === null ? "no se lee" : String(v));
  const partes = [
    `(Mandó un voucher. voucher="${ruta}".`,
    l.esVoucher ? "Lo que se lee:" : "No parece un voucher de pago. Lo que se lee:",
    `monto ${dato(l.monto)}${l.moneda ? ` ${l.moneda}` : ""}, fecha ${dato(l.fecha)}, medio ${dato(l.banco)}, operación ${dato(l.operacion)}, titular ${dato(l.titular)}.`,
    escrito ? `Escribió: "${escrito.slice(0, 500)}")` : "No escribió nada más.)",
  ];
  return partes.join(" ");
}

// ------------------------------------------------------------ buscar la cuota

export interface UnidadPlan {
  manzana: string | null;
  lote_number: number | string | null;
  code: string | null;
}

/** "MZ C" lote 27 coincide con mz "c" / "Mz. C" y lote "27" / "27A". */
export function coincideLote(u: UnidadPlan | null, mz: unknown, lote: unknown): boolean {
  if (!u) return false;
  const limpiarMz = (t: unknown) => norm(t).replace(/^m(an)?z(ana)?\.?\s*/, "").replace(/\s+/g, "");
  const quiereMz = limpiarMz(mz);
  const quiereLt = norm(lote).replace(/^l(o)?t(e)?\.?\s*/, "").replace(/\s+/g, "");
  if (quiereMz && limpiarMz(u.manzana) !== quiereMz) {
    // Sin manzana en la unidad: probar con el código ("C-27").
    if (u.manzana || !norm(u.code).startsWith(`${quiereMz}-`)) return false;
  }
  if (quiereLt) {
    const lt = norm(u.lote_number ?? norm(u.code).split("-").pop());
    if (lt !== quiereLt && lt.replace(/^0+/, "") !== quiereLt.replace(/^0+/, "")) return false;
  }
  return true;
}

/** "colinas 2" encuentra "Las Colinas del Este — Etapa II"; "eucaliptos", "Los Eucaliptos". */
export function coincideProyecto(nombre: string | null | undefined, quiere: unknown): boolean {
  const q = norm(quiere);
  if (!q) return true;
  const n = norm(nombre)
    .replace(/\betapa\s+/g, "")
    .replace(/\biv\b/g, "4")
    .replace(/\biii\b/g, "3")
    .replace(/\bii\b/g, "2")
    .replace(/\bi\b/g, "1")
    .replace(/\bv\b/g, "5");
  const palabras = q
    .replace(/\biv\b/g, "4")
    .replace(/\biii\b/g, "3")
    .replace(/\bii\b/g, "2")
    .replace(/\bi\b/g, "1")
    .replace(/\bv\b/g, "5")
    .split(/[^a-z0-9]+/)
    .filter((p) => p && !["las", "los", "del", "de", "la", "el", "etapa", "proyecto"].includes(p));
  return palabras.every((p) => n.includes(p));
}

/** Puesta del Sol II a V es un solo proyecto; la etapa va en las notas del plan ("hoja puesta del sol etapa iv"). */
export function nombreConEtapa(nombre: string | null | undefined, notas: string | null | undefined): string | null {
  if (!nombre) return nombre ?? null;
  if (!/^puesta del sol(\s*[—-]\s*etapas 2, 3, 4 y 5)?$/i.test(nombre.trim())) return nombre;
  const e = /hoja puesta del sol etapa (iv|v|iii|ii|i)\b/i.exec(notas ?? "")?.[1];
  return e ? `Puesta del Sol ${e.toUpperCase()}` : nombre;
}

export function coincideCliente(nombre: string | null | undefined, quiere: unknown): boolean {
  const q = norm(quiere);
  if (!q) return true;
  const n = norm(nombre);
  return q.split(/\s+/).every((p) => n.includes(p));
}

// ------------------------------------------------------------ el borrador

export interface BorradorCobro {
  cliente: string;
  proyecto: string;
  lote: string;
  cuota: number;
  vence: string;
  moneda: string;
  monto: number;
  saldoCuota: number;
  medio: string;
  operacion: string | null;
  fechaPago: string;
}

const dinero = (moneda: string, n: number) =>
  `${moneda === "USD" ? "US$" : "S/"} ${n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ddmm = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

export function lineaDeCobro(b: BorradorCobro): string {
  return `${dinero(b.moneda, b.monto)} de ${b.cliente} (${b.proyecto} ${b.lote}, cuota ${b.cuota})`;
}

export function textoDelCobro(b: BorradorCobro): string {
  return [
    "*Pago para registrar*",
    `Cliente: ${b.cliente}`,
    `Lote: ${b.proyecto} ${b.lote}`,
    `Cuota ${b.cuota} (vence ${ddmm(b.vence)}), saldo ${dinero(b.moneda, b.saldoCuota)}`,
    `Monto: *${dinero(b.moneda, b.monto)}*${b.monto < b.saldoCuota ? " (pago parcial)" : ""}`,
    `Medio: ${b.medio}${b.operacion ? ` · Op. ${b.operacion}` : ""}`,
    `Fecha de pago: ${ddmm(b.fechaPago)}`,
    "Con foto del voucher.",
  ].join("\n");
}

export const INSTRUCCIONES_COBRO = [
  "Pagos de cuotas (EXCEPCIÓN a 'sólo se consulta'): con un voucher sí se registra el pago por WhatsApp.",
  "- Cuando llegue un mensaje '(Mandó un voucher. voucher=\"...\" ...)', usa `buscar_cuota` con lo que escribió (cliente, proyecto, manzana, lote) y luego `proponer_pago` con el installment_id de la cuota, el voucher tal cual, y monto, fecha, medio y operación del voucher.",
  "- Si falta con qué encontrar al cliente o el lote, pídelo en una línea. Si hay varias cuotas pendientes y no dijo cuál, propón la más antigua y dilo.",
  "- Si el monto del voucher no se lee, pregúntalo. Nunca inventes montos, fechas ni números de operación.",
  "- Sin voucher no se registra: si piden registrar un pago sin foto, pide la foto.",
  "- Después de proponer, di sólo que revise el borrador y toque *Sí, guardar*: un 'sí' escrito NO guarda nada.",
].join("\n");

export const HERRAMIENTAS_COBRO = [
  {
    type: "function",
    function: {
      name: "buscar_cuota",
      description:
        "Busca el plan de pagos activo de un cliente por nombre, proyecto, manzana y lote, y trae sus cuotas pendientes (installment_id, número, vencimiento, monto y saldo).",
      parameters: {
        type: "object",
        properties: {
          cliente: { type: "string", description: "Nombre o apellido del cliente." },
          proyecto: { type: "string", description: "Proyecto o etapa: 'Colinas 2', 'Eucaliptos', 'Puesta del Sol 4'…" },
          manzana: { type: "string", description: "Letra de la manzana, por ejemplo C." },
          lote: { type: "string", description: "Número de lote, por ejemplo 27." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "proponer_pago",
      description: "Arma el borrador del pago de una cuota con su voucher para que la persona lo confirme con el botón. No guarda nada por sí sola.",
      parameters: {
        type: "object",
        properties: {
          installment_id: { type: "string", description: "El installment_id que dio buscar_cuota." },
          voucher: { type: "string", description: "La ruta voucher=\"...\" del mensaje del voucher, tal cual." },
          monto: { type: "number", description: "Monto pagado, como en el voucher." },
          fecha_pago: { type: "string", description: "AAAA-MM-DD, la fecha del voucher. Vacío = hoy." },
          medio: { type: "string", enum: [...MEDIOS] },
          operacion: { type: "string", description: "Número de operación del voucher." },
        },
        required: ["installment_id", "voucher", "monto", "medio"],
        additionalProperties: false,
      },
    },
  },
] as const;

export interface ContextoCobro {
  /** Con la sesión de la persona: lee y registra como en la página. */
  db: SupabaseClient;
  /** Con la clave de servicio: sólo para guardar el borrador (whatsapp_team_drafts, 075). */
  admin: SupabaseClient;
  accountId: string;
  userId: string;
}

interface FilaPlan {
  id: string;
  currency: string | null;
  notes?: string | null;
  contact: { name: string | null } | null;
  unit: (UnidadPlan & { project: { name: string | null } | null }) | null;
}

const loteDe = (u: UnidadPlan | null) =>
  u ? [u.manzana ? `Mz ${String(u.manzana).replace(/^mz\s*/i, "")}` : null, u.lote_number != null ? `Lt ${u.lote_number}` : u.code].filter(Boolean).join(" ") : "";

export function ejecutorCobro(ctx: ContextoCobro) {
  let propuesta: { id: string; borrador: BorradorCobro } | null = null;

  async function saldos(ids: string[]) {
    const pagado = new Map<string, number>();
    if (!ids.length) return pagado;
    const { data, error } = await ctx.db.from("installment_payments").select("installment_id, amount, voided_at").in("installment_id", ids);
    if (error) throw new Error(error.message);
    for (const p of (data ?? []) as { installment_id: string; amount: number; voided_at: string | null }[]) {
      if (!p.voided_at) pagado.set(p.installment_id, (pagado.get(p.installment_id) ?? 0) + Number(p.amount));
    }
    return pagado;
  }

  async function buscar(a: Record<string, unknown>) {
    if (![a.cliente, a.proyecto, a.manzana, a.lote].some((v) => norm(v))) return { error: "Dime el cliente o el proyecto con manzana y lote." };
    const { data, error } = await ctx.db
      .from("payment_plans")
      .select("id, currency, notes, contact:contacts(name), unit:real_estate_units(manzana, lote_number, code, project:real_estate_projects(name))")
      .eq("status", "activo")
      .limit(5000);
    if (error) return { error: error.message };
    const planes = ((data ?? []) as unknown as FilaPlan[]).filter(
      (p) => coincideCliente(p.contact?.name, a.cliente) && coincideProyecto(nombreConEtapa(p.unit?.project?.name, p.notes), a.proyecto) && coincideLote(p.unit, a.manzana, a.lote),
    );
    if (!planes.length) return { encontrados: 0, aviso: "No hay un plan activo con esos datos. Pide que revise el nombre, el proyecto, la manzana o el lote." };
    if (planes.length > 5) {
      return {
        encontrados: planes.length,
        aviso: "Hay muchos planes con esos datos: pide más precisión (manzana y lote, o el nombre completo).",
        ejemplos: planes.slice(0, 8).map((p) => ({ cliente: p.contact?.name, proyecto: p.unit?.project?.name, lote: loteDe(p.unit) })),
      };
    }
    const { data: cuotas, error: e2 } = await ctx.db
      .from("installments")
      .select("id, plan_id, number, amount, due_date, status")
      .in("plan_id", planes.map((p) => p.id))
      .eq("status", "pendiente")
      .order("due_date", { ascending: true });
    if (e2) return { error: e2.message };
    const filas = (cuotas ?? []) as { id: string; plan_id: string; number: number; amount: number; due_date: string }[];
    const pagado = await saldos(filas.map((c) => c.id));
    return {
      encontrados: planes.length,
      planes: planes.map((p) => ({
        cliente: p.contact?.name,
        proyecto: nombreConEtapa(p.unit?.project?.name, p.notes),
        lote: loteDe(p.unit),
        moneda: p.currency ?? "PEN",
        cuotas_pendientes: filas
          .filter((c) => c.plan_id === p.id)
          .slice(0, 6)
          .map((c) => ({
            installment_id: c.id,
            cuota: c.number,
            vence: c.due_date,
            monto: Number(c.amount),
            saldo: Math.round((Number(c.amount) - (pagado.get(c.id) ?? 0)) * 100) / 100,
            vencida: c.due_date < hoyLima(),
          })),
      })),
    };
  }

  async function proponer(a: Record<string, unknown>) {
    if (!esRutaDeWhatsApp(a.voucher, ctx.accountId)) return { error: "Falta el voucher: pide que mande la foto." };
    const monto = typeof a.monto === "number" ? Math.round(a.monto * 100) / 100 : NaN;
    if (!Number.isFinite(monto) || monto <= 0) return { error: "Falta un monto válido." };
    const medio = (MEDIOS as readonly string[]).includes(String(a.medio)) ? String(a.medio) : null;
    if (!medio) return { error: `El medio tiene que ser uno de: ${MEDIOS.join(", ")}.` };
    const hoy = hoyLima();
    const fechaPago = fechaValida(a.fecha_pago) ? (a.fecha_pago as string) : hoy;
    if (fechaPago > hoy) return { error: "La fecha de pago no puede ser futura." };
    const operacion = typeof a.operacion === "string" && a.operacion.trim() ? a.operacion.trim().slice(0, 60) : null;

    const { data: c, error } = await ctx.db
      .from("installments")
      .select(
        "id, number, amount, due_date, status, plan:payment_plans(id, currency, status, notes, contact:contacts(name), unit:real_estate_units(manzana, lote_number, code, project:real_estate_projects(name)))",
      )
      .eq("id", String(a.installment_id ?? ""))
      .maybeSingle();
    if (error) return { error: error.message };
    const cuota = c as unknown as { id: string; number: number; amount: number; due_date: string; status: string; plan: (FilaPlan & { status: string }) | null } | null;
    if (!cuota?.plan) return { error: "No encontré esa cuota. Búscala de nuevo con buscar_cuota." };
    if (cuota.status !== "pendiente") return { error: "Esa cuota ya está pagada." };
    if (cuota.plan.status !== "activo") return { error: "El plan de ese cliente no está activo: el pago se ve en la página." };
    const saldo = Math.round((Number(cuota.amount) - ((await saldos([cuota.id])).get(cuota.id) ?? 0)) * 100) / 100;
    if (monto > saldo + 0.001) {
      return { error: `El monto pasa el saldo de la cuota (${saldo}). Si el voucher paga varias cuotas, propón una por una con su parte.` };
    }

    const avisos: string[] = [];
    if (operacion) {
      const { data: repetido } = await ctx.db.from("installment_payments").select("id").eq("reference", operacion).is("voided_at", null).limit(1);
      if (repetido?.length) avisos.push(`Ya hay un pago registrado con la operación ${operacion}: avísale antes de guardar, puede estar repetido.`);
    }
    const dias = (Date.parse(hoy) - Date.parse(fechaPago)) / 86_400_000;
    if (dias > 7) avisos.push("El pago tiene más de 7 días: sólo un dueño o Gerencia lo puede guardar.");

    const borrador: BorradorCobro = {
      cliente: cuota.plan.contact?.name ?? "Cliente",
      proyecto: nombreConEtapa(cuota.plan.unit?.project?.name, cuota.plan.notes) ?? "",
      lote: loteDe(cuota.plan.unit),
      cuota: cuota.number,
      vence: cuota.due_date,
      moneda: cuota.plan.currency ?? "PEN",
      monto,
      saldoCuota: saldo,
      medio,
      operacion,
      fechaPago,
    };
    const command = {
      tipo: "cobro",
      installmentId: cuota.id,
      amount: monto,
      method: medio,
      reference: operacion,
      voucherPath: a.voucher,
      paidOn: fechaPago,
    };
    const { data: d, error: e2 } = await ctx.admin
      .from("whatsapp_team_drafts")
      .insert({ account_id: ctx.accountId, user_id: ctx.userId, command, summary: JSON.stringify(borrador) })
      .select("id")
      .single();
    if (e2 || !d) return { error: "No pude guardar el borrador. Intenta de nuevo." };
    propuesta = { id: d.id as string, borrador };
    return { ok: true, borrador_listo: true, avisos, instruccion: "Dile que revise y toque Sí, guardar." };
  }

  async function ejecutar(nombre: string, argumentos: string): Promise<unknown> {
    let a: Record<string, unknown> = {};
    try {
      a = argumentos ? JSON.parse(argumentos) : {};
    } catch {
      return { error: "Argumentos inválidos." };
    }
    try {
      if (nombre === "buscar_cuota") return await buscar(a);
      if (nombre === "proponer_pago") return await proponer(a);
      return { error: `Herramienta desconocida: ${nombre}` };
    } catch (err) {
      console.error(`[cobros] ${nombre}:`, err);
      return { error: err instanceof Error ? err.message : "No se pudo consultar." };
    }
  }

  return { ejecutar, maneja: (n: string) => n === "buscar_cuota" || n === "proponer_pago", propuesta: () => propuesta };
}

/** Registra el pago del borrador con la sesión de la persona (la misma función que la página). */
export async function registrarCobro(db: SupabaseClient, command: Record<string, unknown>): Promise<string> {
  const { data, error } = await db.rpc("register_installment_payment", {
    p_installment_id: command.installmentId,
    p_amount: command.amount,
    p_method: command.method ?? null,
    p_reference: command.reference ?? null,
    p_voucher_path: command.voucherPath ?? null,
    p_paid_on: command.paidOn ?? null,
  });
  if (error) throw new Error(error.message);
  return String(data ?? "");
}
