'use client'

/**
 * Gestión Horas Advisors › Pago por país: costo de la operación por horas.
 *  - Total que se paga a los advisors de cada grupo (Chile mensual · Colombia por quincena ·
 *    Ecuador mensual) por las horas que dictaron, con su fecha de pago y su estado de liquidación.
 *  - Porcentaje del total que le corresponde asumir a Chile, Colombia y Ecuador según los
 *    alumnos que atendió cada advisor (misma regla de reparto del Consolidado; Perú suma a Ecuador).
 *  - Detalle por advisor: su pago y lo que le toca pagar a cada país.
 * El bono suma al total del advisor y se reparte entre los países con la misma proporción de sus
 * horas. Todo en vivo (mes en curso = a la fecha); cada grupo muestra qué parte ya está liquidada
 * (cortes VERIFICADOS o PAGADOS) y qué parte sigue por liquidar. Valores solo con VER_COMPENSACION.
 */

import { Fragment, useMemo, useState } from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { exportToExcel } from '@/lib/export-excel'
import {
  type AdvisorLiq, type CorteInfo, type Liquidacion, type Pais, PAISES, MONEDA, TIPO_LABEL, ESTADO_CORTE,
  fmtH, fmtMoneda, enTresMonedas, etiquetaPeriodo,
} from './liquidacion-tipos'

type Programa = 'Todos' | 'LGS' | 'KIDS'
type GrupoK = 'CHILE' | 'CO1' | 'CO2' | 'ECUADOR'
const GRUPOS: { k: GrupoK; pais: Pais; corte: 'MES' | 'Q1' | 'Q2'; l: string }[] = [
  { k: 'CHILE', pais: 'Chile', corte: 'MES', l: 'Chile · mensual' },
  { k: 'CO1', pais: 'Colombia', corte: 'Q1', l: 'Colombia · 1ra quincena (1–15)' },
  { k: 'CO2', pais: 'Colombia', corte: 'Q2', l: 'Colombia · 2da quincena (16–fin)' },
  { k: 'ECUADOR', pais: 'Ecuador', corte: 'MES', l: 'Ecuador · mensual' },
]
const TIPO_CLS: Record<string, string> = { POR_HORAS: 'bg-sky-100 text-sky-800', SEMIPLANTA: 'bg-violet-100 text-violet-800', PLANTA: 'bg-emerald-100 text-emerald-800' }
const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : '—')
const fecha = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')

