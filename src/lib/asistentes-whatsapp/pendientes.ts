// ============================================================
// Lo que Gerencia tiene que hacer hoy, para el mensaje de cada mañana a
// Eric y Leandro (Bryce, 2026-12-27) y para cuando tocan "Ver pendientes".
//
// Cuenta lo mismo que la insignia de la app de Gerencia (use-pendientes.ts de
// gerencia-golden) más las citas del día. Se lee con la sesión de la persona:
// ve sólo lo que ve en su app. Si algo no se pudo leer se dice; nunca se
// cuenta como cero.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { hoyEnLima } from "./texto";

type Fila = Record<string, unknown>;
const DIA_MS = 86_400_000;
const DIAS_SEPARACION = 7;
export const PAGINA_GERENCIA = "https://gerencia-golden.vercel.app/aprobaciones";

export interface Pendiente {
  cuantos: number;
  /** "3 abonos por validar" */
  que: string;
  /** Hasta tres ejemplos, para saber de qué se trata. */
  ejemplos: string[];
  /** Días que lleva esperando el más antiguo. */
  dias: number | null;
}
export interface Dia {
  pendientes: Pendiente[];
  citas: string[];
  /** Lo que no se pudo leer. */
  sinLeer: string[];
}

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
const unir = (...v: unknown[]) => v.filter((x) => typeof x === "string" && x.trim()).join(" · ");
const esperando = (fechas: unknown[], ahora: Date): number | null => {
  const t = fechas.map((f) => Date.parse(String(f))).filter((x) => !Number.isNaN(x));
  return t.length ? Math.max(0, Math.floor((ahora.getTime() - Math.min(...t)) / DIA_MS)) : null;
};

const SOLICITUDES: Record<string, [string, string]> = {
  validacion_abono: ["abono por validar", "abonos por validar"],
  carta_no_adeudo: ["carta de no adeudo por aprobar", "cartas de no adeudo por aprobar"],
  liberacion_lote: ["lote por liberar", "lotes por liberar"],
  promocion: ["promoción por aprobar", "promociones por aprobar"],
  compra_obra: ["compra de obra por aprobar", "compras de obra por aprobar"],
  presupuesto: ["presupuesto por aprobar", "presupuestos por aprobar"],
  modificacion_plan: ["cambio de plan de pagos por aprobar", "cambios de plan de pagos por aprobar"],
};

