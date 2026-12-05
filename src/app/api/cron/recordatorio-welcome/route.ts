import { NextRequest, NextResponse } from 'next/server'
import { recordCronRun } from '@/lib/cron-runs'
import { enviarRecordatoriosWelcome } from '@/services/recordatorio-welcome.service'

const CRON_SECRET = process.env.CRON_SECRET

/**
 * Cron Job: recordatorio de la Sesión de Bienvenida 2 h antes (cron-worker, cada 15 min).
 * `?dry=1` solo calcula a quién se enviaría (no envía ni registra).
 * Reglas en src/services/recordatorio-welcome.service.ts.
 */
export async function GET(request: NextRequest) {
  const providedSecret = request.headers.get('authorization')?.replace('Bearer ', '')
  if (CRON_SECRET && providedSecret !== CRON_SECRET) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  try {
    const run = () => enviarRecordatoriosWelcome({ dry })
    let r: Awaited<ReturnType<typeof enviarRecordatoriosWelcome>>
    if (dry) {
      r = await run()
    } else {
      let detalle: any = null
      await recordCronRun('recordatorio-welcome', async () => {
        detalle = await run()
        return {
          processedCount: detalle.enviados + detalle.fallidos + detalle.omitidos,
          successCount: detalle.enviados, failedCount: detalle.fallidos, metadata: detalle,
        }
      })
      r = detalle
    }
    const message = !r.activo
      ? 'Recordatorio inactivo (plantilla inactiva o tipo en OFF en Contingencia WhatsApp): no se envía nada'
      : `${dry ? '[dry] ' : ''}${r.eventos} WELCOME en la ventana: ${r.enviados} enviado(s), ${r.fallidos} fallido(s), ${r.omitidos} omitido(s)`
    if (r.activo && (r.eventos || !dry)) console.log(`Cron recordatorio-welcome: ${message}`)
    return NextResponse.json({ success: true, message, ...r, timestamp: new Date().toISOString() })
  } catch (error) {
    console.error('Cron recordatorio-welcome: Error general:', error)
    return NextResponse.json(
      { success: false, error: 'Error interno del servidor', details: error instanceof Error ? error.message : 'Error desconocido' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  return GET(request)
}
