import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Base en memoria: igualdad, >=, orden y update condicionado que devuelve las filas tocadas.
type Fila = Record<string, unknown>;
const tablas: Record<string, Fila[]> = {};
let reloj = 0;

function consulta(tabla: string) {
  const filtros: ((f: Fila) => boolean)[] = [];
  let op: "select" | "update" = "select";
  let cambios: Fila = {};
  let orden: string | null = null;
  const correr = () => {
    const filas = (tablas[tabla] ??= []).filter((f) => filtros.every((p) => p(f)));
    if (op === "update") filas.forEach((f) => Object.assign(f, cambios));
    if (orden) filas.sort((a, b) => String(b[orden!]).localeCompare(String(a[orden!])));
    return filas;
  };
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => (filtros.push((f) => f[k] === v), q),
    gte: (k: string, v: string) => (filtros.push((f) => String(f[k] ?? "") >= v), q),
    order: (k: string) => ((orden = k), q),
    limit: () => q,
    update: (c: Fila) => ((op = "update"), (cambios = c), q),
    insert: (fila: Fila) => {
      const nueva = { id: crypto.randomUUID(), status: "pending", created_at: new Date(Date.now() + ++reloj).toISOString(), ...fila };
      (tablas[tabla] ??= []).push(nueva);
      return {
        select: () => ({ single: async () => ({ data: nueva, error: null }) }),
        then: (r: (v: unknown) => void) => r({ error: null }),
      };
    },
    upsert: async (fila: Fila) => {
      const previa = (tablas[tabla] ??= []).find((f) => f.user_id === fila.user_id);
      if (previa) Object.assign(previa, fila);
      else tablas[tabla].push({ ...fila });
      return { error: null };
    },
    maybeSingle: async () => ({ data: correr()[0] ?? null, error: null }),
    then: (r: (v: unknown) => void) => r({ data: correr(), error: null }),
  };
  return q;
}

const PAULA = "00000000-0000-0000-0000-000000000007";
const GOLDEN = "00000000-0000-0000-0000-000000000011";
const rpc = vi.fn(async (n: string) =>
  n === "whatsapp_team_member" ? { data: [{ user_id: PAULA, name: "Paula" }], error: null } : { data: null, error: { message: "sin caja" } },
);
vi.mock("@/lib/flows/admin-client", () => ({ supabaseAdmin: () => ({ from: consulta, rpc }) }));
const sendTextMessage = vi.fn(async (_a: { text: string }) => ({ messageId: "x" }));
const sendInteractiveButtons = vi.fn(async (_a: { bodyText: string; buttons: { id: string; title: string }[] }) => ({ messageId: "x" }));
const sendDocumentFile = vi.fn(async (_a: { filename: string; file: Buffer; mimeType: string }) => ({ messageId: "x" }));
vi.mock("@/lib/whatsapp/meta-api", () => ({ sendTextMessage, sendInteractiveButtons, sendInteractiveList: vi.fn(), sendDocumentFile }));
vi.mock("@/lib/ai/transcribir", () => ({ transcribirAudioDeWhatsApp: vi.fn() }));
type Opciones = { sistema: string; ejecutar: (n: string, a: string) => Promise<unknown> };
const conversar = vi.fn<(o: Opciones) => Promise<string>>();
vi.mock("@/lib/assistant/run", () => ({ conversar, responder: vi.fn(), ErrorAsistente: class extends Error {} }));
const foto = { summary: { pendingReservations: 0, approvedReservations: 0, activeDossiers: 0, totalContracts: 0 } };
vi.mock("./sesion", () => ({
  clienteDeLaPersona: async () => ({ from: consulta, rpc: async () => ({ data: foto, error: null }) }),
  tokenDeLaPersona: async () => "token-de-paula",
}));

const { atenderEquipo } = await import("./equipo");
const { esOtraOperacion, HERRAMIENTAS_DOCUMENTOS } = await import("./documentos-legal");
const { __resetRateLimitForTests } = await import("@/lib/rate-limit");

