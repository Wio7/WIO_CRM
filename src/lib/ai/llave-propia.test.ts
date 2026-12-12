import { describe, expect, it } from "vitest";
import { esLlavePropia, llaveConForma } from "./llave-propia";

describe("esLlavePropia", () => {
  it("la del servidor no es propia", () => {
    expect(esLlavePropia("env")).toBe(false);
    expect(esLlavePropia("env:OPENAI_API_KEY_BROKER_HOME")).toBe(false);
    expect(esLlavePropia(null)).toBe(false);
  });
  it("una guardada cifrada sí es propia", () => {
    expect(esLlavePropia("abc:def:ghi")).toBe(true);
  });
});

describe("llaveConForma", () => {
  it("pide el prefijo del proveedor y sin espacios", () => {
    expect(llaveConForma("sk-proj-" + "a".repeat(30), "openai")).toBe(true);
    expect(llaveConForma("sk-proj- " + "a".repeat(30), "openai")).toBe(false);
    expect(llaveConForma("hola", "openai")).toBe(false);
    expect(llaveConForma("sk-ant-" + "a".repeat(30), "anthropic")).toBe(true);
    expect(llaveConForma("sk-proj-" + "a".repeat(30), "anthropic")).toBe(false);
  });
});
