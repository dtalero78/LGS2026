/**
 * Recibo Extract Service — "Leer recibo" de inscripciones.
 *
 * Extrae los datos de un comprobante de pago (imagen o PDF) usando OpenAI
 * gpt-4o-mini (visión), la misma llave OPENAI_API_KEY que ya usan las
 * actividades complementarias. Los campos se guardan en FINANCIEROS (columnas
 * recibo*), de donde los leen las demás consultas.
 *
 * Gateado por el flag APP_CONFIG.leer_recibo_activo (default OFF); SUPER_ADMIN/
 * ADMIN pueden usarlo aunque el flag esté apagado (para probar).
 */

import 'server-only';
import { query, queryOne } from '@/lib/postgres';
import { ValidationError, NotFoundError } from '@/lib/errors';
import { registrarEventoContrato } from '@/lib/contrato-eventos';
import { errorCantidadRecibos, etiquetaRecibos } from '@/lib/recibos-multiples';

const FLAG_KEY = 'leer_recibo_activo';
const OPENAI_MODEL = 'gpt-4o-mini';

// ── Flag (cache 60s) ─────────────────────────────────────────────────────────
let flagCache: { v: boolean; exp: number } | null = null;
export async function isLeerReciboActivo(): Promise<boolean> {
  const now = Date.now();
  if (flagCache && flagCache.exp > now) return flagCache.v;
  const row = await queryOne<{ value: string }>(
    `SELECT "value" FROM "APP_CONFIG" WHERE "key" = $1`, [FLAG_KEY]
  ).catch(() => null);
  const v = row?.value === 'true';
  flagCache = { v, exp: now + 60_000 };
  return v;
}

// ── Extracción ───────────────────────────────────────────────────────────────

export interface ReciboExtraido {
  medioPago: string | null;
  fecha: string | null;         // YYYY-MM-DD
  monto: number | null;
  referencia: string | null;
  banco: string | null;
  cuenta: string | null;
  documento: string | null;
  beneficiario: string | null;
  confianza: number | null;     // 0..1
}

const PROMPT = `Eres un extractor de datos de COMPROBANTES DE PAGO de Latinoamérica (Chile, Colombia, Ecuador): WebPay/Transbank, Nequi, Daviplata, PSE, transferencias bancarias (Bancolombia, AV Villas, Banco Guayaquil, Banco de Bogotá, etc.).

Analiza el comprobante adjunto y devuelve EXCLUSIVAMENTE un objeto JSON válido (sin texto adicional, sin markdown, sin explicación) con EXACTAMENTE estas claves:
{
  "medioPago": string|null,    // normalizado: "WebPay", "Nequi", "Daviplata", "PSE", "Transferencia", "Efectivo", "Tarjeta". Si es una transferencia bancaria, usa "Transferencia".
  "fecha": string|null,        // fecha del pago en formato YYYY-MM-DD. Interpreta "14 De Septiembre De 2026", "12/9/2026", "14-09-2026", "11/09/2026 13:27".
  "monto": number|null,        // valor pagado, SOLO el número entero/decimal sin símbolos ni separadores de miles: 715000, 99, 4000, 279000.
  "referencia": string|null,   // referencia, orden de pago, número de autorización o número de comprobante.
  "banco": string|null,        // banco emisor o destino si aparece.
  "cuenta": string|null,       // número de cuenta destino si aparece.
  "documento": string|null,    // documento/RUT/cédula del pagador si aparece.
  "beneficiario": string|null, // a quién se pagó.
  "confianza": number          // 0 a 1: qué tan seguro estás de la extracción.
}

Reglas ESTRICTAS:
- Si un campo no aparece en el comprobante, usa null. NUNCA inventes datos.
- Si el archivo NO es un comprobante de pago, pon "confianza": 0 y todo lo demás null.
- Responde ÚNICAMENTE el objeto JSON.`;

/**
 * Manda un archivo (content part de imagen o PDF) con un prompt a OpenAI y devuelve
 * el objeto JSON de la respuesta. Compartido por "Leer recibo" y "Leer factura".
 */
