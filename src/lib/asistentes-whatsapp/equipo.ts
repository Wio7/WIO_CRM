// ============================================================
// El equipo de Golden Habitat escribe al mismo número de WhatsApp que los
// clientes. Antes de tratar un mensaje como de cliente, el webhook pregunta
// aquí si quien escribe es del equipo y tiene algún asistente:
//
//   - 💼 Golden Caja: quien ve alguna caja (los encargados, sólo la suya).
//   - 🏠 Golden App: los dueños de caja (Bryce y Eric), el Asistente Golden.
//   - ⚖️ Golden Legal: los dueños de caja y el equipo legal; consulta y arma
//     cronogramas, contratos, cartas y pedidos de ficha (documentos-legal.ts).
//   - Un asistente por área (areas.ts): cada número de whatsapp_team_phones ve
//     SÓLO el de su área. Los dueños los ven todos.
//
// Si lo es, el mensaje se queda aquí: no se crea contacto ni conversación,
// no corre la IA de clientes ni las automatizaciones y no se avisa a los
// asesores. Si no lo es (o eligió escribir como cliente: el botón tras tocar
// Golden App, o /cliente), devuelve false y el webhook sigue igual que siempre.
//
// La conversación vuelve a empezar tras una hora sin escribir, o con un
// "hola": sale el menú con los asistentes y cada uno sólo recuerda lo dicho
// desde ese nuevo comienzo. Lo que escribió antes de elegir lo contesta el
// asistente que elija.
//
// La función se enciende por organización (whatsapp_team_accounts, 075).
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { supabaseAdmin } from "@/lib/flows/admin-client";
import { conversar, responder, ErrorAsistente } from "@/lib/assistant/run";
import { transcribirAudioDeWhatsApp } from "@/lib/ai/transcribir";
import { checkRateLimit } from "@/lib/rate-limit";
import { normalizePhone } from "@/lib/whatsapp/phone-utils";
import { downloadMedia, getMediaUrl, sendDocumentFile, sendInteractiveButtons, sendInteractiveList, sendTextMessage } from "@/lib/whatsapp/meta-api";

import { comoLaPersona, ejecutorCaja, herramientasCaja, instruccionesCaja, type ContextoCaja } from "./caja";
import { AREAS, areaDelRol, ejecutorArea, herramientasArea, instruccionesArea, saludoArea, type Area } from "./areas";
import {
  ejecutorAcciones,
  hacerAccion,
  herramientasDeAcciones,
  instruccionesDeAcciones,
  textoDeAccion,
  tieneAcciones,
  type ComandoAccion,
  type PropuestaAccion,
  type ResumenAccion,
} from "./acciones";
import { HERRAMIENTAS_LEGAL, ejecutorLegal, fotoLegal, instruccionesLegal, saludoLegal } from "./legal";
import { diaDeGerencia, textoDelDia } from "./pendientes";
import { clienteDeLaPersona, tokenDeLaPersona } from "./sesion";
import {
  ErrorDocumento,
  HERRAMIENTAS_DOCUMENTOS,
  NOMBRE_DOCUMENTO,
  borradorVigente,
  ejecutorDocumentos,
  instruccionesDocumentos,
  leerResumen,
  frase,
  pedirDocumento,
  textoDelDocumento,
  type FilaBorrador,
  type PropuestaDocumento,
} from "./documentos-legal";
import {
  HERRAMIENTAS_COBRO,
  INSTRUCCIONES_COBRO,
  TIPOS_VOUCHER,
  ejecutorCobro,
  leerVoucher,
  lineaDeCobro,
  mensajeDelVoucher,
  registrarCobro,
  rutaVoucher,
  textoDelCobro,
  type BorradorCobro,
} from "./cobros";
import {
  MODOS,
  aWhatsApp,
  esSoloSaludo,
  leerComando,
  lineaDeMovimiento,
  recortar,
  resumenDelDia,
  textoDelBorrador,
  type Borrador,
  type Modo,
  type VistaDelDia,
} from "./texto";

const MENSAJES_DE_MEMORIA = 16;
const esArea = (m: Modo): m is Area => (AREAS as readonly string[]).includes(m);
const LIMITE = { limit: 20, windowMs: 60_000 };
/** Sin escribir por más de esto, la conversación vuelve a empezar con el menú. */
export const PAUSA_PARA_REINICIAR_MS = 60 * 60 * 1000;

