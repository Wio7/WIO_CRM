import { beforeEach, describe, expect, it, vi } from "vitest";

import { limpiarPedido, textoDelPedido, yaHay, type BorradorPedido } from "./pedidos-tecnica";

const HOY = "2026-12-19";
const cemento = { descripcion: "Cemento", cantidad: 10, unidad: "bolsa" };

describe("limpiar lo que manda la IA", () => {
  const error = (a: Record<string, unknown>) => (limpiarPedido(a, HOY) as { error?: string }).error;
  it("pide lo que falta en vez de inventarlo", () => {
    expect(error({ items: [cemento] })).toContain("obra");
    expect(error({ obra: "Casa 1", items: [] })).toContain("materiales");
    for (const cantidad of [0, -1, "varios", null, undefined]) expect(error({ obra: "Casa 1", items: [{ ...cemento, cantidad }] })).toContain("cantidad de Cemento");
    expect(error({ obra: "Casa 1", items: [{ ...cemento, precio_estimado: "caro" }] })).toContain("precio");
    expect(error({ obra: "Casa 1", items: [cemento], necesita_para: "2026-12-18" })).toContain("ya pasó");
    expect(error({ obra: "Casa 1", items: [cemento], necesita_para: "el lunes" })).toContain("fecha");
    expect(error({ obra: "Casa 1", items: [cemento], necesita_para: "2027-02-30" })).toContain("fecha");
    expect(error({ obra: "Casa 1", items: [cemento], nota: "cta 1234-5678-90" })).toContain("cuenta");
    expect(error({ obra: "Casa 1", items: Array(101).fill(cemento) })).toContain("100");
  });
  it("deja los datos como los acepta la base", () => {
    const r = limpiarPedido({ obra: " Casa 1 ", items: [{ descripcion: "Arena", cantidad: "2,5", unidad: "M3" }, { descripcion: "Clavos", cantidad: 1, unidad: "caja", precio_estimado: 12.345 }, { descripcion: "Cal", cantidad: 3, unidad: "Bolsas" }] }, HOY);
    expect(r).toEqual({
      borrador: {
        obra: "Casa 1", titulo: null, urgente: false, necesitaPara: null, nota: null,
        items: [
          { descripcion: "Arena", cantidad: 2.5, unidad: "m³", precio_estimado: null },
          { descripcion: "Clavos (caja)", cantidad: 1, unidad: "otro", precio_estimado: 12.35 },
          { descripcion: "Cal", cantidad: 3, unidad: "bolsa", precio_estimado: null },
        ],
      },
    });
  });
});

describe("el borrador que ve la persona", () => {
  const b: BorradorPedido = { obra: "Casa 1", titulo: null, urgente: true, necesitaPara: "2026-12-22", nota: null, items: [{ ...cemento, precio_estimado: 30 }, { descripcion: "Arena", cantidad: 2, unidad: "m³", precio_estimado: null }] };
  it("suma lo que tiene precio y avisa lo que no", () => {
    const t = textoDelPedido(b);
    expect(t).toContain("- 10 bolsa Cemento (S/ 30.00 c/u)");
    expect(t).toContain("*S/ 300.00* (faltan precios)");
    expect(t).toContain("Para el 22/12/2026");
  });
  it("una lista larga entra en WhatsApp y dice cuántos no se ven", () => {
    const t = textoDelPedido({ ...b, obra: "O".repeat(120), titulo: "T".repeat(140), nota: "n".repeat(500), items: Array(100).fill({ descripcion: "D".repeat(60), cantidad: 1, unidad: "unidad", precio_estimado: 1 }) });
    expect(t.length).toBeLessThanOrEqual(1024);
    expect(t).toMatch(/…y \d+ más \(los 100 se guardan\)/);
  });
  it("avisa lo que ya hay en almacén, no lo agotado", () => {
    const stock = [{ material: "Cemento Sol", unidad: "bolsa", stock: 4 }, { material: "Arena fina", unidad: "m³", stock: 0 }];
    expect(yaHay(b.items, stock)).toEqual(["4 bolsa de Cemento Sol"]);
  });
});

