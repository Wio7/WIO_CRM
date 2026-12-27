// ============================================================
// Lo que los asistentes de Cobranzas, Marketing y Gerencia pueden HACER por
// WhatsApp, además de consultar (Bryce, 2026-12-27):
//
//   💰 Cobranzas  registrar una gestión o promesa de pago
//   📣 Marketing  crear una tarea, crear una publicación, mover una tarea
//   📊 Gerencia   aprobar o rechazar una solicitud, un pedido de Técnica o
//                 una publicación
//
// Igual que los pagos (cobros.ts): la IA sólo arma el borrador y nada se
// guarda hasta que la persona toca el botón. Se guarda con SU sesión y con
// las mismas funciones y tablas que usa la página, así que la base aplica sus
// reglas (nadie aprueba lo que él mismo pidió, sólo el jefe revisa piezas…).
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { todas, type Area } from "./areas";
import { coincideCliente, coincideLote, coincideProyecto, nombreConEtapa, type UnidadPlan } from "./cobros";

type Datos = Record<string, unknown>;

export const AREAS_CON_ACCIONES = ["cobranzas", "marketing", "gerencia"] as const;
export type AreaConAcciones = (typeof AREAS_CON_ACCIONES)[number];
export const tieneAcciones = (a: Area): a is AreaConAcciones => (AREAS_CON_ACCIONES as readonly string[]).includes(a);

/** Lo que queda en whatsapp_team_drafts.command. */
export interface ComandoAccion {
  tipo: "accion";
  area: AreaConAcciones;
  que: "gestion" | "tarea" | "publicacion" | "avance" | "decision";
  datos: Datos;
}
/** Lo que ve la persona: el título, las líneas y cómo se llama en una frase. */
export interface ResumenAccion {
  titulo: string;
  lineas: string[];
  linea: string;
  boton: string;
}
export interface PropuestaAccion {
  id: string;
  resumen: ResumenAccion;
}

export const textoDeAccion = (r: ResumenAccion) => [`*${r.titulo}*`, ...r.lineas].join("\n");