/** Lo mínimo del mensaje de Meta que hace falta aquí. */
export interface MensajeEntrante {
  id: string;
  from: string;
  type: string;
  text?: { body: string };
  audio?: { id: string };
  /** Fotos y PDF: en 💰 Cobranzas son vouchers de pago (cobros.ts). */
  image?: { id: string; mime_type?: string; caption?: string };
  document?: { id: string; mime_type?: string; caption?: string; filename?: string };
  interactive?: { button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
  /** El botón de una plantilla (el "Ver detalle" del resumen nocturno). */
  button?: { text: string; payload?: string };
}

interface Sesion {
  mode: string | null;
  last_inbound_at: string | null;
  session_started_at: string | null;
  pending_question: string | null;
}

interface Persona {
  userId: string;
  nombre: string;
  accountId: string;
  modos: Modo[];
  esDueno: boolean;
  /** Su número está en whatsapp_team_phones. */
  enLista: boolean;
  vista: VistaDelDia | null;
}

/** Qué asistentes tiene la persona, en el orden de los botones. */
async function quienEs(
  db: SupabaseClient,
  accountId: string,
  miembro: { user_id: string; name: string },
  telefono: string,
): Promise<Persona> {
  let vista: VistaDelDia | null = null;
  try {
    vista = await comoLaPersona<VistaDelDia>({ db, userId: miembro.user_id }, "overview");
  } catch {
    // Sin acceso a cajas: puede tener otro asistente.
  }
  // Todo con la clave de servicio: flujo_rol es interna y la sesión de la persona no puede llamarla.
  const deLaPersona = (tabla: string, columna: string) =>
    db.from(tabla).select(columna).eq("account_id", accountId).eq("user_id", miembro.user_id).maybeSingle();
  const [{ data: legalEncendido }, equipoLegal, equipoTecnica, perfil, lista] = await Promise.all([
    db.from("legal_enabled_accounts").select("account_id").eq("account_id", accountId).maybeSingle(),
    deLaPersona("legal_members", "user_id"),
    deLaPersona("tecnica_members", "user_id"),
    deLaPersona("profiles", "area"),
    db
      .from("whatsapp_team_phones")
      .select("phone")
      .eq("account_id", accountId)
      .eq("phone", telefono.replace(/\D/g, "").slice(-9))
      .maybeSingle(),
  ]);
  for (const r of [perfil, lista]) if (r.error) console.error("[equipo] no se pudo leer el área:", r.error.message);

  // Un número de la lista del equipo es de su área y nada más, aunque su cuenta tenga más permisos.
  const enLista = !!lista.data;
  const esDueno = !enLista && !!vista?.isOwner;
  const areaPerfil = (perfil.data as { area?: string | null } | null)?.area ?? null;
  const area = esDueno ? "gerencia" : (areaDelRol(areaPerfil) ?? (areaPerfil !== "legal" && equipoTecnica.data ? "tecnica" : null));
  const esLegal = areaPerfil === "legal" || (!area && !!equipoLegal.data);
  const modos: Modo[] = [];
  if (area === "gerencia") {
    // Dueños y Gerencia (Bryce, 2026-12-10): Gerencia para el resumen general y
    // cada área por separado para el detalle; Golden App trae lo de ventas.
    modos.push("gerencia");
    if (esDueno) modos.push("app");
    modos.push("administracion", "cobranzas");
    if (legalEncendido) modos.push("legal");
    modos.push("marketing", "tecnica");
    if (vista?.boxes.length) modos.push("caja");
  } else {
    // Ventas todavía no tiene asistentes por WhatsApp (Bryce, 2026-12-10).
    if (area) modos.push(area);
    else if (esLegal && legalEncendido) modos.push("legal");
    // La caja: a los encargados de siempre y a Administración, que lleva la caja chica.
    if (vista?.boxes.length && (!enLista || area === "administracion")) modos.push("caja");
  }
  return { userId: miembro.user_id, nombre: miembro.name, accountId, modos, esDueno, enLista, vista };
}

/**
 * Atiende el mensaje si viene de alguien del equipo con algún asistente.
 * @returns true si lo atendió (el webhook no debe tratarlo como cliente)
 */
export async function atenderEquipo(e: {
  mensaje: MensajeEntrante;
  accountId: string;
  phoneNumberId: string;
  accessToken: string;
}): Promise<boolean> {
  const db = supabaseAdmin();
  const { data: miembros, error } = await db.rpc("whatsapp_team_member", {
    p_account: e.accountId,
    p_phone: normalizePhone(e.mensaje.from),
  });
  // Sin la migración 075, o si falla la consulta, todo sigue como siempre.
  if (error || !miembros?.length) return false;

  const persona = await quienEs(db, e.accountId, miembros[0] as { user_id: string; name: string }, e.mensaje.from);
  if (!persona.modos.length) {
    // Sin ningún asistente: se le atiende como hoy.
    if (!persona.enLista) return false;
    // Es del equipo pero algo está mal configurado: se avisa, no pasa por cliente.
    console.error("[equipo] número del equipo sin área:", persona.userId);
    await sendTextMessage({
      phoneNumberId: e.phoneNumberId,
      accessToken: e.accessToken,
      to: e.mensaje.from,
      text: `Hola, ${persona.nombre}. Tu número es del equipo, pero tu cuenta no tiene un área asignada y por eso no puedo abrir tu asistente. Avísale a Bryce.`,
    });
    return true;
  }

  const { data: fila } = await db
    .from("whatsapp_team_sessions")
    .select("mode, last_inbound_at, session_started_at, pending_question")
    .eq("account_id", e.accountId)
    .eq("user_id", persona.userId)
    .maybeSingle();
  const sesion: Sesion = fila ?? { mode: null, last_inbound_at: null, session_started_at: null, pending_question: null };

  // Probando como cliente: sólo /salir lo trae de vuelta.
  if (sesion.mode === "cliente" && leerComando(e.mensaje.text?.body ?? "") !== "salir") return false;

  const turno = new Turno(e, db, persona, sesion);
  try {
    await turno.atender();
  } catch (err) {
    console.error("[equipo] no se pudo atender:", err);
    await turno.enviar("Se me cruzó algo y no pude responder. Intenta de nuevo en un momento.");
  }
  return true;
}

class Turno {
  constructor(
    private readonly e: Parameters<typeof atenderEquipo>[0],
    private readonly db: SupabaseClient,
    private readonly persona: Persona,
    private readonly sesion: Sesion,
  ) {}

  private get ctxCaja(): ContextoCaja {
    return {
      db: this.db,
      userId: this.persona.userId,
      accountId: this.persona.accountId,
      nombre: this.persona.nombre,
      esDueno: this.persona.esDueno,
    };
  }

  private modoActual(): Modo | null {
    const m = this.sesion.mode as Modo | null;
    return m && this.persona.modos.includes(m) ? m : null;
  }

  async atender() {
    const antes = this.sesion.last_inbound_at;
    const enPausa = !antes || Date.now() - new Date(antes).getTime() > PAUSA_PARA_REINICIAR_MS;
    await this.guardarSesion({ last_inbound_at: new Date().toISOString() });

    if (!checkRateLimit(`wa-equipo:${this.persona.userId}`, LIMITE).success) {
      await this.enviar("Vas muy rápido. Espera un minuto y me escribes de nuevo.");
      return;
    }

    // Tocó "Ver pendientes" en la plantilla de la mañana: va la lista completa.
    if (this.e.mensaje.type === "button" && /pendiente/i.test(this.e.mensaje.button?.text ?? "") && this.persona.modos.includes("gerencia")) {
      return this.contarPendientes();
    }

    // Tocó "Ver detalle" en la plantilla del resumen: va el detalle del día.
    if (this.e.mensaje.type === "button" && this.persona.modos.includes("caja")) return this.elegir("caja");

    const boton = this.e.mensaje.interactive?.button_reply?.id ?? this.e.mensaje.interactive?.list_reply?.id;
    if (boton) return this.tocoBoton(boton);

    const archivo = this.e.mensaje.image ?? this.e.mensaje.document;
    if (archivo) return this.recibirArchivo(archivo);

    let texto = this.e.mensaje.text?.body?.trim() ?? "";
    if (this.e.mensaje.type === "audio" && this.e.mensaje.audio?.id) {
      texto = (await transcribirAudioDeWhatsApp(this.e.mensaje.audio.id, this.e.accessToken)).trim();
      if (!texto) {
        await this.enviar("No te entendí el audio. ¿Me lo repites o me lo escribes?");
        return;
      }
    }
    if (!texto) {
      await this.enviar(
        this.persona.modos.includes("cobranzas")
          ? "Entiendo texto, notas de voz y fotos de vouchers (en 💰 Cobranzas)."
          : "Por ahora entiendo texto y notas de voz.",
      );
      return;
    }

    const comando = leerComando(texto);
    if (comando) return this.ejecutarComando(comando);

    const modo = this.modoActual();
    if (enPausa || !modo || !this.sesion.session_started_at || esSoloSaludo(texto)) {
      await this.empezarDeNuevo(esSoloSaludo(texto) ? null : texto);
      return this.abrir();
    }
    await this.preguntar(modo, texto);
  }

