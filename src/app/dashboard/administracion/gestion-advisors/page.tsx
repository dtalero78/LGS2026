'use client'

/**
 * Administración › Gestión Advisors.
 * Liquidación de horas de advisors LGS y guías KIDS (reemplaza la hoja "Horas Advisors").
 *  - Consolidado: valores a pagar por país (USD / CLP / COP) y pagos por grupo.
 *  - Detalle Advisors: horas por semana y mes por tipo de evento, subtotales por plataforma.
 *  - Advisors: ficha de pago (tipo, categoría, programa, grupo, fijos).
 *  - Tarifas: por país / programa / tipo / categoría / concepto, con vigencia.
 * Consolidado y Detalle comparten el mes elegido (una sola consulta).
 * Spec: docs/specs/gestion-advisors.md
 */

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChartPieIcon, GlobeAmericasIcon, TableCellsIcon, UserGroupIcon, CurrencyDollarIcon, ChevronLeftIcon, ChevronRightIcon, ArrowPathIcon, ArrowUturnLeftIcon } from '@heroicons/react/24/outline'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { AdministracionPermission } from '@/types/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { api, handleApiError } from '@/hooks/use-api'
import TarifasPanel from '@/components/administracion/TarifasPanel'
import AdvisorsPagoPanel from '@/components/administracion/AdvisorsPagoPanel'
import DetalleAdvisorsPanel from '@/components/administracion/DetalleAdvisorsPanel'
import ConsolidadoPanel from '@/components/administracion/ConsolidadoPanel'
import PagoPaisPanel from '@/components/administracion/PagoPaisPanel'
import { type Liquidacion, type CorteInfo, MESES, etiquetaPeriodo, corrPeriodo } from '@/components/administracion/liquidacion-tipos'
import { useSession } from 'next-auth/react'

type Tab = 'consolidado' | 'detalle' | 'pagopais' | 'advisors' | 'tarifas'

