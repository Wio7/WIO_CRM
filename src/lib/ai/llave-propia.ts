// Ayudas de /api/ai/llave (la clave propia del cliente desde su app).
import { LLAVE_DEL_ENTORNO } from "@/lib/ai/config";
import type { AiProvider } from "@/lib/ai/types";

/** Una llave guardada es "propia" si no apunta a una variable del servidor. */
export function esLlavePropia(guardada: string | null | undefined): boolean {
  if (!guardada) return false;
  return guardada !== LLAVE_DEL_ENTORNO && !guardada.startsWith(`${LLAVE_DEL_ENTORNO}:`);
}

/** Forma mínima de una clave: sin espacios y con el prefijo del proveedor. */
export function llaveConForma(llave: string, proveedor: AiProvider): boolean {
  if (llave.length < 20 || llave.length > 400 || /\s/.test(llave)) return false;
  return proveedor === "anthropic" ? llave.startsWith("sk-ant-") : llave.startsWith("sk-");
}
