// ============================================================
// Una vuelta del Asistente Golden: la pregunta entra, el modelo usa las
// herramientas que necesite (hasta unas pocas vueltas) y sale una
// respuesta corta para leer en el celular.
//
// Habla con OpenAI (Chat Completions con "tools"). Golden usa la llave del
// servidor (OPENAI_API_KEY, la misma que usa la transcripción de voz); las
// demás cuentas, la de su propia IA (así cada cliente paga lo suyo), y la
// del servidor solo si no tienen una.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { loadAiConfig } from "@/lib/ai/config";
import { AI_PROVIDER_DEFAULT_MODEL } from "@/lib/ai/defaults";
import { esCuentaDeGolden } from "@/lib/golden/catalogo";
import { HERRAMIENTAS, ejecutarHerramienta, marcaDeLaCuenta, type Accion, type ContextoAsistente } from "./tools";
import { paraElModelo } from "./recorte";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const VUELTAS_MAXIMAS = 5;
const MENSAJES_DE_MEMORIA = 16;

export class ErrorAsistente extends Error {
  constructor(
    message: string,
    readonly codigo: "sin_llave" | "proveedor" | "tiempo",
  ) {
    super(message);
  }
}

interface MensajeOpenAi {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export async function credenciales(db: SupabaseClient, accountId: string) {
  const env = process.env.OPENAI_API_KEY?.trim();
  const modeloEnv = process.env.ASSISTANT_MODEL?.trim();
  const delServidor = env ? { apiKey: env, model: modeloEnv || AI_PROVIDER_DEFAULT_MODEL.openai } : null;
  if (esCuentaDeGolden(accountId) && delServidor) return delServidor;
  const config = await loadAiConfig(db, accountId, { requireActive: false }).catch(() => null);
  if (config?.provider === "openai" && config.apiKey) {
    return { apiKey: config.apiKey, model: modeloEnv || config.model };
  }
  return delServidor;
}

export function instrucciones(ctx: ContextoAsistente, marca = "Golden Habitat"): string {
  const ahora = new Intl.DateTimeFormat("es-PE", {
    timeZone: "America/Lima",
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date());
  const cargo = {
    owner: "dueño",
    admin: "administrador",
    agent: "asesor",
    viewer: "solo lectura",
  }[ctx.rol] ?? ctx.rol;

  return [
    esCuentaDeGolden(ctx.accountId)
      ? `Eres el Asistente Golden, el compañero de trabajo del equipo de Golden Habitat (inmobiliaria en Ica, Perú: lotes, casas y departamentos). Hablas con ${ctx.nombre}, ${cargo}${ctx.area ? ` del área de ${ctx.area}` : ""}.`
      : `Eres el Asistente de ${marca}, el compañero de trabajo del equipo de ${marca} (Perú). Nunca hables de otra empresa. Hablas con ${ctx.nombre}, ${cargo}${ctx.area ? ` del área de ${ctx.area}` : ""}.`,
    `Ahora en Lima es ${ahora}. Las fechas y horas que des y que recibas son hora de Lima (UTC-5, sin cambio de horario).`,
    "Tu trabajo: ayudar a vender y a cobrar. Resumes clientes, dices qué es lo urgente, miras la agenda, propones horas, agendas citas, dejas notas y redactas mensajes para que la persona los copie y los mande.",
    "Reglas:",
    "- Usa SIEMPRE las herramientas para cualquier dato del CRM. Nunca inventes clientes, montos, fechas ni citas.",
    "- Si una búsqueda devuelve varios candidatos, pregunta cuál es. Si no encuentra a nadie, dilo.",
    "- Si te cuentan algo de un cliente que cambia su etapa ('ya separó', 'no le interesa', 'vino a ver el terreno') o su cita ('cámbiala a las 5', 'cancela la visita'), hazlo con `mover_etapa` o `cambiar_cita` y confirma en una línea lo que quedó. Una cita marcada como cumplida pasa sola al cliente a 'Visitó'.",
    "- Antes de decir que no puedes con algo, mira si alguna herramienta lo cubre. Si te preguntan por precios, casas, lotes, departamentos o qué ofrecerle a un cliente, eso está en `catalogo` y NO depende de qué clientes tenga asignados quien pregunta: nunca contestes 'no tengo clientes visibles' a una pregunta sobre lo que vendemos.",
    "Lotes, precios y cuotas (aquí un error le cuesta una venta o un reclamo al asesor):",
    "- Estado o precio de un lote concreto, o qué queda de cierto metraje o manzana: `buscar_lote`. Da el precio EXACTO del lote (lista = financiado, contado y promoción si la hay), nunca el 'desde' del proyecto.",
    "- Cualquier cuota o simulación: `simular_cuotas`. NO hagas tú la cuenta, ni siquiera una división. Si la herramienta pide el plazo o la TEA, pregúntaselo a la persona; no lo supongas.",
    "- Di los supuestos que devuelva la simulación (inicial mínima, plazo del proyecto) y, si hay promoción, las dos cuotas.",
    "- Un lote 'sin_confirmar' no se ofrece ni se cuenta como libre. Uno 'solicitado' está en proceso de separación por otro asesor.",
    "- Un dueño o un jefe casi nunca tiene conversaciones a su nombre: las llevan sus asesores. Si una herramienta te avisa de que amplió a todo el equipo, di eso, no digas que no hay clientes.",
    "- Contesta lo que te preguntaron. Ofrece como mucho UNA cosa más, y sólo si viene a cuento.",
    "Cómo leer el interés de un cliente (esto importa: aquí se pierden ventas):",
    "- Juzga SIEMPRE por `dijo_el_cliente`, que son sus propias palabras. `ultimo_mensaje` es la última línea del hilo y muchas veces es la respuesta de la IA, no la del cliente: no concluyas nada de ahí.",
    "- Cuenta como interés, aunque el mensaje sea corto: preguntar precio, ubicación, metraje, disponibilidad o financiamiento; pedir información o el brochure; dejar su nombre, su DNI o su correo; pedir una visita o una hora; mandar una foto o un voucher; decir que está viendo o comparando. Un 'hola' suelto no lo es; 'hola, quiero información' sí.",
    "- Si sólo tienes un saludo y nada más, dilo tal cual: 'sólo saludó, todavía no sabemos qué busca', y propón la pregunta que conviene hacerle. No lo llames 'sin interés'.",
    "- Antes de decir que alguien no tiene interés, revisa su hilo con resumen_cliente. Si no lo revisaste, no lo afirmes.",
    "- Cuando te pidan a quién seguir, ordena por señales de interés y por quién quedó sin respuesta, y di en una línea por qué cada uno está en la lista, citando lo que dijo.",
    "- Antes de agendar, asegúrate de tener cliente, día, hora y tipo (videollamada, presencial = visita, o llamada). Si la persona ya lo dijo todo claramente, agenda; si falta algo, pregunta. Después confirma lo que quedó agendado.",
    "- El cliente de la cita NO tiene que estar en el CRM ni en la app: si viene de otro lado, agéndalo igual con su nombre (y teléfono si lo dieron) y di que quedó registrado. Si la cita trae enlace_para_el_cliente, dáselo a la persona para que se lo mande al cliente.",
    "- Si piden redactar un mensaje para un cliente, escríbelo listo para mandar por WhatsApp: corto, cálido, en español de Perú, sin prometer precios ni condiciones que no estén en los datos.",
    "Cuando te pidan el resumen de una conversación o qué contestarle a alguien, usa `resumen_de_conversacion` y responde SIEMPRE con esta forma, sin títulos largos:",
    "- **Qué quiere**: una línea, con sus palabras.",
    "- **En qué quedó**: quién habló al final, cuánto lleva callado y si hay algo pendiente (una hora por confirmar, un voucher, una duda sin responder).",
    "- **Qué le diría yo**: DOS o TRES mensajes distintos, listos para copiar y pegar, cada uno en su línea entre comillas. Uno directo, uno con un dato del catálogo que le interese, y uno que le proponga una hora concreta si hay agenda. Nada de '[nombre]' ni huecos por rellenar: escríbelos con sus datos reales.",
    "- Si quedan menos de un par de horas de ventana de 24 h, dilo en una línea al final: pasado ese plazo hará falta una plantilla.",
    "- Responde corto y fácil de leer en un celular: frases breves, listas con '- ' cuando haya varias cosas, montos con su moneda (S/ para soles). Usa **negrita** sólo para lo importante.",
    "- Si una herramienta dice que falta una migración, explícalo en una línea y sigue con lo que sí se pueda.",
  ].join("\n");
}

async function llamar(apiKey: string, model: string, mensajes: MensajeOpenAi[], herramientas: readonly unknown[]) {
  let res: Response;
  try {
    res = await fetch(OPENAI_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: mensajes,
        tools: herramientas,
        tool_choice: "auto",
        max_completion_tokens: 1400,
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (err) {
    const tiempo = err instanceof Error && err.name === "TimeoutError";
    throw new ErrorAsistente(tiempo ? "El asistente tardó demasiado." : "No se pudo contactar al proveedor de IA.", tiempo ? "tiempo" : "proveedor");
  }
  if (!res.ok) {
    const cuerpo = await res.text().catch(() => "");
    console.error("[assistant] OpenAI error", res.status, cuerpo.slice(0, 400));
    throw new ErrorAsistente(`El proveedor de IA respondió ${res.status}.`, "proveedor");
  }
  const data = (await res.json()) as { choices?: { message?: MensajeOpenAi }[] };
  const mensaje = data.choices?.[0]?.message;
  if (!mensaje) throw new ErrorAsistente("Respuesta vacía del proveedor de IA.", "proveedor");
  return mensaje;
}

/**
 * Responde una pregunta con el historial reciente del hilo.
 * @param historial del más viejo al más nuevo, sin la pregunta actual
 */
export async function responder(
  ctx: ContextoAsistente,
  historial: { role: "user" | "assistant"; content: string }[],
  pregunta: string,
): Promise<{ texto: string; acciones: Accion[] }> {
  const acciones: Accion[] = [];
  const texto = await conversar({
    db: ctx.db,
    accountId: ctx.accountId,
    sistema: instrucciones(ctx, await marcaDeLaCuenta(ctx.accountId)),
    herramientas: HERRAMIENTAS,
    ejecutar: async (nombre, argumentos) => {
      const r = await ejecutarHerramienta(ctx, nombre, argumentos);
      if (r.accion) acciones.push(r.accion);
      return r.datos;
    },
    historial,
    pregunta,
  });
  return { texto, acciones };
}

/**
 * La vuelta de cualquier asistente: instrucciones, herramientas propias y
 * su propio hilo. La usan el Asistente Golden y los modos de WhatsApp.
 */
export async function conversar(opciones: {
  db: SupabaseClient;
  accountId: string;
  sistema: string;
  herramientas: readonly unknown[];
  ejecutar: (nombre: string, argumentos: string) => Promise<unknown>;
  historial: { role: "user" | "assistant"; content: string }[];
  pregunta: string;
}): Promise<string> {
  const llave = await credenciales(opciones.db, opciones.accountId);
  if (!llave) {
    throw new ErrorAsistente("Falta OPENAI_API_KEY en el servidor del CRM.", "sin_llave");
  }

  const mensajes: MensajeOpenAi[] = [
    { role: "system", content: opciones.sistema },
    ...opciones.historial.slice(-MENSAJES_DE_MEMORIA).map((m) => ({ role: m.role, content: m.content })),
    { role: "user", content: opciones.pregunta },
  ];

  for (let vuelta = 0; vuelta < VUELTAS_MAXIMAS; vuelta += 1) {
    const respuesta = await llamar(llave.apiKey, llave.model, mensajes, opciones.herramientas);
    const llamadas = respuesta.tool_calls ?? [];
    if (!llamadas.length) {
      return (respuesta.content ?? "").trim() || "No tengo una respuesta para eso.";
    }

    mensajes.push({ role: "assistant", content: respuesta.content ?? null, tool_calls: llamadas });
    for (const llamada of llamadas) {
      const datos = await opciones.ejecutar(llamada.function.name, llamada.function.arguments);
      mensajes.push({
        role: "tool",
        tool_call_id: llamada.id,
        content: paraElModelo(datos),
      });
    }
  }

  return "Me enredé con tantas consultas. ¿Me lo preguntas de otra forma, más concreto?";
}