  private async ejecutarComando(comando: NonNullable<ReturnType<typeof leerComando>>) {
    switch (comando) {
      case "menu":
      case "salir":
        await this.empezarDeNuevo(null);
        return this.abrir();
      case "caja":
      case "app":
      case "legal":
      case "administracion":
      case "cobranzas":
      case "gerencia":
      case "marketing":
      case "tecnica":
        if (!this.persona.modos.includes(comando)) {
          await this.enviar(`No tienes acceso a ${MODOS[comando].nombre} por WhatsApp.`);
          return;
        }
        await this.empezarDeNuevo(null);
        return this.elegir(comando);
      case "resumen":
        if (!this.persona.vista?.boxes.length) {
          await this.enviar("No tienes ninguna caja a la vista.");
          return;
        }
        await this.enviar(`${MODOS.caja.marca}\n${resumenDelDia(this.persona.vista)}`);
        return;
      case "cliente":
        return this.pasarACliente();
      case "olvidar": {
        const modo = this.modoActual();
        if (!modo) {
          await this.enviar("Primero elige un asistente: escribe /menu.");
          return;
        }
        if (modo === "app") {
          const db = await clienteDeLaPersona(this.persona.userId);
          await db.from("assistant_messages").delete().eq("user_id", this.persona.userId);
        } else {
          await this.db
            .from("whatsapp_team_messages")
            .delete()
            .eq("user_id", this.persona.userId)
            .eq("account_id", this.persona.accountId)
            .eq("mode", modo);
        }
        await this.enviar(`${MODOS[modo].marca}\nEmpezamos de cero: olvidé nuestra conversación.`);
        return;
      }
    }
  }

  /** Nueva conversación: sin asistente elegido y con la memoria desde ahora. */
  private async empezarDeNuevo(pendiente: string | null) {
    await this.guardarSesion({
      mode: null,
      session_started_at: new Date().toISOString(),
      pending_question: pendiente ? pendiente.slice(0, 2000) : null,
    });
  }

  /** Lo que Gerencia tiene por hacer hoy (pendientes.ts), y se queda en ese asistente. */
  private async contarPendientes() {
    await this.guardarSesion({ mode: "gerencia", pending_question: null, session_started_at: new Date().toISOString() });
    const { userId, nombre } = this.persona;
    const texto = textoDelDia(await diaDeGerencia(await clienteDeLaPersona(userId), userId), `Hola, ${nombre}. Esto es lo de hoy.`);
    await this.recordar("gerencia", "assistant", texto);
    await this.enviar(`${MODOS.gerencia.marca}\n${texto}`);
  }

  /** Con un solo asistente se entra directo; con varios, el menú. */
  private async abrir() {
    if (this.persona.modos.length === 1) return this.elegir(this.persona.modos[0]);
    const espera = this.sesion.pending_question ? "\n\nTe contesta el que elijas." : "";
    // WhatsApp admite hasta 3 botones; con más asistentes va una lista.
    if (this.persona.modos.length > 3) {
      await sendInteractiveList({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        bodyText: `Hola, ${this.persona.nombre}. ¿Con qué asistente quieres hablar?${espera}`,
        footerText: "Cambia cuando quieras con /menu",
        buttonLabel: "Ver asistentes",
        sections: [{ title: "Asistentes", rows: this.persona.modos.map((m) => ({ id: `modo:${m}`, title: MODOS[m].boton })) }],
      });
      return;
    }
    await sendInteractiveButtons({
      phoneNumberId: this.e.phoneNumberId,
      accessToken: this.e.accessToken,
      to: this.e.mensaje.from,
      bodyText: `Hola, ${this.persona.nombre}. ¿Con qué asistente quieres hablar?${espera}`,
      footerText: "Cambia cuando quieras con /menu",
      buttons: this.persona.modos.map((m) => ({ id: `modo:${m}`, title: MODOS[m].boton })),
    });
  }

  /** Al tocar Golden App: entrar al asistente o probar el número como cliente. */
  private async preguntarComoEscribe() {
    await sendInteractiveButtons({
      phoneNumberId: this.e.phoneNumberId,
      accessToken: this.e.accessToken,
      to: this.e.mensaje.from,
      bodyText: `${MODOS.app.marca}
¿Cómo quieres escribir, ${this.persona.nombre}?`,
      footerText: "Como cliente, tus mensajes entran a la bandeja",
      buttons: [
        { id: "app:cliente", title: "Como cliente" },
        { id: "app:asistente", title: "Como asistente" },
      ],
    });
  }

  /** Desde aquí lo atiende el flujo de clientes, hasta que escriba /salir. */
  private async pasarACliente() {
    await this.guardarSesion({ mode: "cliente", pending_question: null });
    await this.enviar(
      "Listo: desde ahora este número te atiende como a un cliente y lo que escribas entra a la bandeja del CRM. Escribe /salir para volver a tus asistentes.",
    );
  }

  private async elegir(modo: Modo) {
    const pendiente = this.sesion.pending_question;
    await this.guardarSesion({
      mode: modo,
      pending_question: null,
      ...(this.sesion.session_started_at ? {} : { session_started_at: new Date().toISOString() }),
    });
    await this.saludar(modo);
    if (pendiente) await this.preguntar(modo, pendiente);
  }