export default function GestionAdvisorsPage() {
  const { hasPermission } = usePermissions()
  const P = AdministracionPermission
  const puedeTarifas = hasPermission(P.TARIFAS)
  const verTarifas = puedeTarifas || hasPermission(P.TARIFAS_VER)
  const puedeFicha = hasPermission(P.FICHA_PAGO)
  const edConsolidado = hasPermission(P.CONSOLIDADO_EDITAR)
  const edDetalle = hasPermission(P.DETALLE_EDITAR)
  const verConsolidado = edConsolidado || hasPermission(P.CONSOLIDADO_VER)
  const verDetalle = edDetalle || hasPermission(P.DETALLE_VER)
  const verPagoPais = hasPermission(P.PAGO_PAIS)
  const verAdvisors = puedeFicha || hasPermission(P.ADVISORS_VER)
  const puedeExportar = hasPermission(AdministracionPermission.CONSOLIDADO_EXPORTAR)
  const puedeImprimir = hasPermission(AdministracionPermission.CONSOLIDADO_IMPRIMIR)
  const [tab, setTab] = useState<Tab>('consolidado')
  const { data: session } = useSession()
  const permisos = {
    ajustar: edDetalle || hasPermission(P.AJUSTAR), horasOk: edDetalle || hasPermission(P.HORAS_OK),
    devolver: edConsolidado || hasPermission(P.FACTURA_DEVOLVER), verificar: edConsolidado || hasPermission(P.VERIFICAR),
    pagar: edConsolidado || hasPermission(P.REGISTRAR_PAGO), reabrir: (session?.user as any)?.role === 'SUPER_ADMIN',
    verValores: hasPermission(AdministracionPermission.VER_COMPENSACION), bono: edDetalle || hasPermission(P.BONO),
  }
  const [cortes, setCortes] = useState<CorteInfo[]>([])
  const [bloqueoGrupo, setBloqueoGrupo] = useState(true)

  const mesActual = new Date().toISOString().slice(0, 7)
  const [periodo, setPeriodo] = useState(mesActual)
  const [liq, setLiq] = useState<Liquidacion | null>(null)
  const [loading, setLoading] = useState(false)
  // Enlace «Ver liquidación» de Control de Horas: ?advisor=<id>&periodo=YYYY-MM
  const [abrirAdvisorId, setAbrirAdvisorId] = useState<string | null>(null)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const advisor = q.get('advisor')
    if (!advisor) return
    const p = q.get('periodo')
    if (p && /^\d{4}-\d{2}$/.test(p)) setPeriodo(p)
    setTab('detalle')
    setAbrirAdvisorId(advisor)
  }, [])

  const cargar = useCallback(async () => {
    setLoading(true)
    try {
      const [l, c] = await Promise.all([
        api.get<Liquidacion>(`/api/postgres/administracion/liquidacion?periodo=${periodo}`),
        api.get<{ cortes: CorteInfo[]; bloqueoGrupo: boolean }>(`/api/postgres/administracion/cortes?periodo=${periodo}`),
      ])
      setLiq(l); setCortes(c.cortes || []); setBloqueoGrupo(c.bloqueoGrupo !== false)
    } catch (e) {
      handleApiError(e, 'No se pudo calcular la liquidación')
    } finally {
      setLoading(false)
    }
  }, [periodo])
  const usaLiq = tab === 'consolidado' || tab === 'detalle' || tab === 'pagopais'
  useEffect(() => { if (usaLiq && liq?.periodo !== periodo) cargar() }, [usaLiq, periodo, liq?.periodo, cargar])

  // Detalle Advisors se muestra como hoja a pantalla completa (igual que el Libro de
  // Producción): sin menú lateral ni buscador, con «Volver» al Dashboard.
  const router = useRouter()
  const completa = tab === 'detalle'
  useEffect(() => {
    if (!completa) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [completa])

  const tabs: [Tab, string, any][] = [
    ...(verConsolidado ? [['consolidado', 'Consolidado', ChartPieIcon] as [Tab, string, any]] : []),
    ...(verDetalle ? [['detalle', 'Detalle Advisors', TableCellsIcon] as [Tab, string, any]] : []),
    ...(verPagoPais ? [['pagopais', 'Pago por país', GlobeAmericasIcon] as [Tab, string, any]] : []),
    ...(verAdvisors ? [['advisors', 'Advisors', UserGroupIcon] as [Tab, string, any]] : []),
    ...(verTarifas ? [['tarifas', 'Tarifas', CurrencyDollarIcon] as [Tab, string, any]] : []),
  ]
  // Si la pestaña inicial no está permitida, abre la primera que sí.
  const visibleKey = tabs.map(t => t[0]).join(',')
  useEffect(() => {
    if (tabs.length && !tabs.some(t => t[0] === tab)) setTab(tabs[0][0])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleKey, tab])

  return (
    <DashboardLayout>
      <PermissionGuard permission={AdministracionPermission.GESTION_ADVISORS_VER} showDefaultMessage>
        <div className={completa ? 'fixed inset-0 z-[60] bg-gray-50 overflow-auto p-4 space-y-3' : 'space-y-4'}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Gestión Horas Advisors</h1>
              <p className="text-sm text-gray-500">Liquidación de horas de advisors LGS y guías Kids: horas por semana y mes, ajustes, facturas, verificación y pago.</p>
            </div>
            {usaLiq && (
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setPeriodo(p => corrPeriodo(p, -1))} className="p-1.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50"><ChevronLeftIcon className="h-4 w-4" /></button>
                {/* Mes y año con listas propias: el <input type="month"> no existe en Firefox/Safari
                    (se ve como texto "2026-11"); así se ve igual en todos los navegadores. */}
                <select value={periodo.slice(5, 7)} aria-label="Mes"
                  onChange={e => { const p = `${periodo.slice(0, 4)}-${e.target.value}`; setPeriodo(p > mesActual ? mesActual : p) }}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
                  {MESES.map((m, i) => {
                    const v = String(i + 1).padStart(2, '0')
                    return <option key={v} value={v} disabled={`${periodo.slice(0, 4)}-${v}` > mesActual}>{m}</option>
                  })}
                </select>
                <select value={periodo.slice(0, 4)} aria-label="Año"
                  onChange={e => { const p = `${e.target.value}-${periodo.slice(5, 7)}`; setPeriodo(p > mesActual ? mesActual : p) }}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1 text-sm">
                  {Array.from({ length: Number(mesActual.slice(0, 4)) - 2025 }, (_, i) => String(2026 + i)).map(a => <option key={a} value={a}>{a}</option>)}
                </select>
                <button type="button" onClick={() => setPeriodo(p => corrPeriodo(p, 1))} disabled={periodo >= mesActual} className="p-1.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-40"><ChevronRightIcon className="h-4 w-4" /></button>
                <button type="button" onClick={cargar} disabled={loading} title="Recalcular" className="ml-1 p-1.5 rounded-md border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-40">
                  <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
                <span className="ml-2 text-sm font-semibold text-gray-700">{etiquetaPeriodo(periodo)}</span>
                {completa && (
                  <button type="button" onClick={() => router.push('/')}
                    className="ml-4 inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50">
                    <ArrowUturnLeftIcon className="h-4 w-4" /> Volver
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="flex items-end gap-2 border-b border-gray-200">
            {tabs.map(([k, label, Icon]) => (
              <button key={k} type="button" onClick={() => setTab(k)}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium border-b-2 -mb-px ${tab === k ? 'border-sky-700 text-sky-800' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>
          {tab === 'consolidado' && verConsolidado && (
            <ConsolidadoPanel liq={liq?.periodo === periodo ? liq : null} cortes={cortes} bloqueoGrupo={bloqueoGrupo} loading={loading} puedeExportar={puedeExportar}
              puedeImprimir={puedeImprimir} puedeTipoCambio={puedeTarifas || edConsolidado} onTipoCambio={cargar} />
          )}
          {tab === 'detalle' && verDetalle && <DetalleAdvisorsPanel liq={liq?.periodo === periodo ? liq : null} cortes={cortes} loading={loading} puedeExportar={puedeExportar} permisos={permisos} onCambio={cargar}
            abrirAdvisorId={abrirAdvisorId} onAbierto={() => setAbrirAdvisorId(null)} />}
          {tab === 'pagopais' && verPagoPais && <PagoPaisPanel liq={liq?.periodo === periodo ? liq : null} cortes={cortes} loading={loading} puedeExportar={puedeExportar} />}
          {tab === 'advisors' && verAdvisors && <AdvisorsPagoPanel puedeEditar={puedeFicha} />}
          {tab === 'tarifas' && verTarifas && <TarifasPanel puedeEditar={puedeTarifas} />}
        </div>
      </PermissionGuard>
    </DashboardLayout>
  )
}
