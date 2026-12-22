'use client'

/**
 * Gestión Advisors › Detalle Advisors: una fila por advisor con el total del mes por
 * ítem, bono, valor (local y USD), estado y Horas OK; debajo, plegables, sus semanas
 * (lunes–domingo). Subtotales por plataforma, selectores (Todos · Chile · Colombia ·
 * Ecuador · Kids), filtro revisados / sin revisar, buscador y CSV de lo visible.
 * Clic en el nombre → sus eventos del mes. Valores solo con VER_COMPENSACION.
 */

import { Fragment, useEffect, useMemo, useState } from 'react'
import toast from 'react-hot-toast'
import CorteGestion, { accion, type PermisosCorte } from './CorteGestion'
import { BONO_ADVISOR, periodoConDelta } from '@/lib/bono-advisor'
import { ArrowDownTrayIcon, ChevronDownIcon, ChevronRightIcon, MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { exportToExcel } from '@/lib/export-excel'
import { api, handleApiError } from '@/hooks/use-api'
import {
  type AdvisorLiq, type Liquidacion, type Pais, type CorteInfo, type TipoClase, PAISES, MONEDA, CORTE, TIPO_LABEL, ESTADO_CORTE, CORTE_LABEL,
  fmtH, fmtMoneda, enTresMonedas, etiquetaPeriodo,
} from './liquidacion-tipos'

type Hoja = 'Todos' | Pais | 'Kids'
type Revision = '' | 'revisados' | 'sin'

/** Columnas que suman al Total h (cada una agrupa uno o varios tipos de evento). */
const GRUPOS: { l: string; ks: TipoClase[] }[] = [
  { l: 'Sesiones', ks: ['sesiones', 'essential', 'otros'] }, { l: 'Jumps', ks: ['jumps'] }, { l: 'Clubes', ks: ['clubes', 'training'] },
  { l: 'Welcome', ks: ['welcome'] }, { l: 'Exam. Intern.', ks: ['examen'] }, { l: 'Admin.', ks: ['administrativas'] },
  { l: 'Kids', ks: ['kids'] }, { l: 'Ajustes', ks: ['ajustes'] },
]
const sumaTipos = (p: Record<TipoClase, number>, ks: TipoClase[]) => ks.reduce((t, k) => t + (p[k] || 0), 0)
const claveFila = (a: AdvisorLiq) => `${a.advisorId}|${a.programaLiq}`
/** El bono es uno por advisor: va en su fila LGS (quien es solo Kids, en la de Kids). */
const llevaBono = (a: AdvisorLiq) => a.programaLiq === 'LGS' || a.programa === 'KIDS'
const TIPO_CLS: Record<string, string> = {
  POR_HORAS: 'bg-sky-100 text-sky-800', SEMIPLANTA: 'bg-violet-100 text-violet-800', PLANTA: 'bg-emerald-100 text-emerald-800',
}

export default function DetalleAdvisorsPanel({ liq, cortes, loading, puedeExportar, permisos, onCambio, abrirAdvisorId, onAbierto }: {
  liq: Liquidacion | null; cortes: CorteInfo[]; loading: boolean; puedeExportar: boolean; permisos: PermisosCorte; onCambio: () => void
  /** Abre de una vez el detalle de este advisor (llegada desde Control de Horas). */
  abrirAdvisorId?: string | null; onAbierto?: () => void
}) {
  const [pestana, setPestana] = useState<'corte' | 'eventos' | 'historial'>('corte')
  const [historial, setHistorial] = useState<any[] | null>(null)
  const cortesDe = (a: AdvisorLiq) => (a.cortes || []).map(c => cortes.find(x => x.advisorId === a.advisorId && x.programa === a.programaLiq && x.corte === c.corte)).filter(Boolean) as CorteInfo[]
  const verHistorial = async (a: AdvisorLiq) => {
    setPestana('historial'); setHistorial(null)
    try { const d = await api.get<{ log: any[] }>(`/api/postgres/administracion/log?advisorId=${encodeURIComponent(a.advisorId)}&periodo=${liq!.periodo}`); setHistorial(d.log) }
    catch (e) { handleApiError(e, 'No se pudo cargar el historial'); setHistorial([]) }
  }
  const [hoja, setHoja] = useState<Hoja>('Todos')
  const [buscar, setBuscar] = useState('')
  const [tipo, setTipo] = useState('')
  const [revision, setRevision] = useState<Revision>('')
  const [abiertas, setAbiertas] = useState<Set<string>>(new Set())
  const [guardando, setGuardando] = useState<string | null>(null)
  const [detalle, setDetalle] = useState<AdvisorLiq | null>(null)
  const [cargandoDet, setCargandoDet] = useState(false)

  /** Revisado = todos sus cortes con Horas OK (en Colombia, las dos quincenas). */
  const revisado = (a: AdvisorLiq) => { const cs = cortesDe(a); return cs.length > 0 && cs.every(c => c.horasOk) }

  // Hojas de país = advisors LGS de ese país; hoja Kids = guías (todas las plataformas);
  // Todos = las secciones LGS por país + las de Kids.
  const visibles = useMemo(() => {
    if (!liq) return []
    const q = buscar.trim().toLowerCase()
    return liq.advisors.filter(a =>
      (hoja === 'Todos' || (hoja === 'Kids' ? a.programaLiq === 'KIDS' : a.programaLiq === 'LGS' && a.pais === hoja)) &&
      (!tipo || a.tipoContratacion === tipo) &&
      (!revision || revisado(a) === (revision === 'revisados')) &&
      (!q || a.nombre.toLowerCase().includes(q)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liq, cortes, hoja, buscar, tipo, revision])

  const verValores = !!liq?.verValores
  const semanas = liq?.semanas || []
  const grupos = GRUPOS.filter(g => g.l !== 'Ajustes' || !!liq?.advisors.some(a => a.porTipo.ajustes !== 0))
  const todasAbiertas = visibles.length > 0 && visibles.every(a => abiertas.has(claveFila(a)))
  const alternarTodas = () => setAbiertas(todasAbiertas ? new Set() : new Set(visibles.map(claveFila)))
  const alternar = (k: string) => setAbiertas(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n })

  const usdDe = (a: AdvisorLiq) => (a.valor && liq ? enTresMonedas(a.valor.total, a.valor.moneda, liq.tipoCambio).USD : null)
  const mesPagoBono = liq ? etiquetaPeriodo(periodoConDelta(liq.periodo, 1)) : ''

  const guardar = async (clave: string, body: Record<string, any>, ok: string) => {
    setGuardando(clave)
    try { await accion({ periodo: liq!.periodo, ...body }); toast.success(ok); onCambio() }
    catch (e: any) { toast.error(e?.message || 'No se pudo guardar') }
    finally { setGuardando(null) }
  }
  // Las casillas quedan bloqueadas hasta que llega la liquidación recalculada.
  const ocupado = !!guardando || loading

  const abrir = async (a: AdvisorLiq) => {
    setDetalle(a); setCargandoDet(true); setPestana('corte')
    try {
      const d = await api.get<Liquidacion>(`/api/postgres/administracion/liquidacion?periodo=${liq!.periodo}&advisorId=${encodeURIComponent(a.advisorId)}`)
      const mismo = d.advisors.find(x => x.programaLiq === a.programaLiq)
      if (mismo) setDetalle(mismo)
    } catch (e) { handleApiError(e, 'No se pudieron cargar los eventos') } finally { setCargandoDet(false) }
  }

  useEffect(() => {
    if (!abrirAdvisorId || !liq) return
    const a = liq.advisors.find(x => x.advisorId === abrirAdvisorId && x.programaLiq === 'LGS')
      || liq.advisors.find(x => x.advisorId === abrirAdvisorId)
    if (a) abrir(a)
    else toast.error('Ese advisor no tiene liquidación en este mes.')
    onAbierto?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abrirAdvisorId, liq])

  const exportar = () => {
    if (!liq) return
    type Linea = { a: AdvisorLiq; sem: number | null }
    const lineas: Linea[] = visibles.flatMap(a => [
      { a, sem: null } as Linea,
      ...(abiertas.has(claveFila(a)) ? semanas.map(s => ({ a, sem: s.n })) : []),
    ])
    const w = (l: Linea) => (l.sem ? l.a.semanas[l.sem - 1] : null)
    const delMes = <T,>(f: (a: AdvisorLiq) => T) => (l: Linea) => (l.sem ? '' : f(l.a))
    exportToExcel(lineas, [
      { header: 'Programa', accessor: l => l.a.programaLiq },
      { header: 'País', accessor: l => l.a.pais },
      { header: 'Advisor', accessor: l => l.a.nombre },
      { header: 'Tipo', accessor: l => TIPO_LABEL[l.a.tipoContratacion] || l.a.tipoContratacion },
      { header: 'Categoría', accessor: l => l.a.categoriaTarifa },
      { header: 'Semana', accessor: l => (l.sem ? `Semana ${l.sem}` : 'Mes') },
      ...grupos.map(g => ({ header: g.l, accessor: (l: Linea) => sumaTipos((w(l) || l.a).porTipo, g.ks) })),
      { header: 'Total horas', accessor: l => (w(l) || l.a).total },
      { header: 'Sin asistentes (clases)', accessor: l => (w(l) || l.a).sinAsistentes },
      { header: 'Festivos (horas)', accessor: l => (l.sem ? w(l)!.festivos : l.a.porConcepto.FESTIVO) },
      { header: 'Canceladas', accessor: l => (l.sem ? w(l)!.canceladas : l.a.noPagadas.canceladas) },
      { header: 'Suspendidas', accessor: l => (l.sem ? w(l)!.suspendidas : l.a.noPagadas.suspendidas) },
      ...(verValores ? [
        { header: 'Bono de este mes', accessor: delMes(a => a.bono.pagado?.monto || '') },
        { header: 'Moneda', accessor: delMes(a => a.valor?.moneda || '') },
        { header: 'Valor local', accessor: delMes(a => (a.valor && a.valor.moneda !== 'USD' ? a.valor.total : '')) },
        { header: 'Valor USD', accessor: delMes(a => { const u = usdDe(a); return u === null ? '' : Math.round(u * 100) / 100 }) },
      ] : []),
      { header: `Bono marcado (se paga en ${mesPagoBono})`, accessor: delMes(a => (a.bono.marcado ? 'Sí' : '')) },
      { header: 'Estado', accessor: delMes(a => cortesDe(a).map(c => (cortesDe(a).length > 1 ? `${CORTE_LABEL[c.corte]}: ` : '') + ESTADO_CORTE[c.estado].l).join(' / ')) },
      { header: 'Horas OK', accessor: delMes(a => cortesDe(a).map(c => (cortesDe(a).length > 1 ? `${CORTE_LABEL[c.corte]}: ` : '') + (c.horasOk ? 'Sí' : 'No')).join(' / ')) },
    ], `detalle-advisors-${liq.periodo}${hoja === 'Todos' ? '' : '-' + hoja.toLowerCase()}${tipo ? '-' + tipo.toLowerCase() : ''}${revision ? '-' + revision : ''}`)
  }

  const secciones: { programa: 'LGS' | 'KIDS'; pais: Pais }[] = [
    ...(hoja === 'Todos' || PAISES.includes(hoja as Pais) ? PAISES.filter(p => hoja === 'Todos' || p === hoja).map(p => ({ programa: 'LGS' as const, pais: p })) : []),
    ...(hoja === 'Todos' || hoja === 'Kids' ? PAISES.map(p => ({ programa: 'KIDS' as const, pais: p })) : []),
  ]

  const num = 'text-right tabular-nums px-2'

  const fila = (a: AdvisorLiq) => {
    const k = claveFila(a)
    const abierta = abiertas.has(k)
    const usd = usdDe(a)
    const cs = cortesDe(a)
    // Colombia (quincenal): valor de cada quincena (corte exacto) además del total del mes.
    const porQ = (a.cortes || []).filter(c => c.corte !== 'MES')
    const verQ = !!a.valor && porQ.length > 1
    const usdQ = (v: number | null) => (v !== null && a.valor && liq ? enTresMonedas(v, a.valor.moneda, liq.tipoCambio).USD : null)
    return (
      <Fragment key={k}>
        <tr className="border-b border-gray-100 hover:bg-sky-50/60">
          <td className="sticky left-0 bg-white px-2 py-1.5 min-w-[230px]">
            <div className="flex items-start gap-1">
              <button type="button" onClick={() => alternar(k)} title={abierta ? 'Ocultar semanas' : 'Ver semanas'} className="mt-0.5 text-gray-400 hover:text-sky-700">
                {abierta ? <ChevronDownIcon className="h-4 w-4" /> : <ChevronRightIcon className="h-4 w-4" />}
              </button>
              <div>
                <button type="button" onClick={() => abrir(a)} title="Ver eventos, corte y factura"
                  className={`text-left font-medium hover:underline ${a.activo ? 'text-gray-900' : 'text-red-700'}`}>{a.nombre}</button>
                <div className="flex gap-1 mt-0.5">
                  <span className={`px-1.5 rounded text-[10px] font-semibold ${TIPO_CLS[a.tipoContratacion] || ''}`}>{TIPO_LABEL[a.tipoContratacion]}</span>
                  {a.categoriaTarifa !== 'ESTANDAR' && <span className="px-1.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">{a.categoriaTarifa}</span>}
                </div>
              </div>
            </div>
          </td>
          {grupos.map(g => <td key={g.l} className={`${num} text-gray-700`}>{fmtH(sumaTipos(a.porTipo, g.ks))}</td>)}
          <td className={`${num} font-bold text-gray-900 bg-gray-50`}>{fmtH(a.total)}</td>
          <td className={`${num} text-orange-600`}>{a.sinAsistentes || '—'}</td>
          <td className={`${num} text-rose-600`}>{fmtH(a.porConcepto.FESTIVO)}</td>
          <td className={`${num} text-gray-500`}>{a.noPagadas.canceladas || '—'}</td>
          <td className={`${num} text-gray-500`}>{a.noPagadas.suspendidas || '—'}</td>
          <td className="px-2 text-center whitespace-nowrap">
            {!llevaBono(a) ? <span className="text-gray-300">—</span> : (
              <>
                {a.bono.pagado && (
                  <div className="text-xs font-semibold text-amber-700" title={`Marcado en ${etiquetaPeriodo(a.bono.pagado.periodoMarcado)} por ${a.bono.pagado.marcadoPor || '—'}`}>
                    🎁 {a.bono.pagado.monto ? fmtMoneda(a.bono.pagado.monto, a.bono.pagado.moneda) : 'Bono'}
                  </div>
                )}
                {permisos.bono ? (
                  <label className="inline-flex items-center gap-1 text-[10px] text-gray-500 cursor-pointer"
                    title={`Bono de ${fmtMoneda(BONO_ADVISOR[a.pais].monto, BONO_ADVISOR[a.pais].moneda)} ${BONO_ADVISOR[a.pais].moneda}, se paga en ${mesPagoBono}`}>
                    <input type="checkbox" checked={!!a.bono.marcado} disabled={ocupado} className="h-3.5 w-3.5 rounded border-gray-300 text-amber-600"
                      onChange={e => guardar(k, { accion: 'BONO', advisorId: a.advisorId, dar: e.target.checked }, e.target.checked ? `Bono marcado: se paga en ${mesPagoBono}` : 'Bono retirado')} />
                    Dar bono
                  </label>
                ) : a.bono.marcado ? <div className="text-[10px] text-amber-700">marcado para {mesPagoBono}</div>
                  : !a.bono.pagado && <span className="text-gray-300">—</span>}
              </>
            )}
          </td>
          {verValores && (
            <>
              <td className="text-right tabular-nums px-2 font-semibold text-sky-900 whitespace-nowrap">
                {verQ && a.valor!.moneda !== 'USD' && porQ.map(c => (
                  <div key={c.corte} className="text-[11px] font-normal text-gray-600">{CORTE_LABEL[c.corte]} · {fmtMoneda(c.valor, a.valor!.moneda)}</div>
                ))}
                {a.valor && a.valor.moneda !== 'USD' ? fmtMoneda(a.valor.total, a.valor.moneda) : '—'}
                {a.valor?.faltanTarifas.length ? <div className="text-[10px] text-red-600 font-normal">falta tarifa {a.valor.faltanTarifas.join(', ')}</div> : null}
                {a.tipoContratacion !== 'POR_HORAS' && a.valor && !a.valor.fijo ? <div className="text-[10px] text-amber-600 font-normal">sin valor fijo</div> : null}
              </td>
              <td className="text-right tabular-nums px-2 text-sky-900 whitespace-nowrap">
                {verQ && porQ.map(c => (
                  <div key={c.corte} className="text-[11px] text-gray-600">{CORTE_LABEL[c.corte]} · {fmtMoneda(usdQ(c.valor), 'USD')}</div>
                ))}
                {fmtMoneda(usd, 'USD')}
              </td>
            </>
          )}
          <td className="px-2 whitespace-nowrap">
            <div className="flex flex-col gap-0.5 items-start">
              {cs.map(c => (
                <span key={c.corte} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${ESTADO_CORTE[c.estado].cls}`}
                  title={c.factura?.inconsistencias.length ? c.factura.inconsistencias.join(' · ') : undefined}>
                  {cs.length > 1 && <span className="opacity-70">{CORTE_LABEL[c.corte]}</span>}
                  {ESTADO_CORTE[c.estado].l}{c.factura?.inconsistencias.length ? ' ⚠' : ''}
                </span>
              ))}
            </div>
          </td>
          <td className="px-2 whitespace-nowrap">
            <div className="flex flex-col gap-0.5 items-start">
              {cs.map(c => {
                const cerrado = c.estado === 'VERIFICADO' || c.estado === 'PAGADO'
                return (
                  <label key={c.corte} className={`inline-flex items-center gap-1 text-[10px] ${c.horasOk ? 'text-emerald-700 font-semibold' : 'text-gray-500'}`}
                    title={`${fmtH(c.horas)} h${c.horasOk ? ` · revisó ${c.horasOkPor}` : ''}${cerrado ? ' · corte ya verificado' : ''}`}>
                    <input type="checkbox" checked={c.horasOk} disabled={!permisos.horasOk || cerrado || ocupado}
                      aria-label={`Horas OK ${a.nombre} ${CORTE_LABEL[c.corte]}`} className="h-3.5 w-3.5 rounded border-gray-300 text-emerald-600 disabled:opacity-60"
                      onChange={e => guardar(k, { accion: 'HORAS_OK', advisorId: a.advisorId, programa: a.programaLiq, corte: c.corte, ok: e.target.checked }, e.target.checked ? 'Horas marcadas OK' : 'Revisión retirada')} />
                    {cs.length > 1 ? CORTE_LABEL[c.corte] : 'OK'}
                    {cs.length > 1 && <span className="ml-0.5 tabular-nums text-gray-700 font-semibold">· {fmtH(c.horas)} h</span>}
                  </label>
                )
              })}
            </div>
          </td>
          {/* Quincenal (Colombia): horas de todo el mes del advisor, al final de la fila. */}
          <td className={`${num} font-bold text-sky-900 bg-sky-50 whitespace-nowrap`}>{cs.length > 1 ? `${fmtH(a.total)} h` : ''}</td>
        </tr>
        {abierta && semanas.map(s => {
          const w = a.semanas[s.n - 1]
          if (!w) return null
          return (
            <tr key={s.n} className="border-b border-gray-100 bg-slate-50 text-xs text-gray-600">
              <td className="sticky left-0 bg-slate-50 pl-9 pr-2 py-1 whitespace-nowrap">Sem {s.n} <span className="text-gray-400">{s.inicio.slice(8)}–{s.fin.slice(8)}</span></td>
              {grupos.map(g => <td key={g.l} className={num}>{fmtH(sumaTipos(w.porTipo, g.ks))}</td>)}
              <td className={`${num} font-semibold text-gray-800 bg-gray-100`}>{fmtH(w.total)}</td>
              <td className={num}>{w.sinAsistentes || '—'}</td>
              <td className={num}>{fmtH(w.festivos)}</td>
              <td className={num}>{w.canceladas || '—'}</td>
              <td className={num}>{w.suspendidas || '—'}</td>
              <td colSpan={verValores ? 6 : 4} />
            </tr>
          )
        })}
      </Fragment>
    )
  }

  const subtotal = (lista: AdvisorLiq[], etiqueta: string, pais: Pais | null, cls: string) => {
    const s = (f: (a: AdvisorLiq) => number) => lista.reduce((t, a) => t + f(a), 0)
    const moneda = pais ? MONEDA[pais] : null
    const celda = `${num} font-semibold`
    const bonos = s(a => a.bono.pagado?.monto || 0)
    const cs = lista.flatMap(cortesDe).filter(c => c.estado !== 'SIN_HORAS')
    const verificados = cs.filter(c => c.estado === 'VERIFICADO' || c.estado === 'PAGADO').length
    return (
      <tr className={cls}>
        <td className="sticky left-0 px-3 py-1.5 font-semibold bg-inherit">{etiqueta} <span className="font-normal text-gray-500">· {lista.length} advisors</span></td>
        {grupos.map(g => <td key={g.l} className={celda}>{fmtH(s(a => sumaTipos(a.porTipo, g.ks)))}</td>)}
        <td className={`${num} font-bold`}>{fmtH(s(a => a.total))}</td>
        <td className={celda}>{s(a => a.sinAsistentes) || '—'}</td>
        <td className={celda}>{fmtH(s(a => a.porConcepto.FESTIVO))}</td>
        <td className={celda}>{s(a => a.noPagadas.canceladas) || '—'}</td>
        <td className={celda}>{s(a => a.noPagadas.suspendidas) || '—'}</td>
        <td className="px-2 text-center font-semibold whitespace-nowrap">{moneda && bonos ? fmtMoneda(bonos, moneda) : '—'}</td>
        {verValores && (
          <>
            <td className="text-right tabular-nums px-2 font-bold whitespace-nowrap">{moneda && moneda !== 'USD' ? fmtMoneda(s(a => a.valor?.total || 0), moneda) : '—'}</td>
            <td className="text-right tabular-nums px-2 font-bold whitespace-nowrap">{fmtMoneda(s(a => usdDe(a) || 0), 'USD')}</td>
          </>
        )}
        <td className="px-2 text-[11px] whitespace-nowrap">{cs.length ? `${verificados}/${cs.length} verificados` : ''}</td>
        <td className="px-2 text-[11px] whitespace-nowrap">{lista.filter(revisado).length}/{lista.length} revisados</td>
        <td className={`${num} font-bold whitespace-nowrap`}>{pais === 'Colombia' ? `${fmtH(s(a => a.total))} h` : ''}</td>
      </tr>
    )
  }

  const encabezado = (pais: Pais) => (
    <tr className="text-[11px] uppercase tracking-wide text-gray-500 bg-gray-50 border-b">
      <th className="sticky left-0 bg-gray-50 px-3 py-2 text-left">Advisor</th>
      {grupos.map(g => <th key={g.l} className="px-2 text-right font-semibold">{g.l}</th>)}
      <th className="px-2 text-right text-gray-800 bg-gray-100">Total h</th>
      <th className="px-2 text-right text-orange-600" title="Clases conducidas sin asistentes (½ h para por horas)">Sin asist.</th>
      <th className="px-2 text-right text-rose-600" title="Horas en festivo (ya incluidas en el total)">Festivos</th>
      <th className="px-2 text-right" title="No se pagan">Cancel.</th>
      <th className="px-2 text-right" title="No se pagan">Suspend.</th>
      <th className="px-2 text-center text-amber-700">Bono</th>
      {verValores && (
        <>
          <th className="px-2 text-right text-sky-900">Valor {MONEDA[pais] === 'USD' ? 'local' : MONEDA[pais]}</th>
          <th className="px-2 text-right text-sky-900">Valor USD</th>
        </>
      )}
      <th className="px-2 text-left">Estado</th>
      <th className="px-2 text-left">Horas OK</th>
      <th className="px-2 text-right text-sky-900 bg-sky-50 whitespace-nowrap" title="Horas del mes de cada advisor (suma de las dos quincenas)">{pais === 'Colombia' ? 'Total mes h' : ''}</th>
    </tr>
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(['Todos', ...PAISES, 'Kids'] as Hoja[]).map(h => (
          <button key={h} type="button" onClick={() => setHoja(h)}
            className={`px-3 py-1.5 text-xs font-semibold rounded-t-md border-b-2 ${hoja === h ? (h === 'Kids' ? 'border-fuchsia-600 text-fuchsia-800 bg-fuchsia-50' : 'border-sky-700 text-sky-800 bg-sky-50') : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
            {h === 'Todos' ? 'Todos' : h === 'Kids' ? 'Kids · guías' : `${h} · ${MONEDA[h as Pais]}`}
          </button>
        ))}
        <select value={tipo} onChange={e => setTipo(e.target.value)} aria-label="Tipo de contratación"
          className="ml-3 rounded-md border border-gray-300 bg-white px-2 py-1 text-xs">
          <option value="">Todos los tipos</option>
          {Object.entries(TIPO_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select value={revision} onChange={e => setRevision(e.target.value as Revision)} aria-label="Revisión de horas"
          className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs">
          <option value="">Revisados y sin revisar</option>
          <option value="revisados">Revisados (Horas OK)</option>
          <option value="sin">Sin revisar</option>
        </select>
        <button type="button" onClick={alternarTodas} disabled={!visibles.length}
          className="px-2.5 py-1 text-xs font-semibold text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-40">
          {todasAbiertas ? 'Colapsar todas' : 'Mostrar semanas'}
        </button>
        <div className="relative ml-auto">
          <MagnifyingGlassIcon className="h-4 w-4 absolute left-2 top-2 text-gray-400" />
          <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar advisor…" className="pl-7 pr-2 py-1.5 text-sm rounded-md border border-gray-300 w-56" />
        </div>
        {puedeExportar && (
          <button type="button" onClick={exportar} disabled={!visibles.length}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-sky-800 bg-white border border-sky-300 rounded-md hover:bg-sky-50 disabled:opacity-40">
            <ArrowDownTrayIcon className="h-4 w-4" /> CSV
          </button>
        )}
      </div>

      {liq && (hoja === 'Todos' || hoja === 'Kids') && (!liq.kids.ok || liq.kids.sinGuia > 0 || liq.kids.guiaSinEnlace.length > 0) && (
        <div className="rounded-lg border border-fuchsia-200 bg-fuchsia-50 px-4 py-2 text-xs text-fuchsia-900 space-y-0.5">
          {!liq.kids.ok && <div>• KIDS no respondió ({liq.kids.error}); las horas de guías no están incluidas.</div>}
          {liq.kids.sinGuia > 0 && <div>• {liq.kids.sinGuia} sesiones Kids del mes están en salones <b>sin guía asignada</b> en KIDS: no se le cargan a nadie hasta asignar la guía del salón.</div>}
          {liq.kids.guiaSinEnlace.length > 0 && <div>• Guías de KIDS sin ficha enlazada en la pestaña Advisors: {liq.kids.guiaSinEnlace.map(g => `${g.username} (${g.sesiones} ses.)`).join(', ')}.</div>}
        </div>
      )}

      {loading && !liq ? (
        <p className="p-10 text-center text-sm text-gray-400 italic">Calculando horas…</p>
      ) : !liq || !secciones.length ? null : (
        <div className="overflow-auto max-h-[calc(100vh-14rem)] rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-sm">
            {secciones.map(({ programa, pais }) => {
              const lista = visibles.filter(a => a.programaLiq === programa && a.pais === pais)
              if (!lista.length) return null
              const kids = programa === 'KIDS'
              return (
                <tbody key={`${programa}-${pais}`} className="border-b-4 border-gray-200">
                  <tr><td colSpan={99} className={`sticky left-0 ${kids ? 'bg-fuchsia-700' : 'bg-sky-800'} text-white px-3 py-1.5 text-xs font-bold tracking-wide`}>
                    {kids ? 'KIDS · ' : ''}{pais.toUpperCase()} · {MONEDA[pais]} · corte {CORTE[pais]} · {etiquetaPeriodo(liq.periodo)}{liq.parcial ? ' (parcial)' : ''}
                  </td></tr>
                  {encabezado(pais)}
                  {lista.map(fila)}
                  {subtotal(lista, `Subtotal ${kids ? 'Kids ' : ''}${pais}`, pais, kids ? 'bg-fuchsia-50 border-t border-fuchsia-200 text-fuchsia-900' : 'bg-sky-50 border-t border-sky-200 text-sky-900')}
                </tbody>
              )
            })}
            {hoja === 'Todos' && visibles.length > 0 && (
              <tbody>{subtotal(visibles, 'GRAN TOTAL (horas)', null, 'bg-gray-800 text-white')}</tbody>
            )}
          </table>
        </div>
      )}
      {liq && !visibles.length && !loading && <p className="p-8 text-center text-sm text-gray-500">Sin horas para este filtro.</p>}

      {detalle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setDetalle(null)}>
          <div className="w-full max-w-5xl max-h-[88vh] overflow-hidden rounded-xl bg-white shadow-xl flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-start justify-between border-b px-5 py-3">
              <div>
                <div className="text-base font-semibold text-gray-900">{detalle.nombre}</div>
                <div className="text-xs text-gray-500">
                  {detalle.pais} · {TIPO_LABEL[detalle.tipoContratacion]} · {detalle.categoriaTarifa} · {etiquetaPeriodo(liq!.periodo)} —
                  <b className="text-gray-800"> {fmtH(detalle.total)} h</b>
                  {verValores && detalle.valor && <> · <b className="text-sky-900">{fmtMoneda(detalle.valor.total, detalle.valor.moneda)}</b></>}
                  {' '}· no pagadas: {detalle.noPagadas.canceladas} canceladas, {detalle.noPagadas.suspendidas} suspendidas, {detalle.noPagadas.noAsistio} no asistió
                </div>
              </div>
              <button type="button" onClick={() => setDetalle(null)} className="p-1 text-gray-500 hover:text-gray-800"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <div className="flex gap-1 border-b px-4">
              {([['corte', 'Corte y factura'], ['eventos', 'Eventos'], ['historial', 'Historial']] as const).map(([k, l]) => (
                <button key={k} type="button" onClick={() => k === 'historial' ? verHistorial(detalle) : setPestana(k)}
                  className={`px-3 py-2 text-xs font-semibold border-b-2 -mb-px ${pestana === k ? 'border-sky-700 text-sky-800' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>{l}</button>
              ))}
            </div>
            <div className="overflow-auto">
              {pestana === 'corte' ? (
                <CorteGestion a={detalle} cortes={cortesDe(detalle)} periodo={liq!.periodo} semanas={semanas} permisos={permisos} onCambio={onCambio} />
              ) : pestana === 'historial' ? (
                historial === null ? <p className="p-8 text-center text-sm text-gray-400 italic">Cargando historial…</p>
                  : !historial.length ? <p className="p-8 text-center text-sm text-gray-500">Sin movimientos en el mes.</p> : (
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-gray-50 text-gray-500 uppercase tracking-wide">
                      <tr><th className="px-3 py-2 text-left">Fecha</th><th className="text-left">Corte</th><th className="text-left">Acción</th><th className="text-left">Estado</th><th className="text-left">Quién</th><th className="text-left pr-3">Detalle</th></tr>
                    </thead>
                    <tbody>
                      {historial.map((h, i) => (
                        <tr key={i} className="border-b border-gray-100 align-top">
                          <td className="px-3 py-1 whitespace-nowrap">{new Date(h._createdDate).toLocaleString('es-CO')}</td>
                          <td>{h.programa ? `${h.programa} ${h.corte}` : '—'}</td>
                          <td className="font-semibold">{h.accion}</td>
                          <td className="whitespace-nowrap">{h.estadoAnterior ? `${h.estadoAnterior} → ${h.estadoNuevo}` : ''}</td>
                          <td>{h.usuarioEmail} <span className="text-gray-400">{h.usuarioRol}</span></td>
                          <td className="pr-3 max-w-[340px] text-gray-600 break-words">{h.detalle?.motivo || h.detalle?.comentario || h.detalle?.referencia || (h.detalle?.horas !== undefined ? `${h.detalle.horas} h` : '')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : cargandoDet ? <p className="p-8 text-center text-sm text-gray-400 italic">Cargando eventos…</p> : (
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-gray-50 text-gray-500 uppercase tracking-wide">
                    <tr><th className="px-3 py-2 text-left">Fecha</th><th className="text-left">Hora</th><th className="text-left">Sem</th><th className="text-left">Tipo</th><th className="text-left">Evento</th>
                      <th className="text-right">Insc.</th><th className="text-right">Asist.</th><th className="text-left pl-3">Concepto</th><th className="text-right">Horas</th><th className="text-left pl-3 pr-3">Se carga a</th></tr>
                  </thead>
                  <tbody>
                    {(detalle.eventos || []).map(e => (
                      <tr key={e.eventoId} className={`border-b border-gray-100 ${e.sinAsistentes ? 'bg-orange-50/60' : ''}`}>
                        <td className="px-3 py-1 whitespace-nowrap">{e.fecha.slice(8)}/{e.fecha.slice(5, 7)}</td>
                        <td>{e.hora || ''}</td><td>{e.semana}</td>
                        <td className="capitalize">{e.tipo}{e.compartido && <span title="Evento compartido (varios niveles, 1 hora)"> 🔗</span>}</td>
                        <td className="max-w-[260px] truncate" title={e.titulo}>{e.titulo}</td>
                        <td className="text-right tabular-nums">{e.inscritos}</td>
                        <td className={`text-right tabular-nums ${e.asistentes ? '' : 'text-orange-600 font-semibold'}`}>{e.asistentes}</td>
                        <td className="pl-3">{e.concepto === 'FESTIVO' ? <span className="text-rose-600" title={e.festivo || ''}>Festivo</span> : e.concepto === 'EXAM_INTERN' ? 'Exam. intern.' : 'Normal'}</td>
                        <td className="text-right tabular-nums font-semibold">{e.horas}</td>
                        <td className="pl-3 pr-3 whitespace-nowrap text-gray-500">
                          {PAISES.filter(p => e.reparto[p] > 0).map(p => `${p.slice(0, 2).toUpperCase()} ${Math.round(e.reparto[p] * 100)}%`).join(' · ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