  private async saludar(modo: Modo) {
    const { nombre } = this.persona;
    if (modo === "caja") {
      const vista = this.persona.vista!;
      const nombres = vista.boxes.map((c) => c.name);
      const lista = nombres.length > 1 ? `${nombres.slice(0, -1).join(", ")} y ${nombres.at(-1)}` : nombres[0];
      const cierre = this.persona.esDueno
        ? "Pregúntame lo que quieras o dicta un gasto (también por nota de voz)."
        : "Pregúntame lo que quieras de tu caja.";
      await this.enviar(
        `${MODOS.caja.marca}\n${resumenDelDia(vista, `Hola, ${nombre}. Esto es lo que pasó hoy en ${lista}:`)}\n\n${cierre}`,
      );
      return;
    }
    if (modo === "app") {
      await this.enviar(
        `${MODOS.app.marca}\nHola, ${nombre}. Soy el Asistente Golden: tus clientes, la agenda, el catálogo y el equipo. ¿Qué necesitas?`,
      );
      return;
    }
    if (esArea(modo)) {
      await this.enviar(`${MODOS[modo].marca}\n${saludoArea(modo, nombre)}`);
      return;
    }
    try {
      const foto = await fotoLegal(await clienteDeLaPersona(this.persona.userId));
      await this.enviar(`${MODOS.legal.marca}\n${saludoLegal(nombre, foto)}`);
    } catch (err) {
      console.error("[equipo] Golden Legal:", err);
      await this.enviar(`${MODOS.legal.marca}\nNo pude entrar a Golden Legal ahora. ${err instanceof Error ? err.message : ""}`);
    }
  }

  private async preguntar(modo: Modo, pregunta: string) {
    let respuesta: string;
    let propuesta: ReturnType<ReturnType<typeof ejecutorCaja>["propuesta"]> = null;
    let cobro: { id: string; borrador: BorradorCobro } | null = null;
    let documento: PropuestaDocumento | null = null;
    let accion: PropuestaAccion | null = null;
    try {
      if (modo === "app") {
        respuesta = await this.preguntarApp(pregunta);
      } else {
        const historial = await this.hilo(modo);
        if (modo === "caja") {
          const caja = ejecutorCaja(this.ctxCaja);
          respuesta = await conversar({
            db: this.db,
            accountId: this.persona.accountId,
            sistema: instruccionesCaja(this.ctxCaja),
            herramientas: herramientasCaja(this.ctxCaja),
            ejecutar: caja.ejecutar,
            historial,
            pregunta,
          });
          propuesta = caja.propuesta();
        } else if (esArea(modo)) {
          const db = await clienteDeLaPersona(this.persona.userId);
          const ctx = { db, nombre: this.persona.nombre };
          const delArea = ejecutorArea(modo, ctx);
          // Cobranzas además registra pagos con voucher (cobros.ts).
          const pagos =
            modo === "cobranzas"
              ? ejecutorCobro({ db, admin: this.db, accountId: this.persona.accountId, userId: this.persona.userId })
              : null;
          // Y Cobranzas, Marketing y Gerencia hacen otras cosas con su botón (acciones.ts).
          const acciones = tieneAcciones(modo)
            ? ejecutorAcciones({ db, admin: this.db, accountId: this.persona.accountId, userId: this.persona.userId, area: modo })
            : null;
          respuesta = await conversar({
            db,
            accountId: this.persona.accountId,
            sistema: [instruccionesArea(modo, ctx), pagos && INSTRUCCIONES_COBRO, tieneAcciones(modo) && instruccionesDeAcciones(modo)]
              .filter(Boolean)
              .join("\n"),
            herramientas: [
              ...herramientasArea(modo),
              ...(pagos ? HERRAMIENTAS_COBRO : []),
              ...(tieneAcciones(modo) ? herramientasDeAcciones(modo) : []),
            ],
            ejecutar: (n, a) => (pagos?.maneja(n) ? pagos.ejecutar(n, a) : acciones?.maneja(n) ? acciones.ejecutar(n, a) : delArea(n, a)),
            historial,
            pregunta,
          });
          cobro = pagos?.propuesta() ?? null;
          accion = acciones?.propuesta() ?? null;
        } else {
          const db = await clienteDeLaPersona(this.persona.userId);
          const ctx = { db, nombre: this.persona.nombre };
          const consultas = ejecutorLegal(ctx);
          const { accountId, userId } = this.persona;
          const vigente = await borradorVigente(this.db, accountId, userId);
          const documentos = ejecutorDocumentos({ admin: this.db, accountId, userId, token: () => tokenDeLaPersona(userId), db, vigente });
          respuesta = await conversar({
            db,
            accountId,
            sistema: `${instruccionesLegal(ctx)}\n${instruccionesDocumentos(vigente)}`,
            herramientas: [...HERRAMIENTAS_LEGAL, ...HERRAMIENTAS_DOCUMENTOS],
            ejecutar: (n, a) => (documentos.maneja(n) ? documentos.ejecutar(n, a) : consultas(n, a)),
            historial,
            pregunta,
          });
          documento = documentos.propuesta();
        }
        await this.recordar(modo, "user", pregunta);
        await this.recordar(modo, "assistant", respuesta);
      }
    } catch (err) {
      const motivo = err instanceof ErrorAsistente || err instanceof Error ? err.message : "Algo falló.";
      console.error(`[equipo] ${modo}:`, err);
      await this.enviar(`${MODOS[modo].marca}\nNo pude pensar la respuesta ahora. ${motivo}`);
      return;
    }

    await this.enviar(`${MODOS[modo].marca}\n${aWhatsApp(respuesta)}`);

    if (propuesta) {
      await sendInteractiveButtons({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        bodyText: recortar(textoDelBorrador(propuesta.borrador), 1024),
        footerText: "El borrador vence en 10 minutos",
        buttons: [
          { id: `caja:si:${propuesta.id}`, title: "✅ Sí, guardar" },
          { id: `caja:corregir:${propuesta.id}`, title: "✏️ Corregir" },
          { id: `caja:cancelar:${propuesta.id}`, title: "❌ Cancelar" },
        ],
      });
    }
    if (documento) await this.mostrarDocumento(documento);
    if (accion) {
      await sendInteractiveButtons({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        bodyText: recortar(textoDeAccion(accion.resumen), 1024),
        footerText: "El borrador vence en 10 minutos",
        buttons: [
          { id: `accion:si:${accion.id}`, title: accion.resumen.boton },
          { id: `accion:corregir:${accion.id}`, title: "✏️ Corregir" },
          { id: `accion:cancelar:${accion.id}`, title: "❌ Cancelar" },
        ],
      });
    }
    if (cobro) {
      await sendInteractiveButtons({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        bodyText: recortar(textoDelCobro(cobro.borrador), 1024),
        footerText: "El borrador vence en 10 minutos",
        buttons: [
          { id: `cobro:si:${cobro.id}`, title: "✅ Sí, guardar" },
          { id: `cobro:corregir:${cobro.id}`, title: "✏️ Corregir" },
          { id: `cobro:cancelar:${cobro.id}`, title: "❌ Cancelar" },
        ],
      });
    }
  }

