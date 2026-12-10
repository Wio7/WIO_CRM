import { describe, expect, it, vi } from "vitest";

import { areaDelRol, ejecutorArea, herramientasArea, recortarDatos } from "./areas";

describe("asistentes por área", () => {
  it("cada rol tiene su asistente", () => {
    expect(areaDelRol("contabilidad")).toBe("administracion");
    expect(areaDelRol("cobranzas")).toBe("cobranzas");
    expect(areaDelRol("ventas")).toBeNull();
    expect(areaDelRol(null)).toBeNull();
  });

  it("llama la misma función de la página, con los datos bien armados", async () => {
    const rpc = vi.fn(async () => ({ data: { ok: 1 }, error: null }));
    const ej = ejecutorArea("administracion", { db: { rpc } as never, nombre: "Celeste" });
    expect(await ej("caja_del_mes", JSON.stringify({ empresa: "dream", mes: "2026-11" }))).toEqual({ ok: 1 });
    expect(rpc).toHaveBeenCalledWith("cash_area_snapshot", { p_company: "dream", p_month: "2026-11-01" });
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

  it("recorta listas largas", () => {
    const filas = Array.from({ length: 2000 }, (_, i) => ({ i, texto: "x".repeat(40) }));
    const r = recortarDatos(filas) as { total: number; mostrando: number };
    expect(r.total).toBe(2000);
    expect(r.mostrando).toBeLessThan(2000);
  });
});