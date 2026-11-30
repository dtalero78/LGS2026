import { NextRequest, NextResponse } from 'next/server'
import { recordCronRun } from '@/lib/cron-runs'
import { sincronizarEquipoComercialCrm } from '@/lib/sync-equipo-comercial-crm'

const CRON_SECRET = process.env.CRON_SECRET

/**
 * Cron Job: fichas de los comerciales ← CRM (07:00 UTC = 02:00 Colombia, cron-worker).
 * Actualiza filial y escala de EQUIPO_COMERCIAL con lo que dice el CRM (el CRM manda).
 * Los cambios (antes/después) quedan en CRON_RUNS.metadata. Reglas en
 * src/lib/sync-equipo-comercial-crm.ts. `?dry=1` = solo calcula, no escribe.
 */
export async function GET(request: NextRequest) {
  const providedSecret = request.headers.get('authorization')?.replace('Bearer ', '')
  if (CRON_SECRET && providedSecret !== CRON_SECRET) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  const dry = new URL(request.url).searchParams.get('dry') === '1'
  try {
    const run = async () => {
      const r = await sincronizarEquipoComercialCrm({ aplicar: !dry })
      console.log(`Cron sync-equipo-comercial-crm: ${r.cambios.length} ficha(s) ${dry ? 'por cambiar' : 'actualizada(s)'} de ${r.fichas} (${r.sinCrm} sin usuario en el CRM)`)
      return { processedCount: r.fichas, successCount: r.cambios.length, failedCount: 0, metadata: r as any }
    }
    const result = dry ? await run() : await recordCronRun('sync-equipo-comercial-crm', run)
    const r = result.metadata as any
    return NextResponse.json({
      success: true,
      message: `Fichas de comerciales: ${r.cambios.length} ${dry ? 'por cambiar' : 'actualizada(s)'} de ${r.fichas} (${r.sinCrm} sin usuario en el CRM)`,
      ...r,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    console.error('Cron sync-equipo-comercial-crm: Error general:', error)
    return NextResponse.json(
      { success: false, error: 'Error interno del servidor', details: error instanceof Error ? error.message : 'Error desconocido' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  return GET(request)
}