// Golden Legal simulado: junta la entrada como el de verdad (un nivel basta aquí).
const pedidos: { tipo: string; accion: string; entrada: Fila; cambios: Fila; huella?: string }[] = [];
let legal: (p: (typeof pedidos)[number]) => { status?: number; j: Fila };
const listo = (p: (typeof pedidos)[number]) => {
  const entrada = { ...p.entrada, ...p.cambios };
  return {
    j: {
      estado: "listo", entrada, huella: JSON.stringify(entrada), nombre: "Contrato X.docx", mime: "application/docx",
      resumen: ["Comprador: ANA", "Colinas II"], avisos: [], archivo: Buffer.from("word").toString("base64"), registro: null,
    },
  };
};

let n = 0;
const escribe = (m: Fila) =>
  atenderEquipo({ mensaje: { id: `w${++n}`, from: "51969592121", type: "text", ...m } as never, accountId: GOLDEN, phoneNumberId: "pn", accessToken: "tok" });
const toca = (id: string) => escribe({ type: "interactive", interactive: { button_reply: { id, title: id } } });
/** Un mensaje en el que la IA llama a una herramienta. */
async function pide(herramienta: string, args: Fila): Promise<unknown> {
  let dato: unknown;
  conversar.mockImplementationOnce(async (o) => ((dato = await o.ejecutar(herramienta, JSON.stringify(args))), "Revísalo."));
  await escribe({ text: { body: "hazme el documento" } });
  return dato;
}
const boton = (accion: string) => sendInteractiveButtons.mock.calls.at(-1)![0].buttons.find((b) => b.id.startsWith(`doc:${accion}:`))!.id;
const borradores = () => tablas.whatsapp_team_drafts ?? [];
const ultimo = () => sendTextMessage.mock.calls.at(-1)![0].text;
const cuantos = (accion: string) => pedidos.filter((p) => p.accion === accion).length;

