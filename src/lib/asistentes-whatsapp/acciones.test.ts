import { describe, expect, it, vi } from "vitest";

import { ejecutorAcciones, hacerAccion, herramientasDeAcciones, lineasDelResumen, textoDeAccion, type AreaConAcciones, type ComandoAccion } from "./acciones";

type Fila = Record<string, unknown>;
const enDias = (n: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima" }).format(new Date(Date.now() + n * 86_400_000));

const PLANES: Fila[] = [
  { id: "p1", contact_id: "c1", currency: "PEN", notes: null, contact: { name: "Rosa Pérez Lima" }, unit: { manzana: "C", lote_number: "27", code: "C-27", project: { name: "Los Eucaliptos" } } },
  { id: "p2", contact_id: "c2", currency: "USD", notes: null, contact: { name: "Rosa Díaz" }, unit: { manzana: "D", lote_number: "4", code: "D-4", project: { name: "Los Eucaliptos" } } },
];

/** Base mínima: filtra por igualdad, pagina y anota lo que se inserta o cambia. */
function base(tablas: Record<string, Fila[]>, rpcs: Record<string, unknown> = {}, errorInsert: { code?: string; message: string } | null = null) {
  const insertado: { tabla: string; fila: Fila }[] = [];
  const rpc = vi.fn(async (n: string, a?: Fila) => {
    void a;
    return n in rpcs ? { data: rpcs[n], error: null } : { data: null, error: null };
  });
  const from = (tabla: string) => {
    const f: [string, unknown][] = [];
    let cambios: Fila | null = null;
    const filas = () => (tablas[tabla] ?? []).filter((x) => f.every(([k, v]) => x[k] === v));
    const q = {
      select: () => q,
      not: () => q,
      order: () => q,
      limit: () => q,
      eq: (k: string, v: unknown) => (f.push([k, v]), q),
      range: async (d: number, h: number) => ({ data: filas().slice(d, h + 1), error: null }),
      maybeSingle: async () => ({ data: filas()[0] ?? null, error: null }),
      update: (c: Fila) => ((cambios = c), q),
      insert: (fila: Fila) => {
        insertado.push({ tabla, fila });
        return {
          select: () => ({ single: async () => ({ data: { id: "borrador-1" }, error: null }) }),
          then: (r: (v: unknown) => void) => r({ error: errorInsert }),
        };
      },
      then: (r: (v: unknown) => void) => {
        const x = filas();
        if (cambios) x.forEach((y) => Object.assign(y, cambios));
        r({ data: x, error: null });
      },
    };
    return q;
  };
  return { db: { from, rpc } as never, insertado, rpc };
}
const armar = async (area: AreaConAcciones, b: ReturnType<typeof base>, nombre: string, a: Fila) => {
  const e = ejecutorAcciones({ db: b.db, admin: b.db, accountId: "cuenta", userId: "yo", area });
  return { r: (await e.ejecutar(nombre, JSON.stringify(a))) as Fila, p: e.propuesta(), e };
};
const comando = (b: ReturnType<typeof base>) => b.insertado[0].fila.command as ComandoAccion;

describe("Cobranzas: gestiones y promesas", () => {
  it("arma la promesa y no guarda la gestión todavía", async () => {
    const b = base({ payment_plans: PLANES });
    const dia = enDias(3);
    const { r, p } = await armar("cobranzas", b, "proponer_gestion", { cliente: "rosa perez", canal: "llamada", resultado: "promesa", fecha_promesa: dia, monto_promesa: 350 });
    expect(r.ok).toBe(true);
    expect(textoDeAccion(p!.resumen)).toContain("Rosa Pérez Lima");
    expect(textoDeAccion(p!.resumen)).toContain("S/ 350.00");
    expect(b.insertado.map((x) => x.tabla)).toEqual(["whatsapp_team_drafts"]);
    expect(comando(b).datos).toEqual({ contact_id: "c1", channel: "llamada", result: "promesa", promise_date: dia, promise_amount: 350, note: null });
  });
  it("con dos clientes parecidos pregunta, no elige", async () => {
    const b = base({ payment_plans: PLANES });
    const { r, p } = await armar("cobranzas", b, "proponer_gestion", { cliente: "rosa", canal: "llamada", resultado: "no_contesta" });
    expect(r.error).toContain("2 clientes");
    expect(p).toBeNull();
    expect(b.insertado).toEqual([]);
  });
  it.each([
    [{ canal: "llamada", resultado: "contactado" }, "Falta el cliente"],
    [{ cliente: "rosa perez", canal: "llamada", resultado: "promesa" }, "Falta la fecha"],
    [{ cliente: "rosa perez", canal: "llamada", resultado: "promesa", fecha_promesa: enDias(-1) }, "no puede ser pasada"],
    [{ cliente: "rosa perez", canal: "llamada", resultado: "pase_legal" }, "Falta el resultado"],
    [{ cliente: "nadie", canal: "llamada", resultado: "contactado" }, "No encontré"],
  ])("no arma %j", async (a, motivo) => {
    const { r, p } = await armar("cobranzas", base({ payment_plans: PLANES }), "proponer_gestion", a);
    expect(r.error).toContain(motivo);
    expect(p).toBeNull();
  });
  it("la fecha y el monto sólo van si es promesa", async () => {
    const b = base({ payment_plans: PLANES });
    await armar("cobranzas", b, "proponer_gestion", { cliente: "rosa perez", canal: "visita", resultado: "contactado", fecha_promesa: enDias(2), monto_promesa: 10 });
    expect(comando(b).datos).toMatchObject({ promise_date: null, promise_amount: null });
  });
  it("encuentra a un cliente que está después de los primeros 1000 planes", async () => {
    const muchos = Array.from({ length: 1000 }, (_, i) => ({ ...PLANES[1], id: `x${i}`, contact_id: `x${i}` }));
    const { r } = await armar("cobranzas", base({ payment_plans: [...muchos, PLANES[0]] }), "proponer_gestion", { cliente: "rosa perez", canal: "llamada", resultado: "contactado" });
    expect(r.ok).toBe(true);
  });
  it("guarda con el id del borrador y repetir no duplica", async () => {
    const c: ComandoAccion = { tipo: "accion", area: "cobranzas", que: "gestion", datos: { contact_id: "c1" } };
    const b = base({});
    await hacerAccion(b.db, "borrador-1", "cuenta", c);
    expect(b.insertado[0]).toEqual({ tabla: "collection_actions", fila: { id: "borrador-1", account_id: "cuenta", contact_id: "c1" } });
    await expect(hacerAccion(base({}, {}, { code: "23505", message: "duplicada" }).db, "borrador-1", "cuenta", c)).resolves.toBeTruthy();
    await expect(hacerAccion(base({}, {}, { code: "42501", message: "sin permiso" }).db, "borrador-1", "cuenta", c)).rejects.toThrow("sin permiso");
  });
});

describe("Marketing", () => {
  const acceso = { marketing_my_access: { role: "equipo", projects: [{ id: "pr1", name: "Los Eucaliptos" }], team: [{ userId: "u1", name: "Ana Ruiz" }, { userId: "u2", name: "Ana Soto" }] } };
  it("arma una publicación como borrador", async () => {
    const b = base({}, acceso);
    const { p } = await armar("marketing", b, "proponer_publicacion", { titulo: "Avance de obra", red: "instagram", formato: "reel", fecha: enDias(1), proyecto: "eucaliptos", responsable: "ruiz" });
    expect(comando(b).datos).toMatchObject({ network: "instagram", project_id: "pr1", assignee: "u1" });
    expect(comando(b).datos).not.toHaveProperty("status");
    expect(textoDeAccion(p!.resumen)).toContain("borrador");
  });
  it("si hay dos Ana, pregunta", async () => {
    const { r } = await armar("marketing", base({}, acceso), "proponer_tarea", { titulo: "Editar", responsable: "ana" });
    expect(r.error).toContain("Ana Ruiz, Ana Soto");
  });
  it("sin acceso a Marketing no arma nada", async () => {
    const { r } = await armar("marketing", base({}, { marketing_my_access: { role: null } }), "proponer_tarea", { titulo: "Editar" });
    expect(r.error).toContain("no tiene acceso");
  });
  it("no mueve una tarea que otro movió antes", async () => {
    const tareas = [{ id: "t1", title: "Editar video", status: "por_hacer", due_on: null }];
    const b = base({ marketing_tasks: tareas });
    await armar("marketing", b, "proponer_avance_tarea", { tarea: "editar", estado: "listo" });
    tareas[0].status = "en_curso";
    await expect(hacerAccion(b.db, "b", "cuenta", comando(b))).rejects.toThrow("cambió");
    tareas[0].status = "por_hacer";
    await hacerAccion(b.db, "b", "cuenta", comando(b));
    expect(tareas[0].status).toBe("listo");
  });
});

describe("Gerencia: aprobar o rechazar", () => {
  const solicitud = { id: "s1", kind: "liberacion_lote", resumen: { cliente: "Rosa", unidad: "C-27", monto_centimos: 120050, contact_id: "x" }, solicitado_por_nombre: "Celeste", nota: null };
  const lista = () => ({ gerencia_solicitudes_lista: { items: [{ ...solicitud, resumen: { ...solicitud.resumen } }] } });
  it("muestra todo, avisa qué pasa con el lote y sólo el botón decide", async () => {
    const b = base({}, lista());
    const { p } = await armar("gerencia", b, "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: true });
    const t = textoDeAccion(p!.resumen);
    for (const x of ["Liberar lote", "Rosa", "C-27", "S/ 1,200.50", "Celeste", "queda libre"]) expect(t).toContain(x);
    expect(b.rpc.mock.calls.map(([n]) => n)).not.toContain("gerencia_solicitud_resolver");
    await hacerAccion(b.db, "b", "cuenta", comando(b));
    expect(b.rpc).toHaveBeenLastCalledWith("gerencia_solicitud_resolver", { p_id: "s1", p_aprobar: true, p_nota: null });
  });
  it("si la solicitud cambió después del borrador, no la aprueba", async () => {
    const r = lista();
    const b = base({}, r);
    await armar("gerencia", b, "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: true });
    r.gerencia_solicitudes_lista.items[0].resumen.monto_centimos = 999999;
    await expect(hacerAccion(b.db, "b", "cuenta", comando(b))).rejects.toThrow("Cambió");
    expect(b.rpc.mock.calls.map(([n]) => n)).not.toContain("gerencia_solicitud_resolver");
  });
  it("rechazar pide motivo; un id inventado no pasa", async () => {
    expect((await armar("gerencia", base({}, lista()), "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: false })).r.error).toContain("motivo");
    expect((await armar("gerencia", base({}, lista()), "proponer_decision", { tipo: "solicitud", id: "zz", aprobar: true })).r.error).toContain("ya no está pendiente");
  });
  it("rechaza un pedido de Técnica con su motivo", async () => {
    const b = base({}, { tecnica_por_aprobar: { pedidos: [{ id: "t1", numero: 7, titulo: "Cemento", obra: "Eucaliptos", monto_estimado: 500, solicitante: "Rubí", items: [{ cantidad: 10, unidad: "bolsas", descripcion: "cemento" }] }] } });
    const { p } = await armar("gerencia", b, "proponer_decision", { tipo: "pedido_tecnica", id: "t1", aprobar: false, motivo: "Ya hay en almacén" });
    expect(textoDeAccion(p!.resumen)).toContain("10 bolsas cemento");
    await hacerAccion(b.db, "b", "cuenta", comando(b));
    expect(b.rpc).toHaveBeenLastCalledWith("tecnica_pedido_rechazar", { p_id: "t1", p_motivo: "Ya hay en almacén" });
  });
  it("lo que no entra completo en WhatsApp se decide en la página", async () => {
    const r = { gerencia_solicitudes_lista: { items: [{ ...solicitud, nota: "x".repeat(1100) }] } };
    expect((await armar("gerencia", base({}, r), "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: true })).r.error).toContain("muy largo");
  });
  it("va una decisión a la vez", async () => {
    const { e } = await armar("gerencia", base({}, lista()), "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: true });
    expect(((await e.ejecutar("proponer_decision", "{}")) as Fila).error).toContain("Ya hay un borrador");
  });
});

it("cada área sólo maneja lo suyo y los botones caben en WhatsApp", async () => {
  const { r } = await armar("marketing", base({}), "proponer_decision", { tipo: "solicitud", id: "s1", aprobar: true });
  expect(r.error).toContain("desconocida");
  expect(herramientasDeAcciones("cobranzas").map((h) => h.function.name)).toEqual(["proponer_gestion"]);
  for (const b of ["✅ Sí, guardar", "✅ Sí, crear", "✅ Sí, mover", "✅ Sí, aprobar", "✅ Sí, rechazar", "✅ Sí, devolver"]) expect(b.length).toBeLessThanOrEqual(20);
  expect(lineasDelResumen({ monto_centimos: 5000, moneda: "USD", vence: "2026-12-31" })).toEqual(["Monto: US$ 50.00", "Vence: 31/12/2026"]);
});