const hoyLima = (ahora = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(ahora);
const ddmm = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const norm = (t: unknown) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
const texto = (v: unknown, max = 1000) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const dinero = (moneda: unknown, n: number) =>
  `${moneda === "USD" ? "US$" : "S/"} ${n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Una fecha que existe de verdad (el 31 de febrero no). */
const fecha = (v: unknown): string | null => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
};

/** Un error que la persona puede resolver: se le dice tal cual. */
class Falta extends Error {}

// ------------------------------------------------------------ Cobranzas

const CANALES: Record<string, string> = { llamada: "Llamada", whatsapp: "WhatsApp", visita: "Visita", correo: "Correo", otro: "Otro" };
/** Los mismos de la página. "Pase a legal" no va: tiene su propio botón, que avisa a Legal. */
const RESULTADOS: Record<string, string> = {
  contactado: "Contactado",
  promesa: "Prometió pagar",
  pago: "Dice que ya pagó",
  no_contesta: "No contesta",
  rehusa: "Se niega a pagar",
  numero_errado: "Número errado",
  ultimatum: "Ultimátum enviado",
};

interface PlanCliente {
  id: string;
  contact_id: string | null;
  currency: string | null;
  notes: string | null;
  contact: { name: string | null } | null;
  unit: (UnidadPlan & { project: { name: string | null } | null }) | null;
}

const loteDe = (u: UnidadPlan | null) =>
  u ? [u.manzana ? `Mz ${String(u.manzana).replace(/^mz\s*/i, "")}` : null, u.lote_number != null ? `Lt ${u.lote_number}` : u.code].filter(Boolean).join(" ") : "";
const dondeEs = (p: PlanCliente) => [nombreConEtapa(p.unit?.project?.name, p.notes), loteDe(p.unit)].filter(Boolean).join(" ");

async function gestion(db: SupabaseClient, a: Datos): Promise<{ datos: Datos; resumen: ResumenAccion }> {
  if (![a.cliente, a.proyecto, a.manzana, a.lote].some((v) => norm(v))) throw new Falta("Falta el cliente, o el proyecto con manzana y lote.");
  const resultado = String(a.resultado ?? "");
  if (!(resultado in RESULTADOS)) throw new Falta("Falta el resultado de la gestión.");
  const canal = String(a.canal ?? "");
  if (!(canal in CANALES)) throw new Falta("Falta por dónde fue: llamada, WhatsApp, visita o correo.");

  const promesa = resultado === "promesa";
  const dia = fecha(a.fecha_promesa);
  if (promesa && !dia) throw new Falta("Falta la fecha en que prometió pagar.");
  if (promesa && dia! < hoyLima()) throw new Falta("La fecha de la promesa no puede ser pasada.");
  const monto = promesa && a.monto_promesa != null ? Number(a.monto_promesa) : null;
  if (monto !== null && (!Number.isFinite(monto) || monto <= 0 || monto >= 1e10)) throw new Falta("El monto prometido no es válido.");

  const planes = (
    await todas<PlanCliente>((d, h) =>
      db
        .from("payment_plans")
        .select("id, contact_id, currency, notes, contact:contacts(name), unit:real_estate_units(manzana, lote_number, code, project:real_estate_projects(name))")
        .not("status", "in", "(cancelado,pagado)")
        .order("id")
        .range(d, h),
    )
  ).filter(
    (p) =>
      p.contact_id &&
      coincideCliente(p.contact?.name, a.cliente) &&
      coincideProyecto(nombreConEtapa(p.unit?.project?.name, p.notes), a.proyecto) &&
      coincideLote(p.unit, a.manzana, a.lote),
  );
  const clientes = new Set(planes.map((p) => p.contact_id));
  if (!clientes.size) throw new Falta("No encontré un cliente con plan de pagos con esos datos. Que revise el nombre o el lote.");
  if (clientes.size > 1) {
    const ejemplos = planes.slice(0, 8).map((p) => `${p.contact?.name} (${dondeEs(p)})`);
    throw new Falta(`Hay ${clientes.size} clientes con esos datos: pregunta cuál es. ${ejemplos.join("; ")}`);
  }
  const p = planes[0];
  const cliente = p.contact?.name ?? "Cliente";
  const nota = texto(a.nota);
  return {
    datos: {
      contact_id: p.contact_id,
      channel: canal,
      result: resultado,
      promise_date: promesa ? dia : null,
      promise_amount: monto === null ? null : Math.round(monto * 100) / 100,
      note: nota,
    },
    resumen: {
      titulo: "Gestión para registrar",
      lineas: [
        `Cliente: ${cliente}`,
        `Lote: ${[...new Set(planes.map(dondeEs))].join(", ")}`,
        `${CANALES[canal]}: *${RESULTADOS[resultado]}*`,
        ...(promesa ? [`Pagará el ${ddmm(dia!)}${monto !== null ? `: ${dinero(p.currency, monto)}` : ""}`] : []),
        ...(nota ? [`Nota: ${nota}`] : []),
      ],
      linea: `gestión de ${cliente}: ${RESULTADOS[resultado]}${promesa ? ` para el ${ddmm(dia!)}` : ""}`,
      boton: "✅ Sí, guardar",
    },
  };
}

// ------------------------------------------------------------ Marketing

const TIPOS_TAREA: Record<string, string> = { grabar: "Grabar", editar: "Editar", diseno: "Diseño", cotizar: "Cotizar", otro: "Otro" };
const REDES: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", whatsapp: "WhatsApp" };
/** Los formatos de cada red, como en la página. */
const FORMATOS = ["post", "carrusel", "reel", "historia", "video", "estado", "difusion"] as const;
const ESTADOS_TAREA: Record<string, string> = { por_hacer: "Por hacer", en_curso: "En curso", listo: "Listo" };

interface AccesoMarketing {
  role: string | null;
  projects: { id: string; name: string }[];
  team: { userId: string; name: string }[];
}

async function accesoMarketing(db: SupabaseClient): Promise<AccesoMarketing> {
  const { data, error } = await db.rpc("marketing_my_access");
  if (error) throw new Error(error.message);
  const x = (data ?? {}) as Partial<AccesoMarketing>;
  if (!x.role) throw new Falta("Su cuenta no tiene acceso a Golden Marketing.");
  return { role: x.role, projects: x.projects ?? [], team: x.team ?? [] };
}

/** Uno solo, o se pregunta: nunca se asigna a la persona o al proyecto equivocado. */
function elegir<T extends { name: string }>(lista: readonly T[], quiere: unknown, que: string, coincide: (n: string, q: unknown) => boolean): T | null {
  if (!norm(quiere)) return null;
  const exacto = lista.filter((x) => norm(x.name) === norm(quiere));
  const hay = exacto.length ? exacto : lista.filter((x) => coincide(x.name, quiere));
  if (hay.length === 1) return hay[0];
  throw new Falta(`${hay.length ? `Hay más de un ${que} así` : `No encontré ese ${que}`}. Opciones: ${(hay.length ? hay : lista).map((x) => x.name).join(", ")}.`);
}

function titulo(v: unknown): string {
  const t = texto(v);
  if (!t) throw new Falta("Falta el título.");
  if (t.length > 140) throw new Falta("El título pasa de 140 letras: acórtalo.");
  return t;
}
function diaDesdeHoy(v: unknown, obligatoria: boolean): string | null {
  if (v == null || v === "") {
    if (obligatoria) throw new Falta("Falta la fecha.");
    return null;
  }
  const f = fecha(v);
  if (!f) throw new Falta("La fecha no es válida.");
  if (f < hoyLima()) throw new Falta("La fecha ya pasó: pregunta cuál es.");
  return f;
}

async function tarea(db: SupabaseClient, a: Datos) {
  const t = titulo(a.titulo);
  const vence = diaDesdeHoy(a.fecha, false);
  const kind = String(a.tipo ?? "") in TIPOS_TAREA ? String(a.tipo) : "otro";
  const quien = elegir((await accesoMarketing(db)).team, a.responsable, "responsable", coincideCliente);
  const notas = texto(a.notas);
  return {
    datos: { title: t, kind, assignee: quien?.userId ?? null, due_on: vence, notes: notas },
    resumen: {
      titulo: "Tarea de Marketing",
      lineas: [
        `Tarea: ${t}`,
        `Tipo: ${TIPOS_TAREA[kind]}`,
        `Responsable: ${quien?.name ?? "sin asignar"}`,
        `Para: ${vence ? ddmm(vence) : "sin fecha"}`,
        ...(notas ? [`Notas: ${notas}`] : []),
      ],
      linea: `tarea "${t}"`,
      boton: "✅ Sí, crear",
    },
  };
}

async function publicacion(db: SupabaseClient, a: Datos) {
  const t = titulo(a.titulo);
  const red = String(a.red ?? "");
  if (!(red in REDES)) throw new Falta("Falta la red: Instagram, Facebook, TikTok o WhatsApp.");
  const cuando = diaDesdeHoy(a.fecha, true)!;
  const formato = (FORMATOS as readonly string[]).includes(String(a.formato)) ? String(a.formato) : null;
  const acceso = await accesoMarketing(db);
  const quien = elegir(acceso.team, a.responsable, "responsable", coincideCliente);
  const proyecto = elegir(acceso.projects, a.proyecto, "proyecto", coincideProyecto);
  const copy = texto(a.texto, 5000);
  if (copy && copy.length > 2200) throw new Falta("El texto de la publicación pasa de 2200 letras: acórtalo.");
  return {
    datos: { title: t, network: red, format: formato, project_id: proyecto?.id ?? null, scheduled_on: cuando, caption: copy, assignee: quien?.userId ?? null },
    resumen: {
      titulo: "Publicación para el calendario",
      lineas: [
        `Título: ${t}`,
        `Red: ${REDES[red]}${formato ? ` · ${formato}` : ""}`,
        `Fecha: ${ddmm(cuando)}`,
        `Proyecto: ${proyecto?.name ?? "ninguno"}`,
        `Responsable: ${quien?.name ?? "sin asignar"}`,
        ...(copy ? [`Texto: ${copy.length > 400 ? `${copy.slice(0, 400)}…` : copy}`] : []),
        "Entra como borrador, sin foto ni video: eso se sube en la página.",
      ],
      linea: `publicación "${t}" del ${ddmm(cuando)}`,
      boton: "✅ Sí, crear",
    },
  };
}

async function avance(db: SupabaseClient, a: Datos) {
  const estado = String(a.estado ?? "");
  if (!(estado in ESTADOS_TAREA)) throw new Falta("Falta el estado: por hacer, en curso o listo.");
  if (!norm(a.tarea)) throw new Falta("Falta decir cuál tarea.");
  const { data, error } = await db
    .from("marketing_tasks")
    .select("id, title, status, due_on")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  const filas = ((data ?? []) as { id: string; title: string; status: string; due_on: string | null }[]).map((f) => ({ ...f, name: f.title }));
  const abiertas = filas.filter((f) => f.status !== estado);
  const t = elegir(abiertas.filter((f) => coincideCliente(f.name, a.tarea)), a.tarea, "tarea", coincideCliente)!;
  return {
    datos: { id: t.id, de: t.status, status: estado },
    resumen: {
      titulo: "Mover tarea",
      lineas: [`Tarea: ${t.title}`, ...(t.due_on ? [`Para: ${ddmm(t.due_on)}`] : []), `${ESTADOS_TAREA[t.status] ?? t.status} → *${ESTADOS_TAREA[estado]}*`],
      linea: `tarea "${t.title}" a ${ESTADOS_TAREA[estado]}`,
      boton: "✅ Sí, mover",
    },
  };
}

// ------------------------------------------------------------ Gerencia

const NOMBRE_SOLICITUD: Record<string, string> = {
  validacion_abono: "Abono por validar",
  carta_no_adeudo: "Carta de no adeudo",
  promocion: "Promoción",
  compra_obra: "Compra de obra",
  presupuesto: "Presupuesto",
  liberacion_lote: "Liberar lote",
  modificacion_plan: "Cambio de plan de pagos",
  otro: "Otra solicitud",
};
export type TipoDecision = "solicitud" | "pedido_tecnica" | "publicacion";

/** Los campos sueltos de una solicitud, todos: quien aprueba tiene que ver lo mismo que en la página. */
export function lineasDelResumen(resumen: unknown): string[] {
  if (!resumen || typeof resumen !== "object" || Array.isArray(resumen)) return [];
  const r = resumen as Datos;
  const lineas: string[] = [];
  for (const [clave, valor] of Object.entries(r)) {
    if (valor === null || valor === "" || clave === "moneda" || /(^|_)id$/.test(clave)) continue;
    const nombre = clave.replace(/_centimos$/, "").replace(/_/g, " ");
    const etiqueta = nombre.charAt(0).toUpperCase() + nombre.slice(1);
    if (clave.endsWith("_centimos") && Number.isFinite(Number(valor))) lineas.push(`${etiqueta}: ${dinero(r.moneda, Number(valor) / 100)}`);
    else if (typeof valor === "boolean") lineas.push(`${etiqueta}: ${valor ? "sí" : "no"}`);
    else if (typeof valor === "object") lineas.push(`${etiqueta}: ${JSON.stringify(valor)}`);
    else lineas.push(`${etiqueta}: ${/^\d{4}-\d{2}-\d{2}$/.test(String(valor)) ? ddmm(String(valor)) : valor}`);
  }
  return lineas;
}

/** Cómo está HOY lo que se va a decidir. Se lee al armar el borrador y otra vez al tocar el botón. */
async function loPendiente(db: SupabaseClient, tipo: TipoDecision, id: string): Promise<{ que: string; lineas: string[]; aviso: string | null }> {
  if (tipo === "solicitud") {
    for (let offset = 0; ; offset += 200) {
      const { data, error } = await db.rpc("gerencia_solicitudes_lista", { p_estado: "pendiente", p_kind: null, p_limit: 200, p_offset: offset });
      if (error) throw new Error(error.message);
      const items = ((data as { items?: Datos[] } | null)?.items ?? []) as Datos[];
      const s = items.find((x) => x.id === id);
      if (s) {
        const que = NOMBRE_SOLICITUD[String(s.kind)] ?? "Solicitud";
        return {
          que,
          lineas: [...lineasDelResumen(s.resumen), `Pide: ${s.solicitado_por_nombre ?? s.solicitado_area ?? "—"}`, ...(texto(s.nota) ? [`Nota: ${s.nota}`] : [])],
          aviso: s.kind === "liberacion_lote" ? "Al aprobar, el lote queda libre en el catálogo." : null,
        };
      }
      if (items.length < 200) break;
    }
  } else if (tipo === "pedido_tecnica") {
    const { data, error } = await db.rpc("tecnica_por_aprobar");
    if (error) throw new Error(error.message);
    const s = ((data as { pedidos?: Datos[] } | null)?.pedidos ?? []).find((x) => x.id === id);
    if (s) {
      const items = (Array.isArray(s.items) ? s.items : []) as Datos[];
      return {
        que: `Pedido de Técnica N.° ${s.numero}`,
        lineas: [
          `${s.titulo ?? "Pedido"}${s.urgente ? " (URGENTE)" : ""}`,
          `Obra: ${s.obra ?? s.project_nombre ?? "—"}`,
          ...items.map((i) => `- ${i.cantidad} ${i.unidad ?? ""} ${i.descripcion}`.replace(/\s+/g, " ")),
          `Estimado: ${s.monto_estimado == null ? "sin monto" : dinero("PEN", Number(s.monto_estimado))}`,
          `Pide: ${s.solicitante ?? "—"}`,
          ...(texto(s.nota) ? [`Nota: ${s.nota}`] : []),
        ],
        aviso: null,
      };
    }
  } else {
    const { data, error } = await db
      .from("marketing_pieces")
      .select("id, title, network, format, scheduled_on, caption, status, media_path")
      .eq("id", id)
      .eq("status", "en_revision")
      .maybeSingle();
    if (error) throw new Error(error.message);
    const p = data as Datos | null;
    if (p) {
      return {
        que: "Publicación en revisión",
        lineas: [
          String(p.title),
          `${REDES[String(p.network)] ?? p.network}${p.format ? ` · ${p.format}` : ""} para el ${ddmm(String(p.scheduled_on))}`,
          ...(texto(p.caption) ? [`Texto: ${p.caption}`] : []),
        ],
        aviso: p.media_path ? "Tiene foto o video: míralo en la página antes de aprobar." : "No tiene foto ni video.",
      };
    }
  }
  throw new Falta("Eso ya no está pendiente, o el id no es el que trajo la lista. Búscalo de nuevo.");
}

const LIMITE_BOTONES = 1024;

async function decision(db: SupabaseClient, a: Datos) {
  const tipo = String(a.tipo ?? "") as TipoDecision;
  if (!["solicitud", "pedido_tecnica", "publicacion"].includes(tipo)) throw new Falta("Falta saber qué se decide.");
  if (typeof a.aprobar !== "boolean") throw new Falta("Falta saber si aprueba o rechaza.");
  const motivo = texto(a.motivo, 500);
  if (!a.aprobar && (!motivo || motivo.length < 3)) throw new Falta("Para rechazar hace falta el motivo: pregúntalo.");
  const id = String(a.id ?? "");
  const hoy = await loPendiente(db, tipo, id);
  const verbo = a.aprobar ? "Aprobar" : tipo === "publicacion" ? "Devolver" : "Rechazar";
  const resumen: ResumenAccion = {
    titulo: `${verbo}: ${hoy.que}`,
    lineas: [...hoy.lineas, ...(motivo && !(a.aprobar && tipo === "pedido_tecnica") ? [`${a.aprobar ? "Tu nota" : "Motivo"}: ${motivo}`] : []), ...(a.aprobar && hoy.aviso ? [`⚠️ ${hoy.aviso}`] : [])],
    linea: `${verbo.toLowerCase()} ${hoy.que.toLowerCase()} (${hoy.lineas[0] ?? ""})`,
    boton: a.aprobar ? "✅ Sí, aprobar" : `✅ Sí, ${verbo.toLowerCase()}`,
  };
  // Nadie aprueba algo que WhatsApp le mostró cortado.
  if (textoDeAccion(resumen).length > LIMITE_BOTONES) {
    throw new Falta("Es muy largo para verlo completo en WhatsApp: que lo revise y lo decida en la página de Gerencia, en Aprobar.");
  }
  return { datos: { tipo, id, aprobar: a.aprobar, motivo, visto: hoy.lineas.join("\n") }, resumen };
}

// ------------------------------------------------------------ herramientas

const herramienta = (name: string, description: string, properties: Datos, required: string[]) => ({
  type: "function" as const,
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } as Record<string, unknown> },
});
const s = (description: string) => ({ type: "string", description });
const uno = (valores: Record<string, string>, description: string) => ({ type: "string", enum: Object.keys(valores), description });

const HERRAMIENTAS: Record<AreaConAcciones, ReturnType<typeof herramienta>[]> = {
  cobranzas: [
    herramienta(
      "proponer_gestion",
      "Arma el borrador de una gestión de cobranza (llamada, visita, WhatsApp) o una promesa de pago, para que la persona la confirme con el botón. No guarda nada por sí sola.",
      {
        cliente: s("Nombre o apellido del cliente."),
        proyecto: s("Proyecto o etapa."),
        manzana: s("Manzana, por ejemplo C."),
        lote: s("Número de lote."),
        canal: uno(CANALES, "Por dónde fue la gestión. Si no lo dijo, pregúntalo."),
        resultado: uno(RESULTADOS, "Qué pasó. 'promesa' = prometió pagar; 'pago' = dice que ya pagó."),
        fecha_promesa: s("AAAA-MM-DD, sólo si prometió pagar."),
        monto_promesa: { type: "number", description: "Monto que prometió, sólo si lo dijo." },
        nota: s("Lo que contó la persona, sin agregar nada."),
      },
      ["canal", "resultado"],
    ),
  ],
  marketing: [
    herramienta(
      "proponer_tarea",
      "Arma el borrador de una tarea nueva del equipo de Marketing. No guarda nada por sí sola.",
      {
        titulo: s("Qué hay que hacer, corto."),
        tipo: uno(TIPOS_TAREA, "Tipo de tarea."),
        responsable: s("Nombre de quien la hace, si lo dijo."),
        fecha: s("AAAA-MM-DD, para cuándo, si lo dijo."),
        notas: s("Detalles que dijo la persona."),
      },
      ["titulo"],
    ),
    herramienta(
      "proponer_publicacion",
      "Arma el borrador de una publicación nueva en el calendario de Marketing. No guarda ni publica nada por sí sola.",
      {
        titulo: s("Título corto."),
        red: uno(REDES, "Red social."),
        formato: { type: "string", enum: [...FORMATOS] },
        fecha: s("AAAA-MM-DD, el día en que sale."),
        proyecto: s("Proyecto, si lo dijo."),
        texto: s("El texto de la publicación, si lo dictó."),
        responsable: s("Nombre de quien la hace, si lo dijo."),
      },
      ["titulo", "red", "fecha"],
    ),
    herramienta(
      "proponer_avance_tarea",
      "Arma el cambio de estado de una tarea que ya existe (por hacer, en curso, listo). No guarda nada por sí sola.",
      { tarea: s("Palabras del título de la tarea."), estado: uno(ESTADOS_TAREA, "El estado nuevo.") },
      ["tarea", "estado"],
    ),
  ],
  gerencia: [
    herramienta(
      "proponer_decision",
      "Arma la aprobación o el rechazo de UNA cosa pendiente, para que la persona la confirme con el botón. No decide nada por sí sola.",
      {
        tipo: {
          type: "string",
          enum: ["solicitud", "pedido_tecnica", "publicacion"],
          description: "solicitud = de la lista `por_aprobar`; pedido_tecnica = de `tecnica_por_aprobar`; publicacion = de `calendario_marketing` con estado en_revision.",
        },
        id: s("El id que trajo la lista, tal cual."),
        aprobar: { type: "boolean", description: "true = aprobar, false = rechazar o devolver." },
        motivo: s("Obligatorio al rechazar. Lo que dijo la persona, sin inventar."),
      },
      ["tipo", "id", "aprobar"],
    ),
  ],
};
export const herramientasDeAcciones = (area: AreaConAcciones) => HERRAMIENTAS[area];

const CIERRE = [
  "- Si falta un dato, pregúntalo en una línea. Nunca inventes nombres, fechas ni montos.",
  "- Si la herramienta da error, dile a la persona qué falta.",
  "- Después de proponer, di sólo que revise y toque el botón: un 'sí' escrito NO guarda nada. Va una cosa a la vez.",
];
const INSTRUCCIONES: Record<AreaConAcciones, string[]> = {
  cobranzas: [
    "Gestiones y promesas (EXCEPCIÓN a 'sólo se consulta'): si cuenta que llamó, visitó o escribió a un cliente, usa `proponer_gestion`.",
    "- 'Prometió pagar el viernes' es resultado promesa con su fecha.",
    ...CIERRE,
  ],
  marketing: [
    "Tareas y publicaciones (EXCEPCIÓN a 'sólo se consulta'): con `proponer_tarea`, `proponer_publicacion` y `proponer_avance_tarea` sí se crean y se mueven.",
    "- La foto o el video, enviar a revisión y aprobar se hacen en la página.",
    ...CIERRE,
  ],
  gerencia: [
    "Aprobaciones (EXCEPCIÓN a 'sólo se consulta'): si pide aprobar o rechazar algo, búscalo primero en `por_aprobar`, `tecnica_por_aprobar` o `calendario_marketing` y usa `proponer_decision` con su id.",
    "- Si hay más de uno que encaja, pregunta cuál. Nunca propongas aprobar algo que la persona no pidió.",
    "- Las cartas notariales y las comisiones se aprueban en la página.",
    ...CIERRE,
  ],
};
export const instruccionesDeAcciones = (area: AreaConAcciones) => INSTRUCCIONES[area].join("\n");

const ARMAR: Record<string, { area: AreaConAcciones; que: ComandoAccion["que"]; armar: (db: SupabaseClient, a: Datos) => Promise<{ datos: Datos; resumen: ResumenAccion }> }> = {
  proponer_gestion: { area: "cobranzas", que: "gestion", armar: gestion },
  proponer_tarea: { area: "marketing", que: "tarea", armar: tarea },
  proponer_publicacion: { area: "marketing", que: "publicacion", armar: publicacion },
  proponer_avance_tarea: { area: "marketing", que: "avance", armar: avance },
  proponer_decision: { area: "gerencia", que: "decision", armar: decision },
};

export function ejecutorAcciones(ctx: { db: SupabaseClient; admin: SupabaseClient; accountId: string; userId: string; area: AreaConAcciones }) {
  let propuesta: PropuestaAccion | null = null;
  const maneja = (n: string) => ARMAR[n]?.area === ctx.area;
  async function ejecutar(nombre: string, argumentos: string): Promise<unknown> {
    if (!maneja(nombre)) return { error: `Herramienta desconocida: ${nombre}` };
    if (propuesta) return { error: "Ya hay un borrador esperando el botón. Va una cosa a la vez: dile que decida ese primero." };
    try {
      const { que, armar } = ARMAR[nombre];
      const { datos, resumen } = await armar(ctx.db, argumentos ? JSON.parse(argumentos) : {});
      const command: ComandoAccion = { tipo: "accion", area: ctx.area, que, datos };
      const { data, error } = await ctx.admin
        .from("whatsapp_team_drafts")
        .insert({ account_id: ctx.accountId, user_id: ctx.userId, command, summary: JSON.stringify(resumen) })
        .select("id")
        .single();
      if (error || !data) return { error: "No pude guardar el borrador. Intenta de nuevo." };
      propuesta = { id: data.id as string, resumen };
      return { ok: true, borrador_listo: true, borrador: resumen.lineas, instruccion: "Dile que revise y toque el botón." };
    } catch (err) {
      if (err instanceof SyntaxError) return { error: "Argumentos inválidos." };
      if (!(err instanceof Falta)) console.error(`[acciones] ${nombre}:`, err);
      return { error: err instanceof Error ? err.message : "No se pudo armar." };
    }
  }
  return { ejecutar, maneja, propuesta: () => propuesta };
}

/**
 * Guarda lo que la persona confirmó, con su sesión. Lo nuevo lleva el id del
 * borrador: si un toque se repite, la base no lo crea dos veces.
 */
export async function hacerAccion(db: SupabaseClient, borradorId: string, accountId: string, c: ComandoAccion): Promise<string> {
  const crear = async (tabla: string) => {
    const { error } = await db.from(tabla).insert({ id: borradorId, account_id: accountId, ...c.datos });
    if (error && error.code !== "23505") throw new Error(error.message);
  };
  if (c.que === "gestion") {
    await crear("collection_actions");
    return "Quedó registrada en Gestiones, en la ficha del cliente.";
  }
  if (c.que === "tarea") {
    await crear("marketing_tasks");
    return "Ya está en Tareas de Golden Marketing.";
  }
  if (c.que === "publicacion") {
    await crear("marketing_pieces");
    return "Ya está en el calendario como borrador. Sube la foto o el video en la página.";
  }
  if (c.que === "avance") {
    // Sólo si sigue como la vio: si alguien la movió antes, no se pisa.
    const { data, error } = await db.from("marketing_tasks").update({ status: c.datos.status }).eq("id", c.datos.id).eq("status", c.datos.de).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("La tarea cambió desde ese borrador. Pídemelo de nuevo.");
    return "Ya se ve en Tareas de Golden Marketing.";
  }
  const { tipo, id, aprobar, motivo, visto } = c.datos as { tipo: TipoDecision; id: string; aprobar: boolean; motivo: string | null; visto: string };
  const ahora = await loPendiente(db, tipo, id);
  if (ahora.lineas.join("\n") !== visto) throw new Error("Cambió desde ese borrador. Pídemelo de nuevo para ver cómo está ahora.");
  const { error } =
    tipo === "solicitud"
      ? await db.rpc("gerencia_solicitud_resolver", { p_id: id, p_aprobar: aprobar, p_nota: motivo })
      : tipo === "publicacion"
        ? await db.rpc("marketing_review_piece", { p_piece: id, p_approve: aprobar, p_note: motivo })
        : aprobar
          ? await db.rpc("tecnica_pedido_aprobar", { p_id: id })
          : await db.rpc("tecnica_pedido_rechazar", { p_id: id, p_motivo: motivo });
  if (error) throw new Error(error.message);
  return "Quien lo pidió ya lo ve en su app.";
}