export async function llamarOpenAIJson(prompt: string, fileContent: any, etiqueta = 'recibos'): Promise<any> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new ValidationError('OPENAI_API_KEY no está configurada en el entorno.');

  const OpenAI = (await import('openai')).default;
  const client = new OpenAI({ apiKey });

  let response: any;
  try {
    const params: any = {
      model: OPENAI_MODEL,
      max_tokens: 1024,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, fileContent] }],
    };
    response = await client.chat.completions.create(params);
  } catch (e: any) {
    throw new ValidationError(`El extractor de ${etiqueta} falló: ${e?.message || e}`);
  }

  const text = String(response?.choices?.[0]?.message?.content ?? '').trim();
  const jsonStr = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/, '')
    .replace(/```\s*$/, '')
    .trim();
  try { return JSON.parse(jsonStr); }
  catch { throw new ValidationError('El extractor no devolvió un JSON válido.'); }
}

/** Convierte el archivo descargado en el content part que acepta OpenAI (PDF o imagen). */
export function archivoComoContenidoIA(buf: Buffer, contentType: string | null, nombreOUrl: string): any {
  const b64 = buf.toString('base64');
  let mediaType = (contentType || '').split(';')[0].trim().toLowerCase();
  if (!mediaType || mediaType === 'application/octet-stream') {
    if (/\.pdf(\?|$)/i.test(nombreOUrl)) mediaType = 'application/pdf';
    else if (/\.png(\?|$)/i.test(nombreOUrl)) mediaType = 'image/png';
    else if (/\.(jpe?g)(\?|$)/i.test(nombreOUrl)) mediaType = 'image/jpeg';
    else if (/\.webp(\?|$)/i.test(nombreOUrl)) mediaType = 'image/webp';
    else mediaType = 'image/jpeg';
  }
  if (mediaType === 'application/pdf') {
    // OpenAI acepta PDFs como content part de tipo "file" (base64 data URL).
    return { type: 'file', file: { filename: 'documento.pdf', file_data: `data:application/pdf;base64,${b64}` } };
  }
  const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
  const mt = allowed.includes(mediaType) ? mediaType : 'image/jpeg';
  return { type: 'image_url', image_url: { url: `data:${mt};base64,${b64}` } };
}

async function callOpenAI(fileContent: any): Promise<ReciboExtraido> {
  const parsed = await llamarOpenAIJson(PROMPT, fileContent, 'recibos');

  const num = (x: any) => (x === null || x === undefined || x === '' ? null : Number(x));
  return {
    medioPago:    parsed.medioPago ?? null,
    fecha:        (typeof parsed.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.fecha)) ? parsed.fecha : null,
    monto:        Number.isFinite(num(parsed.monto)) ? (num(parsed.monto) as number) : null,
    referencia:   parsed.referencia ?? null,
    banco:        parsed.banco ?? null,
    cuenta:       parsed.cuenta ?? null,
    documento:    parsed.documento ?? null,
    beneficiario: parsed.beneficiario ?? null,
    confianza:    Number.isFinite(num(parsed.confianza)) ? (num(parsed.confianza) as number) : null,
  };
}

/** Descarga el recibo desde su URL (DO Spaces) y lo manda a OpenAI. */
export async function extraerReciboDesdeUrl(url: string): Promise<ReciboExtraido> {
  if (!url || !/^https?:\/\//i.test(url)) throw new ValidationError('URL del recibo inválida.');

  const r = await fetch(url);
  if (!r.ok) throw new ValidationError(`No se pudo descargar el recibo (${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > 8 * 1024 * 1024) {
    throw new ValidationError(`El recibo pesa ${(buf.length / 1024 / 1024).toFixed(1)} MB (máximo 8 MB). Súbalo como captura de pantalla (JPG/PNG) o comprima el PDF.`);
  }
  return callOpenAI(archivoComoContenidoIA(buf, r.headers.get('content-type'), url));
}

// ── Guardado en FINANCIEROS ──────────────────────────────────────────────────

export interface GuardarReciboOpts {
  contrato: string;
  url: string | null;
  campos: Partial<ReciboExtraido>;
  actor: string;
}

export async function guardarReciboEnFinanciero(opts: GuardarReciboOpts): Promise<void> {
  const contrato = String(opts.contrato || '').trim();
  if (!contrato) throw new ValidationError('contrato es requerido.');

  const c = opts.campos || {};
  const fecha = (typeof c.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.fecha)) ? c.fecha : null;
  const monto = (c.monto === null || c.monto === undefined || !Number.isFinite(Number(c.monto))) ? null : Number(c.monto);
  const extraido = {
    ...c,
    url: opts.url ?? null,
    extraidoPor: opts.actor,
    extraidoEn: new Date().toISOString(),
  };

  const res = await query(
    `UPDATE "FINANCIEROS"
        SET "reciboUrl"        = $1,
            "reciboMedioPago"  = $2,
            "reciboFecha"      = $3::date,
            "reciboMonto"      = $4,
            "reciboReferencia" = $5,
            "reciboBanco"      = $6,
            "reciboExtraido"   = $7::jsonb,
            "_updatedDate"     = NOW()
      WHERE "contrato" = $8`,
    [opts.url ?? null, c.medioPago ?? null, fecha, monto, c.referencia ?? null, c.banco ?? null, JSON.stringify(extraido), contrato]
  );

  if ((res.rowCount ?? 0) === 0) {
    throw new NotFoundError('FINANCIEROS', `contrato ${contrato}`);
  }
}

