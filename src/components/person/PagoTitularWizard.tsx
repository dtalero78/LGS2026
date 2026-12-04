'use client'

import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { XMarkIcon, ArrowUpTrayIcon, TrashIcon } from '@heroicons/react/24/outline'
import { api, handleApiError } from '@/hooks/use-api'
import { PermissionGuard } from '@/components/permissions'
import { PersonPermission } from '@/types/permissions'
import { mediosPagoPara } from '@/lib/medios-pago'
import { resolveRealizadoPor, diasDesdeBase, VENTANA_COMERCIAL_DIAS } from '@/lib/cambio-contado'
import { asignarPagos, simularPago, montoDe } from '@/lib/cuotas-pagos'
import RecibosDobles, { type ReciboArchivo, sumaLeida, fmtPesos, recibosAdjuntos } from '@/components/common/RecibosDobles'
import { MAX_RECIBOS, MIN_RECIBOS, errorCantidadRecibos, etiquetaRecibos } from '@/lib/recibos-multiples'
import { prepararRecibo } from '@/lib/comprimir-recibo'
import { avisoSinLectura } from '@/components/common/avisoReciboSinLectura'

interface PagoTitularWizardProps {
  isOpen: boolean
  onClose: () => void
  /** Titular del contrato — proveedor de defaults (numeroId, plataforma, gestorRecaudo) */
  titular: {
    _id: string
    numeroId?: string
    contrato?: string
    plataforma?: string
    gestorRecaudo?: string | null
    primerNombre?: string
    primerApellido?: string
    /** Tipo Plan del titular (PEOPLE.plan) — se muestra read-only y se guarda en el pago. */
    plan?: string | null
  }
  /** Fecha de aprobación del contrato (con respaldo), solo para PREVISUALIZAR a
   *  quién se atribuirá el Cambio Contado. El valor que se guarda lo calcula el
   *  servidor con la misma regla — esto es únicamente ayuda visual. */
  fechaBaseContrato?: string | null
  /** Fechas del contrato para MOSTRAR el desglose de la atribución en el modal
   *  de confirmación. Sin esto el operador ve "Comercial" sin saber desde qué
   *  fecha se contaron los días. Solo display — el cálculo real es del servidor. */
  fechasContrato?: {
    /** PEOPLE._createdDate — fecha de creación del contrato (base del cálculo). */
    creacion?: string | null
    /** PEOPLE.fechaIngreso — fecha de aprobación del contrato. */
    aprobacion?: string | null
    /** COALESCE(inicioContrato, fechaContrato) — fecha de inicio del contrato. */
    contrato?: string | null
  }
  /** Display label of gestor recaudo to show in read-only field. */
  gestorLabel?: string | null
  /** Lista de pagos existentes del titular — usado para auto-populate:
   *  - `vlrTotalProg`/`valorCuota` ← cuota #0
   *  - `numCuota` ← max(numCuota) + 1
   *  - `fechaVencimiento` (Fecha Primer Pago) ← cuota#0.fechaVencimiento o
   *    cuota#0.fechaPago (fecha base contractual) */
  existingPagos?: any[]
  /** Saldo a la Fecha actual (FINANCIEROS.saldo, dinámico — mantenido por
   *  syncFinancieroSaldo). El wizard lo usa para mostrar el campo y computar
   *  "Saldo después de pago" en vivo. */
  saldoActual?: number
  /** Llamado tras crear pago exitosamente para refrescar la lista padre. */
  onCreated: () => void
}

interface DocAdjunto {
  url: string
  nombre: string
  tipo?: string
  fechaSubida?: string
}

interface DraftState {
  fechaPago: string
  /** Fecha de Reporte — cuándo se registró el pago en el sistema (default hoy local).
   *  Separada de fechaPago (cuándo realmente pagó el titular). Se persiste en
   *  PAGOS_TITULARES.fechaReporte (columna nueva mayo 2026). */
  fechaReporte: string
  /** Fecha Primer Pago — fecha base contractual (FINANCIEROS.fechaPago).
   *  Read-only en el wizard; viene auto-poblada de cuota#0. La columna en BD
   *  sigue llamándose `fechaVencimiento` por compatibilidad legacy. */
  fechaVencimiento: string
  plan: string
  vlrTotalProg: string
  numCuota: string
  valorCuota: string
  valorPagado: string
  descuento: string
  medioPago: string
  banco: string
  numeroReferencia: string
  pagoTercero: string
  idTercero: string
  plataforma: string
  documentosAdjuntos: DocAdjunto[]
  /**
   * Cambio de tipoCartera disparado AL registrar el pago (opcional).
   * '' = sin cambio · 'ultimopago' o 'penalidad' = al guardar el pago se
   * dispara también POST /cambio-cartera con motivo auto-generado.
   * Mutuamente exclusivo (sólo uno marcado a la vez).
   */
  cambioCartera: '' | 'ultimopago' | 'penalidad'
  /**
   * Cambio Contado — marca que este pago corresponde al cambio de plan a
   * contado. Al guardarlo, el servidor registra en `realizadopor` quién lo
   * gestionó (Comercial dentro de los 30 días de aprobado el contrato,
   * Recaudos después). Independiente de las casillas de cartera.
   */
  cambioContado: boolean
  /** Nota del pago. Obligatoria si se marca "Penalidad o Recuperación" o
   *  "Cambio Contado" — el servidor la exige igual (defensa en profundidad). */
  nota: string
  /**
   * "El pago tiene varios recibos" (2 a 5) — el valor se precarga con la suma
   * leída por IA y el operador lo confirma. (Nombre histórico: dosRecibos.)
   */
  dosRecibos: boolean
  recibos: (ReciboArchivo | null)[]
}

const DRAFT_TTL_MS = 72 * 60 * 60 * 1000 // 72 horas

/** YYYY-MM-DD en zona horaria LOCAL del navegador (no UTC).
 *  new Date().toISOString() devuelve UTC → a las 8 PM en Colombia (UTC-5)
 *  ya es el día siguiente en UTC. Esto evita el corrimiento. */
