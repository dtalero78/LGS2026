import 'server-only'
import { queryMany, queryOne } from '@/lib/postgres'
import { MessageTemplatesRepository } from '@/repositories/message-templates.repository'
import { fillTemplate } from '@/lib/message-template-filler'
import { sendWhatsAppMessage } from '@/lib/whatsapp'
import { inscritosDeEvento } from '@/services/mensajes-evento.service'
import { whatsappConfigService } from '@/services/whatsapp-config.service'

/**
 * Recordatorio automático de la Sesión de Bienvenida (WELCOME), 2 horas antes.
 *
 * Lo dispara el cron-worker cada 15 minutos (`/api/cron/recordatorio-welcome`). Cada corrida
 * busca los WELCOME que empiezan dentro de las próximas 2 horas (y a más de 30 min) y envía
 * la plantilla `recordatorio-welcome` a sus inscritos no cancelados. Así:
 *  - el aviso llega ~2 h antes (los WELCOME empiezan en horas en punto o cuartos);
 *  - también reciben aviso quienes se inscriben después de las 7 a.m. o si el evento cambia
 *    de hora, y nada se pierde si el worker se reinicia (no hay temporizadores en memoria).
 * Cuando no hay WELCOME en la ventana, la corrida es una sola consulta y no envía nada.
 *
 * Interruptor: el estado Activa/Inactiva de la plantilla en Plantillas › Gestión.
 * Sin repetidos: RECORDATORIOS_WELCOME (un registro por inscripción, reclamado con
 * INSERT … ON CONFLICT antes de enviar); un envío fallido se reintenta hasta 3 veces
 * mientras siga en la ventana. Canal: tipo 'recordatorio' de Contingencia WhatsApp.
 */

export const SLUG_PLANTILLA = 'recordatorio-welcome'
const VENTANA_MIN = 120   // empieza a avisar 2 h antes
const MARGEN_MIN = 30     // a menos de 30 min ya no se avisa
const MAX_INTENTOS = 3

const SQL_ES_WELCOME = `(UPPER(COALESCE(c."nivel",'')) = 'WELCOME'
  OR UPPER(COALESCE(c."tituloONivel",'')) LIKE 'WELCOME%'
  OR UPPER(COALESCE(c."tipo",'')) = 'WELCOME')`

/** WhatsApp usa *negrita*; la plantilla se escribe con **negrita**. */
const aWhatsApp = (t: string) => t.replace(/\*\*(.+?)\*\*/g, '*$1*')

export interface ResultadoRecordatorio {
  activo: boolean; dry: boolean; eventos: number; enviados: number; fallidos: number; omitidos: number
  detalle: { eventoId: string; dia: string; enviados: number; fallidos: number; omitidos: number; errores: string[] }[]
}

/** Reclama la inscripción para enviar; null si ya se envió o agotó los intentos. */
async function reclamar(d: any, eventoId: string, eventoDia: any): Promise<boolean> {
  const r = await queryOne<any>(
    `INSERT INTO "RECORDATORIOS_WELCOME" ("bookingId","eventoId","eventoDia","academicaId","numeroId","nombre","celular")
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT ("bookingId") DO UPDATE
        SET "intentos" = "RECORDATORIOS_WELCOME"."intentos" + 1, "enviadoEn" = NOW(), "error" = NULL
      WHERE "RECORDATORIOS_WELCOME"."ok" = false AND "RECORDATORIOS_WELCOME"."intentos" < ${MAX_INTENTOS}
     RETURNING "bookingId"`,
    [d.bookingId, eventoId, eventoDia, d.academicaId, d.numeroId, `${d.nombre} ${d.primerApellido}`.trim(), d.celular])
  return !!r
}

async function marcar(bookingId: string, ok: boolean, error: string | null, agotar = false) {
  await queryOne(
    `UPDATE "RECORDATORIOS_WELCOME" SET "ok" = $2, "error" = $3${agotar ? `, "intentos" = ${MAX_INTENTOS}` : ''}
      WHERE "bookingId" = $1`, [bookingId, ok, error])
}

export async function enviarRecordatoriosWelcome(opts: { dry?: boolean } = {}): Promise<ResultadoRecordatorio> {
  const dry = !!opts.dry
  const res: ResultadoRecordatorio = { activo: false, dry, eventos: 0, enviados: 0, fallidos: 0, omitidos: 0, detalle: [] }

  const tpl = await MessageTemplatesRepository.findBySlug(SLUG_PLANTILLA)
  if (!tpl || !tpl.activo || !String(tpl.contenido || '').trim()) return res
  // OFF en Contingencia WhatsApp: no se envía ni se gastan los reintentos.
  if (!(await whatsappConfigService.isTipoActivo('recordatorio'))) return res
  res.activo = true

  const eventos = await queryMany<any>(
    `SELECT c."_id", c."dia" FROM "CALENDARIO" c
      WHERE c."dia" > NOW() + INTERVAL '${MARGEN_MIN} minutes'
        AND c."dia" <= NOW() + INTERVAL '${VENTANA_MIN} minutes'
        AND ${SQL_ES_WELCOME}
      ORDER BY c."dia"`)
  res.eventos = eventos.length

  for (const ev of eventos) {
    const det = { eventoId: ev._id, dia: new Date(ev.dia).toISOString(), enviados: 0, fallidos: 0, omitidos: 0, errores: [] as string[] }
    const { evento, inscritos } = await inscritosDeEvento(ev._id)
    for (const d of inscritos) {
      const nombre = `${d.nombre} ${d.primerApellido}`.trim() || d.numeroId
      if (!d.celularValido || d.inactivo) {
        det.omitidos++
        if (!dry && await reclamar(d, ev._id, ev.dia)) {
          await marcar(d.bookingId, false, d.inactivo ? 'Alumno inactivo' : 'Sin celular válido', true)
        }
        continue
      }
      if (dry) {
        const ya = await queryOne<any>(`SELECT "ok","intentos" FROM "RECORDATORIOS_WELCOME" WHERE "bookingId" = $1`, [d.bookingId])
        if (ya && (ya.ok || ya.intentos >= MAX_INTENTOS)) det.omitidos++
        else det.enviados++
        continue
      }
      if (!(await reclamar(d, ev._id, ev.dia))) { det.omitidos++; continue }
      const mensaje = aWhatsApp(fillTemplate(tpl.contenido, {
        nombre: d.nombre, primerApellido: d.primerApellido, nivel: d.nivel, step: d.step, plataforma: d.plataforma,
        contrato: d.contrato, numeroId: d.numeroId, fechaEvento: d.fechaEvento, horaEvento: d.horaEvento,
        tipoEvento: evento.tipo, tituloEvento: evento.titulo, advisor: evento.advisor, linkZoom: evento.linkZoom,
      }))
      try {
        await sendWhatsAppMessage(d.celular, mensaje, 'recordatorio')
        await marcar(d.bookingId, true, null)
        det.enviados++
      } catch (err: any) {
        const msg = String(err?.message || 'Error desconocido').slice(0, 500)
        await marcar(d.bookingId, false, msg).catch(() => {})
        det.fallidos++
        det.errores.push(`${nombre}: ${msg}`)
      }
    }
    res.enviados += det.enviados; res.fallidos += det.fallidos; res.omitidos += det.omitidos
    res.detalle.push(det)
  }
  return res
}
