// ============================================================
// Pedidos de materiales por WhatsApp, en el asistente de 🔧 Técnica.
//
// Pedido de Rubí (Técnica) y ofrecido por Bryce el 2026-12-11: dictar la
// lista desde la obra y que quede en la app.
//
// Va igual que los pagos de Cobranzas (cobros.ts):
//   1. El asistente arma un borrador (proponer_pedido). Nada se guarda.
//   2. Sólo el botón "Sí, guardar" crea el pedido, con la MISMA función que
//      la página (tecnica_pedido_crear, 111) y la sesión de la persona.
//   3. No aprueba, no asigna y no lo manda a gerencia: eso sigue en la página.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Herramienta } from "./areas";

/** Las que acepta la base (127). */
const UNIDADES = ["bolsa", "unidad", "m", "m³", "kg", "galón", "otro"] as const;
const ALIAS: Record<string, string> = {
  bolsas: "bolsa", bls: "bolsa", und: "unidad", unid: "unidad", unidades: "unidad", pieza: "unidad", piezas: "unidad", metro: "m", metros: "m", ml: "m",
  m3: "m³", "metro cubico": "m³", "metros cubicos": "m³", cubo: "m³", cubos: "m³", kilo: "kg", kilos: "kg", kgs: "kg", galones: "galón", gln: "galón", "": "unidad",
};
const MAX_ITEMS = 100;
/** Quién crea pedidos en la base; "lectura" sólo mira. */
const ROLES = ["jefe", "equipo", "gerencia"];