beforeEach(() => {
  for (const k of Object.keys(tablas)) delete tablas[k];
  vi.clearAllMocks();
  conversar.mockReset();
  pedidos.length = 0;
  __resetRateLimitForTests();
  tablas.legal_enabled_accounts = [{ account_id: GOLDEN }];
  tablas.profiles = [{ account_id: GOLDEN, user_id: PAULA, area: "legal" }];
  tablas.whatsapp_team_phones = [{ account_id: GOLDEN, phone: "969592121" }];
  tablas.whatsapp_team_sessions = [
    { account_id: GOLDEN, user_id: PAULA, mode: "legal", last_inbound_at: new Date().toISOString(), session_started_at: new Date(Date.now() - 1000).toISOString(), pending_question: null },
  ];
  legal = listo;
  vi.stubGlobal("fetch", vi.fn(async (_u: string, o: { body: string; headers: Record<string, string> }) => {
    expect(o.headers.Authorization).toBe("Bearer token-de-paula");
    const p = JSON.parse(o.body);
    pedidos.push(p);
    const r = legal(p);
    return new Response(JSON.stringify(r.j), { status: r.status ?? 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const ANA = { continuar: false, datos: { titular: { nombre: "Ana Ruiz", documento: "40000001" }, lote: { lote: "12" } } };

describe("documentos de Legal por WhatsApp", () => {
  it("si faltan datos los devuelve, guarda lo dicho y no muestra botones", async () => {
    legal = (p) => ({ j: { estado: "faltan", entrada: p.cambios, faltantes: ["Precio de venta"], avisos: [] } });
    expect(await pide("borrador_contrato", ANA)).toMatchObject({ listo: false, faltan: ["Precio de venta"] });
    expect(sendDocumentFile).not.toHaveBeenCalled();
    expect(sendInteractiveButtons).not.toHaveBeenCalled();
    legal = listo;
    await pide("borrador_contrato", { continuar: true, form: { fecha: "2026-12-26" } });
    expect(pedidos.at(-1)!.entrada).toEqual({ datos: ANA.datos });
    expect(conversar.mock.calls.at(-1)![0].sistema).toContain("Ana Ruiz");
  });

  it("listo: manda el archivo como BORRADOR y los tres botones, sin guardar", async () => {
    await pide("borrador_contrato", ANA);
    expect(sendDocumentFile.mock.calls[0][0].filename).toBe("BORRADOR - Contrato X.docx");
    expect(sendDocumentFile.mock.calls[0][0].file.toString()).toBe("word");
    expect(sendInteractiveButtons.mock.calls[0][0].buttons.map((b) => b.title)).toEqual(["✅ Aprobar", "✏️ Corregir", "❌ Cancelar"]);
    expect(cuantos("guardar")).toBe(0);
  });

  it("corregir: la versión nueva reemplaza a la vieja y el botón viejo no aprueba", async () => {
    await pide("borrador_contrato", ANA);
    const viejo = boton("si");
    await toca(boton("corregir"));
    expect(ultimo()).toContain("¿Qué cambio?");
    await pide("borrador_contrato", { continuar: true, form: { fecha: "2027-01-05" } });
    expect(pedidos.at(-1)!.entrada).toEqual({ datos: ANA.datos });
    await toca(viejo);
    expect(ultimo()).toContain("usa el más reciente");
    expect(cuantos("guardar")).toBe(0);
    await toca(boton("si"));
    expect(cuantos("guardar")).toBe(1);
    expect(pedidos.at(-1)!.entrada.form).toEqual({ fecha: "2027-01-05" });
  });

  it("aprobar guarda y manda el definitivo; un doble toque guarda una vez", async () => {
    await pide("borrador_contrato", ANA);
    const si = boton("si");
    await Promise.all([toca(si), toca(si)]);
    expect(cuantos("guardar")).toBe(1);
    expect(sendDocumentFile.mock.calls.some(([a]) => a.filename === "Contrato X.docx")).toBe(true);
    expect(borradores()[0].status).toBe("saved");
    await toca(si);
    expect(cuantos("guardar")).toBe(1);
    expect(ultimo()).toContain("ya estaba aprobado");
  });

  it("los datos de un cliente no pasan al de otro, y el primero se puede aprobar igual", async () => {
    await pide("borrador_contrato", ANA);
    const deAna = boton("si");
    await pide("borrador_contrato", { continuar: true, datos: { titular: { nombre: "Luis Paz", documento: "40000002" } } });
    expect(pedidos.at(-1)!.entrada).toEqual({});
    await toca(deAna);
    expect((pedidos.at(-1)!.entrada.datos as typeof ANA.datos).titular.nombre).toBe("Ana Ruiz");
  });

  it("si los datos cambiaron no aprueba, y si Golden Legal se cae se puede reintentar", async () => {
    await pide("borrador_contrato", ANA);
    const si = boton("si");
    legal = () => ({ status: 409, j: { error: "Los datos cambiaron.", cambio: true } });
    await toca(si);
    expect(ultimo()).toContain("los datos cambiaron desde ese borrador");
    legal = () => ({ status: 500, j: { error: "No se pudo armar el documento." } });
    await toca(si);
    expect(ultimo()).toContain("Toca Aprobar otra vez");
    expect(borradores()[0].status).toBe("pending");
    legal = listo;
    await toca(si);
    expect(ultimo()).toContain("contrato aprobado");
  });

  it("un 'está bien' escrito vuelve a mostrar los botones y no guarda", async () => {
    await pide("borrador_contrato", ANA);
    await pide("mostrar_aprobacion", {});
    expect(sendInteractiveButtons).toHaveBeenCalledTimes(2);
    expect(sendDocumentFile).toHaveBeenCalledTimes(1);
    expect(cuantos("guardar")).toBe(0);
  });

  it("si WhatsApp no recibe el borrador, no pide aprobar algo que no vio", async () => {
    sendDocumentFile.mockRejectedValueOnce(new Error("Meta"));
    await pide("borrador_contrato", ANA);
    expect(sendInteractiveButtons).not.toHaveBeenCalled();
    expect(ultimo()).toContain("no pude mandarte el archivo");
  });

  it("vencido, cancelado o de otra persona: no se aprueba", async () => {
    await pide("borrador_contrato", ANA);
    borradores()[0].expires_at = new Date(Date.now() - 1000).toISOString();
    await toca(boton("si"));
    expect(ultimo()).toContain("venció");
    await pide("borrador_contrato", ANA);
    await toca(boton("cancelar"));
    await toca(boton("si"));
    await pide("borrador_contrato", ANA);
    borradores().at(-1)!.user_id = "otra";
    await toca(boton("si"));
    expect(ultimo()).toContain("No encontré");
    expect(cuantos("guardar")).toBe(0);
  });
});

describe("carta notarial y ficha técnica", () => {
  it("la carta aprobada queda pendiente de la firma de Gerencia", async () => {
    await pide("borrador_carta", { continuar: false, cliente: "Ana Ruiz" });
    expect(sendDocumentFile.mock.calls[0][0].filename).toContain("BORRADOR");
    expect(cuantos("guardar")).toBe(0);
    await toca(boton("si"));
    expect(pedidos.at(-1)).toMatchObject({ tipo: "carta", accion: "guardar" });
    expect(ultimo()).toContain("carta notarial aprobada");
    expect(ultimo()).toContain("firma de Gerencia");
    await toca(boton("si"));
    expect(ultimo()).toContain("Esa carta notarial ya estaba aprobada");
  });
  it("la ficha sale sin archivo, con botones, y se pide una sola vez", async () => {
    legal = (p) => ({ j: { ...listo(p).j, archivo: null, nombre: "", resumen: ["Ficha técnica: Puesta del Sol V · Mz Q Lt 10"] } });
    await pide("pedir_ficha_tecnica", { continuar: false, proyecto: "puesta-del-sol-v", manzana: "Q", lote: "10" });
    expect(sendDocumentFile).not.toHaveBeenCalled();
    expect(sendInteractiveButtons.mock.calls[0][0].bodyText).toContain("Mz Q Lt 10");
    const si = boton("si");
    await toca(si);
    expect(ultimo()).toContain("Técnica ya lo ve");
    await toca(si);
    expect(ultimo()).toContain("ya está enviado");
    expect(cuantos("guardar")).toBe(1);
    expect(sendDocumentFile).not.toHaveBeenCalled();
  });
  it("la carta de otro cliente no hereda nada", () => {
    expect(esOtraOperacion("carta", { cliente: "Ana", lote: "12" }, { cliente: "Luis", lote: "3" })).toBe(true);
  });
});

describe("esOtraOperacion", () => {
  const previa = { cliente: "Ana Ruiz", dni: "1", lote: "12" };
  it("corregir un solo dato no cambia de cliente", () => {
    expect(esOtraOperacion("cronograma", previa, { cliente: "Ana Ruíz Paz" })).toBe(false);
    expect(esOtraOperacion("cronograma", previa, { lote: "13" })).toBe(false);
  });
  it("otra persona con otro lote u otra separación, sí", () => {
    expect(esOtraOperacion("cronograma", previa, { cliente: "Luis", lote: "3" })).toBe(true);
    expect(esOtraOperacion("cronograma", { solicitud: "a" }, { solicitud: "b" })).toBe(true);
  });
});

it("las herramientas tienen nombres únicos", () => {
  const nombres = HERRAMIENTAS_DOCUMENTOS.map((h) => h.function.name);
  expect(new Set(nombres).size).toBe(nombres.length);
});