function getLocalToday(): string {
  const d = new Date()
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

const empty = (): DraftState => ({
  fechaPago: getLocalToday(),
  fechaReporte: getLocalToday(),
  fechaVencimiento: '',
  plan: '',
  vlrTotalProg: '',
  numCuota: '',
  valorCuota: '',
  valorPagado: '',
  descuento: '',
  medioPago: '',
  banco: '',
  numeroReferencia: '',
  pagoTercero: '',
  idTercero: '',
  plataforma: '',
  documentosAdjuntos: [],
  cambioCartera: '',
  cambioContado: false,
  nota: '',
  dosRecibos: false,
  recibos: [null, null],
})

function toNum(v: string): number {
  if (!v) return 0
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

/** YYYY-MM-DD + 1 mes → YYYY-MM-DD. Maneja overflow (Ene 31 → Feb 28/29). */
function addOneMonth(dateStr: string | null | undefined): string {
  if (!dateStr) return ''
  const ymd = String(dateStr).slice(0, 10)
  const parts = ymd.split('-').map(Number)
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return ''
  const [y, m, d] = parts
  // Trabajamos en UTC para evitar drift por timezone
  const target = new Date(Date.UTC(y, m, d)) // m ya es 0-indexed + 1 (queremos mes siguiente)
  // Si el día se "rebalsó" (Ene 31 → Mar 3), retrocedemos al último día del mes objetivo
  if (target.getUTCMonth() !== ((m) % 12)) {
    target.setUTCDate(0)
  }
  return target.toISOString().slice(0, 10)
}

/** YYYY-MM-DD + N meses → YYYY-MM-DD. Preserva el día; en overflow va al último día del mes objetivo. */
function addNMonths(dateStr: string | null | undefined, n: number): string {
  if (!dateStr || !Number.isFinite(n)) return ''
  const ymd = String(dateStr).slice(0, 10)
  const parts = ymd.split('-').map(Number)
  if (parts.length !== 3 || parts.some(x => !Number.isFinite(x))) return ''
  const [y, m, d] = parts // m es 1-indexed
  let newMonth = m + n
  let newYear = y
  while (newMonth > 12) { newMonth -= 12; newYear++ }
  while (newMonth < 1)  { newMonth += 12; newYear-- }
  const target = new Date(Date.UTC(newYear, newMonth - 1, d))
  if (target.getUTCMonth() !== newMonth - 1) {
    // Día overflowed (ej: día 31 en Feb) → último día del mes objetivo
    return new Date(Date.UTC(newYear, newMonth, 0)).toISOString().slice(0, 10)
  }
  return target.toISOString().slice(0, 10)
}

/** Plan de cuotas desde la fila cuota #0 (inscripción) del titular. */
function planDePagos(pagos: any[] | undefined, valorCuotaForm: string) {
  const list = Array.isArray(pagos) ? pagos : []
  const c0: any = list.find((p: any) => Number(p.numCuota) === 0)
  return {
    inscripcion: montoDe(c0?.inscripcion ?? c0?.valorPagado ?? 0),
    valorCuota: montoDe(c0?.valorCuota ?? valorCuotaForm),
    numeroCuotas: Number(c0?.cuotasTotal) || 0,
  }
}

function formatMoney(v: string): string {
  if (!v) return ''
  const num = toNum(v)
  if (num === 0) return ''
  return new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(num)
}

function MoneyInput({
  id, label, value, onChange, required = false, readOnly = false, highlight = false,
}: { id: string; label: string; value: string; onChange: (v: string) => void; required?: boolean; readOnly?: boolean; highlight?: boolean }) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700">
        {label}{required && <span className="text-red-500"> *</span>}
      </label>
      <div className="relative mt-1">
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-500">$</span>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          readOnly={readOnly}
          tabIndex={readOnly ? -1 : 0}
          value={value === '' ? '' : formatMoney(value)}
          onChange={e => {
            if (readOnly) return
            const cleaned = e.target.value.replace(/[^0-9]/g, '')
            onChange(cleaned)
          }}
          className={
            `w-full pl-7 pr-3 py-2 border rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500 ` +
            (readOnly ? 'bg-gray-100 text-gray-600 cursor-not-allowed border-gray-300 '
              : highlight ? 'bg-blue-50 border-blue-300 ' : 'border-gray-300 ')
          }
          placeholder="0"
        />
      </div>
    </div>
  )
}

