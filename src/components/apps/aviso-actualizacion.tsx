"use client";

// Botón "Actualizar app" siempre a la vista + aviso "Hay una versión nueva".
// Regla general de Bryce (2026-12-28): toda app lleva este botón. El mismo archivo
// va en todas las apps en Next; si se mejora en una, copiarlo a las demás.
//
// Compara el sello que trae esta pestaña (next.config.ts) con el de lo publicado
// (/api/version) al abrir, al volver a la pestaña y cada 5 minutos. Con el botón se
// pregunta en el momento: si hay versión nueva la trae, si no, avisa que está al día.

import { useEffect, useSyncExternalStore } from "react";

import "./aviso-actualizacion.css";

const LOCAL = process.env.NEXT_PUBLIC_BUILD_ID ?? "dev";
const CADA_MS = 5 * 60 * 1000;
const CLAVE_DESCARTE = "app_actualizacion_descartada";

type Fase = "quieto" | "buscando" | "al-dia" | "sin-senal" | "actualizando";
interface Estado {
  /** Sello publicado cuando es distinto al de esta pestaña. */
  nueva: string | null;
  /** La persona tocó "Más tarde" para esa versión: se oculta el aviso, el punto del botón queda. */
  descartada: boolean;
  fase: Fase;
}

const INICIAL: Estado = { nueva: null, descartada: false, fase: "quieto" };
let estado = INICIAL;
let borrarMensaje: number | undefined;
const oyentes = new Set<() => void>();

function cambiar(parte: Partial<Estado>) {
  estado = { ...estado, ...parte };
  oyentes.forEach((f) => f());
}
function suscribir(f: () => void) {
  oyentes.add(f);
  return () => void oyentes.delete(f);
}
const useEstado = () => useSyncExternalStore(suscribir, () => estado, () => INICIAL);

function leerDescarte() {
  try {
    return localStorage.getItem(CLAVE_DESCARTE);
  } catch {
    return null; // modo privado
  }
}

/** null = no se pudo saber (sin señal). */
async function selloPublicado(): Promise<string | null> {
  try {
    const r = await fetch(`/api/version?_=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { buildId?: string | null };
    return j.buildId ?? null;
  } catch {
    return null;
  }
}

async function revisar() {
  const s = await selloPublicado();
  if (s) cambiar(s === LOCAL ? { nueva: null } : { nueva: s, descartada: leerDescarte() === s });
  return s;
}

/** Borra las copias guardadas para abrir sin señal y recarga. No toca la sesión ni los datos. */
async function traerVersionNueva() {
  cambiar({ fase: "actualizando" });
  try {
    if ("caches" in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch {
    /* sin copias que borrar */
  }
  const url = new URL(window.location.href);
  url.searchParams.set("_v", Date.now().toString(36));
  // Un instante para que se vea "Actualizando…" antes de recargar.
  window.setTimeout(() => window.location.replace(url.toString()), 400);
}

function mensaje(fase: Fase) {
  window.clearTimeout(borrarMensaje);
  cambiar({ fase });
  borrarMensaje = window.setTimeout(() => cambiar({ fase: "quieto" }), 3500);
}

async function alTocar() {
  if (estado.fase === "buscando" || estado.fase === "actualizando") return;
  window.clearTimeout(borrarMensaje);
  cambiar({ fase: "buscando" });
  const s = await revisar();
  if (!s) mensaje("sin-senal");
  else if (s === LOCAL) mensaje("al-dia");
  else await traerVersionNueva();
}

function Flechas({ size, girando }: { size: number; girando?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={girando ? "act-gira" : undefined}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

/** Botón fijo. `soloIcono` para las cabeceras de celular; `className` es el estilo de botón de cada app. */
export function BotonActualizar({ className = "", soloIcono = false, size = 16 }: { className?: string; soloIcono?: boolean; size?: number }) {
  const { nueva, fase } = useEstado();
  const ocupado = fase === "buscando" || fase === "actualizando";
  const texto = fase === "actualizando" ? "Actualizando…" : fase === "buscando" ? "Buscando…" : nueva ? "Hay versión nueva" : "Actualizar app";
  return (
    <button type="button" onClick={() => void alTocar()} disabled={ocupado} aria-label={soloIcono ? texto : undefined} title={nueva ? "Hay una versión nueva: toca para traerla" : "Buscar si hay una versión nueva de la app"} className={`act-boton ${className}`}>
      <Flechas size={size} girando={ocupado} />
      {!soloIcono && <span>{texto}</span>}
      {nueva && !ocupado && <i className="act-punto" aria-hidden="true" />}
    </button>
  );
}

/** Va una sola vez, en el layout raíz: vigila la versión y pinta el aviso y las respuestas del botón. */
export function AvisoActualizacion() {
  const { nueva, descartada, fase } = useEstado();

  useEffect(() => {
    if (LOCAL === "dev") return;
    void revisar();
    const alVolver = () => {
      if (document.visibilityState === "visible") void revisar();
    };
    document.addEventListener("visibilitychange", alVolver);
    const t = window.setInterval(() => void revisar(), CADA_MS);
    return () => {
      document.removeEventListener("visibilitychange", alVolver);
      window.clearInterval(t);
    };
  }, []);

  if (fase === "al-dia" || fase === "sin-senal") {
    return (
      <div className="aviso-version aviso-version--corto" role="status">
        <strong>{fase === "al-dia" ? "Ya tienes la última versión" : "No se pudo revisar: no hay internet"}</strong>
      </div>
    );
  }
  const actualizando = fase === "actualizando";
  if (!actualizando && (!nueva || descartada)) return null;

  const despues = () => {
    try {
      if (nueva) localStorage.setItem(CLAVE_DESCARTE, nueva);
    } catch {
      /* modo privado */
    }
    cambiar({ descartada: true });
  };

  return (
    <div className="aviso-version" role="status" aria-live="polite">
      <span className="aviso-version-icono"><Flechas size={20} girando={actualizando} /></span>
      <span className="aviso-version-texto">
        <strong>{actualizando ? "Actualizando la app…" : "Hay una versión nueva de la app"}</strong>
        <span>{actualizando ? "Un momento, se recarga sola." : "Si estás llenando algo, guárdalo antes de actualizar."}</span>
      </span>
      {!actualizando && (
        <>
          <button type="button" className="aviso-version-boton" onClick={() => void alTocar()}>Actualizar ahora</button>
          <button type="button" className="aviso-version-cerrar" onClick={despues} aria-label="Más tarde">
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </>
      )}
    </div>
  );
}
