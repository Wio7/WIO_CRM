import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// PostgreSQL desechable en memoria. Aplica las migraciones REALES 116 y 129
// (129 dos veces: es idempotente) y mira las políticas con el rol authenticated.
const db = new PGlite()
const sql = (n: string) => readFileSync(`supabase/migrations/${n}.sql`, 'utf8')
const id = (n: string) => `00000000-0000-0000-0000-${n.padStart(12, '0')}`
const OFI = id('1'), OTRA = id('2')
const JEFE = id('a1'), ANA = id('a2'), LUIS = id('a3'), AJENO = id('a4'), VENDE = id('a5')
const L_OFI = id('b1'), L_ANA = id('b2'), L_VENDE = id('b3')
const C1 = id('c1'), C2 = id('c2'), C3 = id('c3')

async function como<T>(user: string, q: string): Promise<T[]> {
  await db.exec(`SELECT set_config('request.jwt.claim.sub', '${user}', false); SET ROLE authenticated;`)
  try { return (await db.query<T>(q)).rows } finally { await db.exec('RESET ROLE') }
}
const ids = async (user: string, tabla: string) => (await como<{ id: string }>(user, `SELECT id FROM ${tabla} ORDER BY id`)).map(r => r.id)

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth, public TO authenticated;
    CREATE TYPE account_role_enum AS ENUM ('owner', 'admin', 'agent', 'viewer');
    CREATE TABLE accounts(id uuid PRIMARY KEY);
    CREATE TABLE profiles(user_id uuid PRIMARY KEY, account_id uuid, account_role account_role_enum);
    CREATE FUNCTION is_account_member(a uuid, r account_role_enum DEFAULT 'viewer') RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT EXISTS (SELECT 1 FROM profiles WHERE user_id = auth.uid() AND account_id = a AND account_role <= r) $$;
    CREATE FUNCTION can_access_conversation(a uuid, u uuid, area text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT u = auth.uid() OR is_account_member(a, 'admin') $$;
    CREATE FUNCTION can_access_conversation(a uuid, u uuid, r account_role_enum) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT u = auth.uid() OR is_account_member(a, 'admin') $$;
    CREATE TABLE whatsapp_config(id uuid PRIMARY KEY, account_id uuid, is_primary boolean DEFAULT false);
    CREATE TABLE ai_configs(account_id uuid);
    CREATE TABLE contacts(id uuid PRIMARY KEY, account_id uuid, phone text, name text);
    CREATE TABLE conversations(id uuid PRIMARY KEY, account_id uuid, contact_id uuid, line_id uuid, assigned_agent_id uuid, area text);
    CREATE TABLE messages(id uuid PRIMARY KEY, conversation_id uuid);
    CREATE TABLE deals(id uuid PRIMARY KEY, account_id uuid, contact_id uuid);
    ALTER TABLE contacts ENABLE ROW LEVEL SECURITY; ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE messages ENABLE ROW LEVEL SECURITY; ALTER TABLE deals ENABLE ROW LEVEL SECURITY;
    CREATE POLICY contacts_select ON contacts FOR SELECT USING (is_account_member(account_id, 'admin')
      OR EXISTS (SELECT 1 FROM conversations c WHERE c.contact_id = contacts.id AND c.assigned_agent_id = auth.uid()));
    CREATE POLICY deals_select ON deals FOR SELECT USING (is_account_member(account_id));
    GRANT SELECT, UPDATE ON contacts, conversations, messages, deals TO authenticated;
    INSERT INTO auth.users SELECT unnest(ARRAY['${JEFE}','${ANA}','${LUIS}','${AJENO}','${VENDE}']::uuid[]);
    INSERT INTO accounts VALUES ('${OFI}'), ('${OTRA}');
    INSERT INTO profiles VALUES ('${JEFE}','${OFI}','owner'), ('${ANA}','${OFI}','agent'), ('${LUIS}','${OFI}','agent'),
      ('${AJENO}','${OTRA}','owner'), ('${VENDE}','${OTRA}','agent');
  `)
  await db.exec(sql('116_whatsapp_personal_ia'))
  await db.exec(sql('129_filtro_chats_personales'))
  await db.exec(sql('129_filtro_chats_personales'))
  await db.exec(`
    UPDATE accounts SET filtrar_personales = true WHERE id = '${OFI}';
    INSERT INTO whatsapp_config(id, account_id, is_primary, line_kind, owner_user_id) VALUES
      ('${L_OFI}','${OFI}',true,'negocio',null), ('${L_ANA}','${OFI}',false,'personal','${ANA}'),
      ('${L_VENDE}','${OTRA}',false,'personal','${VENDE}');
    INSERT INTO contacts VALUES ('${C1}','${OFI}','+51 911 111 111','Cliente 1'), ('${C2}','${OFI}','922222222','Cliente 2'),
      ('${C3}','${OTRA}','51933333333','Privado');
    INSERT INTO conversations VALUES ('${id('d1')}','${OFI}','${C1}','${L_OFI}',null,null),
      ('${id('d2')}','${OFI}','${C2}','${L_OFI}','${LUIS}',null), ('${id('d3')}','${OTRA}','${C3}','${L_VENDE}',null,null);
    INSERT INTO deals VALUES ('${id('e1')}','${OFI}','${C1}'), ('${id('e2')}','${OFI}','${C2}'), ('${id('e3')}','${OTRA}','${C3}');
  `)
})
afterAll(() => db.close())

describe('129: filtro de chats personales', () => {
  it('la línea personal nace filtrada solo si la cuenta lo activó', async () => {
    const r = await db.query<{ id: string; solo_validados: boolean }>('SELECT id, solo_validados FROM whatsapp_config ORDER BY id')
    expect(r.rows.map(x => x.solo_validados)).toEqual([false, true, false])
  })
  it('una línea ya conectada no se puede filtrar después ni volver del negocio', async () => {
    await db.exec(`UPDATE whatsapp_config SET solo_validados = NOT solo_validados, line_kind = 'negocio'`)
    const r = await db.query<{ solo_validados: boolean; line_kind: string }>('SELECT solo_validados, line_kind FROM whatsapp_config ORDER BY id')
    expect(r.rows).toEqual([{ solo_validados: false, line_kind: 'negocio' }, { solo_validados: true, line_kind: 'personal' }, { solo_validados: false, line_kind: 'personal' }])
  })
  it('derivar un chat de la oficina valida al cliente, con el 51 puesto y sin duplicar', async () => {
    await db.exec(`UPDATE conversations SET assigned_agent_id = '${ANA}' WHERE id = '${id('d1')}';
      UPDATE conversations SET assigned_agent_id = '${ANA}', area = 'ventas' WHERE id = '${id('d1')}';`)
    const r = await db.query('SELECT asesor_id, telefono, nombre, origen FROM leads_validados ORDER BY telefono')
    expect(r.rows).toEqual([
      { asesor_id: ANA, telefono: '51911111111', nombre: 'Cliente 1', origen: 'oficina' },
      { asesor_id: LUIS, telefono: '51922222222', nombre: 'Cliente 2', origen: 'oficina' },
    ])
  })
  it('una cuenta sin filtro no arma lista', async () => {
    expect((await db.query(`SELECT 1 FROM leads_validados WHERE account_id = '${OTRA}'`)).rows).toEqual([])
  })
  it('el asesor agrega solo a su lista; nadie valida por otro', async () => {
    const alta = (user: string, asesor: string, origen = 'asesor') =>
      como(user, `INSERT INTO leads_validados(account_id, asesor_id, telefono, origen) VALUES ('${OFI}','${asesor}','944 444 444','${origen}')`)
    await alta(ANA, ANA)
    await expect(alta(LUIS, ANA)).rejects.toThrow(/row-level security/)
    await expect(alta(JEFE, ANA)).rejects.toThrow(/row-level security/)
    await expect(alta(LUIS, LUIS, 'oficina')).rejects.toThrow(/row-level security/)
    await expect(alta(AJENO, AJENO)).rejects.toThrow(/row-level security/)
    expect(await ids(LUIS, 'leads_validados')).toHaveLength(1)
    expect(await ids(ANA, 'leads_validados')).toHaveLength(2)
    expect(await ids(JEFE, 'leads_validados')).toHaveLength(3)
    expect(await ids(AJENO, 'leads_validados')).toHaveLength(0)
  })
  it('la oficina lee la línea filtrada; otro asesor no; la línea sin filtro solo su dueño', async () => {
    await db.exec(`INSERT INTO conversations VALUES ('${id('d4')}','${OFI}','${C1}','${L_ANA}',null,null);
      INSERT INTO messages VALUES ('${id('f3')}','${id('d3')}'), ('${id('f4')}','${id('d4')}');`)
    expect(await ids(JEFE, 'messages')).toEqual([id('f4')])
    expect(await ids(ANA, 'messages')).toEqual([id('f4')])
    expect(await ids(LUIS, 'messages')).toEqual([])
    expect(await ids(AJENO, 'messages')).toEqual([])
    expect(await ids(VENDE, 'messages')).toEqual([id('f3')])
    expect(await ids(JEFE, 'conversations')).toEqual([id('d1'), id('d2'), id('d4')])
    expect(await ids(AJENO, 'conversations')).toEqual([])
  })
  it('embudo: con filtro cada asesor ve lo suyo; sin filtro sigue igual', async () => {
    expect(await ids(ANA, 'deals')).toEqual([id('e1')])
    expect(await ids(LUIS, 'deals')).toEqual([id('e2')])
    expect(await ids(JEFE, 'deals')).toEqual([id('e1'), id('e2')])
    expect(await ids(VENDE, 'deals')).toEqual([id('e3')])
  })
})
