import { describe, expect, it, vi } from "vitest";

import { diaDeGerencia, lineaDelDia, textoDelDia } from "./pendientes";

const AHORA = new Date("2026-12-27T12:30:00Z");
function base(rpcs: Record<string, unknown>, tablas: Record<string, unknown[]> = {}) {
  const vistos: [string, unknown][] = [];
  const from = (t: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lt", "order"]) q[m] = (...a: unknown[]) => (vistos.push([`${t}.${m}`, a]), q);
    q.then = (r: (v: unknown) => void) => r({ data: tablas[t] ?? [], error: null });
    return q;
  };
  const rpc = async (n: string) => (rpcs[n] instanceof Error ? { data: null, error: rpcs[n] } : { data: rpcs[n] ?? null, error: null });
  return { db: { from, rpc } as never, vistos };
}
const solicitud = (kind: string, created_at: string, resumen = {}) => ({ kind, created_at, resumen });

describe("lo que Gerencia tiene que hacer hoy", () => {
  it("agrupa, dice cuánto espera lo más antiguo y suma las citas", async () => {
    const { db, vistos } = base(
      {
        gerencia_solicitudes_lista: { items: [
          solicitud("validacion_abono", "2026-12-26T12:00:00Z", { cliente: "Rosa", proyecto: "Eucaliptos", unidad: "C-27" }),
          solicitud("validacion_abono", "2026-12-24T12:00:00Z", { cliente: "Luis" }),
          solicitud("algo_nuevo", "2026-12-27T12:00:00Z"),
        ] },
        tecnica_por_aprobar: { pedidos: [{ titulo: "Cemento", obra: "Eucaliptos", urgente: true, created_at: "2026-12-27T10:00:00Z" }] },
        area_envios_lista: [{ estado: "pendiente", asunto: "Reporte de caja", creado: "2026-12-27T10:00:00Z" }, { estado: "respondido", asunto: "Viejo" }],
      },
      { appointments: [{ starts_at: "2026-12-27T20:00:00Z", kind: "visita", contacts: { name: "Ana" } }] },
    );
    const d = await diaDeGerencia(db, "eric", AHORA);
    const t = textoDelDia(d, "Buenos días, Eric.");
    expect(t).toContain("*5 cosas por hacer*");
    expect(t).toContain("1. *2 abonos por validar* (la espera más larga: 3 días)");
    expect(t).toContain("Rosa · Eucaliptos · C-27");
    expect(t).toContain("1 solicitud por responder");
    expect(t).toContain("Cemento · Eucaliptos (urgente)");
    expect(t).toContain("Reporte de caja");
    expect(t).not.toContain("Viejo");
    expect(t).toContain("15:00 visita con Ana");
    expect(lineaDelDia(d)).not.toMatch(/\n/);
    expect(vistos).toContainEqual(["appointments.gte", ["starts_at", "2026-12-27T05:00:00Z"]]);
    expect(vistos).toContainEqual(["appointments.eq", ["user_id", "eric"]]);
  });
  it("las comisiones sólo le tocan a quien puede aprobarlas", async () => {
    const items = [{ estado: "por_aprobar", quien: "Luisin" }, { estado: "aprobada", quien: "Otro" }];
    const no = await diaDeGerencia(base({ comisiones_pagos_lista: { puede_aprobar: false, items } }).db, "x", AHORA);
    const si = await diaDeGerencia(base({ comisiones_pagos_lista: { puede_aprobar: true, items } }).db, "x", AHORA);
    expect(no.pendientes).toEqual([]);
    expect(si.pendientes[0].que).toBe("1 comisión por aprobar");
  });
  it("si algo no se pudo leer lo dice, y no afirma que no hay nada", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = await diaDeGerencia(base({ tecnica_por_aprobar: new Error("sin permiso") }).db, "x", AHORA);
    const t = textoDelDia(d, "Hola.");
    expect(t).toContain("No pude revisar: pedidos de Técnica");
    expect(t).not.toContain("No tienes nada");
  });
  it("un día sin nada lo dice claro", async () => {
    expect(textoDelDia(await diaDeGerencia(base({}).db, "x", AHORA), "Hola.")).toBe("Hola.\nNo tienes nada por aprobar ni por responder.");
  });
});