  /** El archivo del borrador (si es una versión nueva) y sus botones. */
  private async mostrarDocumento(p: PropuestaDocumento) {
    if (p.documento) {
      const llego = await this.enviarArchivo(p.documento, `BORRADOR - ${p.documento.nombre}`, "Borrador para revisar. Todavía no es el definitivo.");
      if (!llego) {
        await this.enviar(`${MODOS.legal.marca}\nArmé el borrador, pero no pude mandarte el archivo. Escríbeme "mándalo de nuevo".`);
        return;
      }
    }
    await sendInteractiveButtons({
      phoneNumberId: this.e.phoneNumberId,
      accessToken: this.e.accessToken,
      to: this.e.mensaje.from,
      bodyText: recortar(textoDelDocumento(p), 1024),
      footerText: "El borrador vence en 24 horas",
      buttons: [
        { id: `doc:si:${p.id}`, title: "✅ Aprobar" },
        { id: `doc:corregir:${p.id}`, title: "✏️ Corregir" },
        { id: `doc:cancelar:${p.id}`, title: "❌ Cancelar" },
      ],
    });
  }

  private async enviarArchivo(d: { archivo: Buffer; mime: string }, filename: string, caption: string): Promise<boolean> {
    try {
      await sendDocumentFile({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        file: d.archivo,
        mimeType: d.mime,
        filename,
        caption,
      });
      return true;
    } catch (err) {
      console.error("[equipo] documento:", err);
      return false;
    }
  }

  /**
   * Una foto o un PDF. En 💰 Cobranzas es el voucher de un pago: se guarda en
   * client-docs con la sesión de la persona, la IA lo lee y el asistente arma
   * el borrador. Fuera de Cobranzas no se usa (se avisa).
   */
  private async recibirArchivo(archivo: { id: string; mime_type?: string; caption?: string }) {
    if (!this.persona.modos.includes("cobranzas")) {
      await this.enviar("Por ahora entiendo texto y notas de voz. Las fotos de vouchers se registran en 💰 Cobranzas.");
      return;
    }
    const marca = MODOS.cobranzas.marca;
    const mime = (archivo.mime_type ?? "").split(";")[0].trim().toLowerCase();
    if (!TIPOS_VOUCHER.includes(mime)) {
      await this.enviar(`${marca}\nMándame el voucher como foto o PDF.`);
      return;
    }
    if (this.sesion.mode !== "cobranzas" || !this.sesion.session_started_at) {
      await this.guardarSesion({ mode: "cobranzas", session_started_at: this.sesion.session_started_at ?? new Date().toISOString() });
    }
    let ruta: string;
    let contenido: Buffer;
    const db = await clienteDeLaPersona(this.persona.userId);
    try {
      const { url } = await getMediaUrl({ mediaId: archivo.id, accessToken: this.e.accessToken });
      contenido = (await downloadMedia({ downloadUrl: url, accessToken: this.e.accessToken })).buffer;
      if (contenido.length > 16 * 1024 * 1024) {
        await this.enviar(`${marca}\nEl archivo pesa más de 16 MB. Mándalo más liviano.`);
        return;
      }
      ruta = rutaVoucher(this.persona.accountId, mime);
      const { error } = await db.storage.from("client-docs").upload(ruta, contenido, { contentType: mime, upsert: false });
      if (error) throw new Error(error.message);
    } catch (err) {
      console.error("[equipo] voucher:", err);
      await this.enviar(`${marca}\nNo pude guardar el voucher. Mándalo de nuevo en un momento.`);
      return;
    }
    const lectura = await leerVoucher({ db: this.db, accountId: this.persona.accountId, archivo: contenido, mime });
    await this.preguntar("cobranzas", mensajeDelVoucher(ruta, lectura, archivo.caption?.trim() ?? ""));
  }

  /**
   * El Asistente Golden de siempre, con la sesión de la persona. Su hilo es
   * el mismo de la app (assistant_messages): lo que hable aquí lo ve allá.
   */
  private async preguntarApp(pregunta: string): Promise<string> {
    const db = await clienteDeLaPersona(this.persona.userId);
    const { data: perfil } = await db
      .from("profiles")
      .select("account_id, account_role, full_name, email, area")
      .eq("user_id", this.persona.userId)
      .maybeSingle();
    if (!perfil?.account_id) throw new Error("Tu perfil no tiene organización.");
    const ctx = {
      db,
      userId: this.persona.userId,
      accountId: perfil.account_id as string,
      rol: perfil.account_role as string,
      area: (perfil.area as string | null) ?? null,
      nombre: this.persona.nombre,
    };

    let consulta = db
      .from("assistant_messages")
      .select("role, content")
      .eq("user_id", ctx.userId)
      .order("created_at", { ascending: false })
      .limit(MENSAJES_DE_MEMORIA);
    if (this.sesion.session_started_at) consulta = consulta.gte("created_at", this.sesion.session_started_at);
    const { data: previos } = await consulta;

    const { texto, acciones } = await responder(
      ctx,
      ((previos ?? []) as { role: "user" | "assistant"; content: string }[]).reverse(),
      pregunta,
    );
    await db.from("assistant_messages").insert([
      { account_id: ctx.accountId, user_id: ctx.userId, role: "user", content: pregunta },
      { account_id: ctx.accountId, user_id: ctx.userId, role: "assistant", content: texto, actions: acciones.length ? acciones : null },
    ]);
    return texto;
  }