export default function PagoPaisPanel({ liq, cortes, loading, puedeExportar }: {
  liq: Liquidacion | null; cortes: CorteInfo[]; loading: boolean; puedeExportar: boolean
}) {
  const [programa, setPrograma] = useState<Programa>('Todos')
  const [buscar, setBuscar] = useState('')

  const tc = liq?.tipoCambio
  const usd = (valor: number | null | undefined, moneda: string): number | null =>
    valor === null || valor === undefined || !tc ? null : enTresMonedas(valor, moneda, tc).USD
  const usdA = (u: number) => ({ clp: tc?.CLP ? u * tc.CLP : null, cop: tc?.COP ? u * tc.COP : null })

  const advisors = useMemo(() => (liq?.advisors || []).filter(a => a.valor && (programa === 'Todos' || a.programaLiq === programa)
    && (!buscar.trim() || a.nombre.toLowerCase().includes(buscar.trim().toLowerCase()))), [liq, programa, buscar])
  const corteDe = (a: AdvisorLiq, corte: string) => cortes.find(c => c.advisorId === a.advisorId && c.programa === a.programaLiq && c.corte === corte)

  // Lo que cada país asume: valor de cada advisor repartido según los alumnos que atendió (USD).
  const porPais = useMemo(() => {
    const r: Record<Pais, { horas: number; usd: number }> = { Chile: { horas: 0, usd: 0 }, Colombia: { horas: 0, usd: 0 }, Ecuador: { horas: 0, usd: 0 } }
    for (const a of advisors) for (const p of PAISES) {
      r[p].horas += a.reparto[p]
      r[p].usd += usd(a.valor!.reparto[p], a.valor!.moneda) || 0
    }
    return r
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advisors, tc])
  const totalUsd = PAISES.reduce((s, p) => s + porPais[p].usd, 0)
  const totalHoras = PAISES.reduce((s, p) => s + porPais[p].horas, 0)

  // Resumen por grupo de pago (por advisor y corte).
  const resumen = useMemo(() => GRUPOS.map(g => {
    const lista = advisors.filter(a => a.pais === g.pais)
    let local = 0, horas = 0, liquidadoLocal = 0, plazo: string | null = null
    let verif = 0, pagados = 0, total = 0, ultimoPago: string | null = null
    for (const a of lista) {
      const c = a.cortes.find(x => x.corte === g.corte)
      if (!c) continue
      local += c.valor || 0; horas += c.horas
      const info = corteDe(a, g.corte)
      if (!info || info.estado === 'SIN_HORAS') continue
      total++
      plazo = plazo || info.plazo
      if (info.estado === 'VERIFICADO' || info.estado === 'PAGADO') { verif++; liquidadoLocal += c.valor || 0 }
      if (info.estado === 'PAGADO') { pagados++; if (info.pagadoEn && (!ultimoPago || info.pagadoEn > ultimoPago)) ultimoPago = info.pagadoEn }
    }
    return { ...g, advisors: lista.length, local, horas, liquidadoLocal, plazo, verif, pagados, total, ultimoPago }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [advisors, cortes])
  const moneda = (p: Pais) => MONEDA[p]
  const liquidadoUsd = resumen.reduce((s, g) => s + (usd(g.liquidadoLocal, moneda(g.pais)) || 0), 0)
  const resumenUsd = resumen.reduce((s, g) => s + (usd(g.local, moneda(g.pais)) || 0), 0)
  const bonoUsd = advisors.reduce((s, a) => s + (usd(a.valor!.bono, a.valor!.moneda) || 0), 0)

  const exportar = () => {
    if (!liq) return
    const filas = advisors.map(a => ({ a }))
    exportToExcel(filas, [
      { header: 'Grupo de pago', accessor: r => r.a.pais },
      { header: 'Programa', accessor: r => r.a.programaLiq },
      { header: 'Advisor', accessor: r => r.a.nombre },
      { header: 'Tipo', accessor: r => TIPO_LABEL[r.a.tipoContratacion] || r.a.tipoContratacion },
      { header: 'Horas', accessor: r => Math.round(r.a.total * 100) / 100 },
      { header: 'Moneda', accessor: r => r.a.valor!.moneda },
      { header: 'Valor (moneda del advisor)', accessor: r => r.a.valor!.total },
      { header: 'Bono incluido', accessor: r => r.a.valor!.bono },
      { header: 'Valor USD', accessor: r => { const u = usd(r.a.valor!.total, r.a.valor!.moneda); return u === null ? '' : Math.round(u * 100) / 100 } },
      ...PAISES.flatMap(p => [
        { header: `${p} horas`, accessor: (r: { a: AdvisorLiq }) => Math.round(r.a.reparto[p] * 100) / 100 },
        { header: `${p} USD`, accessor: (r: { a: AdvisorLiq }) => { const u = usd(r.a.valor!.reparto[p], r.a.valor!.moneda); return u === null ? '' : Math.round(u * 100) / 100 } },
      ]),
      { header: 'Estado', accessor: r => r.a.cortes.map(c => { const i = corteDe(r.a, c.corte); return `${c.corte}: ${i ? ESTADO_CORTE[i.estado].l : '—'}` }).join(' / ') },
    ], `pago-por-pais-${liq.periodo}`)
  }

  if (loading && !liq) return <p className="p-10 text-center text-sm text-gray-400 italic">Calculando pago por país…</p>
  if (!liq) return null
  if (!liq.verValores) return <p className="p-10 text-center text-sm text-gray-500">No tiene permiso para ver los valores de compensación.</p>

  const num = 'text-right tabular-nums px-2'
  const fila = (a: AdvisorLiq) => {
    const v = a.valor!
    const q = a.cortes.filter(c => c.corte !== 'MES')
    return (
      <tr key={`${a.programaLiq}-${a.advisorId}`} className="border-b border-gray-100 hover:bg-sky-50/60">
        <td className="px-3 py-1.5 min-w-[220px]">
          <div className={`font-medium ${a.activo ? 'text-gray-900' : 'text-red-700'}`}>{a.nombre}</div>
          <div className="flex gap-1 mt-0.5">
            <span className={`px-1.5 rounded text-[10px] font-semibold ${TIPO_CLS[a.tipoContratacion] || ''}`}>{TIPO_LABEL[a.tipoContratacion]}</span>
            {a.programaLiq === 'KIDS' && <span className="px-1.5 rounded text-[10px] font-semibold bg-fuchsia-100 text-fuchsia-800">Kids</span>}
          </div>
        </td>
        <td className={`${num} font-bold bg-gray-50`}>{fmtH(a.total)}</td>
        <td className={`${num} font-semibold text-sky-900 whitespace-nowrap`}>
          {q.length > 1 && q.map(c => <div key={c.corte} className="text-[11px] font-normal text-gray-600">{c.corte === 'Q1' ? '1ra Q' : '2da Q'} · {fmtMoneda(c.valor, v.moneda)}</div>)}
          {v.moneda !== 'USD' ? fmtMoneda(v.total, v.moneda) : '—'}
          {v.bono > 0 && <div className="text-[10px] font-normal text-amber-700">incluye bono {fmtMoneda(v.bono, v.moneda)}</div>}
        </td>
        <td className={`${num} text-sky-900 whitespace-nowrap`}>{fmtMoneda(usd(v.total, v.moneda), 'USD')}</td>
        {PAISES.map(p => (
          <Fragment key={p}>
            <td className={`${num} text-gray-700 border-l border-gray-100`}>{fmtH(a.reparto[p])}</td>
            <td className={`${num} whitespace-nowrap`}>{fmtMoneda(usd(v.reparto[p], v.moneda), 'USD')}</td>
          </Fragment>
        ))}
        <td className="px-2 whitespace-nowrap">
          <div className="flex flex-col gap-0.5 items-start">
            {a.cortes.map(c => { const i = corteDe(a, c.corte); const e = i ? ESTADO_CORTE[i.estado] : null
              return <span key={c.corte} className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${e?.cls || ''}`}>
                {a.cortes.length > 1 && <span className="opacity-70">{c.corte === 'Q1' ? '1ra Q' : '2da Q'}</span>}{e?.l || '—'}
              </span> })}
          </div>
        </td>
      </tr>
    )
  }

  const subtotal = (lista: AdvisorLiq[], etiqueta: string, cls: string, mon: string | null) => {
    const sUsd = lista.reduce((s, a) => s + (usd(a.valor!.total, a.valor!.moneda) || 0), 0)
    return (
      <tr className={cls}>
        <td className="px-3 py-1.5 font-semibold">{etiqueta} <span className="font-normal opacity-70">· {lista.length} advisors</span></td>
        <td className={`${num} font-bold`}>{fmtH(lista.reduce((s, a) => s + a.total, 0))}</td>
        <td className={`${num} font-bold whitespace-nowrap`}>{mon && mon !== 'USD' ? fmtMoneda(lista.reduce((s, a) => s + a.valor!.total, 0), mon) : '—'}</td>
        <td className={`${num} font-bold whitespace-nowrap`}>{fmtMoneda(sUsd, 'USD')}</td>
        {PAISES.map(p => (
          <Fragment key={p}>
            <td className={`${num} font-semibold`}>{fmtH(lista.reduce((s, a) => s + a.reparto[p], 0))}</td>
            <td className={`${num} font-semibold whitespace-nowrap`}>{fmtMoneda(lista.reduce((s, a) => s + (usd(a.valor!.reparto[p], a.valor!.moneda) || 0), 0), 'USD')}</td>
          </Fragment>
        ))}
        <td />
      </tr>
    )
  }

  const encabezado = (pais: Pais) => (
    <tr className="text-[11px] uppercase tracking-wide text-gray-500 bg-gray-50 border-b">
      <th className="px-3 py-2 text-left">Advisor</th>
      <th className="px-2 text-right text-gray-800 bg-gray-100">Total h</th>
      <th className="px-2 text-right text-sky-900">Pago {MONEDA[pais] === 'USD' ? 'local' : MONEDA[pais]}</th>
      <th className="px-2 text-right text-sky-900">Pago USD</th>
      {PAISES.map(p => <Fragment key={p}><th className="px-2 text-right border-l border-gray-200" title={`Horas que se cargan a ${p}`}>{p} h</th><th className="px-2 text-right" title={`Lo que le corresponde pagar a ${p} (USD)`}>{p} USD</th></Fragment>)}
      <th className="px-2 text-left">Estado</th>
    </tr>
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {(['Todos', 'LGS', 'KIDS'] as Programa[]).map(f => (
          <button key={f} type="button" onClick={() => setPrograma(f)}
            className={`px-3 py-1.5 text-xs font-medium rounded-full border ${programa === f ? 'bg-sky-700 border-sky-700 text-white' : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-50'}`}>
            {f === 'KIDS' ? 'Kids' : f}
          </button>
        ))}
        {liq.parcial && <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">Mes en curso · a la fecha</span>}
        <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar advisor…" className="ml-2 rounded-md border border-gray-300 px-3 py-1.5 text-xs w-48" />
        {puedeExportar && (
          <button type="button" onClick={exportar} className="ml-auto inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-sky-800 bg-white border border-sky-300 rounded-md hover:bg-sky-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> CSV
          </button>
        )}
      </div>

      {/* Totales de la operación */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-gradient-to-br from-sky-800 to-sky-600 p-4 text-white shadow-sm lg:col-span-1">
          <div className="text-xs uppercase tracking-wide opacity-80">Costo de la operación por horas · {etiquetaPeriodo(liq.periodo)}</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{fmtMoneda(totalUsd, 'USD')}</div>
          <div className="mt-1.5 space-y-0.5 text-base font-semibold tabular-nums leading-snug">
            <div>{fmtMoneda(usdA(totalUsd).clp, 'CLP')} CLP</div>
            <div>{fmtMoneda(usdA(totalUsd).cop, 'COP')} COP</div>
          </div>
          <div className="mt-2 text-[11px] opacity-80">{fmtH(totalHoras)} h · {advisors.length} advisors{bonoUsd > 0 ? ` · incluye bono ${fmtMoneda(bonoUsd, 'USD')}` : ''}</div>
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-4 lg:col-span-3">
          <div className="text-xs uppercase tracking-wide text-gray-500">Liquidación</div>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <div><span className="text-2xl font-bold text-emerald-700 tabular-nums">{fmtMoneda(liquidadoUsd, 'USD')}</span> <span className="text-xs text-gray-500">liquidado (verificado o pagado)</span></div>
            <div><span className="text-2xl font-bold text-gray-800 tabular-nums">{fmtMoneda(Math.max(0, resumenUsd - liquidadoUsd), 'USD')}</span> <span className="text-xs text-gray-500">por liquidar</span></div>
            <div className="text-sm font-semibold text-gray-600">{pct(liquidadoUsd, resumenUsd)} liquidado</div>
          </div>
          <div className="mt-2 h-2 rounded-full bg-gray-100 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${resumenUsd > 0 ? Math.min(100, (liquidadoUsd / resumenUsd) * 100) : 0}%` }} /></div>
          <div className="mt-1.5 text-[11px] text-gray-500">Lo «liquidado» son los cortes ya verificados o pagados (valor congelado); el resto se muestra en vivo y puede cambiar hasta verificarse.</div>
        </div>
      </div>

      {/* Qué se le paga a cada grupo y cuándo */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {resumen.map(g => {
          const u = usd(g.local, moneda(g.pais))
          const cerrado = g.total > 0 && g.pagados === g.total
          return (
            <div key={g.k} className="rounded-xl border border-gray-200 bg-white p-4">
              <div className="text-xs font-semibold text-sky-800">{g.l}</div>
              <div className="mt-1 text-xl font-bold text-gray-900 tabular-nums">{moneda(g.pais) !== 'USD' ? `${fmtMoneda(g.local, moneda(g.pais))} ${moneda(g.pais)}` : fmtMoneda(g.local, 'USD')}</div>
              {moneda(g.pais) !== 'USD' && <div className="text-sm text-sky-900 font-semibold tabular-nums">{fmtMoneda(u, 'USD')}</div>}
              <div className="mt-1 text-[11px] text-gray-500">{fmtH(g.horas)} h · {g.advisors} advisors</div>
              <div className="mt-2 text-xs">
                <span className="text-gray-500">Se paga: </span>
                <span className="font-semibold text-gray-800">{cerrado && g.ultimoPago ? `pagado el ${fecha(g.ultimoPago)}` : `hasta el ${fecha(g.plazo)}`}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1 text-[10px] font-semibold">
                <span className="px-1.5 rounded bg-emerald-100 text-emerald-800">{g.verif}/{g.total} verificados</span>
                {g.pagados > 0 && <span className="px-1.5 rounded bg-emerald-700 text-white">{g.pagados} pagados</span>}
              </div>
            </div>
          )
        })}
      </div>

      {/* Quién asume el costo */}
      <div className="rounded-xl border border-gray-200 bg-white overflow-hidden shadow-sm">
        <div className="px-4 py-2.5 border-b bg-gray-50">
          <div className="text-sm font-semibold text-gray-900">Lo que le corresponde pagar a cada país</div>
          <div className="text-[11px] text-gray-500">Cada hora se carga al país de los alumnos que asistieron (si nadie asistió, al de los inscritos; si no hubo inscritos, al del advisor). Perú suma a Ecuador. El porcentaje es sobre el valor en USD.</div>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-gray-500 border-b">
              <th className="px-4 py-2 text-left">País</th><th className="px-3 text-right">Horas</th><th className="px-3 text-right">% horas</th>
              <th className="px-3 text-right">USD</th><th className="px-3 text-right">CLP</th><th className="px-3 text-right">COP</th><th className="px-3 text-right bg-sky-50 text-sky-900">% del total</th>
            </tr>
          </thead>
          <tbody>
            {PAISES.map(p => { const x = porPais[p]; const m = usdA(x.usd); return (
              <tr key={p} className="border-b border-gray-100">
                <td className="px-4 py-2 font-medium text-gray-800">{p}{p === 'Ecuador' && <span className="text-xs text-gray-500"> (incl. Perú)</span>}</td>
                <td className="px-3 text-right tabular-nums">{fmtH(x.horas)}</td>
                <td className="px-3 text-right tabular-nums text-gray-500">{pct(x.horas, totalHoras)}</td>
                <td className="px-3 text-right tabular-nums font-semibold text-sky-900">{fmtMoneda(x.usd, 'USD')}</td>
                <td className="px-3 text-right tabular-nums text-gray-600">{fmtMoneda(m.clp, 'CLP')}</td>
                <td className="px-3 text-right tabular-nums text-gray-600">{fmtMoneda(m.cop, 'COP')}</td>
                <td className="px-3 text-right tabular-nums font-bold text-sky-900 bg-sky-50">{pct(x.usd, totalUsd)}</td>
              </tr>) })}
            <tr className="bg-sky-800 text-white">
              <td className="px-4 py-2 font-bold">TOTAL</td>
              <td className="px-3 text-right tabular-nums font-bold">{fmtH(totalHoras)}</td><td className="px-3 text-right">100%</td>
              <td className="px-3 text-right tabular-nums font-bold">{fmtMoneda(totalUsd, 'USD')}</td>
              <td className="px-3 text-right tabular-nums">{fmtMoneda(usdA(totalUsd).clp, 'CLP')}</td>
              <td className="px-3 text-right tabular-nums">{fmtMoneda(usdA(totalUsd).cop, 'COP')}</td>
              <td className="px-3 text-right font-bold">100%</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Detalle por advisor */}
      {(!tc?.COP || !tc?.CLP) && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">Falta registrar el tipo de cambio del mes (COP / CLP): sin él no se convierten los valores a USD (Consolidado › lápiz del tipo de cambio).</div>}
      {!advisors.length ? <p className="p-8 text-center text-sm text-gray-500">Sin horas para este filtro.</p> : (
        <div className="overflow-auto max-h-[70vh] rounded-lg border border-gray-200 bg-white">
          <table className="w-full text-sm">
            {PAISES.map(pais => {
              const lista = advisors.filter(a => a.pais === pais)
              if (!lista.length) return null
              return (
                <tbody key={pais} className="border-b-4 border-gray-200">
                  <tr><td colSpan={99} className="bg-sky-800 text-white px-3 py-1.5 text-xs font-bold tracking-wide">
                    {pais.toUpperCase()} · {MONEDA[pais]} · corte {pais === 'Colombia' ? 'quincenal' : 'mensual'} · {etiquetaPeriodo(liq.periodo)}{liq.parcial ? ' (a la fecha)' : ''}
                  </td></tr>
                  {encabezado(pais)}
                  {lista.map(fila)}
                  {subtotal(lista, `Subtotal ${pais}`, 'bg-sky-50 border-t border-sky-200 text-sky-900', MONEDA[pais])}
                </tbody>
              )
            })}
            <tbody>{subtotal(advisors, 'GRAN TOTAL', 'bg-gray-800 text-white', null)}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}