export default function PagoTitularWizard({
  isOpen, onClose, titular, gestorLabel, existingPagos, saldoActual, onCreated,
  fechaBaseContrato, fechasContrato,
}: PagoTitularWizardProps) {
  const draftKey = `pago-titular-draft-${titular._id}`
  const [form, setForm] = useState<DraftState>(empty())

  // Opciones de "Medio de Pago" según la plataforma del titular. Si la
  // plataforma no matchea ninguna conocida, se ofrece la unión de todas
  // (fallback) para no dejar el dropdown vacío.
  const mediosPago = mediosPagoPara(titular.plataforma)
  const [submitting, setSubmitting] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  // Marcado explícito cuando el pago tiene una anomalía (fecha o cuota fuera de
  // secuencia). Obliga a una verificación consciente antes de registrar.
  const [confirmAnomalia, setConfirmAnomalia] = useState(false)
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([])
  const [showDraftBanner, setShowDraftBanner] = useState(false)
  // Leer recibo (extracción IA que prellena el formulario)
  const [reciboActivo, setReciboActivo] = useState(false)
  const [reciboLeyendo, setReciboLeyendo] = useState(false)
  const draftRestored = useRef(false)
  const saveTimer = useRef<NodeJS.Timeout | null>(null)

  // Defaults auto-poblados desde pagos existentes:
  //  - cuota#0 → vlrTotalProg + valorCuota (referencia del contrato)
  //  - max(numCuota)+1 → próxima cuota
  //  - cuota#0.fechaVencimiento + N meses → próxima fechaVencimiento
  //    (donde N = número de la próxima cuota; el día se hereda de paso 6
  //    de /dashboard/comercial/crear-contrato y se conserva mes a mes)
  //    Fallback: addOneMonth(último pago.fechaPago)
  const computeAutoDefaults = (): Partial<DraftState> => {
    const list = Array.isArray(existingPagos) ? existingPagos : []
    if (list.length === 0) return {}
    const cuotaCero = list.find((p: any) => Number(p.numCuota) === 0)
    const maxCuota = list.reduce((max: number, p: any) => {
      const n = Number(p.numCuota)
      return Number.isFinite(n) && n > max ? n : max
    }, -1)
    // Ordenar por fechaPago desc para tomar el último pago real
    const sorted = [...list].sort((a: any, b: any) => {
      const da = (a.fechaPago || '').slice(0, 10)
      const db = (b.fechaPago || '').slice(0, 10)
      return db.localeCompare(da)
    })
    const ultimo = sorted[0]
    // Cuota sugerida = donde terminan los pagos (abonos sumados, validados o no):
    // la última cuota con abono si quedó incompleta, si no la siguiente
    // (lib/cuotas-pagos → cuotaSugerida). Sin plan conocido: última registrada + 1.
    const plan = planDePagos(list, '')
    const primera = plan.numeroCuotas > 0 && plan.valorCuota > 0
      ? asignarPagos({ ...plan, pagos: list }).cuotaSugerida
      : undefined
    const sugerida = primera === undefined
      ? (maxCuota >= 0 ? maxCuota + 1 : null)
      : (primera === null ? null : Math.max(1, primera))
    const nextNumCuota = sugerida != null ? String(sugerida) : ''
    const nextNumCuotaNum = sugerida ?? 1
    // Preferir cuota#0.fechaVencimiento (paso 6 de crear-contrato) como base,
    // y avanzar N meses para la cuota actual. Cae a fechaPago si no existe.
    const billingRef = cuotaCero?.fechaVencimiento || cuotaCero?.fechaPago
    const nextVenc = billingRef
      ? addNMonths(String(billingRef).slice(0, 10), nextNumCuotaNum)
      : (ultimo?.fechaPago ? addOneMonth(String(ultimo.fechaPago).slice(0, 10)) : '')
    return {
      vlrTotalProg: cuotaCero?.vlrTotalProg != null ? String(cuotaCero.vlrTotalProg) : '',
      valorCuota:   cuotaCero?.valorCuota   != null ? String(cuotaCero.valorCuota)   : '',
      numCuota:     nextNumCuota,
      fechaVencimiento: nextVenc,
    }
  }

  // Restore draft on open
  useEffect(() => {
    if (!isOpen) return
    draftRestored.current = false
    try {
      const raw = localStorage.getItem(draftKey)
      if (raw) {
        const draft = JSON.parse(raw)
        if (draft.savedAt && Date.now() - draft.savedAt < DRAFT_TTL_MS) {
          setShowDraftBanner(true)
          ;(window as any).__pagoDraft = draft
          return
        } else {
          localStorage.removeItem(draftKey)
        }
      }
    } catch {}
    // Set defaults from titular + auto-populate desde pagos existentes
    setForm({
      ...empty(),
      plataforma: titular.plataforma || '',
      plan: titular.plan || '',   // Plan read-only = Tipo Plan del titular (PEOPLE.plan)
      ...computeAutoDefaults(),
    })
    draftRestored.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, draftKey])

  // Auto-save (debounced 500ms)
  useEffect(() => {
    if (!isOpen || !draftRestored.current) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ ...form, savedAt: Date.now() }))
      } catch {}
    }, 500)
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current) }
  }, [form, isOpen, draftKey])

  const restoreDraft = () => {
    const draft = (window as any).__pagoDraft as DraftState | undefined
    if (draft) {
      const { savedAt: _omit, ...data } = draft as any
      setForm({ ...empty(), ...data, recibos: Array.isArray(data.recibos) && data.recibos.length >= MIN_RECIBOS && data.recibos.length <= MAX_RECIBOS ? data.recibos : [null, null] })
      delete (window as any).__pagoDraft
    }
    setShowDraftBanner(false)
    draftRestored.current = true
  }

  const discardDraft = () => {
    localStorage.removeItem(draftKey)
    delete (window as any).__pagoDraft
    setForm({ ...empty(), plataforma: titular.plataforma || '', plan: titular.plan || '', ...computeAutoDefaults() })
    setShowDraftBanner(false)
    draftRestored.current = true
  }

  // ── Derivados read-only desde cuota#0 + saldoActual (prop) ───────────
  // Snapshot del contrato para mostrar en el wizard.
  const cuotaCero: any = Array.isArray(existingPagos)
    ? existingPagos.find((p: any) => Number(p.numCuota) === 0)
    : null
  const totalPlanNum    = toNum(String(cuotaCero?.vlrTotalProg ?? form.vlrTotalProg))
  const inscripcionNum  = toNum(String(cuotaCero?.inscripcion ?? cuotaCero?.valorPagado ?? 0))
  const saldoFirma      = Math.max(0, totalPlanNum - inscripcionNum)
  const cuotasTotalNum  = Number(cuotaCero?.cuotasTotal) || 0
  const saldoFechaNum   = Math.max(0, Number(saldoActual ?? 0))
  const planWizard = planDePagos(existingPagos, form.valorCuota)

  // ── Cálculos en vivo de esta captura ──────────────────────────────────
  // "Aplicado (pago + descuento)" = Valor a Pagar + Descuento (valorAplicar)
  // "Saldo después de pago"       = Saldo a la Fecha − valorAplicar
  // El descuento completa la cuota igual que el efectivo (misma regla que
  // syncFinancieroSaldo). El servidor recomputa `saldo` antes de insertar.
  const valorAplicar = toNum(form.valorPagado) + toNum(form.descuento)
  const saldoDespues = Math.max(0, saldoFechaNum - valorAplicar)

  // ---- Controles de captura -------------------------------------------------
  // Se comparan contra los pagos YA registrados (cuota #0 = inscripción queda
  // fuera: no forma parte de la secuencia de cuotas).
  const pagosReales: any[] = (Array.isArray(existingPagos) ? existingPagos : [])
    .filter((x: any) => Number(x.numCuota) > 0)
  const ultimoPago: any = pagosReales.length
    ? [...pagosReales].sort((a: any, b: any) =>
        String(b.fechaPago || '').slice(0, 10).localeCompare(String(a.fechaPago || '').slice(0, 10)))[0]
    : null
  const ultimaFechaPago = ultimoPago ? String(ultimoPago.fechaPago || '').slice(0, 10) : ''
  const maxCuotaRegistrada = pagosReales.reduce((m: number, x: any) => {
    const n = Number(x.numCuota)
    return Number.isFinite(n) && n > m ? n : m
  }, 0)
  const numCuotaNum = form.numCuota !== '' ? Number(form.numCuota) : NaN
  /** La fecha de pago es anterior a la del último pago registrado. */
  const alertaFecha = !!(ultimaFechaPago && form.fechaPago && form.fechaPago < ultimaFechaPago)
  // ── Abonos: cómo quedan las cuotas con los pagos ya registrados ──────
  // Regla única (src/lib/cuotas-pagos.ts): validados o no, el descuento completa.
  const asig = planWizard.numeroCuotas > 0 && planWizard.valorCuota > 0
    ? asignarPagos({ ...planWizard, pagos: Array.isArray(existingPagos) ? existingPagos : [] })
    : null
  const cuotaElegida = asig && Number.isFinite(numCuotaNum) ? asig.cuotas[numCuotaNum] : undefined
  const simulacion = asig && Number.isFinite(numCuotaNum) && numCuotaNum >= 1 && valorAplicar > 0
    ? simularPago(asig, numCuotaNum, toNum(form.valorPagado), toNum(form.descuento))
    : null
  const nPago = pagosReales.reduce((m: number, x: any) => Math.max(m, Number(x.numPago) || 0), 0) + 1
  /** La cuota elegida ya está completa (con el plan) o, sin plan, no avanza. */
  const alertaCuota = asig
    ? !!(cuotaElegida && numCuotaNum >= 1 && cuotaElegida.completa)
    : Number.isFinite(numCuotaNum) && maxCuotaRegistrada > 0 && numCuotaNum <= maxCuotaRegistrada
  /** Sin plan: ya hay un pago con ese mismo número de cuota. */
  const cuotaYaExiste = Number.isFinite(numCuotaNum) && pagosReales.some((x: any) => Number(x.numCuota) === numCuotaNum)
  /** El pago supera lo que falta de todo el contrato. */
  const alertaExcede = !!(simulacion && simulacion.sobrante > 0.5)

  const hayAlertas = alertaFecha || alertaCuota || alertaExcede
  const fmtFecha = (f: string) => {
    if (!f) return '—'
    const [y, m, d] = f.slice(0, 10).split('-')
    return d && m && y ? `${d}/${m}/${y}` : f
  }

  // Upload de documentos (mismo flujo que UploadDocButton)
  const uploadFiles = async (files: File[]) => {
    if (!files.length) return
    for (const file of files) {
      setUploadingFiles(prev => [...prev, file.name])
      try {
        const fd = new FormData()
        fd.append('file', file)
        const res = await fetch(`/api/contracts/${titular._id}/upload-url`, { method: 'POST', body: fd })
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          // err.details suele traer la causa real (handler() guarda el mensaje original ahí)
          const msg = err.details || err.error || `Upload failed: ${res.status}`
          throw new Error(msg)
        }
        const { publicUrl } = await res.json()
        setForm(f => ({
          ...f,
          documentosAdjuntos: [
            ...f.documentosAdjuntos,
            { url: publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() },
          ],
        }))
        toast.success(`${file.name} subido`)
      } catch (err: any) {
        toast.error(`Error subiendo ${file.name}: ${err?.message || ''}`)
      } finally {
        setUploadingFiles(prev => prev.filter(n => n !== file.name))
      }
    }
  }

  const openFileChooser = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => {
      uploadFiles(Array.from(input.files || []))
      document.body.removeChild(input)
    })
    input.click()
  }

  // ── Leer recibo: sube el comprobante, lo extrae con IA y prellena el form ──
  useEffect(() => {
    api.get('/api/postgres/recaudos/inscripcion-recibo/config')
      .then((d: any) => setReciboActivo(!!d?.active)).catch(() => {})
  }, [])

  const leerReciboArchivo = async (original: File) => {
    setReciboLeyendo(true)
    try {
      const file = await prepararRecibo(original)
      const fd = new FormData(); fd.append('file', file)
      const up = await fetch(`/api/contracts/${titular._id}/upload-url`, { method: 'POST', body: fd })
      if (!up.ok) { const e = await up.json().catch(() => ({} as any)); throw new Error(e.details || e.error || `Error ${up.status}`) }
      const { publicUrl } = await up.json()
      // Adjunta el recibo a los documentos del pago.
      setForm(f => ({ ...f, documentosAdjuntos: [...f.documentosAdjuntos, { url: publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() }] }))
      // Extrae y prellena (sin pisar lo que ya tenga valor). Si la IA falla, el recibo
      // ya quedó adjunto: se avisa que verifiquen el valor a mano y el proceso sigue.
      let d: { extraido: any }
      try {
        d = await api.post<{ extraido: any }>('/api/postgres/recaudos/inscripcion-recibo/extraer', { url: publicUrl })
      } catch {
        avisoSinLectura('pago')
        return
      }
      const e = d.extraido || {}
      setForm(f => ({
        ...f,
        fechaPago: (typeof e.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.fecha)) ? e.fecha : f.fechaPago,
        valorPagado: (e.monto != null && f.valorPagado === '') ? String(e.monto) : f.valorPagado,
        medioPago: e.medioPago || f.medioPago,
        banco: e.banco || f.banco,
        numeroReferencia: e.referencia || f.numeroReferencia,
      }))
      toast.success('Recibo leído — revisa los datos')
    } catch (err: any) {
      toast.error(err?.message || 'Error leyendo el recibo')
    } finally { setReciboLeyendo(false) }
  }
  const pickReciboWizard = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => { const fl = input.files?.[0]; if (fl) leerReciboArchivo(fl); document.body.removeChild(input) })
    input.click()
  }

  // Varios recibos (2 a 5): del recibo 1 se precargan fecha, medio, banco y
  // referencia (sin pisar lo ya escrito); el valor se precarga con la SUMA leída
  // de todos (editable).
  const toggleDosRecibos = () => setForm(f => f.dosRecibos
    ? { ...f, dosRecibos: false, recibos: [null, null] }
    : { ...f, dosRecibos: true, valorPagado: '' })
  const onRecibosChange = (recibos: (ReciboArchivo | null)[]) => setForm(f => {
    const suma = sumaLeida(recibos)
    return { ...f, recibos, valorPagado: suma != null ? String(suma) : f.valorPagado }
  })
  const onReciboLeido = (indice: number, e: any) => {
    if (indice !== 0) return
    setForm(f => ({
      ...f,
      fechaPago: (typeof e.fecha === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.fecha)) ? e.fecha : f.fechaPago,
      medioPago: f.medioPago || e.medioPago || '',
      banco: f.banco || e.banco || '',
      numeroReferencia: f.numeroReferencia || e.referencia || '',
    }))
  }
  const sumaRecibos = sumaLeida(form.recibos)
  const difiereDeSuma = form.dosRecibos && sumaRecibos != null && toNum(form.valorPagado) > 0
    && Math.round(toNum(form.valorPagado)) !== Math.round(sumaRecibos)

  const removeDoc = (idx: number) => {
    setForm(f => ({ ...f, documentosAdjuntos: f.documentosAdjuntos.filter((_, i) => i !== idx) }))
  }

  // Cambio Contado — vista previa de a quién se atribuirá. El valor REAL lo
  // calcula el servidor con el mismo helper al guardar; esto solo evita que el
  // usuario marque la casilla sin saber qué va a quedar registrado.
  const diasPreview = diasDesdeBase(fechaBaseContrato, form.fechaPago)
  const realizadoPorPreview = resolveRealizadoPor(fechaBaseContrato, form.fechaPago)

  // La nota es obligatoria en los dos casos donde el pago no es una cuota
  // normal: penalidad/recuperación y cambio a contado.
  const requiereNota = form.cambioCartera === 'penalidad' || form.cambioContado

  // ¿Desde cuál fecha se contaron los días? fechaBaseContrato sale de una
  // cascada que arranca por la creación del contrato (_createdDate -> inicio ->
  // contrato -> aprobación); comparándola con la creación sabemos si esa fue la
  // que ganó, para decirlo en el modal.
  const soloFecha = (v?: string | null) => (v ? String(v).slice(0, 10) : '')
  const baseEsCreacion =
    !!fechaBaseContrato &&
    !!fechasContrato?.creacion &&
    soloFecha(fechasContrato.creacion) === soloFecha(fechaBaseContrato)
  const etiquetaBase = baseEsCreacion ? 'creación del contrato' : 'fecha del contrato'

  // Valida y abre el modal de confirmación (no registra todavía).
  const handleSubmit = () => {
    if (!form.fechaPago) { toast.error('Fecha de pago es requerida'); return }
    if (form.dosRecibos) {
      const err = errorCantidadRecibos(recibosAdjuntos(form.recibos).length)
      if (err) { toast.error(`Marcaste "El pago tiene varios recibos": ${err}`); return }
    }
    if (toNum(form.valorPagado) <= 0) {
      toast.error(form.dosRecibos ? 'Digita el valor total del pago (suma de los recibos)' : 'Valor pagado debe ser mayor a 0'); return
    }
    if (form.numCuota && Number(form.numCuota) < 0) { toast.error('Número de cuota no puede ser negativo'); return }
    if (requiereNota && !form.nota.trim()) {
      toast.error(
        form.cambioCartera === 'penalidad'
          ? 'Escribe la nota: es obligatoria para una Penalidad o Recuperación'
          : 'Escribe la nota: es obligatoria para un Cambio Contado',
      )
      return
    }
    setConfirmAnomalia(false)
    setShowConfirm(true)
  }

  // Registra el pago (llamado al confirmar "Seguir").
  const doSubmit = async () => {
    setShowConfirm(false)
    setSubmitting(true)
    try {
      await api.post('/api/postgres/pagos-titulares', {
        idPeople: titular._id,
        numeroId: titular.numeroId || null,
        gestorRecaudo: titular.gestorRecaudo || null,
        plataforma: form.plataforma || titular.plataforma || null,
        pagoTercero: form.pagoTercero || null,
        idTercero: form.idTercero || null,
        fechaPago: form.fechaPago,
        fechaReporte: form.fechaReporte || null,
        fechaVencimiento: form.fechaVencimiento || null,
        plan: form.plan || null,
        vlrTotalProg: form.vlrTotalProg ? toNum(form.vlrTotalProg) : null,
        numCuota: form.numCuota === '' ? null : Number(form.numCuota),
        valorCuota: form.valorCuota ? toNum(form.valorCuota) : null,
        valorPagado: form.valorPagado ? toNum(form.valorPagado) : null,
        descuento: form.descuento ? toNum(form.descuento) : 0,
        medioPago: form.medioPago || null,
        banco: form.banco || null,
        numeroReferencia: form.numeroReferencia || null,
        // Con varios recibos, los comprobantes van como adjuntos marcados recibo 1..N.
        documentosAdjuntos: [
          ...form.documentosAdjuntos,
          ...(form.dosRecibos
            ? recibosAdjuntos(form.recibos).map((r, i) => ({
                url: r.url, nombre: `Recibo ${i + 1} · ${r.nombre}`, tipo: r.tipo,
                fechaSubida: r.fechaSubida, recibo: i + 1, montoLeido: r.montoLeido ?? null,
              }))
            : []),
        ],
        dosRecibos: form.dosRecibos,
        // Penalidad: el backend guarda el valorCuota en vlrpenalidad y marca penalidad=true.
        penalidad: form.cambioCartera === 'penalidad',
        // Cambio Contado: el backend deriva `realizadopor` de la fecha del pago
        // vs la aprobación del contrato — acá solo se envía la marca.
        cambioContado: form.cambioContado,
        // Nota del pago (obligatoria si penalidad/recuperación o cambio contado).
        nota: form.nota.trim() || null,
      })

      // Cambio de tipoCartera disparado desde la casilla en el wizard.
      // Best-effort: si falla, el pago YA quedó registrado — sólo se muestra
      // un toast.error indicando que el cambio de cartera no se aplicó.
      if (form.cambioCartera) {
        try {
          const motivoAuto = `Marcado automáticamente al registrar pago${
            form.numCuota !== '' ? ` cuota #${form.numCuota}` : ''
          }${form.valorPagado ? ` ($${form.valorPagado})` : ''}`
          await api.post(`/api/postgres/people/${titular._id}/cambio-cartera`, {
            nuevoTipo: form.cambioCartera,
            motivo: motivoAuto,
          })
        } catch (err) {
          handleApiError(err, 'Pago registrado, pero falló el cambio de cartera')
        }
      }

      toast.success(simulacion?.esAbono ? 'Pago registrado como abono' : 'Pago registrado')
      localStorage.removeItem(draftKey)
      onCreated()
      onClose()
    } catch (err) {
      handleApiError(err, 'Error al registrar pago')
    } finally {
      setSubmitting(false)
    }
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-xl">
          <div>
            <h3 className="text-lg font-bold text-gray-900">💵 Registrar Pago</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Titular: {titular.primerNombre} {titular.primerApellido} · ID {titular.numeroId || '—'}
            </p>
          </div>
          <button type="button" onClick={onClose} title="Cerrar" className="text-gray-400 hover:text-gray-600">
            <XMarkIcon className="h-6 w-6" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {showDraftBanner && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 flex items-center justify-between">
              <p className="text-sm text-amber-800">
                Hay un borrador guardado de un pago anterior. ¿Quieres continuarlo?
              </p>
              <div className="flex gap-2">
                <button onClick={restoreDraft} type="button" className="px-3 py-1.5 text-xs font-medium text-white bg-amber-600 rounded hover:bg-amber-700">
                  Continuar
                </button>
                <button onClick={discardDraft} type="button" className="px-3 py-1.5 text-xs font-medium text-amber-800 bg-white border border-amber-300 rounded hover:bg-amber-50">
                  Descartar
                </button>
              </div>
            </div>
          )}

          {/* Read-only context */}
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div>
              <div className="text-gray-500">Gestor de Recaudo</div>
              <div className="font-medium text-gray-900">{gestorLabel || '⚠️ Sin asignar'}</div>
            </div>
            <div>
              <div className="text-gray-500">Plataforma</div>
              <div className="font-medium text-gray-900">{titular.plataforma || '—'}</div>
            </div>
            <div>
              <div className="text-gray-500">Número ID</div>
              <div className="font-medium text-gray-900">{titular.numeroId || '—'}</div>
            </div>
          </div>

          {/* Varios recibos — el pago viene en 2 a 5 comprobantes: cada uno se lee
              con IA y el valor se precarga con la suma (editable). */}
          <div className={`rounded-lg border p-3 space-y-3 ${form.dosRecibos ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200 bg-gray-50'}`}>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-800 cursor-pointer select-none">
              <input type="checkbox" checked={form.dosRecibos} onChange={toggleDosRecibos}
                className="h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500" />
              El pago tiene varios recibos (hasta {MAX_RECIBOS})
            </label>
            {form.dosRecibos && (
              <>
                <RecibosDobles
                  carpetaId={titular._id}
                  recibos={form.recibos}
                  onChange={onRecibosChange}
                  leerConIA={reciboActivo}
                  onLeido={onReciboLeido}
                />
                <p className="text-xs font-medium text-emerald-800">
                  {reciboActivo
                    ? <>Revisa en <strong>Valor a Pagar</strong> el monto total: se precarga con la suma leída de los recibos.</>
                    : <>Digita en <strong>Valor a Pagar</strong> el monto total del pago (todos los recibos juntos).</>}
                </p>
              </>
            )}
          </div>

          {/* Leer recibo — arriba, para alimentar el formulario primero */}
          {reciboActivo && !form.dosRecibos && (
            <div className="bg-teal-50 border border-teal-200 rounded-lg p-3 flex items-center justify-between gap-3 flex-wrap">
              <p className="text-sm text-teal-900">
                <strong>¿Tienes el comprobante?</strong> Léelo y se autocompletan fecha, valor, medio de pago, banco y referencia.
              </p>
              <button
                type="button"
                onClick={pickReciboWizard}
                disabled={reciboLeyendo || uploadingFiles.length > 0}
                title="Sube el comprobante (imagen o PDF) y prellena el formulario"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-md hover:bg-teal-700 disabled:opacity-50 shrink-0"
              >
                <ArrowUpTrayIcon className="h-4 w-4" />
                {reciboLeyendo ? 'Leyendo…' : 'Leer recibo'}
              </button>
            </div>
          )}

          {/* Fila 1 — Fechas: pago (edit), reporte (edit, default hoy),
              primer pago (read-only, del contrato) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="fechaPago" className="block text-sm font-medium text-gray-700">
                Fecha de Pago <span className="text-red-500">*</span>
              </label>
              <input
                id="fechaPago" type="date" value={form.fechaPago}
                onChange={e => setForm(f => ({ ...f, fechaPago: e.target.value }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
              />
            </div>
            <div>
              <label htmlFor="fechaReporte" className="block text-sm font-medium text-gray-700">
                Fecha de Reporte
              </label>
              <input
                id="fechaReporte" type="date" value={form.fechaReporte}
                onChange={e => setForm(f => ({ ...f, fechaReporte: e.target.value }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
              />
            </div>
            <div>
              <label htmlFor="fechaVencimiento" className="block text-sm font-medium text-gray-700">
                Fecha Primer Pago
              </label>
              <input
                id="fechaVencimiento" type="date" value={form.fechaVencimiento}
                readOnly tabIndex={-1}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-gray-100 text-gray-600 cursor-not-allowed"
              />
            </div>
          </div>

          {/* Fila 2 — Snapshot del contrato (todos read-only) */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <MoneyInput id="vlrTotalProg" label="Total del Programa"
              value={form.vlrTotalProg} onChange={() => {}} readOnly />
            <div>
              <label htmlFor="cuotasTotal" className="block text-sm font-medium text-gray-700">
                Cuotas Totales
              </label>
              <input
                id="cuotasTotal" type="text" readOnly tabIndex={-1}
                value={cuotasTotalNum || ''}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-gray-100 text-gray-600 cursor-not-allowed"
                placeholder="0"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Saldo a la Firma</label>
              <div className="mt-1 px-3 py-2 bg-gray-100 border border-gray-300 rounded-md text-sm text-gray-700">
                $ {new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(saldoFirma)}
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="numCuota" className="block text-sm font-medium text-gray-700"># Cuota</label>
                <span className="text-xs text-gray-500">Pago N° {nPago}</span>
              </div>
              <input
                id="numCuota" type="number" min={0}
                value={form.numCuota}
                onChange={e => setForm(f => ({ ...f, numCuota: e.target.value.replace(/[^0-9]/g, '') }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm text-center font-semibold"
                placeholder="0"
              />
              {cuotaElegida && numCuotaNum >= 1 && (
                <p className={'mt-1 text-xs font-medium ' + (cuotaElegida.completa ? 'text-red-700' : cuotaElegida.cubierto > 0.5 ? 'text-amber-700' : 'text-gray-500')}>
                  {cuotaElegida.completa
                    ? 'Esta cuota ya está completa'
                    : cuotaElegida.cubierto > 0.5
                      ? `Abonado ${fmtPesos(cuotaElegida.cubierto)} · faltan ${fmtPesos(cuotaElegida.falta)}`
                      : `Valor ${fmtPesos(cuotaElegida.valor)}`}
                </p>
              )}
            </div>
          </div>

          {/* Fila 3 — Plan + Saldo a la Fecha + Valor Cuota + Valor a Pagar (una sola línea) */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">Plan</label>
              <div className="mt-1 px-3 py-2 bg-gray-100 border border-gray-300 rounded-md text-sm font-medium text-gray-800">
                {form.plan || '—'}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Saldo a la Fecha</label>
              <div className="mt-1 px-3 py-2 bg-gray-100 border border-gray-300 rounded-md text-sm font-medium text-gray-800">
                $ {new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(saldoFechaNum)}
              </div>
            </div>
            <MoneyInput id="valorCuota" label="Valor Cuota"
              value={form.valorCuota} onChange={() => {}} readOnly />
            <MoneyInput id="valorPagado" label="Valor a Pagar"
              value={form.valorPagado}
              onChange={v => setForm(f => ({ ...f, valorPagado: v }))} required highlight />
          </div>
          {difiereDeSuma && sumaRecibos != null && (
            <p className="-mt-2 text-sm font-medium text-amber-700">
              El valor digitado ({fmtPesos(toNum(form.valorPagado))}) no coincide con la suma leída de los dos recibos ({fmtPesos(sumaRecibos)}). Revísalo antes de registrar.
            </p>
          )}

          {/* Fila 4 — Cómo queda el pago (regla de src/lib/cuotas-pagos.ts): completa
              lo que falta de la cuota y el excedente pasa a las siguientes. El
              descuento completa la cuota igual que el efectivo. */}
          {simulacion && simulacion.reparto.length > 0 && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-sm">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <p className="font-bold text-indigo-900">Así queda el pago N° {nPago}</p>
                {simulacion.esAbono && (
                  <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">Abono</span>
                )}
              </div>
              <ul className="space-y-1">
                {simulacion.reparto.map(r => (
                  <li key={r.n} className="flex justify-between gap-3 text-indigo-900">
                    <span>
                      {r.completa
                        ? (asig?.cuotas[r.n]?.cubierto ?? 0) > 0.5 ? `Completa cuota ${r.n}` : `Paga cuota ${r.n}`
                        : `Abono cuota ${r.n}`}
                      {!r.completa && <span className="text-amber-700"> (faltan {fmtPesos(r.falta)})</span>}
                    </span>
                    <span className="font-semibold tabular-nums">{fmtPesos(r.aplica)}</span>
                  </li>
                ))}
              </ul>
              {alertaExcede && (
                <p className="mt-1.5 font-bold text-red-700">
                  El pago supera en {fmtPesos(simulacion.sobrante)} lo que falta del contrato.
                </p>
              )}
            </div>
          )}

          {/* Fila 5 — Descuento + computados (mismos cálculos actuales) */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <MoneyInput id="descuento" label="Descuento"
              value={form.descuento}
              onChange={v => setForm(f => ({ ...f, descuento: v }))} />
            <div>
              <label className="block text-sm font-medium text-gray-700">Aplicado (pago + descuento)</label>
              <div className="mt-1 px-3 py-2 bg-gray-100 border border-gray-300 rounded-md text-sm font-semibold text-gray-800">
                $ {new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(valorAplicar)}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Valor recibido</label>
              <div className="mt-1 px-3 py-2 bg-amber-50 border border-amber-200 rounded-md text-sm font-semibold text-amber-900">
                $ {new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(toNum(form.valorPagado))}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Saldo después de pago</label>
              <div className="mt-1 px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-md text-sm font-semibold text-emerald-900">
                $ {new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 }).format(saldoDespues)}
              </div>
            </div>
          </div>

          {/* Fila 5 — Medio de Pago / Banco / Referencia (3 cajas en la misma fila) */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor="medioPago" className="block text-sm font-medium text-gray-700">Medio de Pago</label>
              <select
                id="medioPago" value={form.medioPago}
                onChange={e => setForm(f => ({ ...f, medioPago: e.target.value }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white"
              >
                <option value="">Selecciona…</option>
                {mediosPago.map(m => <option key={m} value={m}>{m}</option>)}
                {/* Conserva un valor legacy que no esté en la lista de la plataforma */}
                {form.medioPago && !mediosPago.includes(form.medioPago) && (
                  <option value={form.medioPago}>{form.medioPago}</option>
                )}
              </select>
            </div>
            <div>
              <label htmlFor="banco" className="block text-sm font-medium text-gray-700">Banco</label>
              <input
                id="banco" type="text" value={form.banco}
                onChange={e => setForm(f => ({ ...f, banco: e.target.value }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                placeholder="Banco del pago"
              />
            </div>
            <div>
              <label htmlFor="numeroReferencia" className="block text-sm font-medium text-gray-700"># Referencia</label>
              <input
                id="numeroReferencia" type="text" value={form.numeroReferencia}
                onChange={e => setForm(f => ({ ...f, numeroReferencia: e.target.value.replace(/[^A-Za-z0-9\-]/g, '') }))}
                className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                placeholder="Alfanumérico"
              />
            </div>
          </div>

          {/* Cambio de Estado Cartera — opcional, mutuamente exclusivo.
              Al guardar el pago se dispara también POST /cambio-cartera con
              motivo auto-generado. Gateado por CAMBIO_ESTADO_CARTERA — sin
              ese permiso el bloque no aparece. */}
          <PermissionGuard permission={PersonPermission.CAMBIO_ESTADO_CARTERA}>
            <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
              <p className="text-xs text-orange-900 mb-3">
                🔄 Marca <strong>una</strong> opción para cambiar también el estado de cartera del titular al registrar este pago (opcional, mutuamente excluyente).
              </p>
              <div className="flex items-center gap-6">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.cambioCartera === 'ultimopago'}
                    onChange={e => setForm(f => ({
                      ...f,
                      cambioCartera: e.target.checked ? 'ultimopago' : '',
                    }))}
                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-500"
                  />
                  <span className="text-sm font-medium text-purple-800">Último Pago</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.cambioCartera === 'penalidad'}
                    onChange={e => setForm(f => ({
                      ...f,
                      cambioCartera: e.target.checked ? 'penalidad' : '',
                    }))}
                    className="rounded border-gray-300 text-orange-600 focus:ring-orange-500"
                  />
                  <span className="text-sm font-medium text-orange-800">Penalidad o Recuperación</span>
                </label>
              </div>
            </div>
          </PermissionGuard>

          {/* Cambio Contado — dato del pago, NO un estado de cartera: por eso va
              fuera del PermissionGuard de arriba y no compite con las otras dos
              casillas. Al marcarlo, el servidor registra en `realizadopor` si el
              cambio lo gestionó Comercial (dentro de los 30 días de aprobado el
              contrato) o Recaudos (después). */}
          <div className="bg-teal-50 border border-teal-200 rounded-lg p-3">
            <label className="inline-flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.cambioContado}
                onChange={e => setForm(f => ({ ...f, cambioContado: e.target.checked }))}
                className="mt-0.5 rounded border-gray-300 text-teal-600 focus:ring-teal-500"
              />
              <span>
                <span className="text-base font-bold text-teal-900">Cambio Contado</span>
                <span className="block text-sm text-teal-800">
                  Marca que este pago corresponde al cambio del plan a contado.
                  Se registra automáticamente quién lo gestionó.
                </span>
              </span>
            </label>

            {form.cambioContado && (
              <div className="mt-3 pt-3 border-t border-teal-200 text-sm text-teal-900">
                {realizadoPorPreview ? (
                  <>
                    Quedará registrado como{' '}
                    <span className="inline-flex items-center px-2.5 py-1 rounded-md text-base font-bold bg-teal-600 text-white align-middle">
                      {realizadoPorPreview}
                    </span>
                    {diasPreview !== null && (
                      <span className="block mt-1 text-teal-700">
                        {diasPreview < 0
                          ? ' — el pago es anterior a la creación del contrato'
                          : ' — el pago es del día ' + diasPreview + ' desde la creación del contrato'}
                        {' '}(hasta {VENTANA_COMERCIAL_DIAS} días es Comercial; después, Recaudos).
                      </span>
                    )}
                  </>
                ) : (
                  <span className="text-amber-800">
                    El contrato no tiene fecha de creación registrada, así que el campo
                    <em> Realizado por</em> quedará vacío. El pago se guarda igual.
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Nota del pago — obligatoria cuando el valor no corresponde a una
              cuota normal (penalidad/recuperación o cambio a contado). */}
          {requiereNota && (
            <div className="bg-rose-50 border-2 border-rose-300 rounded-lg p-3">
              <label className="block">
                <span className="text-base font-bold text-rose-900">
                  Nota <span className="text-rose-600">*</span>
                </span>
                <span className="block text-sm text-rose-800 mt-0.5 mb-2">
                  {form.cambioCartera === 'penalidad'
                    ? 'Obligatoria: explica el motivo de la penalidad o recuperación.'
                    : 'Obligatoria: explica el motivo del cambio del plan a contado.'}
                </span>
                <textarea
                  value={form.nota}
                  onChange={e => setForm(f => ({ ...f, nota: e.target.value }))}
                  rows={3}
                  maxLength={500}
                  placeholder="Motivo de este registro…"
                  className="w-full px-3 py-2 border border-rose-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-rose-400 focus:border-rose-400"
                />
              </label>
              <div className="flex justify-between mt-1">
                <span className="text-xs text-rose-700">
                  {form.nota.trim() ? '' : 'Sin la nota no se puede registrar el pago.'}
                </span>
                <span className="text-xs text-rose-600 tabular-nums">{form.nota.length}/500</span>
              </div>
            </div>
          )}

          {/* Pago Tercero */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
            <p className="text-xs text-blue-800 mb-3">
              Si el pago lo realizó <strong>otra persona</strong> en nombre del titular, completa estos campos (opcional).
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="pagoTercero" className="block text-sm font-medium text-gray-700">Nombre Tercero</label>
                <input
                  id="pagoTercero" type="text" value={form.pagoTercero}
                  onChange={e => setForm(f => ({ ...f, pagoTercero: e.target.value }))}
                  className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                />
              </div>
              <div>
                <label htmlFor="idTercero" className="block text-sm font-medium text-gray-700">ID Tercero</label>
                <input
                  id="idTercero" type="text" value={form.idTercero}
                  onChange={e => setForm(f => ({ ...f, idTercero: e.target.value.replace(/[^A-Za-z0-9]/g, '') }))}
                  className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                  placeholder="Alfanumérico"
                />
              </div>
            </div>
          </div>

          {/* Documentos */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-sm font-medium text-gray-700">Documentos Adjuntos</label>
              <button
                type="button"
                onClick={openFileChooser}
                disabled={uploadingFiles.length > 0}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs bg-white border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 disabled:opacity-50"
              >
                <ArrowUpTrayIcon className="h-3.5 w-3.5" />
                {uploadingFiles.length > 0 ? `Subiendo (${uploadingFiles.length})...` : 'Adjuntar'}
              </button>
            </div>
            {form.documentosAdjuntos.length === 0 ? (
              <p className="text-xs text-gray-400 italic">Sin documentos adjuntos</p>
            ) : (
              <ul className="space-y-1">
                {form.documentosAdjuntos.map((d, i) => (
                  <li key={i} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-md px-3 py-2 text-xs">
                    <a href={d.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline truncate flex-1 mr-2">
                      {d.nombre}
                    </a>
                    <button type="button" onClick={() => removeDoc(i)} className="text-red-500 hover:text-red-700" title="Quitar">
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 bg-gray-50 border-t border-gray-200 px-6 py-3 flex items-center justify-end gap-3 rounded-b-xl">
          <button
            type="button" onClick={onClose} disabled={submitting}
            className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-md hover:bg-white disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button" onClick={handleSubmit} disabled={submitting || uploadingFiles.length > 0}
            className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700 disabled:opacity-50"
          >
            {submitting ? 'Guardando…' : 'Registrar Pago'}
          </button>
        </div>
      </div>

      {/* Modal de confirmación de registro */}
      {showConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden">
            <h3 className="px-6 pt-5 pb-3 text-lg font-bold text-gray-900 border-b border-gray-100 shrink-0">Confirmar registro de pago</h3>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">

            <div className="text-sm text-gray-700 space-y-1.5">
              <p><span className="text-gray-500">Titular:</span>{' '}
                <strong>{`${titular.primerNombre || ''} ${titular.primerApellido || ''}`.trim() || '—'}</strong></p>
              <p><span className="text-gray-500">Contrato:</span>{' '}
                <strong>{titular.contrato || '—'}</strong></p>
              <p><span className="text-gray-500">Cuota #:</span>{' '}
                <strong>{form.numCuota !== '' ? form.numCuota : '—'}</strong>
                <span className="ml-1 text-gray-500">(Pago N° {nPago})</span>
                {simulacion?.esAbono && (
                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                    Abono
                  </span>
                )}
                {cuotasTotalNum > 0 && Number(form.numCuota) === cuotasTotalNum && (
                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                    Última cuota
                  </span>
                )}
              </p>
              <p><span className="text-gray-500">Valor del pago:</span>{' '}
                <strong>$ {toNum(form.valorPagado).toLocaleString('es-CO')}</strong>
                {form.dosRecibos && (
                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                    {etiquetaRecibos(recibosAdjuntos(form.recibos).length)}
                  </span>
                )}</p>
              {difiereDeSuma && sumaRecibos != null && (
                <p className="text-amber-700">⚠ No coincide con la suma leída de los recibos ({fmtPesos(sumaRecibos)}).</p>
              )}
              <p><span className="text-gray-500">Fecha de pago:</span>{' '}
                <strong>{fmtFecha(form.fechaPago)}</strong></p>
            </div>

            {/* Cómo se aplicará el pago: de dónde parte el saldo y en qué queda. */}
            <div className="rounded-lg border border-gray-200 overflow-hidden">
              <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 text-xs font-bold uppercase tracking-wide text-gray-600">
                Así se aplicará el pago
              </div>
              <dl className="divide-y divide-gray-100 text-sm">
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-gray-600">Saldo a la fecha</dt>
                  <dd className="font-medium tabular-nums">$ {saldoFechaNum.toLocaleString('es-CO')}</dd>
                </div>
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-gray-600">Valor a pagar</dt>
                  <dd className="font-medium tabular-nums text-purple-700">− $ {toNum(form.valorPagado).toLocaleString('es-CO')}</dd>
                </div>
                {toNum(form.descuento) > 0 && (
                  <div className="flex justify-between px-3 py-2">
                    <dt className="text-gray-600">Descuento <span className="text-gray-400">(completa la cuota)</span></dt>
                    <dd className="font-medium tabular-nums text-purple-700">− $ {toNum(form.descuento).toLocaleString('es-CO')}</dd>
                  </div>
                )}
                <div className="flex justify-between px-3 py-2">
                  <dt className="text-gray-600">Total aplicado a cuotas</dt>
                  <dd className="font-medium tabular-nums text-amber-700">$ {valorAplicar.toLocaleString('es-CO')}</dd>
                </div>
                {simulacion?.reparto.map(r => (
                  <div key={r.n} className="flex justify-between px-3 py-2 bg-indigo-50">
                    <dt className="text-indigo-900 pl-3">
                      ↳ {r.completa ? `Cuota ${r.n} completa` : `Abono cuota ${r.n}`}
                      {!r.completa && <span className="text-amber-700"> (faltan $ {r.falta.toLocaleString('es-CO')})</span>}
                    </dt>
                    <dd className="font-medium tabular-nums text-indigo-900">$ {r.aplica.toLocaleString('es-CO')}</dd>
                  </div>
                ))}
                <div className="flex justify-between px-3 py-2 bg-emerald-50">
                  <dt className="font-semibold text-emerald-900">Saldo después del pago</dt>
                  <dd className="font-bold tabular-nums text-emerald-700">$ {saldoDespues.toLocaleString('es-CO')}</dd>
                </div>
              </dl>
            </div>

            {/* Anomalías de secuencia: exigen verificación explícita. */}
            {hayAlertas && (
              <div className="rounded-lg bg-red-50 border border-red-300 p-3 space-y-2">
                <p className="text-sm font-bold text-red-800">⚠️ Verifica antes de continuar</p>
                <ul className="text-sm text-red-800 space-y-1.5 list-disc pl-5">
                  {alertaFecha && (
                    <li>
                      La <strong>fecha de pago</strong> ({fmtFecha(form.fechaPago)}) es <strong>anterior</strong> a la del
                      último pago registrado ({fmtFecha(ultimaFechaPago)}).
                    </li>
                  )}
                  {alertaCuota && (
                    <li>
                      {asig
                        ? <>La <strong>cuota #{form.numCuota}</strong> ya está completa
                            {asig.cuotaSugerida != null && asig.cuotaSugerida > 0
                              ? <>; la siguiente por pagar es la <strong>#{asig.cuotaSugerida}</strong></>
                              : null}.</>
                        : cuotaYaExiste
                          ? <>Ya existe un pago registrado con la <strong>cuota #{form.numCuota}</strong>.</>
                          : <>La <strong>cuota #{form.numCuota}</strong> no avanza: la última registrada es la #{maxCuotaRegistrada}.</>}
                    </li>
                  )}
                  {alertaExcede && simulacion && (
                    <li>
                      El pago supera en <strong>{fmtPesos(simulacion.sobrante)}</strong> lo que falta del contrato.
                    </li>
                  )}
                </ul>
                <label className="flex items-start gap-2 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmAnomalia}
                    onChange={(e) => setConfirmAnomalia(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-red-400 text-red-600 focus:ring-red-500"
                  />
                  <span className="text-sm text-red-900">
                    Revisé los datos y confirmo que el pago se debe registrar así.
                  </span>
                </label>
              </div>
            )}

            {cuotasTotalNum > 0 && Number(form.numCuota) === cuotasTotalNum && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">
                Esta es la <strong>última cuota</strong> del contrato ({cuotasTotalNum} de {cuotasTotalNum}).
              </div>
            )}

            {form.cambioContado && (
              <div className="rounded-lg bg-teal-50 border border-teal-200 p-3 text-sm text-teal-900">
                <div>
                  Este pago se marca como <strong>Cambio Contado</strong>
                  {realizadoPorPreview && <> y se atribuirá a <strong>{realizadoPorPreview}</strong></>}.
                </div>

                {/* Desglose de las fechas que producen la atribución. Sin esto el
                    operador ve el resultado sin saber desde cuándo se contó: la
                    base es la CREACIÓN del contrato (no la aprobación ni el
                    inicio), y de ahí se cuentan los días. */}
                <dl className="mt-2 pt-2 border-t border-teal-200 space-y-1">
                  <div className="flex justify-between gap-3">
                    <dt className="text-teal-700">
                      Fecha de creación
                      {baseEsCreacion && (
                        <span className="ml-1 text-xs font-semibold text-teal-900">(base del cálculo)</span>
                      )}
                    </dt>
                    <dd className="tabular-nums font-medium">{fmtFecha(soloFecha(fechasContrato?.creacion))}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-teal-700">Fecha del contrato</dt>
                    <dd className="tabular-nums font-medium">{fmtFecha(soloFecha(fechasContrato?.contrato))}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-teal-700">Fecha de aprobación</dt>
                    <dd className="tabular-nums font-medium">{fmtFecha(soloFecha(fechasContrato?.aprobacion))}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-teal-700">Fecha del cambio (pago)</dt>
                    <dd className="tabular-nums font-medium">{fmtFecha(form.fechaPago)}</dd>
                  </div>
                </dl>

                {diasPreview !== null ? (
                  <div className="mt-2 pt-2 border-t border-teal-200">
                    {diasPreview < 0
                      ? 'El pago es anterior a la ' + etiquetaBase + '.'
                      : diasPreview + (diasPreview === 1 ? ' día' : ' días') + ' desde la ' + etiquetaBase + '.'}
                    {' '}Hasta {VENTANA_COMERCIAL_DIAS} días queda en <strong>Comercial</strong>; después, <strong>Recaudos</strong>.
                  </div>
                ) : (
                  <div className="mt-2 pt-2 border-t border-teal-200 text-amber-800">
                    El contrato no tiene fecha de creación ni de contrato registrada, así que
                    <em> Realizado por</em> quedará vacío. El pago se guarda igual.
                  </div>
                )}
              </div>
            )}

            {form.cambioCartera === 'penalidad' && (
              <div className="rounded-lg bg-orange-50 border border-orange-200 p-3 text-sm text-orange-800">
                El valor de este pago corresponde a una <strong>penalidad o recuperación</strong> y así será aplicado
                (se registra en <em>Valor Penalidad</em> y el estado de cartera pasa a <strong>Penalidad</strong>).
              </div>
            )}

            {requiereNota && form.nota.trim() && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 text-sm text-rose-900">
                <span className="font-semibold">Nota que quedará registrada:</span>
                <span className="block mt-1 whitespace-pre-wrap break-words">{form.nota.trim()}</span>
              </div>
            )}

            </div>

            <div className="flex justify-end gap-3 px-6 py-4 border-t border-gray-100 bg-white shrink-0">
              <button
                type="button" onClick={() => setShowConfirm(false)} disabled={submitting}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button" onClick={doSubmit} disabled={submitting || (hayAlertas && !confirmAnomalia)}
                className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed"
                title={hayAlertas && !confirmAnomalia ? 'Marca la casilla de verificación para continuar' : undefined}
              >
                {submitting ? 'Guardando…' : 'Seguir'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