// ------------------------------------------------------------ con el asistente completo
type Fila = Record<string, unknown>;
const tablas: Record<string, Fila[]> = {};
const consulta = (tabla: string) => {
  const filtros: [string, unknown][] = [];
  let cambios: Fila | null = null;
  const filas = () => (tablas[tabla] ??= []).filter((f) => filtros.every(([k, v]) => f[k] === v));
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => (filtros.push([k, v]), q),
    gte: () => q,
    order: () => q,
    limit: () => q,
    update: (c: Fila) => ((cambios = c), q),
    insert: (f: Fila) => {
      const nueva = { id: crypto.randomUUID(), status: "pending", expires_at: new Date(Date.now() + 600_000).toISOString(), ...f };
      (tablas[tabla] ??= []).push(nueva);
      return { select: () => ({ single: async () => ({ data: nueva, error: null }) }), then: (r: (v: unknown) => void) => r({ error: null }) };
    },
    upsert: async (f: Fila) => {
      const l = (tablas[tabla] ??= []);
      if (l[0]) Object.assign(l[0], f);
      else l.push({ ...f });
      return { error: null };
    },
    maybeSingle: async () => ({ data: filas()[0] ? { ...filas()[0] } : null, error: null }),
    then: (r: (v: unknown) => void) => {
      const f = filas();
      if (cambios) f.forEach((x) => Object.assign(x, cambios));
      r({ data: f, error: null });
    },
  };
  return q;
};
const RUBI = "00000000-0000-0000-0000-000000000021";
const GOLDEN = "00000000-0000-0000-0000-000000000011";
const rpcPersona = vi.fn();
const enviados: string[] = [];
let botones: string[] = [];
const conversar = vi.fn();
vi.mock("@/lib/flows/admin-client", () => ({
  supabaseAdmin: () => ({
    from: consulta,
    rpc: async (n: string) => (n === "whatsapp_team_member" ? { data: [{ user_id: RUBI, name: "Rubí" }], error: null } : { data: null, error: { message: "sin caja" } }),
  }),
}));
vi.mock("@/lib/whatsapp/meta-api", () => ({
  sendTextMessage: async (a: { text: string }) => void enviados.push(a.text),
  sendInteractiveButtons: async (a: { buttons: { id: string }[] }) => void (botones = a.buttons.map((b) => b.id)),
  sendInteractiveList: async () => {},
}));
vi.mock("@/lib/ai/transcribir", () => ({ transcribirAudioDeWhatsApp: async () => "" }));
vi.mock("@/lib/assistant/run", () => ({ conversar, responder: vi.fn(), ErrorAsistente: class extends Error {} }));
vi.mock("./sesion", () => ({ clienteDeLaPersona: async () => ({ from: consulta, rpc: rpcPersona }) }));
const { atenderEquipo } = await import("./equipo");
const { __resetRateLimitForTests } = await import("@/lib/rate-limit");

const manda = (m: object) => atenderEquipo({ mensaje: { id: "w", from: "51900000000", type: "text", ...m }, accountId: GOLDEN, phoneNumberId: "p", accessToken: "t" });
const toca = (id: string) => manda({ type: "interactive", interactive: { button_reply: { id, title: id } } });
const creados = () => rpcPersona.mock.calls.filter(([n]) => n === "tecnica_pedido_crear");

