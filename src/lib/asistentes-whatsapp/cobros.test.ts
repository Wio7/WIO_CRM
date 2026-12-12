import { describe, expect, it } from "vitest";

import {
  coincideCliente,
  coincideLote,
  coincideProyecto,
  esRutaDeWhatsApp,
  limpiarLectura,
  mensajeDelVoucher,
  nombreConEtapa,
  rutaVoucher,
  textoDelCobro,
} from "./cobros";

const CUENTA = "11111111-1111-1111-1111-111111111111";

describe("lectura del voucher", () => {
  it("deja sólo datos con forma válida", () => {
    expect(limpiarLectura({ es_voucher: true, monto: "S/ 1,250.50", moneda: "PEN", fecha: "2026-12-10", banco: "Caja Ica", operacion: "123456" })).toEqual({
      esVoucher: true,
      monto: 1250.5,
      moneda: "PEN",
      fecha: "2026-12-10",
      banco: "Caja Ica",
      operacion: "123456",
      titular: null,
    });
  });
  it("lo que no se lee queda en null", () => {
    const l = limpiarLectura({ monto: "no se ve", fecha: "10/12/2026", moneda: "dólares" });
    expect(l.monto).toBeNull();
    expect(l.fecha).toBeNull();
    expect(l.moneda).toBe("USD");
    expect(limpiarLectura(null).esVoucher).toBe(true);
    expect(limpiarLectura({ es_voucher: false }).esVoucher).toBe(false);
  });
});

describe("ruta del voucher", () => {
  it("va en la carpeta de la cuenta y sólo se aceptan las de este asistente", () => {
    const r = rutaVoucher(CUENTA, "image/jpeg", new Date("2026-12-12T15:00:00Z"));
    expect(r).toMatch(new RegExp(`^account-${CUENTA}/whatsapp-cobranzas/2026-12-12-[0-9a-f-]{36}\\.jpg$`));
    expect(esRutaDeWhatsApp(r, CUENTA)).toBe(true);
    expect(esRutaDeWhatsApp(r, "otra")).toBe(false);
    expect(esRutaDeWhatsApp(`account-${CUENTA}/contratos/minuta.pdf`, CUENTA)).toBe(false);
    expect(esRutaDeWhatsApp(`account-${CUENTA}/whatsapp-cobranzas/../contratos/x.pdf`, CUENTA)).toBe(false);
    expect(esRutaDeWhatsApp(undefined, CUENTA)).toBe(false);
  });
  it("el mensaje para el asistente lleva la ruta y lo leído", () => {
    const m = mensajeDelVoucher("account-x/whatsapp-cobranzas/a.jpg", limpiarLectura({ monto: 500, fecha: "2026-12-01" }), "René Mz C Lt 27");
    expect(m).toContain('voucher="account-x/whatsapp-cobranzas/a.jpg"');
    expect(m).toContain("monto 500");
    expect(m).toContain("operación no se lee");
    expect(m).toContain('Escribió: "René Mz C Lt 27"');
  });
});

describe("encontrar la cuota", () => {
  const u = { manzana: "MZ C", lote_number: 27, code: "C-27" };
  it("manzana y lote como los escriben", () => {
    expect(coincideLote(u, "C", "27")).toBe(true);
    expect(coincideLote(u, "Mz. C", "lote 27")).toBe(true);
    expect(coincideLote(u, "mz c", "027")).toBe(true);
    expect(coincideLote(u, "D", "27")).toBe(false);
    expect(coincideLote(u, "C", "28")).toBe(false);
    expect(coincideLote(u, undefined, undefined)).toBe(true);
    expect(coincideLote({ manzana: null, lote_number: null, code: "C-27" }, "C", "27")).toBe(true);
    expect(coincideLote(null, "C", "27")).toBe(false);
  });
  it("proyecto con números o romanos", () => {
    expect(coincideProyecto("Las Colinas del Este — Etapa II", "colinas 2")).toBe(true);
    expect(coincideProyecto("Las Colinas del Este — Etapa II", "Colinas del Este II")).toBe(true);
    expect(coincideProyecto("Las Colinas del Este 3", "colinas 2")).toBe(false);
    expect(coincideProyecto("Los Eucaliptos", "eucaliptos")).toBe(true);
    expect(coincideProyecto("Blue Village", "")).toBe(true);
    expect(coincideProyecto(nombreConEtapa("Puesta del Sol", "Hoja PUESTA DEL SOL ETAPA IV"), "puesta del sol 4")).toBe(true);
    expect(coincideProyecto(nombreConEtapa("Puesta del Sol", "hoja puesta del sol etapa ii"), "puesta 4")).toBe(false);
  });
  it("cliente por partes del nombre, sin tildes", () => {
    expect(coincideCliente("René Clark Calderón", "rene clark")).toBe(true);
    expect(coincideCliente("René Clark Calderón", "calderon")).toBe(true);
    expect(coincideCliente("René Clark Calderón", "Rosa")).toBe(false);
  });
});

describe("borrador", () => {
  it("se lee claro en el celular y marca el pago parcial", () => {
    const t = textoDelCobro({
      cliente: "René Clark",
      proyecto: "Los Eucaliptos",
      lote: "Mz C Lt 27",
      cuota: 4,
      vence: "2026-11-30",
      moneda: "PEN",
      monto: 300,
      saldoCuota: 500,
      medio: "Caja Ica",
      operacion: "123456",
      fechaPago: "2026-12-10",
    });
    expect(t).toContain("Cuota 4 (vence 30/11/2026)");
    expect(t).toContain("(pago parcial)");
    expect(t).toContain("Caja Ica · Op. 123456");
    expect(t).toContain("Fecha de pago: 10/12/2026");
  });
});
