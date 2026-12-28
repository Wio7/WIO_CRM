import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from './phone-utils'

export interface LineaFiltrable {
  account_id?: string
  line_kind?: string | null
  owner_user_id?: string | null
  /** 129. Sin la migración llega undefined y la línea se comporta como siempre. */
  solo_validados?: boolean | null
}

export const lineaFiltrada = (linea: LineaFiltrable) => linea.line_kind === 'personal' && linea.solo_validados === true

/**
 * ¿Se guarda un chat con este número en esta línea? (129)
 * En una línea filtrada solo si el número está en la lista de su dueño. Ante
 * cualquier duda (sin dueño, sin número, error de base) la respuesta es no:
 * un chat personal guardado no se puede "desver".
 */
export async function seGuarda(db: SupabaseClient, linea: LineaFiltrable, telefono: string): Promise<boolean> {
  if (!lineaFiltrada(linea)) return true
  const numero = normalizePhone(telefono)
  if (!numero || !linea.owner_user_id || !linea.account_id) return false
  const { data, error } = await db.from('leads_validados').select('id')
    .eq('account_id', linea.account_id).eq('asesor_id', linea.owner_user_id).eq('telefono', numero).maybeSingle()
  // Sin el número en el registro: puede ser un contacto personal.
  if (error) console.error('[leads-validados] no se pudo revisar la lista:', error.message)
  return !error && Boolean(data)
}