describe("pedido por WhatsApp", () => {
  let rol: string;
  let resultado: Fila;
  beforeEach(async () => {
    for (const k of Object.keys(tablas)) delete tablas[k];
    enviados.length = 0;
    botones = [];
    rol = "jefe";
    __resetRateLimitForTests();
    rpcPersona.mockReset();
    rpcPersona.mockImplementation(async (n: string) => {
      if (n === "tecnica_my_access") return { data: { role: rol }, error: null };
      if (n === "tecnica_almacen_stock") return { data: { stock: [{ material: "Cemento Sol", unidad: "bolsa", stock: 4 }] }, error: null };
      if (n === "tecnica_pedido_crear") return { data: "11111111-1111-1111-1111-111111111111", error: null };
      return { data: null, error: null };
    });
    tablas.tecnica_members = [{ account_id: GOLDEN, user_id: RUBI }];
    conversar.mockReset();
    conversar.mockImplementation(async (o: { ejecutar: (n: string, a: string) => Promise<Fila> }) => {
      resultado = await o.ejecutar("proponer_pedido", JSON.stringify({ obra: "Casa 109", items: [cemento, { descripcion: "Arena", cantidad: 2, unidad: "m³" }] }));
      return "Revisa el borrador.";
    });
    await manda({ text: { body: "hola" } });
  });
  const proponer = () => manda({ text: { body: "10 bolsas de cemento y 2 cubos de arena para la casa 109" } });

  it("arma un solo pedido, avisa el almacén y guarda una vez aunque toque dos veces", async () => {
    await proponer();
    expect(resultado).toMatchObject({ ok: true, ya_hay_en_almacen: ["4 bolsa de Cemento Sol"] });
    expect(botones[0]).toMatch(/^pedido:si:/);
    expect(creados()).toHaveLength(0);
    await Promise.all([toca(botones[0]), toca(botones[0])]);
    await toca(botones[0]);
    expect(creados()).toHaveLength(1);
    expect(creados()[0][1]).toMatchObject({ p_obra: "Casa 109", p_project_id: null, p_items: [{ descripcion: "Cemento", cantidad: 10, precio_estimado: null }, { unidad: "m³" }] });
    expect(tablas.whatsapp_team_drafts[0]).toMatchObject({ status: "saved", result_id: "11111111-1111-1111-1111-111111111111" });
    expect(enviados.at(-1)).toContain("ya se guardó");
  });
  it("dice el paso que de verdad sigue, según la base", async () => {
    await proponer();
    const base = rpcPersona.getMockImplementation()!;
    rpcPersona.mockImplementation(async (n: string) => (n === "tecnica_pedidos_lista" ? { data: { total: 1, pedidos: [{ id: "11111111-1111-1111-1111-111111111111", estado: "pedida" }] }, error: null } : base(n)));
    await toca(botones[0]);
    expect(enviados.at(-1)).toContain("lo revisa la jefa técnica");
  });
  it("guardar y cancelar a la vez: nunca dice guardado si no lo creó", async () => {
    await proponer();
    await Promise.all([toca(botones[2]), toca(botones[0])]);
    const guardado = tablas.whatsapp_team_drafts[0].status === "saved";
    expect(creados()).toHaveLength(guardado ? 1 : 0);
    expect(enviados.some((t) => /pedido guardado|ya se guardó|se está guardando/.test(t))).toBe(guardado);
  });
  it("un sí escrito no guarda", async () => {
    await proponer();
    conversar.mockResolvedValueOnce("Toca el botón.");
    await manda({ text: { body: "sí" } });
    expect(creados()).toHaveLength(0);
  });
  it("vencido, cancelado, ajeno o de otro tipo: no guarda", async () => {
    await proponer();
    const d = tablas.whatsapp_team_drafts[0];
    d.user_id = "otra";
    await toca(botones[0]);
    expect(enviados.at(-1)).toContain("No encontré");
    Object.assign(d, { user_id: RUBI, command: { tipo: "cobro" } });
    await toca(botones[0]);
    expect(enviados.at(-1)).toContain("No encontré");
    Object.assign(d, { command: { tipo: "pedido" }, expires_at: new Date(Date.now() - 1000).toISOString() });
    await toca(botones[0]);
    expect(enviados.at(-1)).toContain("venció");
    await proponer();
    await toca(botones[2]);
    await toca(botones[0]);
    expect(enviados.at(-1)).toContain("ya no está activo");
    expect(creados()).toHaveLength(0);
  });
  it("si la base lo rechaza, lo dice y no queda como guardado", async () => {
    await proponer();
    rpcPersona.mockImplementation(async () => ({ data: null, error: { message: "Solo el área técnica o gerencia crea pedidos" } }));
    await toca(botones[0]);
    expect(tablas.whatsapp_team_drafts[0].status).toBe("failed");
    expect(enviados.at(-1)).toContain("Solo el área técnica");
  });
  it("quien sólo mira no arma borradores", async () => {
    rol = "lectura";
    await proponer();
    expect(resultado.error).toContain("no puede crear pedidos");
    expect(tablas.whatsapp_team_drafts ?? []).toHaveLength(0);
  });
});