  /** El hilo del modo desde que empezó esta conversación. */
  private async hilo(modo: Exclude<Modo, "app">) {
    let consulta = this.db
      .from("whatsapp_team_messages")
      .select("role, content")
      .eq("user_id", this.persona.userId)
      .eq("account_id", this.persona.accountId)
      .eq("mode", modo)
      .order("created_at", { ascending: false })
      .limit(MENSAJES_DE_MEMORIA);
    if (this.sesion.session_started_at) consulta = consulta.gte("created_at", this.sesion.session_started_at);
    const { data } = await consulta;
    return ((data ?? []) as { role: "user" | "assistant"; content: string }[]).reverse();
  }

  private async tocoBoton(id: string) {
    const modo = id.match(/^modo:(caja|app|legal|administracion|cobranzas|gerencia|marketing|tecnica)$/)?.[1] as Modo | undefined;
    if (modo) {
      if (!this.persona.modos.includes(modo)) return this.abrir();
      if (modo === "app") return this.preguntarComoEscribe();
      return this.elegir(modo);
    }
    if (this.persona.modos.includes("app")) {
      if (id === "app:asistente") return this.elegir("app");
      if (id === "app:cliente") return this.pasarACliente();
    }
    const m = id.match(/^caja:(si|corregir|cancelar):([0-9a-f-]{36})$/);
    if (m) return this.decidirBorrador(m[1] as "si" | "corregir" | "cancelar", m[2]);
    const c = id.match(/^cobro:(si|corregir|cancelar):([0-9a-f-]{36})$/);
    if (c && this.persona.modos.includes("cobranzas")) return this.decidirCobro(c[1] as "si" | "corregir" | "cancelar", c[2]);
    const ac = id.match(/^accion:(si|corregir|cancelar):([0-9a-f-]{36})$/);
    if (ac) return this.decidirAccion(ac[1] as "si" | "corregir" | "cancelar", ac[2]);
    const doc = id.match(/^doc:(si|corregir|cancelar):([0-9a-f-]{36})$/);
    if (doc && this.persona.modos.includes("legal")) return this.decidirDocumento(doc[1] as "si" | "corregir" | "cancelar", doc[2]);
    return this.abrir();
  }

  /** Sólo un toque en "Sí, guardar" guarda plata; un "sí" escrito no cuenta. */
  private async decidirBorrador(accion: "si" | "corregir" | "cancelar", borradorId: string) {
    const marca = MODOS.caja.marca;
    const { data: d } = await this.db
      .from("whatsapp_team_drafts")
      .select("id, command, summary, status, expires_at")
      .eq("id", borradorId)
      .eq("user_id", this.persona.userId)
      .eq("account_id", this.persona.accountId)
      .maybeSingle();
    if (!d || ["cobro", "legal", "accion"].includes((d.command as { tipo?: string } | null)?.tipo ?? "")) {
      await this.enviar(`${marca}\nNo encontré ese borrador.`);
      return;
    }
    // Tocar un botón del borrador vuelve a Caja, aunque estuviera en otro asistente.
    if (this.sesion.mode !== "caja") await this.guardarSesion({ mode: "caja" });
    const borrador = JSON.parse(d.summary as string) as Borrador;
    const linea = lineaDeMovimiento(borrador);
    if (d.status === "saved") {
      await this.enviar(`${marca}\nEse ya quedó guardado: ${linea}`);
      return;
    }
    if (d.status !== "pending") {
      await this.enviar(`${marca}\nEse borrador ya no está activo. Si quieres registrarlo, dímelo de nuevo.`);
      return;
    }

    const cerrar = (status: "saved" | "cancelled" | "failed", resultId?: string) =>
      this.db
        .from("whatsapp_team_drafts")
        .update({ status, result_id: resultId ?? null, decided_at: new Date().toISOString() })
        .eq("id", d.id)
        .eq("status", "pending");

    if (accion === "cancelar") {
      await cerrar("cancelled");
      await this.recordar("caja", "assistant", `(Canceló el borrador: ${linea}. No se guardó.)`);
      await this.enviar(`${marca}\nCancelado. No guardé nada.`);
      return;
    }
    if (accion === "corregir") {
      await cerrar("cancelled");
      await this.recordar("caja", "assistant", `(Quiere corregir el borrador: ${linea}. Pregúntale qué cambia y vuelve a proponerlo.)`);
      await this.enviar(`${marca}\n¿Qué cambio? Dímelo y lo armo de nuevo.`);
      return;
    }
    if (new Date(d.expires_at as string).getTime() < Date.now()) {
      await cerrar("cancelled");
      await this.enviar(`${marca}\nEse borrador venció (duran 10 minutos). Dímelo de nuevo y lo vuelvo a armar.`);
      return;
    }

    try {
      const entrada = await comoLaPersona<string>(this.ctxCaja, "entry", d.command as Record<string, unknown>);
      await cerrar("saved", entrada);
      await this.recordar("caja", "assistant", `(Guardado: ${linea})`);
      await this.enviar(`${marca}\nListo: ${linea}`);
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Error desconocido";
      await cerrar("failed");
      await this.recordar("caja", "assistant", `(No se guardó ${linea}: ${motivo})`);
      await this.enviar(`${marca}\nNo se guardó: ${motivo}`);
    }
  }