const hoyLima = (ahora = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(ahora);
/** Que exista en el calendario: "2026-02-30" no. */
const fechaReal = (t: string) => {
  const d = new Date(`${t}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
};
const norm = (t: unknown) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
const corto = (t: unknown, max: number) => (typeof t === "string" ? t.trim().slice(0, max) : "");
const numero = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(",", ".")) : NaN);

export interface ItemPedido {
  descripcion: string;
  cantidad: number;
  unidad: string;
  precio_estimado: number | null;
}

export interface BorradorPedido {
  obra: string;
  titulo: string | null;
  urgente: boolean;
  necesitaPara: string | null;
  nota: string | null;
  items: ItemPedido[];
}

const soles = (n: number) => `S/ ${n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ddmm = (iso: string) => iso.split("-").reverse().join("/");
const lineaItem = (i: ItemPedido) =>
  `- ${i.cantidad.toLocaleString("es-PE")} ${i.unidad === "otro" ? "×" : i.unidad} ${i.descripcion}${i.precio_estimado != null ? ` (${soles(i.precio_estimado)} c/u)` : ""}`;

export const lineaDePedido = (b: BorradorPedido): string =>
  `${b.items.length} ${b.items.length === 1 ? "material" : "materiales"} para ${b.obra}`;

/** El borrador completo. WhatsApp corta el cuerpo en 1024: si la lista es larga, dice cuántos faltan. */
export function textoDelPedido(b: BorradorPedido): string {
  const conPrecio = b.items.filter((i) => i.precio_estimado != null);
  const suma = conPrecio.reduce((a, i) => a + i.cantidad * i.precio_estimado!, 0);
  const cabeza = ["*Pedido para registrar*", `Obra: ${b.obra.slice(0, 120)}`, ...(b.titulo ? [`Título: ${b.titulo}`] : [])];
  const pie = [
    ...(conPrecio.length ? [`Estimado: *${soles(suma)}*${conPrecio.length < b.items.length ? " (faltan precios)" : ""}`] : []),
    ...(b.urgente ? ["Urgente"] : []),
    ...(b.necesitaPara ? [`Para el ${ddmm(b.necesitaPara)}`] : []),
    ...(b.nota ? [`Nota: ${b.nota.slice(0, 150)}`] : []),
  ];
  const libre = 980 - [...cabeza, ...pie].join("\n").length;
  const lineas: string[] = [];
  let usado = 0;
  for (const i of b.items) {
    const l = lineaItem(i);
    if (usado + l.length + 1 > libre) break;
    lineas.push(l);
    usado += l.length + 1;
  }
  const faltan = b.items.length - lineas.length;
  return [...cabeza, ...lineas, ...(faltan ? [`…y ${faltan} más (los ${b.items.length} se guardan)`] : []), ...pie].join("\n");
}

export const INSTRUCCIONES_PEDIDO = [
  "Pedidos de materiales (EXCEPCIÓN a 'sólo se consulta'): sí se registra un pedido nuevo por WhatsApp.",
  "- Cuando pidan materiales para una obra usa `proponer_pedido` con TODOS los materiales juntos: un mensaje o nota de voz = un solo pedido.",
  "- Si falta la obra o la cantidad de algún material, pregúntalo en una línea antes de proponer. Nunca inventes cantidades ni precios: sin precio dicho, déjalo vacío.",
  `- Unidades: ${UNIDADES.join(", ")}. Si es otra (caja, rollo), usa 'otro' y escríbela en la descripción.`,
  "- Si la herramienta avisa que ya hay material en almacén, dilo primero.",
  "- Después de proponer, di sólo que revise el borrador y toque *Sí, guardar*: un 'sí' escrito NO guarda nada.",
  "- Aprobar, asignar, comprar o enviar a gerencia se hace en la página de Técnica.",
].join("\n");

export const HERRAMIENTAS_PEDIDO: Herramienta[] = [
  {
    type: "function",
    function: {
      name: "proponer_pedido",
      description: "Arma el borrador de un pedido de materiales para que la persona lo confirme con el botón. No guarda nada por sí sola.",
      parameters: {
        type: "object",
        properties: {
          obra: { type: "string", description: "Para qué obra o lugar es, como lo dijo. Ej. 'Casa 109'." },
          titulo: { type: "string", description: "Opcional, sólo si lo dijo." },
          urgente: { type: "boolean" },
          necesita_para: { type: "string", description: "AAAA-MM-DD, sólo si dijo para cuándo." },
          nota: { type: "string", description: "Opcional. Sin números de cuenta, DNI ni teléfonos." },
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                descripcion: { type: "string" },
                cantidad: { type: "number" },
                unidad: { type: "string", enum: [...UNIDADES] },
                precio_estimado: { type: "number", description: "Precio por unidad en soles, sólo si lo dijo." },
              },
              required: ["descripcion", "cantidad", "unidad"],
              additionalProperties: false,
            },
          },
        },
        required: ["obra", "items"],
        additionalProperties: false,
      },
    },
  },
];

/** Deja lo que mandó la IA como lo acepta la base, o dice qué falta preguntar. */
export function limpiarPedido(a: Record<string, unknown>, hoy = hoyLima()): { borrador: BorradorPedido } | { error: string } {
  const obra = corto(a.obra, 120);
  if (!obra) return { error: "Falta la obra: pregunta para qué obra es." };
  const crudos = Array.isArray(a.items) ? (a.items as Record<string, unknown>[]) : [];
  if (!crudos.length) return { error: "Faltan los materiales: pregunta qué necesita y cuánto." };
  if (crudos.length > MAX_ITEMS) return { error: `Un pedido lleva hasta ${MAX_ITEMS} materiales. Propón dividirlo en dos.` };
  const items: ItemPedido[] = [];
  for (const [n, i] of crudos.entries()) {
    let descripcion = corto(i?.descripcion, 200);
    if (!descripcion) return { error: `El material ${n + 1} no tiene nombre: pregúntalo.` };
    const cantidad = Math.round(numero(i.cantidad) * 1000) / 1000;
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 1_000_000) return { error: `Falta la cantidad de ${descripcion}: pregúntala.` };
    const dicha = norm(i.unidad);
    const unidad = UNIDADES.find((u) => norm(u) === dicha) ?? ALIAS[dicha] ?? "otro";
    // Caja, rollo...: la base no las tiene, van escritas en la descripción para no perderlas.
    if (unidad === "otro" && dicha !== "otro" && !norm(descripcion).includes(dicha)) descripcion = `${descripcion.slice(0, 170)} (${corto(i.unidad, 25)})`;
    const precio = i.precio_estimado == null || i.precio_estimado === "" ? null : Math.round(numero(i.precio_estimado) * 100) / 100;
    if (precio !== null && (!Number.isFinite(precio) || precio < 0)) return { error: `El precio de ${descripcion} no se entiende: pregúntalo o déjalo vacío.` };
    items.push({ descripcion, cantidad, unidad, precio_estimado: precio });
  }
  const necesitaPara = corto(a.necesita_para, 10) || null;
  if (necesitaPara && !fechaReal(necesitaPara)) return { error: "La fecha no se entiende: pregunta para qué día." };
  if (necesitaPara && necesitaPara < hoy) return { error: "Esa fecha ya pasó: pregunta para qué día lo necesita." };
  const nota = corto(a.nota, 500) || null;
  if (nota && /\d{8,}/.test(nota.replace(/\b(?:(?:0?[1-9]|[12]\d|3[01])([/-])(?:0?[1-9]|1[0-2])\1(?:20)?\d{2}|20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b(?![/-])/g, "·").replace(/[\s-]/g, ""))) return { error: "La nota no debe llevar números de cuenta, DNI ni teléfonos. Arma el pedido sin ese número." };
  return { borrador: { obra, titulo: corto(a.titulo, 140) || null, urgente: a.urgente === true, necesitaPara, nota, items } };
}

/** Lo que ya hay en almacén parecido a lo que piden (las mismas palabras, sin tildes). */
export function yaHay(items: readonly ItemPedido[], stock: readonly Record<string, unknown>[]): string[] {
  const palabras = (t: unknown) => norm(t).split(/[^a-z0-9]+/).filter((p) => p.length >= 3 && !["para", "con", "del", "las", "los", "por"].includes(p));
  const avisos = new Set<string>();
  for (const i of items) {
    const a = palabras(i.descripcion);
    for (const s of stock) {
      const hay = Number(s.stock);
      const b = palabras(s.material);
      if (!(hay > 0) || !a.length || !b.length) continue;
      const [menos, mas] = a.length <= b.length ? [a, b] : [b, a];
      if (menos.every((p) => mas.some((q) => q.startsWith(p) || p.startsWith(q)))) avisos.add(`${hay} ${s.unidad ?? ""} de ${s.material}`.replace(/\s+/g, " "));
    }
  }
  return [...avisos].slice(0, 5);
}

export interface ContextoPedido {
  /** Con la sesión de la persona: lee y registra como en la página. */
  db: SupabaseClient;
  /** Con la clave de servicio: sólo para guardar el borrador (whatsapp_team_drafts, 075). */
  admin: SupabaseClient;
  accountId: string;
  userId: string;
}

export function ejecutorPedido(ctx: ContextoPedido) {
  let propuesta: { id: string; borrador: BorradorPedido } | null = null;

  async function proponer(a: Record<string, unknown>) {
    const { data: acceso, error } = await ctx.db.rpc("tecnica_my_access");
    if (error) return { error: "No pude revisar tu permiso ahora. Intenta de nuevo." };
    if (!ROLES.includes(String((acceso as { role?: string } | null)?.role))) {
      return { error: "Su cuenta no puede crear pedidos: sólo el área técnica o gerencia." };
    }
    const r = limpiarPedido(a);
    if ("error" in r) return r;
    // Si el almacén no responde, el pedido se hace igual, pero no se dice que "no hay".
    const { data: almacen, error: sinAlmacen } = await ctx.db.rpc("tecnica_almacen_stock");
    const stock = (almacen as { stock?: Record<string, unknown>[] } | null)?.stock ?? [];
    const hay = sinAlmacen ? [] : yaHay(r.borrador.items, stock);
    const { data: d, error: e2 } = await ctx.admin
      .from("whatsapp_team_drafts")
      .insert({ account_id: ctx.accountId, user_id: ctx.userId, command: { tipo: "pedido", ...r.borrador }, summary: JSON.stringify(r.borrador) })
      .select("id")
      .single();
    if (e2 || !d) return { error: "No pude guardar el borrador. Intenta de nuevo." };
    propuesta = { id: d.id as string, borrador: r.borrador };
    return {
      ok: true,
      borrador_listo: true,
      ...(hay.length ? { ya_hay_en_almacen: hay } : {}),
      ...(sinAlmacen ? { aviso: "No se pudo revisar el almacén." } : {}),
      instruccion: "Dile que revise y toque Sí, guardar.",
    };
  }

  async function ejecutar(nombre: string, argumentos: string): Promise<unknown> {
    if (nombre !== "proponer_pedido") return { error: `Herramienta desconocida: ${nombre}` };
    let a: Record<string, unknown>;
    try {
      a = argumentos ? JSON.parse(argumentos) : {};
    } catch {
      return { error: "Argumentos inválidos." };
    }
    try {
      return await proponer(a);
    } catch (err) {
      console.error("[pedidos]", err);
      return { error: err instanceof Error ? err.message : "No se pudo armar el pedido." };
    }
  }

  return { ejecutar, maneja: (n: string) => n === "proponer_pedido", propuesta: () => propuesta };
}

/** Crea el pedido del borrador con la sesión de la persona (la misma función que la página). */
export async function registrarPedido(db: SupabaseClient, b: BorradorPedido): Promise<string> {
  const { data, error } = await db.rpc("tecnica_pedido_crear", {
    p_obra: b.obra,
    p_titulo: b.titulo,
    p_items: b.items,
    p_urgente: b.urgente,
    p_necesita_para: b.necesitaPara,
    p_project_id: null,
    p_nota: b.nota,
  });
  if (error) throw new Error(error.message);
  return String(data ?? "");
}

/** Qué sigue con el pedido recién creado, según el estado que le puso la base (no se supone). */
export async function pasoSiguiente(db: SupabaseClient, id: string): Promise<string> {
  const hoy = hoyLima();
  try {
    const { data } = await db.rpc("tecnica_pedidos_lista", { p_estado: null, p_desde: hoy, p_hasta: hoy });
    const filas = (Array.isArray(data) ? data : ((data as { pedidos?: unknown[] } | null)?.pedidos ?? [])) as { id?: string; estado?: string }[];
    const estado = filas.find((f) => f.id === id)?.estado;
    if (estado === "pedida") return "Ahora lo revisa la jefa técnica.";
    if (estado === "por_aprobar") return "Ahora lo aprueba gerencia.";
    if (estado === "aprobada") return "Ya quedó aprobado por caja chica.";
  } catch {
    // Sin estado se manda a la página: el pedido ya está guardado.
  }
  return "Mira cómo va en Pedidos, en la página de Técnica.";
}