// ── Recibo de inscripción del contrato (guardado en PEOPLE) ──────────────────

export interface GuardarReciboInscripcionOpts {
  peopleId: string;
  contrato: string | null;
  url: string | null;
  nombre: string | null;
  tipo: string | null;
  campos: Partial<ReciboExtraido>;
  actor: string;
  /**
   * "El pago tiene dos recibos": los dos comprobantes (con lo leído de cada uno)
   * y el monto TOTAL digitado a mano. El primer recibo queda además en
   * url/nombre/tipo/extraido para los lectores que solo conocen un recibo.
   */
  dosRecibos?: boolean;
  recibos?: { url: string; nombre: string | null; tipo: string | null; extraido: Partial<ReciboExtraido> | null }[];
  montoManual?: number | null;
}

function snapshotExtraido(c: Partial<ReciboExtraido> | null | undefined) {
  const x = c || {};
  return {
    medioPago: x.medioPago ?? null,
    fecha: (typeof x.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.fecha)) ? x.fecha : null,
    monto: (x.monto === null || x.monto === undefined || !Number.isFinite(Number(x.monto))) ? null : Number(x.monto),
    referencia: x.referencia ?? null,
    banco: x.banco ?? null,
    confianza: (x as any).confianza ?? null,
  };
}

/**
 * Guarda el recibo de inscripción del contrato en PEOPLE."reciboInscripcion"
 * (archivo + snapshot extraído), INDEPENDIENTE de PEOPLE."documentacion", y
 * refleja los campos en FINANCIEROS.recibo* (best-effort: si no existe fila del
 * contrato, se omite sin fallar — el dato ya quedó en PEOPLE).
 */
export async function guardarReciboInscripcionEnPeople(opts: GuardarReciboInscripcionOpts): Promise<any> {
  const peopleId = String(opts.peopleId || '').trim();
  if (!peopleId) throw new ValidationError('peopleId es requerido.');
  const dos = opts.dosRecibos === true;
  if (dos) {
    const errCant = errorCantidadRecibos(Array.isArray(opts.recibos) ? opts.recibos.length : 0);
    if (errCant) throw new ValidationError(errCant);
    if (opts.recibos!.some(r => !r?.url)) throw new ValidationError('Hay un recibo sin archivo.');
    if (!(Number(opts.montoManual) > 0)) {
      throw new ValidationError('Con varios recibos el monto total del pago debe ser mayor a 0.');
    }
  }
  // Con varios recibos el monto que vale es el confirmado por el operador (también en FINANCIEROS.reciboMonto).
  const c: Partial<ReciboExtraido> = dos ? { ...(opts.campos || {}), monto: Number(opts.montoManual) } : (opts.campos || {});
  const recibo: Record<string, any> = {
    url: opts.url ?? null,
    nombre: opts.nombre ?? null,
    tipo: opts.tipo ?? null,
    subidoPor: opts.actor,
    subidoEn: new Date().toISOString(),
    extraido: snapshotExtraido(c),
  };
  if (dos) {
    recibo.dosRecibos = true;
    recibo.montoManual = Number(opts.montoManual);
    recibo.recibos = opts.recibos!.map(r => ({
      url: r.url, nombre: r.nombre ?? null, tipo: r.tipo ?? null, extraido: snapshotExtraido(r.extraido),
    }));
  }

  await query(
    `UPDATE "PEOPLE" SET "reciboInscripcion" = $1::jsonb, "_updatedDate" = NOW() WHERE "_id" = $2`,
    [JSON.stringify(recibo), peopleId]
  );
  // El campo guarda solo el último recibo: cada subida queda en el Seguimiento del contrato.
  await registrarEventoContrato({
    personaId: peopleId, categoria: 'PAGOS', accion: 'Recibo de inscripción subido',
    detalle: [opts.dosRecibos ? etiquetaRecibos(opts.recibos?.length) : opts.nombre, c?.monto ? `monto leído ${c.monto}` : null].filter(Boolean).join(' · '),
    datos: { url: opts.url ?? null }, actor: opts.actor,
  });

  const contrato = String(opts.contrato || '').trim();
  if (contrato) {
    try {
      await guardarReciboEnFinanciero({ contrato, url: opts.url ?? null, campos: c, actor: opts.actor });
    } catch (e: any) {
      if (!(e instanceof NotFoundError)) throw e; // solo ignoramos "no hay fila en FINANCIEROS"
    }
  }
  return recibo;
}