  /** Igual que el de Caja: sólo el botón "Sí, guardar" registra el pago de la cuota. */
  private async decidirCobro(accion: "si" | "corregir" | "cancelar", borradorId: string) {
    const marca = MODOS.cobranzas.marca;
    const { data: d } = await this.db
      .from("whatsapp_team_drafts")
      .select("id, command, summary, status, expires_at")
      .eq("id", borradorId)
      .eq("user_id", this.persona.userId)
      .eq("account_id", this.persona.accountId)
      .maybeSingle();
    const command = (d?.command ?? null) as Record<string, unknown> | null;
    if (!d || command?.tipo !== "cobro") {
      await this.enviar(`${marca}\nNo encontré ese borrador.`);
      return;
    }
    if (this.sesion.mode !== "cobranzas") await this.guardarSesion({ mode: "cobranzas" });
    const linea = lineaDeCobro(JSON.parse(d.summary as string) as BorradorCobro);
    if (d.status === "saved") {
      await this.enviar(`${marca}\nEse pago ya quedó registrado: ${linea}`);
      return;
    }
    if (d.status !== "pending") {
      await this.enviar(`${marca}\nEse borrador ya no está activo. Mándame el voucher de nuevo si quieres registrarlo.`);
      return;
    }
    const cerrar = (status: "saved" | "cancelled" | "failed", resultId?: string) =>
      this.db
        .from("whatsapp_team_drafts")
        .update({ status, result_id: resultId ?? null, decided_at: new Date().toISOString() })
        .eq("id", d.id)
        .eq("status", "pending");

    if (accion === "cancelar") {
      await cerrar("cancelled");
      await this.recordar("cobranzas", "assistant", `(Canceló el pago: ${linea}. No se registró.)`);
      await this.enviar(`${marca}\nCancelado. No registré nada.`);
      return;
    }
    if (accion === "corregir") {
      await cerrar("cancelled");
      await this.recordar("cobranzas", "assistant", `(Quiere corregir el pago: ${linea}. Pregúntale qué cambia y vuelve a proponerlo con el mismo voucher.)`);
      await this.enviar(`${marca}\n¿Qué cambio? Dímelo y lo armo de nuevo con el mismo voucher.`);
      return;
    }
    if (new Date(d.expires_at as string).getTime() < Date.now()) {
      await cerrar("cancelled");
      await this.enviar(`${marca}\nEse borrador venció (duran 10 minutos). Dime "arma de nuevo el pago" y lo vuelvo a proponer.`);
      return;
    }
    try {
      const pago = await registrarCobro(await clienteDeLaPersona(this.persona.userId), command);
      await cerrar("saved", pago || undefined);
      await this.recordar("cobranzas", "assistant", `(Registrado: ${linea})`);
      await this.enviar(`${marca}\nListo, registrado: ${linea}. Ya se ve en la ficha del cliente con su voucher.`);
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Error desconocido";
      await cerrar("failed");
      await this.recordar("cobranzas", "assistant", `(No se registró ${linea}: ${motivo})`);
      await this.enviar(`${marca}\nNo se registró: ${motivo}`);
    }
  }

  /** Gestiones, tareas, publicaciones y aprobaciones (acciones.ts): sólo el botón las hace. */
  private async decidirAccion(accion: "si" | "corregir" | "cancelar", borradorId: string) {
    const { data: d } = await this.db
      .from("whatsapp_team_drafts")
      .select("id, command, summary, status, expires_at")
      .eq("id", borradorId)
      .eq("user_id", this.persona.userId)
      .eq("account_id", this.persona.accountId)
      .maybeSingle();
    const command = (d?.command ?? null) as ComandoAccion | null;
    // Si ya no tiene ese asistente, el borrador tampoco vale.
    if (!d || command?.tipo !== "accion" || !this.persona.modos.includes(command.area)) {
      await this.enviar("No encontré ese borrador.");
      return;
    }
    const { area } = command;
    const marca = MODOS[area].marca;
    if (this.sesion.mode !== area) await this.guardarSesion({ mode: area });
    const { linea } = JSON.parse(d.summary as string) as ResumenAccion;
    if (d.status !== "pending") {
      await this.enviar(`${marca}\n${d.status === "saved" ? `Eso ya está hecho: ${linea}` : "Ese borrador ya no está activo. Pídemelo de nuevo."}`);
      return;
    }
    /** Cambia el estado sólo si nadie lo cambió antes. Dice si le tocó a este toque. */
    const pasar = async (de: string, a: string): Promise<boolean> => {
      const { data: filas } = await this.db
        .from("whatsapp_team_drafts")
        .update({ status: a, decided_at: a === "pending" ? null : new Date().toISOString() })
        .eq("id", d.id)
        .eq("status", de)
        .select("id");
      return !!filas?.length;
    };
    if (accion !== "si") {
      if (!(await pasar("pending", "cancelled"))) return;
      const corrige = accion === "corregir";
      await this.recordar(
        area,
        "assistant",
        corrige ? `(Quiere corregir: ${linea}. Pregúntale qué cambia y vuelve a proponerlo.)` : `(Canceló: ${linea}. No se hizo.)`,
      );
      await this.enviar(`${marca}\n${corrige ? "¿Qué cambio? Dímelo y lo armo de nuevo." : "Cancelado. No hice nada."}`);
      return;
    }
    if (new Date(d.expires_at as string).getTime() < Date.now()) {
      await pasar("pending", "cancelled");
      await this.enviar(`${marca}\nEse borrador venció (duran 10 minutos). Pídemelo de nuevo.`);
      return;
    }
    // Se aparta antes de hacerlo: un doble toque no lo hace dos veces.
    if (!(await pasar("pending", "saved"))) return;
    try {
      const donde = await hacerAccion(await clienteDeLaPersona(this.persona.userId), borradorId, this.persona.accountId, command);
      await this.recordar(area, "assistant", `(Hecho: ${linea})`);
      await this.enviar(`${marca}\nListo: ${linea}. ${donde}`);
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Error desconocido";
      await pasar("saved", "pending");
      await this.recordar(area, "assistant", `(No se hizo ${linea}: ${motivo})`);
      await this.enviar(`${marca}\nNo se hizo: ${motivo}`);
    }
  }

