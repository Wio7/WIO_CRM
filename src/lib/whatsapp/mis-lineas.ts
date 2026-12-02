// Franjas de WhatsApp de la app (116): qué líneas ve cada persona.

export type Linea = {
  id: string;
  line_name: string;
  line_kind: string | null;
  owner_user_id: string | null;
  ai_enabled: boolean | null;
  is_primary: boolean;
  status: string;
  disconnected_at: string | null;
  connection_type: string | null;
  history_sync_status: string | null;
};

/** Pura: qué líneas ve esta persona y cómo se muestran. */
export function lineasVisibles(lineas: Linea[], userId: string, numeros: Record<string, string | null> = {}) {
  return lineas
    .filter((l) => l.line_kind !== "personal" || l.owner_user_id === userId)
    .filter((l) => !l.disconnected_at)
    .map((l) => ({
      id: l.id,
      nombre: l.line_name,
      numero: numeros[l.id] ?? null,
      tipo: l.line_kind === "personal" ? "personal" : "asistente",
      principal: l.is_primary,
      conectada: l.status === "connected",
      ia: l.ai_enabled !== false,
      historial: l.history_sync_status,
    }))
    .sort((a, b) => (a.tipo === b.tipo ? Number(b.principal) - Number(a.principal) : a.tipo === "asistente" ? -1 : 1));
}

/** Pura: el nombre interno de una línea (solo lo ve el equipo), limpio, o null si no sirve. */
export function nombreDeLinea(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const limpio = v.trim().replace(/\s+/g, " ");
  return limpio.length >= 1 && limpio.length <= 40 ? limpio : null;
}

type LineaDeAlta = { phone_number_id: string; line_kind?: string | null; owner_user_id?: string | null; disconnected_at?: string | null }

/**
 * Pura: por qué no se puede conectar este número en esta cuenta, o null.
 * - El número del negocio no se convierte en personal, ni al revés.
 * - El personal de otro asesor no se toma.
 * - Cada asesor tiene un solo WhatsApp personal en uso.
 */
export function choqueDeLinea(personal: boolean, userId: string, phoneId: string, lineas: LineaDeAlta[]): string | null {
  const mismo = lineas.find((l) => l.phone_number_id === phoneId)
  const esPersonal = (l: LineaDeAlta) => l.line_kind === 'personal'
  if (mismo) {
    if (personal && !esPersonal(mismo)) return 'Ese número ya es el WhatsApp del negocio en esta cuenta.'
    if (!personal && esPersonal(mismo)) return 'Ese número es el WhatsApp personal de un asesor.'
    if (personal && mismo.owner_user_id !== userId) return 'Ese número ya es el WhatsApp personal de otra persona del equipo.'
    return null
  }
  if (personal && lineas.some((l) => esPersonal(l) && l.owner_user_id === userId && !l.disconnected_at)) {
    return 'Ya tienes un WhatsApp personal conectado. Desconéctalo antes de conectar otro.'
  }
  return null
}
