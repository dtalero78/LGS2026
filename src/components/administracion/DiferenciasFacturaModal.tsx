'use client'

/**
 * Diálogo informativo que se muestra tras subir y leer una factura: dice si hay
 * diferencias con lo que calcula la plataforma (por ahora solo informa; no bloquea nada).
 */

import { CheckCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'

export interface ResultadoFactura {
  diferencias: string[]
  /** Lo leído de la factura (solo para Administración). */
  leido?: { emisor?: string | null; fecha?: string | null; horas?: number | null; bruto?: number | null } | null
}

export default function DiferenciasFacturaModal({ resultado, onCerrar }: { resultado: ResultadoFactura; onCerrar: () => void }) {
  const hay = resultado.diferencias.length > 0
  const l = resultado.leido
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4" onClick={onCerrar}>
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="flex items-start gap-3">
          {hay
            ? <ExclamationTriangleIcon className="h-7 w-7 shrink-0 text-amber-500" />
            : <CheckCircleIcon className="h-7 w-7 shrink-0 text-emerald-500" />}
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-gray-900">
              {hay ? `Factura leída: ${resultado.diferencias.length} diferencia${resultado.diferencias.length === 1 ? '' : 's'}` : 'Factura leída: sin diferencias'}
            </h3>
            <p className="mt-0.5 text-xs text-gray-500">
              {hay ? 'Esto es solo informativo: la factura quedó recibida.' : 'Lo leído coincide con lo que calcula la plataforma.'}
            </p>
          </div>
        </div>
        {hay && (
          <ul className="mt-3 list-disc space-y-1 pl-9 text-sm text-red-700">
            {resultado.diferencias.map((d, i) => <li key={i}>{d}</li>)}
          </ul>
        )}
        {l && (
          <div className="mt-3 rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">
            <b>Leído:</b>{' '}
            emisor {l.emisor || '—'} · fecha {l.fecha || '—'} · horas {l.horas ?? '—'} · bruto {l.bruto != null ? Number(l.bruto).toLocaleString('es-CO') : '—'}
          </div>
        )}
        <div className="mt-4 text-right">
          <button type="button" onClick={onCerrar} className="rounded-md bg-sky-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-sky-800">Entendido</button>
        </div>
      </div>
    </div>
  )
}