  /** Documentos de Legal: sólo el botón Aprobar los deja definitivos, tal como la persona los vio. */
  private async decidirDocumento(accion: "si" | "corregir" | "cancelar", borradorId: string) {
    const marca = MODOS.legal.marca;
    const { data } = await this.db
      .from("whatsapp_team_drafts")
      .select("id, command, summary, status, expires_at")
      .eq("id", borradorId)
      .eq("user_id", this.persona.userId)
      .eq("account_id", this.persona.accountId)
      .maybeSingle();
    const d = data as FilaBorrador | null;
    if (!d || d.command?.tipo !== "legal" || !d.command.listo) {
      await this.enviar(`${marca}\nNo encontré ese borrador.`);
      return;
    }
    // Tocar un botón del documento sigue la conversación en Legal, aunque estuviera en otro asistente.
    await this.guardarSesion({
      mode: "legal",
      pending_question: null,
      ...(this.sesion.session_started_at ? {} : { session_started_at: new Date().toISOString() }),
    });
    const { doc, entrada, huella } = d.command;
    const que = NOMBRE_DOCUMENTO[doc];
    const { este, el, aprobado } = frase(doc);
    const linea = leerResumen(d.summary).resumen.slice(0, 2).join(" · ");

    if (d.status === "saved" && accion === "si") {
      if (doc === "ficha") {
        await this.enviar(`${marca}\nEse pedido ya está enviado a Técnica.`);
        return;
      }
      // Ya aprobado: se vuelve a mandar, sin guardarlo otra vez.
      try {
        const r = await pedirDocumento(await tokenDeLaPersona(this.persona.userId), { tipo: doc, accion: "definitivo", entrada, huella });
        const llego = r.estado === "listo" && (await this.enviarArchivo(r, r.nombre, "Documento definitivo."));
        await this.enviar(`${marca}\n${este} ${que} ya estaba ${aprobado}.${llego ? " Te lo mandé de nuevo." : " No pude mandarlo ahora: intenta en un momento."}`);
      } catch (err) {
        await this.enviar(`${marca}\n${este} ${que} ya estaba ${aprobado}, pero no pude mandarlo de nuevo. ${err instanceof Error ? err.message : ""}`);
      }
      return;
    }
    if (d.status !== "pending") {
      await this.enviar(`${marca}\n${d.status === "saved" ? `${este} ${que} ya está ${aprobado}.` : "Ese borrador ya no está activo: usa el más reciente."} Si necesitas cambiar algo, dímelo y armo otro.`);
      return;
    }

    /** Cambia el estado sólo si nadie lo cambió antes. Dice si le tocó a este toque. */
    const pasar = async (de: string, a: string, resultId: string | null = null): Promise<boolean> => {
      const { data: filas } = await this.db
        .from("whatsapp_team_drafts")
        .update({ status: a, result_id: resultId, decided_at: a === "pending" ? null : new Date().toISOString() })
        .eq("id", d.id)
        .eq("status", de)
        .select("id");
      return !!filas?.length;
    };

    if (accion === "cancelar") {
      if (!(await pasar("pending", "cancelled"))) return;
      await this.recordar("legal", "assistant", `(Canceló el borrador de ${el}: ${linea}. No se guardó.)`);
      await this.enviar(`${marca}\nCancelado. No guardé nada.`);
      return;
    }
    if (new Date(d.expires_at).getTime() < Date.now()) {
      await pasar("pending", "cancelled");
      await this.enviar(`${marca}\nEse borrador venció (duran 24 horas). Pídemelo de nuevo y lo armo.`);
      return;
    }
    if (accion === "corregir") {
      // Sigue vigente: la corrección se pone encima y sale una versión nueva.
      await this.recordar("legal", "assistant", `(Quiere corregir ${el}: ${linea}. Lo que diga ahora es la corrección.)`);
      await this.enviar(`${marca}\n¿Qué cambio? Dímelo por texto o audio y te mando la versión corregida.`);
      return;
    }

    // Se aparta antes de guardar: un doble toque no lo registra dos veces.
    if (!(await pasar("pending", "saved"))) return;
    let r: Awaited<ReturnType<typeof pedirDocumento>>;
    try {
      r = await pedirDocumento(await tokenDeLaPersona(this.persona.userId), { tipo: doc, accion: "guardar", entrada, huella });
      if (r.estado !== "listo") throw new ErrorDocumento("El documento ya no está completo.", true);
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Error desconocido";
      const cambio = err instanceof ErrorDocumento && err.cambio;
      // Vuelve a quedar pendiente en los dos casos: la huella impide aprobar algo distinto de lo que vio.
      await pasar("saved", "pending");
      await this.recordar("legal", "assistant", `(No se aprobó ${el}: ${motivo})`);
      await this.enviar(
        cambio
          ? `${marca}\nNo lo aprobé: los datos cambiaron desde ese borrador. Escríbeme "arma ${el} de nuevo" y te mando la versión al día.`
          : `${marca}\nNo pude confirmar la aprobación: ${motivo} Toca Aprobar otra vez en un momento.`,
      );
      return;
    }
    if (r.registro) await this.db.from("whatsapp_team_drafts").update({ result_id: r.registro }).eq("id", d.id);
    if (doc === "ficha") {
      await this.recordar("legal", "assistant", `(Pedido enviado a Técnica: ${linea})`);
      await this.enviar(`${marca}\nListo, pedido enviado. Técnica ya lo ve en su app; pregúntame luego si ya entregó la ficha.`);
      return;
    }
    const llego = await this.enviarArchivo(r, r.nombre, "Documento definitivo.");
    const guardado =
      doc === "cronograma"
        ? "Quedó guardado en Golden Legal, en Expedientes."
        : doc === "carta"
          ? "Quedó registrada en Golden Legal, pendiente de la firma de Gerencia. La versión por correo se baja en la app."
        : entrada.solicitud
          ? "Quedó registrado en Golden Legal como contrato generado."
          : "Como no sale de una separación, no queda registro en Golden Legal: guarda este archivo.";
    await this.recordar("legal", "assistant", `(Se aprobó ${el}: ${linea})`);
    await this.enviar(
      `${marca}\nListo, ${que} ${aprobado}. ${guardado}${llego ? "" : " No pude mandarte el archivo: toca Aprobar otra vez y te lo reenvío."}`,
    );
  }

  private async recordar(modo: Exclude<Modo, "app">, role: "user" | "assistant", content: string) {
    const { error } = await this.db.from("whatsapp_team_messages").insert({
      account_id: this.persona.accountId,
      user_id: this.persona.userId,
      mode: modo,
      role,
      content: content.slice(0, 4000),
    });
    if (error) console.error("[equipo] no se guardó el hilo:", error.message);
  }

  private async guardarSesion(cambios: Partial<Sesion>) {
    Object.assign(this.sesion, cambios);
    const { error } = await this.db.from("whatsapp_team_sessions").upsert(
      {
        account_id: this.persona.accountId,
        user_id: this.persona.userId,
        ...cambios,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "account_id,user_id" },
    );
    if (error) console.error("[equipo] no se guardó la sesión:", error.message);
  }

  async enviar(texto: string) {
    try {
      await sendTextMessage({
        phoneNumberId: this.e.phoneNumberId,
        accessToken: this.e.accessToken,
        to: this.e.mensaje.from,
        text: recortar(texto, 4096),
      });
    } catch (err) {
      console.error("[equipo] no se pudo enviar:", err);
    }
  }
}