export async function diaDeGerencia(db: SupabaseClient, userId: string, ahora = new Date()): Promise<Dia> {
  const llamar = async (nombre: string, args: Fila): Promise<unknown> => {
    const { data, error } = await db.rpc(nombre, args);
    if (error) throw new Error(error.message);
    return data;
  };
  const items = (d: unknown, clave = "items") => ((d as Fila | null)?.[clave] ?? []) as Fila[];
  const uno = (filas: Fila[], nombres: [string, string], ejemplo: (f: Fila) => string, fecha: string): Pendiente[] =>
    filas.length
      ? [{
          cuantos: filas.length,
          que: plural(filas.length, ...nombres),
          ejemplos: filas.slice(0, 3).map(ejemplo).filter(Boolean),
          dias: esperando(filas.map((f) => f[fecha]), ahora),
        }]
      : [];

  const fuentes: [string, () => Promise<Pendiente[]>][] = [
    ["solicitudes", async () => {
      const todas: Fila[] = [];
      for (let desde = 0; ; desde += 200) {
        const tanda = items(await llamar("gerencia_solicitudes_lista", { p_estado: "pendiente", p_kind: null, p_limit: 200, p_offset: desde }));
        todas.push(...tanda);
        if (tanda.length < 200) break;
      }
      const conocidas = Object.keys(SOLICITUDES);
      const ejemplo = (f: Fila) => {
        const r = (f.resumen ?? {}) as Fila;
        return unir(r.cliente, r.proyecto, r.unidad) || unir(r.titulo) || unir(f.solicitado_por_nombre);
      };
      return [
        ...conocidas.flatMap((k) => uno(todas.filter((s) => s.kind === k), SOLICITUDES[k], ejemplo, "created_at")),
        ...uno(todas.filter((s) => !conocidas.includes(String(s.kind))), ["solicitud por responder", "solicitudes por responder"], ejemplo, "created_at"),
      ];
    }],
    ["pedidos de Técnica", async () =>
      uno(items(await llamar("tecnica_por_aprobar", {}), "pedidos"), ["pedido de Técnica por aprobar", "pedidos de Técnica por aprobar"],
        (p) => `${unir(p.titulo, p.obra)}${p.urgente ? " (urgente)" : ""}`, "created_at")],
    ["cartas notariales", async () => {
      const d = await llamar("cartas_notariales_lista", { p_estado: "pendiente_firma", p_limit: 200, p_offset: 0 });
      return uno(items(d), ["carta notarial por firmar", "cartas notariales por firmar"], (c) => unir(c.cliente_nombre, c.proyecto, c.unidad), "registrada_at");
    }],
    ["comisiones", async () => {
      const d = (await llamar("comisiones_pagos_lista", { p_anio: Number(hoyEnLima(ahora).slice(0, 4)) })) as Fila | null;
      // Sólo le toca a quien puede aprobarlas; la base lo dice.
      const filas = d?.puede_aprobar === true ? items(d).filter((c) => c.estado === "por_aprobar") : [];
      return uno(filas, ["comisión por aprobar", "comisiones por aprobar"], (c) => unir(c.quien, c.proyecto), "creado");
    }],
    ["publicaciones", async () => {
      const { data, error } = await db.from("marketing_pieces").select("title, scheduled_on").eq("status", "en_revision").order("scheduled_on");
      if (error) throw new Error(error.message);
      return uno((data ?? []) as Fila[], ["publicación por revisar", "publicaciones por revisar"], (p) => unir(p.title), "-");
    }],
    ["separaciones", async () =>
      uno(((await llamar("gh_separaciones_por_vencer", { p_dias: DIAS_SEPARACION })) ?? []) as Fila[],
        [`separación con más de ${DIAS_SEPARACION} días sin inicial`, `separaciones con más de ${DIAS_SEPARACION} días sin inicial`],
        (s) => unir(s.cliente_nombre, s.proyecto, s.lote), "aprobada_el")],
    ["mensajes de otras áreas", async () =>
      uno((((await llamar("area_envios_lista", { p_caja: "recibidos" })) ?? []) as Fila[]).filter((e) => e.estado === "pendiente"),
        ["mensaje de otra área sin responder", "mensajes de otras áreas sin responder"], (e) => unir(e.titulo) || unir(e.asunto), "creado")],
  ];

  const leerCitas = async (): Promise<string[]> => {
    const desde = `${hoyEnLima(ahora)}T05:00:00Z`;
    const { data, error } = await db
      .from("appointments")
      .select("starts_at, kind, status, contacts(name)")
      .eq("user_id", userId)
      .eq("status", "agendada")
      .gte("starts_at", desde)
      .lt("starts_at", new Date(Date.parse(desde) + DIA_MS).toISOString())
      .order("starts_at");
    if (error) throw new Error(error.message);
    return ((data ?? []) as unknown as { starts_at: string; kind: string; contacts: { name: string | null } | null }[]).map((c) => {
      const hora = new Intl.DateTimeFormat("es-PE", { timeZone: "America/Lima", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(c.starts_at));
      return `${hora} ${c.kind}${c.contacts?.name ? ` con ${c.contacts.name}` : ""}`;
    });
  };

  const sinLeer: string[] = [];
  const intentar = async <T>(nombre: string, leer: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await leer();
    } catch (err) {
      console.error(`[pendientes] ${nombre}:`, err);
      sinLeer.push(nombre);
      return [];
    }
  };
  const [grupos, citas] = await Promise.all([Promise.all(fuentes.map(([n, f]) => intentar(n, f))), intentar("citas", leerCitas)]);
  return { pendientes: grupos.flat(), citas, sinLeer };
}

export const totalDelDia = (d: Dia) => d.pendientes.reduce((s, p) => s + p.cuantos, 0);

export function textoDelDia(d: Dia, saludo: string): string {
  const total = totalDelDia(d);
  const l = [saludo];
  if (total) {
    l.push(`Tienes *${plural(total, "cosa por hacer", "cosas por hacer")}*:`, "");
    d.pendientes.forEach((p, i) => {
      l.push(`${i + 1}. *${p.que}*${p.dias ? ` (la espera más larga: ${plural(p.dias, "día", "días")})` : ""}`);
      for (const e of p.ejemplos) l.push(`   - ${e}`);
      if (p.cuantos > p.ejemplos.length && p.ejemplos.length) l.push(`   - y ${p.cuantos - p.ejemplos.length} más`);
    });
  } else if (!d.sinLeer.length) {
    l.push("No tienes nada por aprobar ni por responder.");
  }
  if (d.citas.length) l.push("", "*Tus citas de hoy*:", ...d.citas.map((c) => `- ${c}`));
  if (d.sinLeer.length) l.push("", `⚠️ No pude revisar: ${d.sinLeer.join(", ")}. Míralo en la página.`);
  if (total) l.push("", `Entra a ${PAGINA_GERENCIA} o dímelo aquí, por ejemplo: "aprueba el pedido de Técnica".`);
  return l.join("\n");
}

/** En una línea y sin saltos: las variables de una plantilla no los aceptan. */
export function lineaDelDia(d: Dia, maximo = 300): string {
  const partes = [...d.pendientes.map((p) => p.que), ...(d.citas.length ? [plural(d.citas.length, "cita hoy", "citas hoy")] : [])];
  if (d.sinLeer.length) partes.push(`sin revisar: ${d.sinLeer.join(", ")}`);
  const t = partes.join("; ") || "nada pendiente";
  return t.length <= maximo ? t : `${t.slice(0, maximo - 1)}…`;
}
