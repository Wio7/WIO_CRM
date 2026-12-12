import { describe, expect, it, vi } from "vitest";

import { LLAMADAS_LEGAL, areaDelRol, ejecutorArea, herramientasArea, herramientasDe, recortarDatos } from "./areas";

describe("asistentes por área", () => {
  it("cada rol tiene su asistente", () => {
    expect(areaDelRol("contabilidad")).toBe("administracion");
    expect(areaDelRol("cobranzas")).toBe("cobranzas");
    expect(areaDelRol("ventas")).toBeNull();
    expect(areaDelRol(null)).toBeNull();
  });

  it("llama la misma función de la página, con los datos bien armados", async () => {
    // Como la función real: la caja va por id, no por nombre.
    const rpc = vi.fn(async (_n: string, p: { p_company: string | null }) =>
      p.p_company === null || p.p_company === "id-2"
        ? { data: { companyId: p.p_company ?? "id-1", companies: [{ id: "id-1", name: "Golden Habitat" }, { id: "id-2", name: "Cafetería" }] }, error: null }
        : { data: null, error: { message: "invalid input syntax for type uuid" } },
    );
    const ej = ejecutorArea("administracion", { db: { rpc } as never, nombre: "Celeste" });
    expect(await ej("caja_del_mes", JSON.stringify({ caja: "cafeteria", mes: "2026-11" }))).toMatchObject({ companyId: "id-2" });
    expect(rpc).toHaveBeenLastCalledWith("cash_area_snapshot", { p_company: "id-2", p_month: "2026-11-01" });
    expect(await ej("caja_del_mes", JSON.stringify({ caja: "otra" }))).toMatchObject({ cajas: ["Golden Habitat", "Cafetería"] });
  });

  it("no deja usar herramientas de otra área y pasa el error de permiso", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "Solo gerencia" } }));
    const ej = ejecutorArea("marketing", { db: { rpc } as never, nombre: "X" });
    expect(await ej("caja_del_mes", "{}")).toEqual({ error: "Herramienta desconocida: caja_del_mes" });
    expect(rpc).not.toHaveBeenCalled();
    expect(await ej("resumen_marketing", "{}")).toEqual({ error: "Solo gerencia" });
    expect(herramientasArea("marketing").map((h) => h.function.name)).not.toContain("caja_del_mes");
  });

  it("Gerencia tiene las herramientas de todas las áreas", () => {
    const gerencia = herramientasArea("gerencia").map((h) => h.function.name);
    for (const area of ["administracion", "cobranzas", "marketing", "tecnica"] as const) {
      for (const h of herramientasArea(area)) expect(gerencia).toContain(h.function.name);
    }
  });

  it("las ventas recientes van con las dos fechas que pide la base", async () => {
    const rpc = vi.fn(async () => ({ data: { items: [] }, error: null }));
    await ejecutorArea("administracion", { db: { rpc } as never, nombre: "Celeste" })("ventas_recientes", "{}");
    expect(rpc).toHaveBeenCalledWith("legal_lectura_ventas", { p_desde: expect.any(String), p_hasta: expect.any(String) });
  });

  it("busca a un cliente en toda la lista, sin importar tildes, y suma antes de recortar", async () => {
    const items = [
      ...Array.from({ length: 900 }, (_, i) => ({ cliente: `CLIENTE ${i}`, moneda: "PEN", pendiente: 10, montoVencido: 1, vencidas: 1 })),
      { cliente: "ROSA MUÑOZ PÉREZ", moneda: "PEN", pendiente: 500, montoVencido: 200, vencidas: 2 },
    ];
    const rpc = vi.fn(async () => ({ data: { items }, error: null }));
    const ej = ejecutorArea("administracion", { db: { rpc } as never, nombre: "Celeste" });
    expect(await ej("clientes_y_cuotas", JSON.stringify({ buscar: "perez rosa" }))).toMatchObject({
      total: 1,
      items: [{ cliente: "ROSA MUÑOZ PÉREZ" }],
    });
    expect(await ej("clientes_y_cuotas", "{}")).toMatchObject({
      total: 901,
      resumen: { contratos: 901, con_atraso: 901, por_moneda: { PEN: { pendiente: 9500, vencido: 1100 } } },
    });
  });

  it("Legal tiene las habilidades de su página", () => {
    const nombres = herramientasDe(LLAMADAS_LEGAL).map((h) => h.function.name);
    for (const n of ["ficha_cliente", "separaciones", "cronogramas", "cartas_notariales", "liberaciones", "archivo_cargos", "solicitudes_recibidas"]) {
      expect(nombres).toContain(n);
    }
  });

  it("recorta listas largas", () => {
    const filas = Array.from({ length: 2000 }, (_, i) => ({ i, texto: "x".repeat(40) }));
    const r = recortarDatos(filas) as { total: number; mostrando: number };
    expect(r.total).toBe(2000);
    expect(r.mostrando).toBeLessThan(2000);
  });
});