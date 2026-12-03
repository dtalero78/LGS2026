'use client'

/**
 * Panel reutilizable de validación de pagos (Recaudos).
 *
 * Lo usan dos páginas con la MISMA consulta/acciones, cambiando solo el
 * filtro+columna lateral según `variant`:
 *   - variant='gestor'    → Centro de Validación de Pagos (filtro/columna Gestor de Recaudo)
 *   - variant='medioPago' → Bancos (filtro/columna Medio de Pago)
 *
 * Tres pestañas (pipeline verificar → facturar):
 *   - "Verificación Pago"        → cuotas numCuota>0 pendientes de verificar
 *   - "Verificación Inscripción" → cuota #0 pendiente de verificar
 *   - "Facturación"              → verificados (validado=true) SIN número de
 *                                   factura (pagos + inscripciones). Aquí se
 *                                   captura el # de factura.
 * Al "Validar" ya NO se pide factura: el pago pasa a Facturación, donde el
 * modal pide el número de factura.
 */
import { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import toast from 'react-hot-toast'
import { BanknotesIcon, BuildingLibraryIcon, CheckBadgeIcon, ArrowPathIcon, ArrowDownTrayIcon, MagnifyingGlassIcon, XMarkIcon, DocumentTextIcon, PaperClipIcon, ArrowTopRightOnSquareIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { PersonPermission, RecaudosPermission } from '@/types/permissions'
import { formatCurrency } from '@/lib/utils'
import { mediosPagoPara } from '@/lib/medios-pago'
import { FACTURA_ADMIN, validarNumeroFactura } from '@/lib/numero-factura'
import { api, handleApiError } from '@/hooks/use-api'
import { usePermissions } from '@/hooks/usePermissions'
import { exportToExcel } from '@/lib/export-excel'
import AjustesRecaudosPanel from './AjustesRecaudosPanel'
import RecibosDobles, { type ReciboArchivo, sumaLeida, fmtPesos, recibosAdjuntos } from '@/components/common/RecibosDobles'
import { MAX_RECIBOS, errorCantidadRecibos, etiquetaRecibos } from '@/lib/recibos-multiples'
import { prepararRecibo } from '@/lib/comprimir-recibo'
import { avisoSinLectura } from '@/components/common/avisoReciboSinLectura'

interface DocAdjunto { url: string; nombre?: string | null; tipo?: string | null; fechaSubida?: string | null }

interface PagoRow {
  _id: string
  idPeople: string
  numCuota: number | null
  fechaPago: string | null
  valorPagado: number | null
  descuento: number | null
  validado: boolean
  fechaValidacion: string | null
  validadoPor: string | null
  numeroFactura: string | null
  numeroReferencia: string | null
  numeroRecibo: string | null
  pagoTercero: string | null
  idTercero: string | null
  gestorRecaudo: string | null
  medioPago: string | null
  reciboMedioPago: string | null
  reciboReferencia: string | null
  reciboBanco: string | null
  reciboInscripcion: {
    url?: string | null; nombre?: string | null; extraido?: any
    /** "El pago tiene dos recibos": los dos comprobantes + monto total digitado. */
    dosRecibos?: boolean; montoManual?: number | null; recibos?: { url: string; nombre?: string | null }[]
  } | null
  titular_primerNombre: string
  titular_primerApellido: string
  titular_segundoApellido: string | null
  titular_numeroId: string
  titular_contrato: string | null
  titular_plataforma: string | null
  titular_asesorNombre: string | null
  documentosAdjuntos: DocAdjunto[] | null
}

interface DisplayUser { _id: string; email: string; nombre: string; rol: string }

type Variant = 'gestor' | 'medioPago'
type Tab = 'pago' | 'inscripcion' | 'facturacion' | 'ajustes'

const DISPLAY_ROLES = ['RECAUDO_ASIST', 'RECAUDOS_JEFE', 'COMERCIAL', 'SUPER_ADMIN', 'ADMIN']
const ROLE_LABEL: Record<string, string> = { RECAUDO_ASIST: 'Asistente', RECAUDOS_JEFE: 'Jefe', COMERCIAL: 'Comercial', SUPER_ADMIN: 'Admin', ADMIN: 'Admin' }
const PAGE_SIZE = 50
const PLATAFORMAS = ['Chile', 'Colombia', 'Ecuador', 'Perú']

function getLocalToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function fmtDate(d: string | null): string {
  if (!d) return '—'
  try { return new Date(d).toLocaleDateString('es', { timeZone: 'UTC' }) } catch { return '—' }
}

export default function PagosValidacionPanel({ variant }: { variant: Variant }) {
  const { hasPermission } = usePermissions()
  const canValidar = hasPermission(PersonPermission.PAGOS_VALIDAR)
  const canRecibo = hasPermission(PersonPermission.PAGOS_RECIBO)
  const canEditar = hasPermission(PersonPermission.PAGOS_EDITAR)
  const canFacturar = hasPermission(PersonPermission.PAGOS_FACTURAR)
  // Ver documentos adjuntos — gateado para poder definir usuarios de solo consulta.
  const canVerDocs = hasPermission(PersonPermission.PAGOS_VER)
  // Aprobación EN BLOQUE — gateada por rol (permiso propio).
  const canAprobarMasivo = hasPermission(RecaudosPermission.APROBACION_MASIVA)

  const isGestor = variant === 'gestor'
  // Pestaña Ajustes (registros ya validados): solo en Gestión, con algún permiso de Ajustes.
  const canAjustes = isGestor && (
    hasPermission(RecaudosPermission.AJUSTES_INSCRIPCION) ||
    hasPermission(RecaudosPermission.AJUSTES_PAGO) ||
    hasPermission(RecaudosPermission.AJUSTES_FACTURACION))
  const lateralLabel = isGestor ? 'Gestor de Recaudo' : 'Medio de Pago'

  // Pestaña (pipeline): Verificación Pago | Verificación Inscripción | Facturación
  const [tab, setTab] = useState<Tab>('pago')
  const cuotaTipo = tab === 'inscripcion' ? 'inscripcion' : 'regular'
  const isFacturacion = tab === 'facturacion'

  // Filtros
  const [estado, setEstado] = useState<'' | 'validado' | 'pendiente'>('pendiente')
  const [search, setSearch] = useState('')
  const [fechaInicio, setFechaInicio] = useState('')
  const [fechaFin, setFechaFin] = useState('')
  const [gestorFiltro, setGestorFiltro] = useState('')
  const [medioFiltro, setMedioFiltro] = useState('')
  const [plataformaFiltro, setPlataformaFiltro] = useState('')

  // Datos
  const [pagos, setPagos] = useState<PagoRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [displayUsers, setDisplayUsers] = useState<DisplayUser[]>([])
  const [medios, setMedios] = useState<string[]>([])

  // Modales
  const [validateModal, setValidateModal] = useState<{ id: string; numCuota: number | null; titular: string; medioPago: string | null } | null>(null)
  const [validating, setValidating] = useState(false)
  const [docsModal, setDocsModal] = useState<{ titular: string; numCuota: number | null; docs: DocAdjunto[] } | null>(null)

  // Modal Facturar (pestaña Facturación)
  const [facturarModal, setFacturarModal] = useState<{ id: string; idPeople: string; numCuota: number | null; titular: string } | null>(null)
  const [facturaInput, setFacturaInput] = useState('')
  const [facturaFile, setFacturaFile] = useState<DocAdjunto | null>(null)
  const [subiendoFactura, setSubiendoFactura] = useState(false)
  const [facturando, setFacturando] = useState(false)
  // Recibo/comprobante ya adjunto al pago → opción de reutilizarlo al facturar
  const [facturarDocs, setFacturarDocs] = useState<DocAdjunto[]>([])
  const [facturaReuse, setFacturaReuse] = useState(true)
  // Lectura del # de factura con IA (solo propone; el usuario confirma con "Registrar Factura")
  const [lecturaFactura, setLecturaFactura] = useState<{ estado: 'leyendo' | 'ok' | 'sin' | 'error'; numero?: string; texto: string } | null>(null)
  const facturaModalIdRef = useRef<string | null>(null)

  // Edición de pago pendiente
  const [editModal, setEditModal] = useState<{ id: string; titular: string; numCuota: number | null } | null>(null)
  const [editForm, setEditForm] = useState({ fechaPago: '', valorPagado: '', descuento: '', medioPago: '', numeroReferencia: '', numCuota: '' })
  const [editing, setEditing] = useState(false)

  // Selección para aprobación masiva
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkModal, setBulkModal] = useState(false)
  const [bulkValidating, setBulkValidating] = useState(false)
  // Facturación masiva (pestaña Facturación)
  const [bulkFacturarModal, setBulkFacturarModal] = useState(false)
  const [bulkFactura, setBulkFactura] = useState('')
  const [bulkFacturaFile, setBulkFacturaFile] = useState<DocAdjunto | null>(null)
  const [bulkFacturando, setBulkFacturando] = useState(false)
  const [bulkSubiendo, setBulkSubiendo] = useState(false)

  // Leer recibo de inscripción (extracción IA → FINANCIEROS)
  const [reciboActivo, setReciboActivo] = useState(false)
  const [reciboModal, setReciboModal] = useState<{ contrato: string; idPeople: string; titular: string } | null>(null)
  const [reciboUrl, setReciboUrl] = useState<string | null>(null)
  const [reciboFileName, setReciboFileName] = useState('')
  const [reciboSubiendo, setReciboSubiendo] = useState(false)
  const [reciboLeyendo, setReciboLeyendo] = useState(false)
  const [reciboGuardando, setReciboGuardando] = useState(false)
  const [reciboForm, setReciboForm] = useState({ medioPago: '', fecha: '', monto: '', referencia: '', banco: '' })
  // "El pago tiene dos recibos" en el recibo de inscripción del gestor.
  const [reciboDos, setReciboDos] = useState(false)
  const [reciboDobles, setReciboDobles] = useState<(ReciboArchivo | null)[]>([null, null])
  const [reciboConfianza, setReciboConfianza] = useState<number | null>(null)

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  const fetchPagos = useCallback(async (resetPage = false) => {
    setLoading(true)
    try {
      const pageToUse = resetPage ? 1 : page
      const qs = new URLSearchParams()
      if (isFacturacion) {
        qs.set('vista', 'facturacion')
      } else {
        qs.set('cuotaTipo', cuotaTipo)
        if (estado) qs.set('estado', estado)
      }
      if (search.trim()) qs.set('search', search.trim())
      if (fechaInicio) qs.set('fechaInicio', fechaInicio)
      if (fechaFin) qs.set('fechaFin', fechaFin)
      if (isGestor) { if (gestorFiltro) qs.set('gestorRecaudo', gestorFiltro) }
      else { if (medioFiltro) qs.set('medioPago', medioFiltro) }
      if (plataformaFiltro) qs.set('plataforma', plataformaFiltro)
      qs.set('page', String(pageToUse))
      qs.set('pageSize', String(PAGE_SIZE))
      const data = await api.get<{ pagos: PagoRow[]; total: number }>(`/api/postgres/recaudos/pagos?${qs.toString()}`)
      setPagos(data.pagos || [])
      setTotal(data.total || 0)
      setSelected(new Set())
      if (resetPage) setPage(1)
    } catch (err) {
      handleApiError(err, 'Error cargando pagos')
    } finally {
      setLoading(false)
    }
  }, [tab, cuotaTipo, isFacturacion, estado, search, fechaInicio, fechaFin, isGestor, gestorFiltro, medioFiltro, plataformaFiltro, page])

  // Carga de catálogos según variante
  useEffect(() => {
    if (isGestor) {
      api.get<{ users: DisplayUser[] }>(`/api/postgres/users/by-role?roles=${DISPLAY_ROLES.join(',')}&activeOnly=true`)
        .then(d => setDisplayUsers(d.users || [])).catch(() => {})
    } else {
      api.get<{ medios: string[] }>(`/api/postgres/recaudos/medios-pago`)
        .then(d => setMedios(d.medios || [])).catch(() => {})
    }
  }, [isGestor])

  // ¿Mostrar "Leer recibo"? (flag ON o admin) — solo en el Centro de Validación (gestor)
  useEffect(() => {
    if (!isGestor) return
    api.get<{ active: boolean }>(`/api/postgres/recaudos/inscripcion-recibo/config`)
      .then(d => setReciboActivo(!!d.active)).catch(() => {})
  }, [isGestor])

  useEffect(() => { fetchPagos() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [page])
  useEffect(() => { fetchPagos(true) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [])
  // Al cambiar de pestaña, refetch desde la página 1
  useEffect(() => { if (tab !== 'ajustes') fetchPagos(true) /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab])

  const handleAplicarFiltros = () => fetchPagos(true)
  const handleLimpiar = () => {
    setEstado('pendiente'); setSearch(''); setFechaInicio(''); setFechaFin(''); setGestorFiltro(''); setMedioFiltro(''); setPlataformaFiltro('')
    setTimeout(() => fetchPagos(true), 0)
  }

  const openValidar = (p: PagoRow) => {
    setValidateModal({ id: p._id, numCuota: p.numCuota, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim(), medioPago: p.medioPago })
  }

  // Validar = VERIFICAR (ya NO pide factura). El pago pasa a Facturación.
  const handleValidar = async () => {
    if (!validateModal) return
    setValidating(true)
    try {
      await api.post(`/api/postgres/pagos-titulares/${validateModal.id}/validar`, { fechaValidacion: getLocalToday() })
      toast.success(validateModal.numCuota === 0 ? 'Inscripción verificada → pasa a Facturación' : 'Pago verificado → pasa a Facturación')
      setValidateModal(null)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al verificar el pago')
    } finally {
      setValidating(false)
    }
  }

  // ── Facturar (pestaña Facturación): registra el # de factura + adjunta el archivo ──
  // Lee el # de factura del archivo y lo propone en el campo (sin pisar lo que ya se escribió).
  const leerNumeroFactura = async (url: string) => {
    const modalId = facturaModalIdRef.current
    setLecturaFactura({ estado: 'leyendo', texto: 'Leyendo el número de factura del archivo…' })
    try {
      const { extraido } = await api.post<{ extraido: { numeroFactura: string | null; esFactura: boolean; tipoDocumento: string | null; confianza: number | null } }>(
        '/api/postgres/recaudos/factura-numero/extraer', { url })
      if (facturaModalIdRef.current !== modalId) return   // el modal se cerró o cambió
      const n = extraido?.numeroFactura || ''
      if (n) {
        setFacturaInput(prev => (prev.trim() ? prev : n))
        const conf = extraido.confianza != null ? ` · confianza ${Math.round(extraido.confianza * 100)}%` : ''
        setLecturaFactura({ estado: 'ok', numero: n, texto: `Leído del archivo${extraido.tipoDocumento ? ` (${extraido.tipoDocumento})` : ''}: ${n}${conf}. Verifíquelo antes de registrar.` })
      } else {
        setLecturaFactura({ estado: 'sin', texto: extraido?.esFactura === false
          ? 'El archivo no parece una factura (p. ej. es el comprobante de pago): escriba el número a mano.'
          : 'No se encontró el número de factura en el archivo: escríbalo a mano.' })
      }
    } catch (e: any) {
      if (facturaModalIdRef.current !== modalId) return
      setLecturaFactura({ estado: 'error', texto: `No se pudo leer el archivo: ${e?.message || 'error'}` })
    }
  }

  const cerrarFacturar = () => {
    facturaModalIdRef.current = null
    setFacturarModal(null); setFacturaInput(''); setFacturaFile(null); setFacturarDocs([]); setLecturaFactura(null)
  }

  const openFacturar = (p: PagoRow) => {
    setFacturaInput(''); setFacturaFile(null); setLecturaFactura(null)
    const docs = Array.isArray(p.documentosAdjuntos) ? p.documentosAdjuntos : []
    setFacturarDocs(docs)
    setFacturaReuse(docs.length > 0)   // por defecto reutiliza el recibo ya subido si existe
    facturaModalIdRef.current = p._id
    setFacturarModal({ id: p._id, idPeople: p.idPeople, numCuota: p.numCuota, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim() })
    // Un solo archivo adjunto → se lee de una vez; con varios, el usuario elige cuál leer.
    if (docs.length === 1 && docs[0]?.url) leerNumeroFactura(docs[0].url)
  }
  // Sube el archivo de la factura a Spaces (mismo flujo que los documentos del pago).
  const subirFacturaArchivo = async (file: File) => {
    if (!facturarModal) return
    setSubiendoFactura(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch(`/api/contracts/${facturarModal.idPeople}/upload-url`, { method: 'POST', body: fd })
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any))
        throw new Error(err.details || err.error || `Error ${res.status}`)
      }
      const { publicUrl } = await res.json()
      setFacturaFile({ url: publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() })
      toast.success('Archivo de factura adjuntado')
      leerNumeroFactura(publicUrl)
    } catch (e: any) {
      toast.error(`Error subiendo el archivo: ${e?.message || ''}`)
    } finally {
      setSubiendoFactura(false)
    }
  }
  const pickFacturaArchivo = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => {
      const f = input.files?.[0]
      if (f) subirFacturaArchivo(f)
      document.body.removeChild(input)
    })
    input.click()
  }
  const handleFacturar = async () => {
    if (!facturarModal) return
    const factura = facturaInput.trim()
    if (!factura) { toast.error('El número de factura es obligatorio'); return }
    setFacturando(true)
    try {
      // Si reutiliza el recibo ya adjunto al pago, NO se re-adjunta (ya está en
      // documentosAdjuntos); solo se registra la factura. Si sube uno nuevo, se adjunta.
      const nuevoDoc = (!facturaReuse || facturarDocs.length === 0) && facturaFile
        ? { url: facturaFile.url, nombre: `Factura ${factura} — ${facturaFile.nombre || ''}`.trim(), tipo: facturaFile.tipo }
        : null
      await api.post(`/api/postgres/pagos-titulares/${facturarModal.id}/facturar`, {
        numeroFactura: factura,
        documento: nuevoDoc,
      })
      const usoRecibo = facturaReuse && facturarDocs.length > 0
      toast.success(`Factura ${factura} registrada${nuevoDoc ? ' con archivo adjunto' : usoRecibo ? ' (recibo ya adjunto)' : ''}`)
      cerrarFacturar()
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al registrar la factura')
    } finally {
      setFacturando(false)
    }
  }

  // ── Editar pago pendiente ──────────────────────────────────────────────
  const openEditar = (p: PagoRow) => {
    setEditForm({
      fechaPago: (p.fechaPago || '').slice(0, 10),
      valorPagado: p.valorPagado != null ? String(p.valorPagado) : '',
      descuento: p.descuento != null ? String(p.descuento) : '',
      medioPago: p.medioPago || '',
      numeroReferencia: p.numeroReferencia || '',
      numCuota: p.numCuota != null ? String(p.numCuota) : '',
    })
    setEditModal({ id: p._id, titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim(), numCuota: p.numCuota })
  }

  const editMedios = (() => {
    const p = pagos.find(x => x._id === editModal?.id)
    return mediosPagoPara(p?.titular_plataforma ?? undefined)
  })()

  const handleEditar = async () => {
    if (!editModal) return
    setEditing(true)
    try {
      await api.patch(`/api/postgres/pagos-titulares/${editModal.id}`, {
        fechaPago: editForm.fechaPago || null,
        valorPagado: editForm.valorPagado === '' ? null : Number(editForm.valorPagado),
        descuento: editForm.descuento === '' ? 0 : Number(editForm.descuento),
        medioPago: editForm.medioPago.trim() || null,
        numeroReferencia: editForm.numeroReferencia.trim() || null,
        numCuota: editForm.numCuota === '' ? null : Number(editForm.numCuota),
      })
      toast.success('Pago actualizado')
      setEditModal(null)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error al actualizar el pago')
    } finally {
      setEditing(false)
    }
  }

  // ── Selección en bloque (Verificación → validar / Facturación → facturar) ──
  const showBulk = canAprobarMasivo && !isFacturacion                     // barra verificar masivo
  const showBulkFacturar = canFacturar && canAprobarMasivo && isFacturacion // barra facturar masivo
  const anyBulk = showBulk || showBulkFacturar
  const pendientes = pagos.filter(p => !p.validado)
  // Filas seleccionables según pestaña: Verificación = pendientes; Facturación = sin factura aún.
  const selectableRows = isFacturacion
    ? pagos.filter(p => !(p.numeroFactura && p.numeroFactura.trim()))
    : pendientes
  const allSelected = selectableRows.length > 0 && selectableRows.every(p => selected.has(p._id))
  const selectedCount = selectableRows.filter(p => selected.has(p._id)).length

  const toggleOne = (id: string) => setSelected(prev => {
    const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n
  })
  const toggleAll = () => setSelected(prev =>
    allSelected ? new Set() : new Set(selectableRows.map(p => p._id))
  )

  const handleBulkValidar = async () => {
    const ids = pendientes.filter(p => selected.has(p._id)).map(p => p._id)
    if (ids.length === 0) return
    setBulkValidating(true)
    try {
      const r = await api.post<{ ok: number; fail: number }>(
        `/api/postgres/pagos-titulares/validar-masivo`,
        { ids, numeroFactura: '', fechaValidacion: getLocalToday() }
      )
      const noun = cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'
      toast.success(`${r.ok} ${noun} verificado(s)${r.fail ? ` · ${r.fail} con error` : ''}`)
      setBulkModal(false)
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error en la aprobación masiva')
    } finally {
      setBulkValidating(false)
    }
  }

  // ── Facturación masiva (pestaña Facturación): un # de factura para todo el lote ──
  const subirBulkFacturaArchivo = async (file: File) => {
    const idp = selectableRows.find(p => selected.has(p._id))?.idPeople
    if (!idp) { toast.error('Selecciona al menos un pago'); return }
    setBulkSubiendo(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch(`/api/contracts/${idp}/upload-url`, { method: 'POST', body: fd })
      if (!res.ok) { const e = await res.json().catch(() => ({} as any)); throw new Error(e.details || e.error || `Error ${res.status}`) }
      const { publicUrl } = await res.json()
      setBulkFacturaFile({ url: publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() })
      toast.success('Archivo de factura adjuntado')
    } catch (e: any) {
      toast.error(`Error subiendo el archivo: ${e?.message || ''}`)
    } finally {
      setBulkSubiendo(false)
    }
  }
  const pickBulkFacturaArchivo = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => { const f = input.files?.[0]; if (f) subirBulkFacturaArchivo(f); document.body.removeChild(input) })
    input.click()
  }
  const handleBulkFacturar = async () => {
    const ids = selectableRows.filter(p => selected.has(p._id)).map(p => p._id)
    if (ids.length === 0) return
    const factura = bulkFactura.trim()
    if (!factura) { toast.error('El número de factura es obligatorio'); return }
    setBulkFacturando(true)
    try {
      const r = await api.post<{ ok: number; fail: number }>(
        `/api/postgres/pagos-titulares/facturar-masivo`,
        {
          ids,
          numeroFactura: factura,
          documento: bulkFacturaFile ? { url: bulkFacturaFile.url, nombre: `Factura ${factura} — ${bulkFacturaFile.nombre || ''}`.trim(), tipo: bulkFacturaFile.tipo } : null,
        }
      )
      toast.success(`${r.ok} facturado(s)${r.fail ? ` · ${r.fail} con error` : ''}`)
      setBulkFacturarModal(false); setBulkFactura(''); setBulkFacturaFile(null); setSelected(new Set())
      fetchPagos()
    } catch (err) {
      handleApiError(err, 'Error en la facturación masiva')
    } finally {
      setBulkFacturando(false)
    }
  }

  const handleGenerarRecibo = async (id: string) => {
    const tid = toast.loading('Generando recibo…')
    try {
      const data = await api.post<{ pdfUrl: string; numeroRecibo: string }>(`/api/postgres/pagos-titulares/${id}/recibo`, {})
      toast.success(`Recibo ${data.numeroRecibo} generado`, { id: tid })
      if (data.pdfUrl) window.open(data.pdfUrl, '_blank', 'noopener,noreferrer')
      fetchPagos()
    } catch (err) {
      toast.dismiss(tid); handleApiError(err, 'Error generando recibo')
    }
  }

  // ── Leer recibo de inscripción (extracción IA → FINANCIEROS) ────────────
  const openRecibo = (p: PagoRow) => {
    setReciboUrl(null); setReciboFileName(''); setReciboConfianza(null)
    setReciboForm({ medioPago: '', fecha: '', monto: '', referencia: '', banco: '' })
    setReciboDos(false); setReciboDobles([null, null])
    setReciboModal({
      contrato: p.titular_contrato || '',
      idPeople: p.idPeople,
      titular: `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim(),
    })
  }
  const subirReciboArchivo = async (original: File) => {
    if (!reciboModal) return
    setReciboSubiendo(true)
    try {
      const file = await prepararRecibo(original)
      const fd = new FormData(); fd.append('file', file)
      const res = await fetch(`/api/contracts/${reciboModal.idPeople}/upload-url`, { method: 'POST', body: fd })
      if (!res.ok) { const e = await res.json().catch(() => ({} as any)); throw new Error(e.details || e.error || `Error ${res.status}`) }
      const { publicUrl } = await res.json()
      setReciboUrl(publicUrl); setReciboFileName(file.name)
      toast.success('Recibo adjuntado')
    } catch (e: any) {
      toast.error(`Error subiendo el recibo: ${e?.message || ''}`)
    } finally { setReciboSubiendo(false) }
  }
  const pickReciboArchivo = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,application/pdf'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => { const f = input.files?.[0]; if (f) subirReciboArchivo(f); document.body.removeChild(input) })
    input.click()
  }
  const handleLeerRecibo = async () => {
    if (!reciboUrl) { toast.error('Primero adjunta el recibo'); return }
    setReciboLeyendo(true)
    try {
      const d = await api.post<{ extraido: any }>(`/api/postgres/recaudos/inscripcion-recibo/extraer`, { url: reciboUrl })
      const e = d.extraido || {}
      setReciboForm({
        medioPago: e.medioPago || '', fecha: e.fecha || '',
        monto: e.monto != null ? String(e.monto) : '',
        referencia: e.referencia || '', banco: e.banco || '',
      })
      setReciboConfianza(e.confianza ?? null)
      toast.success('Recibo leído — revisa y confirma los datos')
    } catch {
      // La IA no leyó (p. ej. sin saldo): el recibo sigue adjunto y se puede guardar digitando los datos.
      avisoSinLectura('inscripcion')
    }
    finally { setReciboLeyendo(false) }
  }
  // Dos recibos: del recibo 1 se precargan medio/fecha/referencia/banco; el monto se digita.
  const onReciboDobleLeido = (indice: number, e: any) => {
    if (indice !== 0) return
    setReciboForm(f => ({
      ...f,
      medioPago: f.medioPago || e.medioPago || '', fecha: f.fecha || e.fecha || '',
      referencia: f.referencia || e.referencia || '', banco: f.banco || e.banco || '',
    }))
    setReciboConfianza(e.confianza ?? null)
  }
  const sumaReciboDobles = sumaLeida(reciboDobles)
  const reciboAdjuntos = recibosAdjuntos(reciboDobles)
  // Varios recibos: el monto total se precarga con la suma leída (editable).
  const onReciboDoblesChange = (r: (ReciboArchivo | null)[]) => {
    setReciboDobles(r)
    const suma = sumaLeida(r)
    if (suma != null) setReciboForm(f => ({ ...f, monto: String(suma) }))
  }

  const handleGuardarRecibo = async () => {
    if (!reciboModal?.contrato) { toast.error('Este pago no tiene contrato asociado'); return }
    if (reciboDos) {
      const err = errorCantidadRecibos(reciboAdjuntos.length)
      if (err) { toast.error(err); return }
      if (!(Number(reciboForm.monto) > 0)) { toast.error('Digita el monto total del pago (todos los recibos juntos)'); return }
    }
    setReciboGuardando(true)
    try {
      await api.post(`/api/postgres/recaudos/inscripcion-recibo/guardar`, {
        contrato: reciboModal.contrato,
        idPeople: reciboModal.idPeople,
        ...(reciboDos ? {
          dosRecibos: true,
          montoManual: Number(reciboForm.monto),
          recibos: reciboAdjuntos.map(r => ({ url: r.url, nombre: r.nombre, tipo: r.tipo ?? null, montoLeido: r.montoLeido ?? null, extraido: r.extraido ?? undefined })),
        } : {}),
        url: reciboDos ? reciboAdjuntos[0].url : reciboUrl,
        campos: {
          medioPago: reciboForm.medioPago.trim() || null,
          fecha: reciboForm.fecha || null,
          monto: reciboForm.monto !== '' ? Number(reciboForm.monto) : null,
          referencia: reciboForm.referencia.trim() || null,
          banco: reciboForm.banco.trim() || null,
          confianza: reciboConfianza,
        },
      })
      toast.success(reciboDos ? 'Recibos de inscripción guardados' : 'Datos del recibo guardados en el financiero')
      setReciboModal(null)
      fetchPagos()
    } catch (err) { handleApiError(err, 'Error guardando el recibo') }
    finally { setReciboGuardando(false) }
  }

  const gestorNombre = (p: PagoRow) => {
    const gr = (p.gestorRecaudo || '').toLowerCase()
    const g = displayUsers.find(u => u._id === p.gestorRecaudo) || displayUsers.find(u => (u.email || '').toLowerCase() === gr)
    // Fallback: en inscripciones el gestor es el asesor (email) → nombre del creador del contrato.
    return g?.nombre || (p.titular_asesorNombre && p.titular_asesorNombre.trim()) || p.gestorRecaudo || ''
  }

  const handleExport = () => {
    if (!pagos.length) { toast.error('No hay pagos para exportar'); return }
    const rows = pagos.map(p => ({
      Titular: `${p.titular_primerNombre} ${p.titular_primerApellido} ${p.titular_segundoApellido ?? ''}`.trim(),
      'Número ID': p.titular_numeroId,
      Contrato: p.titular_contrato || '',
      'Cuota #': p.numCuota ?? '',
      'Fecha Pago': fmtDate(p.fechaPago),
      'Valor Pagado': p.valorPagado ?? 0,
      Descuento: p.descuento ?? 0,
      '# Referencia': p.numeroReferencia || '',
      'Pago Tercero': p.pagoTercero || '',
      [lateralLabel]: isGestor ? gestorNombre(p) : (p.medioPago || ''),
      Validado: p.validado ? 'Sí' : 'No',
      'Fecha Validación': fmtDate(p.fechaValidacion),
      'Validado por': p.validadoPor || '',
      '# Factura': p.numeroFactura || '',
      Plataforma: p.titular_plataforma || '',
    }))
    const columns = (Object.keys(rows[0]) as Array<keyof typeof rows[0]>).map(k => ({ header: String(k), accessor: (row: typeof rows[0]) => row[k] as any }))
    const fileBase = isGestor ? 'centro-validacion-pagos' : 'bancos'
    exportToExcel(rows, columns, `${fileBase}-${isFacturacion ? 'facturacion' : cuotaTipo}-${getLocalToday()}.csv`)
  }

  const countLabel = isFacturacion ? 'Facturación' : cuotaTipo === 'inscripcion' ? 'Inscripciones' : 'Pagos'

  return (
    <div className="max-w-7xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            {isGestor ? <BanknotesIcon className="h-7 w-7 text-purple-600" /> : <BuildingLibraryIcon className="h-7 w-7 text-purple-600" />}
            {isGestor ? 'Centro de Validación de Pagos' : 'Bancos'}
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            {isGestor ? 'Pagos registrados pendientes de validación por recaudos.' : 'Pagos registrados, consultados por medio de pago.'}
          </p>
        </div>
        <div className={`flex items-center gap-2 ${tab === 'ajustes' ? 'hidden' : ''}`}>
          <button type="button" onClick={handleExport} disabled={!pagos.length || loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-green-600 rounded-md hover:bg-green-700 disabled:opacity-50">
            <ArrowDownTrayIcon className="h-4 w-4" /> Exportar Excel
          </button>
          <button type="button" onClick={() => fetchPagos()} disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50">
            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Actualizar
          </button>
        </div>
      </div>

      {/* Pestañas (pipeline: verificar → facturar) */}
      <div className="flex gap-1 border-b border-gray-200">
        {([
          { key: 'pago', label: 'Verificación Pago' },
          { key: 'inscripcion', label: 'Verificación Inscripción' },
          { key: 'facturacion', label: 'Facturación' },
          ...(canAjustes ? [{ key: 'ajustes', label: 'Ajustes' }] : []),
        ] as { key: Tab; label: string }[]).map(t => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition ${tab === t.key ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-800 hover:border-gray-300'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'ajustes' && <AjustesRecaudosPanel />}

      {tab !== 'ajustes' && (<>
      {/* Filtros */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 grid grid-cols-1 md:grid-cols-7 gap-3 items-end">
        <div className="md:col-span-2">
          <label htmlFor="search" className="block text-xs font-medium text-gray-700">Buscar (titular, ID, contrato)</label>
          <div className="mt-1 relative">
            <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <input id="search" type="text" value={search} onChange={e => setSearch(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleAplicarFiltros() }}
              placeholder="Apellido o nombre del titular..." className="w-full pl-8 pr-3 py-2 border border-gray-300 rounded-md text-sm" />
          </div>
        </div>
        <div>
          <label htmlFor="estado" className="block text-xs font-medium text-gray-700">Estado</label>
          <select id="estado" value={isFacturacion ? '' : estado} onChange={e => setEstado(e.target.value as any)} disabled={isFacturacion}
            title={isFacturacion ? 'En Facturación se muestran los pagos verificados sin factura' : undefined}
            className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm disabled:bg-gray-100 disabled:text-gray-400">
            <option value="">Todos</option>
            <option value="pendiente">Pendientes</option>
            <option value="validado">Validados</option>
          </select>
        </div>
        <div>
          <label htmlFor="lateral" className="block text-xs font-medium text-gray-700">{lateralLabel}</label>
          {isGestor ? (
            <select id="lateral" value={gestorFiltro} onChange={e => setGestorFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              <option value="">Todos</option>
              {displayUsers.filter(u => u.rol === 'RECAUDO_ASIST' || u.rol === 'RECAUDOS_JEFE').map(u => (
                <option key={u._id} value={u._id}>{u.nombre} · {ROLE_LABEL[u.rol] || u.rol}</option>
              ))}
            </select>
          ) : (
            <select id="lateral" value={medioFiltro} onChange={e => setMedioFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
              <option value="">Todos</option>
              {medios.map(m => (<option key={m} value={m}>{m}</option>))}
            </select>
          )}
        </div>
        <div>
          <label htmlFor="plataformaFiltro" className="block text-xs font-medium text-gray-700">Plataforma</label>
          <select id="plataformaFiltro" value={plataformaFiltro} onChange={e => setPlataformaFiltro(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm">
            <option value="">Todas</option>
            {PLATAFORMAS.map(pf => (<option key={pf} value={pf}>{pf}</option>))}
          </select>
        </div>
        <div>
          <label htmlFor="fechaInicio" className="block text-xs font-medium text-gray-700">Fecha desde</label>
          <input id="fechaInicio" type="date" value={fechaInicio} onChange={e => setFechaInicio(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
        </div>
        <div>
          <label htmlFor="fechaFin" className="block text-xs font-medium text-gray-700">Fecha hasta</label>
          <input id="fechaFin" type="date" value={fechaFin} onChange={e => setFechaFin(e.target.value)} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
        </div>
        <div className="md:col-span-7 flex items-center justify-end gap-2 pt-2">
          <button type="button" onClick={handleLimpiar} className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md hover:bg-gray-50">Limpiar filtros</button>
          <button type="button" onClick={handleAplicarFiltros} className="px-3 py-1.5 text-xs font-medium text-white bg-purple-600 rounded-md hover:bg-purple-700">Aplicar</button>
        </div>
      </div>

      {/* Tabla */}
      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">
            {countLabel} {estado === 'pendiente' ? 'pendientes' : estado === 'validado' ? 'validados' : ''} ({total})
          </h3>
          <span className="text-xs text-gray-500">Página {page} de {totalPages}</span>
        </div>

        {/* Barra de aprobación masiva (solo con permiso + selección, en Verificación) */}
        {showBulk && selectedCount > 0 && (
          <div className="px-4 py-2 bg-emerald-50 border-b border-emerald-200 flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-medium text-emerald-900">{selectedCount} seleccionado(s)</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md bg-white hover:bg-gray-50">Limpiar</button>
              <button type="button" onClick={() => setBulkModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 rounded-md hover:bg-emerald-700">
                <CheckBadgeIcon className="h-4 w-4" /> Verificar seleccionados
              </button>
            </div>
          </div>
        )}

        {/* Barra de facturación masiva (solo en Facturación, con permiso + selección) */}
        {showBulkFacturar && selectedCount > 0 && (
          <div className="px-4 py-2 bg-purple-50 border-b border-purple-200 flex items-center justify-between flex-wrap gap-2">
            <span className="text-sm font-medium text-purple-900">{selectedCount} seleccionado(s)</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 text-xs text-gray-700 border border-gray-300 rounded-md bg-white hover:bg-gray-50">Limpiar</button>
              <button type="button" onClick={() => { setBulkFactura(''); setBulkFacturaFile(null); setBulkFacturarModal(true) }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-purple-600 rounded-md hover:bg-purple-700">
                <DocumentTextIcon className="h-4 w-4" /> Facturar seleccionados
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <p className="p-6 text-sm text-gray-400 italic text-center">Cargando…</p>
        ) : pagos.length === 0 ? (
          <p className="p-6 text-sm text-gray-400 italic text-center">No hay {isFacturacion ? 'pagos por facturar' : countLabel.toLowerCase()} con los filtros seleccionados</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr className="whitespace-nowrap text-xs uppercase tracking-wide">
                  {anyBulk && (
                    <th className="px-2 py-2 w-8 text-center">
                      <input type="checkbox" aria-label="Seleccionar todos"
                        title={isFacturacion ? 'Seleccionar todos los pagos por facturar de esta página' : 'Seleccionar todos los pendientes de esta página'}
                        checked={allSelected} disabled={selectableRows.length === 0}
                        onChange={toggleAll} />
                    </th>
                  )}
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Titular</th>
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Contrato</th>
                  <th className="px-2 py-2 text-left font-medium text-gray-600">Fecha</th>
                  <th className="px-2 py-2 text-right font-medium text-gray-600">Valor</th>
                  {/* En Inscripción la cuota siempre es "Insc.": no se muestra (Gestión la usa para el medio de pago). */}
                  {(tab !== 'inscripcion' || isGestor) && (
                    <th className="px-2 py-2 text-center font-medium text-gray-600">{tab === 'inscripcion' ? 'Medio de pago' : 'Cuota'}</th>
                  )}
                  <th className="px-2 py-2 text-left font-medium text-gray-600"># Ref.</th>
                  {tab === 'inscripcion' && isGestor && (
                    <th className="px-2 py-2 text-center font-medium text-gray-600">Recibo insc.</th>
                  )}
                  <th className="px-2 py-2 text-left font-medium text-gray-600">{lateralLabel}</th>
                  <th className="px-2 py-2 text-right font-medium text-gray-600">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {pagos.map(p => {
                  const titularNombre = `${p.titular_primerNombre} ${p.titular_primerApellido}`.trim()
                  const gr = (p.gestorRecaudo || '').toLowerCase()
                  const g = displayUsers.find(u => u._id === p.gestorRecaudo) || displayUsers.find(u => (u.email || '').toLowerCase() === gr)
                  return (
                    <tr key={p._id} className={`hover:bg-gray-50 ${selected.has(p._id) ? (isFacturacion ? 'bg-purple-50/40' : 'bg-emerald-50/40') : ''}`}>
                      {anyBulk && (
                        <td className="px-2 py-2 text-center align-top">
                          {isFacturacion ? (
                            !(p.numeroFactura && p.numeroFactura.trim()) ? (
                              <input type="checkbox" aria-label={`Seleccionar pago de ${p.titular_primerNombre}`}
                                checked={selected.has(p._id)} onChange={() => toggleOne(p._id)} />
                            ) : (
                              <CheckBadgeIcon className="h-4 w-4 text-purple-500 mx-auto" />
                            )
                          ) : !p.validado ? (
                            <input type="checkbox" aria-label={`Seleccionar pago de ${p.titular_primerNombre}`}
                              checked={selected.has(p._id)} onChange={() => toggleOne(p._id)} />
                          ) : (
                            <CheckBadgeIcon className="h-4 w-4 text-emerald-500 mx-auto" />
                          )}
                        </td>
                      )}
                      <td className="px-2 py-2 align-top">
                        <Link href={`/person/${p.idPeople}?tab=financiera`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline font-medium">
                          {titularNombre || '—'}
                        </Link>
                        <div className="text-[11px] text-gray-500">ID {p.titular_numeroId}</div>
                      </td>
                      <td className="px-2 py-2 text-gray-700 align-top whitespace-nowrap">
                        <div>{p.titular_contrato || '—'}</div>
                        {p.pagoTercero && p.pagoTercero.trim() && (
                          <span title={`Pago realizado por: ${p.pagoTercero}${p.idTercero ? ` (ID ${p.idTercero})` : ''}`}
                            className="mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-800">
                            Pago tercero
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-gray-900 align-top whitespace-nowrap">{fmtDate(p.fechaPago)}</td>
                      <td className="px-2 py-2 text-right text-gray-900 font-medium align-top whitespace-nowrap">{p.valorPagado ? formatCurrency(p.valorPagado) : '—'}</td>
                      {(tab !== 'inscripcion' || isGestor) && (
                        <td className="px-2 py-2 text-center align-top whitespace-nowrap">
                          {tab === 'inscripcion' ? (
                            <div>
                              <div className="text-gray-900 font-medium">{p.reciboMedioPago || p.medioPago || '—'}</div>
                              {p.reciboBanco && <div className="text-[11px] text-gray-500">{p.reciboBanco}</div>}
                            </div>
                          ) : (
                            <span className="text-gray-900 font-medium">{p.numCuota === 0 ? 'Insc.' : (p.numCuota ?? '—')}</span>
                          )}
                        </td>
                      )}
                      <td className="px-2 py-2 text-gray-700 text-xs align-top">
                        {(() => {
                          const ref = tab === 'inscripcion' ? (p.reciboReferencia || p.numeroReferencia) : p.numeroReferencia
                          return <span className="block max-w-[90px] truncate" title={ref || ''}>{ref || '—'}</span>
                        })()}
                      </td>
                      {tab === 'inscripcion' && isGestor && (
                        <td className="px-2 py-2 text-center align-top">
                          {p.reciboInscripcion?.dosRecibos && Array.isArray(p.reciboInscripcion.recibos) ? (
                            <div className="flex flex-col items-center gap-0.5"
                              title={p.reciboInscripcion.montoManual ? `${etiquetaRecibos(p.reciboInscripcion.recibos.length)} · total $${Number(p.reciboInscripcion.montoManual).toLocaleString('es-CO')}` : etiquetaRecibos(p.reciboInscripcion.recibos.length)}>
                              {p.reciboInscripcion.recibos.map((r, i) => (
                                <a key={i} href={r.url} target="_blank" rel="noopener noreferrer"
                                  className="inline-flex items-center gap-0.5 text-teal-700 hover:underline text-xs font-medium">
                                  <PaperClipIcon className="h-3.5 w-3.5" /> Recibo {i + 1}
                                </a>
                              ))}
                            </div>
                          ) : p.reciboInscripcion?.url ? (
                            <a href={p.reciboInscripcion.url} target="_blank" rel="noopener noreferrer" title="Ver recibo de inscripción subido en el contrato"
                              className="inline-flex items-center gap-0.5 text-teal-700 hover:underline text-xs font-medium">
                              <PaperClipIcon className="h-3.5 w-3.5" /> Ver
                            </a>
                          ) : (
                            <span className="text-gray-300 text-xs">—</span>
                          )}
                        </td>
                      )}
                      <td className="px-2 py-2 text-gray-700 align-top">
                        {isGestor ? (
                          g ? (
                            <div className="flex items-start gap-1">
                              <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-purple-100 text-purple-800 shrink-0">{ROLE_LABEL[g.rol] || g.rol}</span>
                              <span className="text-xs max-w-[110px] truncate" title={g.nombre}>{g.nombre}</span>
                            </div>
                          ) : p.titular_asesorNombre && p.titular_asesorNombre.trim() ? (
                            // Inscripciones: el gestor guardado es el asesor (email) que creó
                            // el contrato → mostramos su NOMBRE (PEOPLE.asesorCreadorContrato).
                            <div className="flex items-start gap-1">
                              <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-100 text-sky-800 shrink-0">Comercial</span>
                              <span className="text-xs max-w-[110px] truncate" title={`${p.titular_asesorNombre}${p.gestorRecaudo ? ` · ${p.gestorRecaudo}` : ''}`}>{p.titular_asesorNombre}</span>
                            </div>
                          ) : <span className="text-xs text-gray-400 italic">{p.gestorRecaudo || '—'}</span>
                        ) : (
                          <span className="text-xs">{p.medioPago || '—'}</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right align-top">
                        <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                          {/* Documentos: en Inscripción el botón va SIEMPRE (aunque no haya
                              docs) para poder consultar lo anexado a la inscripción del contrato;
                              en las demás pestañas solo si hay documentos. */}
                          {canVerDocs && (tab === 'inscripcion' || (Array.isArray(p.documentosAdjuntos) && p.documentosAdjuntos.length > 0)) && (() => {
                            const nDocs = Array.isArray(p.documentosAdjuntos) ? p.documentosAdjuntos.length : 0
                            return (
                              <button type="button" onClick={() => setDocsModal({ titular: titularNombre, numCuota: p.numCuota, docs: (Array.isArray(p.documentosAdjuntos) ? p.documentosAdjuntos : []) as DocAdjunto[] })}
                                title={tab === 'inscripcion' ? `Ver documentación de la inscripción (${nDocs})` : `Ver ${nDocs} documento(s) del pago`}
                                className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-gray-700 bg-gray-100 rounded hover:bg-gray-200">
                                <PaperClipIcon className="h-3.5 w-3.5" /> {nDocs > 0 ? nDocs : 'Docs'}
                              </button>
                            )
                          })()}
                          {/* Inscripción: Leer recibo (extracción IA → FINANCIEROS) */}
                          {tab === 'inscripcion' && isGestor && reciboActivo && (
                            <button type="button" onClick={() => openRecibo(p)} title="Adjuntar y leer el recibo de la inscripción"
                              className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-teal-600 rounded hover:bg-teal-700">
                              <PaperClipIcon className="h-3.5 w-3.5" /> Recibo
                            </button>
                          )}
                          {/* Verificación: Editar + Validar (pendientes) */}
                          {!isFacturacion && !p.validado && canEditar && (
                            <button type="button" onClick={() => openEditar(p)} title="Editar pago" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-amber-500 rounded hover:bg-amber-600">
                              <PencilSquareIcon className="h-3.5 w-3.5" /> Editar
                            </button>
                          )}
                          {!isFacturacion && !p.validado && canValidar && (
                            <button type="button" onClick={() => openValidar(p)} title="Verificar pago (pasa a Facturación)" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-green-600 rounded hover:bg-green-700">
                              <CheckBadgeIcon className="h-3.5 w-3.5" /> Validar
                            </button>
                          )}
                          {/* Facturación: Facturar (registra # factura) */}
                          {isFacturacion && canFacturar && (
                            <button type="button" onClick={() => openFacturar(p)} title="Registrar número de factura" className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-purple-600 rounded hover:bg-purple-700">
                              <DocumentTextIcon className="h-3.5 w-3.5" /> Facturar
                            </button>
                          )}
                          {p.validado && canRecibo && (
                            <button type="button" onClick={() => handleGenerarRecibo(p._id)} title={p.numeroRecibo ? `Descargar recibo ${p.numeroRecibo}` : 'Generar recibo de pago'} className="inline-flex items-center gap-0.5 px-1.5 py-1 text-xs font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700">
                              <DocumentTextIcon className="h-3.5 w-3.5" /> Recibo
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagos.length > 0 && (
          <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between text-sm">
            <span className="text-gray-500 text-xs">{((page - 1) * PAGE_SIZE) + 1} – {Math.min(page * PAGE_SIZE, total)} de {total}</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1 || loading} className="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">Anterior</button>
              <span className="text-xs text-gray-700">Página {page} de {totalPages}</span>
              <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page >= totalPages || loading} className="px-3 py-1 text-xs border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-50">Siguiente</button>
            </div>
          </div>
        )}
      </div>
      </>)}

      {/* Modal validar (verificar → pasa a Facturación) */}
      {validateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✅ Verificar {validateModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={() => setValidateModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Confirme la verificación del pago{validateModal.numCuota != null ? (validateModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${validateModal.numCuota})`) : ''}
              {' '}de <strong>{validateModal.titular}</strong>
              {validateModal.medioPago ? <>, con el medio de pago <strong>{validateModal.medioPago}</strong></> : ''}.
              {' '}La fecha de validación quedará registrada hoy y el pago pasará a la pestaña <strong>Facturación</strong>, donde se registrará el número de factura.
            </p>
            <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">⚠️ UNA VEZ VERIFICADO, EL PAGO NO SE PUEDE EDITAR NI ELIMINAR.</p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={() => setValidateModal(null)} disabled={validating} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleValidar} disabled={validating} className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50">{validating ? 'Verificando…' : 'Verificar Pago'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal facturar (registra # de factura del pago verificado) */}
      {facturarModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">🧾 Facturar {facturarModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={cerrarFacturar} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Registre el <strong>número de factura</strong> del pago{facturarModal.numCuota != null ? (facturarModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${facturarModal.numCuota})`) : ''}
              {' '}de <strong>{facturarModal.titular}</strong>. Al facturar, el registro sale de esta cola.
            </p>
            <div>
              <label htmlFor="facturar-input" className="block text-sm font-medium text-gray-700 mb-1"># Factura <span className="text-red-500">*</span></label>
              <div className="flex gap-2">
                <input id="facturar-input" type="text" value={facturaInput} onChange={e => setFacturaInput(e.target.value.replace(/[^A-Za-z0-9\-]/g, ''))} autoFocus placeholder="N° real de la factura" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
                <button type="button" onClick={() => setFacturaInput(FACTURA_ADMIN)} title="La factura la emitió Admin fuera de la plataforma" className="whitespace-nowrap px-3 py-2 text-xs font-medium text-purple-700 border border-purple-300 rounded-md hover:bg-purple-50">Facturado por Admin</button>
              </div>
              {facturaInput.trim() && !validarNumeroFactura(facturaInput).ok && (
                <p className="mt-1 text-xs text-red-600">{(validarNumeroFactura(facturaInput) as { error: string }).error}</p>
              )}
              {lecturaFactura && (
                <p className={`mt-1.5 text-xs flex items-start gap-1.5 ${
                  lecturaFactura.estado === 'ok' ? 'text-emerald-700' : lecturaFactura.estado === 'leyendo' ? 'text-purple-700' : 'text-amber-700'
                }`}>
                  {lecturaFactura.estado === 'leyendo'
                    ? <ArrowPathIcon className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin" />
                    : <DocumentTextIcon className="h-3.5 w-3.5 mt-0.5 shrink-0" />}
                  <span>
                    {lecturaFactura.texto}
                    {lecturaFactura.estado === 'ok' && lecturaFactura.numero && facturaInput.trim() !== lecturaFactura.numero && (
                      <button type="button" onClick={() => setFacturaInput(lecturaFactura.numero!)} className="ml-1 font-semibold underline hover:no-underline">
                        Usar {lecturaFactura.numero}
                      </button>
                    )}
                  </span>
                </p>
              )}
            </div>
            {facturarDocs.length > 0 ? (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Recibo / comprobante</label>
                <div className="space-y-2">
                  {/* Opción 1: reutilizar el recibo ya subido al pago */}
                  <label className={`flex items-start gap-2 p-2.5 rounded-md border cursor-pointer text-sm ${facturaReuse ? 'border-purple-400 bg-purple-50' : 'border-gray-200'}`}>
                    <input type="radio" name="facturaDoc" checked={facturaReuse} onChange={() => { setFacturaReuse(true); setFacturaFile(null) }} className="mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <span className="font-medium text-gray-900">Usar el recibo ya subido ({facturarDocs.length})</span>
                      {facturaReuse && (
                        <span className="block mt-1">
                          {facturarDocs.map((d, i) => (
                            <span key={i} className="inline-flex items-center gap-1.5 mr-3 max-w-full">
                              <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline truncate">
                                <PaperClipIcon className="h-3.5 w-3.5 shrink-0" /> {d.nombre || `Documento ${i + 1}`}
                              </a>
                              {/* Con varios archivos no se lee solo: el usuario elige cuál es la factura */}
                              {facturarDocs.length > 1 && (
                                <button type="button" onClick={(e) => { e.preventDefault(); leerNumeroFactura(d.url) }}
                                  disabled={lecturaFactura?.estado === 'leyendo'}
                                  className="text-[11px] font-medium text-purple-700 hover:underline disabled:opacity-50">
                                  Leer # factura
                                </button>
                              )}
                            </span>
                          ))}
                        </span>
                      )}
                    </span>
                  </label>
                  {/* Opción 2: subir otro archivo */}
                  <label className={`flex items-start gap-2 p-2.5 rounded-md border cursor-pointer text-sm ${!facturaReuse ? 'border-purple-400 bg-purple-50' : 'border-gray-200'}`}>
                    <input type="radio" name="facturaDoc" checked={!facturaReuse} onChange={() => setFacturaReuse(false)} className="mt-0.5" />
                    <span className="flex-1 min-w-0">
                      <span className="font-medium text-gray-900">Subir otro archivo</span>
                      {!facturaReuse && (
                        <span className="block mt-2">
                          <button type="button" onClick={pickFacturaArchivo} disabled={subiendoFactura || facturando} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-gray-600 rounded-md hover:bg-gray-700 disabled:opacity-50">
                            <PaperClipIcon className="h-4 w-4" /> {subiendoFactura ? 'Subiendo…' : 'Adjuntar'}
                          </button>
                          {facturaFile && (
                            <span className="mt-1 flex items-center justify-between gap-2 border border-gray-200 rounded-md px-2 py-1.5 bg-white">
                              <span className="text-xs text-gray-700 truncate" title={facturaFile.nombre || ''}>📎 {facturaFile.nombre || 'archivo'}</span>
                              <button type="button" onClick={() => setFacturaFile(null)} disabled={facturando} title="Quitar archivo" className="text-gray-400 hover:text-red-600"><XMarkIcon className="h-4 w-4" /></button>
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </label>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-sm font-medium text-gray-700">Archivo de la factura <span className="text-gray-400 font-normal">(opcional)</span></label>
                  <button type="button" onClick={pickFacturaArchivo} disabled={subiendoFactura || facturando}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-gray-600 rounded-md hover:bg-gray-700 disabled:opacity-50">
                    <PaperClipIcon className="h-4 w-4" /> {subiendoFactura ? 'Subiendo…' : 'Adjuntar'}
                  </button>
                </div>
                {facturaFile ? (
                  <div className="flex items-center justify-between gap-2 border border-gray-200 rounded-md px-2 py-1.5 bg-gray-50">
                    <span className="text-xs text-gray-700 truncate" title={facturaFile.nombre || ''}>📎 {facturaFile.nombre || 'archivo'}</span>
                    <button type="button" onClick={() => setFacturaFile(null)} disabled={facturando} title="Quitar archivo" className="text-gray-400 hover:text-red-600"><XMarkIcon className="h-4 w-4" /></button>
                  </div>
                ) : (
                  <p className="text-xs text-gray-400 italic">Sin archivo adjunto (JPG, PNG, WEBP, HEIC o PDF · máx 20MB). No hay recibo previo en este pago.</p>
                )}
              </div>
            )}
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={cerrarFacturar} disabled={facturando} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleFacturar} disabled={facturando || subiendoFactura || !validarNumeroFactura(facturaInput).ok} className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed">{facturando ? 'Registrando…' : 'Registrar Factura'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal editar pago pendiente */}
      {editModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✏️ Editar {editModal.numCuota === 0 ? 'Inscripción' : 'Pago'}</h3>
              <button type="button" onClick={() => setEditModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">Editando el pago de <strong>{editModal.titular}</strong>{editModal.numCuota != null ? (editModal.numCuota === 0 ? ' (inscripción)' : ` (cuota ${editModal.numCuota})`) : ''}.</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-fechaPago" className="block text-sm font-medium text-gray-700 mb-1">Fecha de Pago</label>
                <input id="edit-fechaPago" type="date" value={editForm.fechaPago} onChange={e => setEditForm(f => ({ ...f, fechaPago: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-numCuota" className="block text-sm font-medium text-gray-700 mb-1"># Cuota</label>
                <input id="edit-numCuota" type="number" min={0} value={editForm.numCuota} onChange={e => setEditForm(f => ({ ...f, numCuota: e.target.value.replace(/[^0-9]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-valorPagado" className="block text-sm font-medium text-gray-700 mb-1">Valor Pagado</label>
                <input id="edit-valorPagado" type="number" min={0} value={editForm.valorPagado} onChange={e => setEditForm(f => ({ ...f, valorPagado: e.target.value.replace(/[^0-9.]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-descuento" className="block text-sm font-medium text-gray-700 mb-1">Descuento</label>
                <input id="edit-descuento" type="number" min={0} value={editForm.descuento} onChange={e => setEditForm(f => ({ ...f, descuento: e.target.value.replace(/[^0-9.]/g, '') }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
              <div>
                <label htmlFor="edit-medioPago" className="block text-sm font-medium text-gray-700 mb-1">Medio de Pago</label>
                <select id="edit-medioPago" value={editForm.medioPago} onChange={e => setEditForm(f => ({ ...f, medioPago: e.target.value }))} className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm bg-white focus:outline-none focus:ring-purple-500 focus:border-purple-500">
                  <option value="">— Seleccione —</option>
                  {editForm.medioPago && !editMedios.includes(editForm.medioPago) && <option value={editForm.medioPago}>{editForm.medioPago}</option>}
                  {editMedios.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="edit-numeroReferencia" className="block text-sm font-medium text-gray-700 mb-1"># Referencia</label>
                <input id="edit-numeroReferencia" type="text" value={editForm.numeroReferencia} onChange={e => setEditForm(f => ({ ...f, numeroReferencia: e.target.value.replace(/[^A-Za-z0-9\-]/g, '') }))} placeholder="Alfanumérico" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
              </div>
            </div>
            <p className="text-xs text-gray-500">El saldo se recalcula automáticamente. Solo se pueden editar pagos <strong>pendientes</strong> (no validados).</p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={() => setEditModal(null)} disabled={editing} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleEditar} disabled={editing} className="px-4 py-2 text-sm font-medium text-white bg-amber-500 rounded-lg hover:bg-amber-600 disabled:opacity-50">{editing ? 'Guardando…' : 'Guardar Cambios'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal aprobación masiva */}
      {bulkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">✅ Verificar {selectedCount} {cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'}</h3>
              <button type="button" onClick={() => !bulkValidating && setBulkModal(false)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Se verificarán <strong>{selectedCount}</strong> {cuotaTipo === 'inscripcion' ? 'inscripción(es)' : 'pago(s)'} seleccionado(s).
              La fecha de validación quedará registrada hoy y pasarán a la pestaña <strong>Facturación</strong>.
            </p>
            <p className="text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">⚠️ UNA VEZ VERIFICADOS, LOS PAGOS NO SE PUEDEN EDITAR NI ELIMINAR.</p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={() => setBulkModal(false)} disabled={bulkValidating} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleBulkValidar} disabled={bulkValidating} className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-lg hover:bg-emerald-700 disabled:opacity-50">{bulkValidating ? 'Verificando…' : `Verificar ${selectedCount}`}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal facturación masiva (un # de factura para todo el lote) */}
      {bulkFacturarModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">🧾 Facturar {selectedCount} pago(s)</h3>
              <button type="button" onClick={() => !bulkFacturando && setBulkFacturarModal(false)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              Se registrará <strong>el mismo número de factura</strong> en los <strong>{selectedCount}</strong> pago(s) seleccionado(s). Los que ya tengan factura se omiten.
            </p>
            <div>
              <label htmlFor="bulk-facturar-input" className="block text-sm font-medium text-gray-700 mb-1"># Factura <span className="text-red-500">*</span></label>
              <div className="flex gap-2">
                <input id="bulk-facturar-input" type="text" value={bulkFactura} onChange={e => setBulkFactura(e.target.value.replace(/[^A-Za-z0-9\-]/g, ''))} autoFocus placeholder="N° real de la factura" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500" />
                <button type="button" onClick={() => setBulkFactura(FACTURA_ADMIN)} title="Las facturas las emitió Admin fuera de la plataforma" className="whitespace-nowrap px-3 py-2 text-xs font-medium text-purple-700 border border-purple-300 rounded-md hover:bg-purple-50">Facturado por Admin</button>
              </div>
              {bulkFactura.trim() && !validarNumeroFactura(bulkFactura).ok && (
                <p className="mt-1 text-xs text-red-600">{(validarNumeroFactura(bulkFactura) as { error: string }).error}</p>
              )}
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-sm font-medium text-gray-700">Archivo de la factura <span className="text-gray-400 font-normal">(opcional · se adjunta a todos)</span></label>
                <button type="button" onClick={pickBulkFacturaArchivo} disabled={bulkSubiendo || bulkFacturando} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-gray-600 rounded-md hover:bg-gray-700 disabled:opacity-50">
                  <PaperClipIcon className="h-4 w-4" /> {bulkSubiendo ? 'Subiendo…' : 'Adjuntar'}
                </button>
              </div>
              {bulkFacturaFile ? (
                <div className="flex items-center justify-between gap-2 border border-gray-200 rounded-md px-2 py-1.5 bg-gray-50">
                  <span className="text-xs text-gray-700 truncate" title={bulkFacturaFile.nombre || ''}>📎 {bulkFacturaFile.nombre || 'archivo'}</span>
                  <button type="button" onClick={() => setBulkFacturaFile(null)} disabled={bulkFacturando} title="Quitar archivo" className="text-gray-400 hover:text-red-600"><XMarkIcon className="h-4 w-4" /></button>
                </div>
              ) : (
                <p className="text-xs text-gray-400 italic">Sin archivo (opcional).</p>
              )}
            </div>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={() => setBulkFacturarModal(false)} disabled={bulkFacturando} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleBulkFacturar} disabled={bulkFacturando || bulkSubiendo || !validarNumeroFactura(bulkFactura).ok} className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed">{bulkFacturando ? 'Facturando…' : `Facturar ${selectedCount}`}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal documentos */}
      {docsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">📎 {docsModal.numCuota === 0 ? 'Documentos de la inscripción' : 'Documentos del pago'}</h3>
              <button type="button" onClick={() => setDocsModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">{docsModal.titular}{docsModal.numCuota != null ? ` · ${docsModal.numCuota === 0 ? 'inscripción' : `cuota ${docsModal.numCuota}`}` : ''} — {docsModal.docs.length} documento(s).</p>
            {docsModal.docs.length === 0 ? (
              <div className="text-sm text-gray-500 bg-gray-50 border border-gray-200 rounded-lg p-4 text-center">
                No hay documentación anexada a esta {docsModal.numCuota === 0 ? 'inscripción' : 'cuota'} todavía.
              </div>
            ) : (
            <ul className="space-y-2 max-h-[60vh] overflow-y-auto">
              {docsModal.docs.map((d, idx) => (
                <li key={idx} className="border border-gray-200 rounded-lg p-2">
                  {(d.tipo || '').startsWith('image/') ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={d.url} alt={d.nombre || `doc-${idx}`} className="max-h-48 rounded mb-2" />
                  ) : null}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-600 truncate">{d.nombre || `Documento ${idx + 1}`}</span>
                    <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline whitespace-nowrap">
                      Abrir <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </li>
              ))}
            </ul>
            )}
          </div>
        </div>
      )}

      {/* Modal leer recibo de inscripción */}
      {reciboModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">📄 Recibo de inscripción</h3>
              <button type="button" onClick={() => setReciboModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600"><XMarkIcon className="h-5 w-5" /></button>
            </div>
            <p className="text-sm text-gray-600">
              <strong>{reciboModal.titular}</strong>{reciboModal.contrato ? <> · contrato {reciboModal.contrato}</> : ''}.
              Adjunta el comprobante (imagen o PDF), léelo y guarda los datos en el financiero.
            </p>

            {/* Dos recibos: se suben ambos y el monto se digita a mano. */}
            <div className={`rounded-lg border p-3 space-y-3 ${reciboDos ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200 bg-gray-50'}`}>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-800 cursor-pointer select-none">
                <input type="checkbox" checked={reciboDos}
                  onChange={() => { setReciboDos(d => !d); setReciboDobles([null, null]); setReciboUrl(null); setReciboFileName(''); setReciboForm(f => ({ ...f, monto: '' })) }}
                  disabled={reciboGuardando}
                  className="h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500" />
                El pago tiene varios recibos (hasta {MAX_RECIBOS})
              </label>
              {reciboDos && (
                <RecibosDobles carpetaId={reciboModal.idPeople} recibos={reciboDobles} onChange={onReciboDoblesChange}
                  leerConIA contexto="inscripcion" onLeido={onReciboDobleLeido} disabled={reciboGuardando} />
              )}
            </div>

            {/* Paso 1: adjuntar */}
            {!reciboDos && <div className="flex items-center gap-2">
              <button type="button" onClick={pickReciboArchivo} disabled={reciboSubiendo || reciboLeyendo || reciboGuardando}
                className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-white bg-gray-600 rounded-md hover:bg-gray-700 disabled:opacity-50">
                <PaperClipIcon className="h-4 w-4" /> {reciboSubiendo ? 'Subiendo…' : (reciboUrl ? 'Cambiar archivo' : 'Adjuntar recibo')}
              </button>
              {reciboUrl && (
                <button type="button" onClick={handleLeerRecibo} disabled={reciboLeyendo || reciboGuardando}
                  className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-white bg-teal-600 rounded-md hover:bg-teal-700 disabled:opacity-50">
                  {reciboLeyendo ? 'Leyendo…' : '🔍 Leer recibo'}
                </button>
              )}
            </div>}
            {!reciboDos && reciboFileName && (
              <p className="text-xs text-gray-500 truncate">📎 {reciboFileName}{reciboUrl ? ' — adjuntado' : ''}</p>
            )}

            {/* Confianza */}
            {reciboConfianza != null && (
              <p className={`text-xs font-semibold inline-flex px-2 py-0.5 rounded-full ${reciboConfianza >= 0.8 ? 'bg-emerald-100 text-emerald-800' : reciboConfianza >= 0.5 ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-800'}`}>
                Confianza de lectura: {Math.round(reciboConfianza * 100)}%
              </p>
            )}

            {/* Paso 2: datos extraídos (editables) */}
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-gray-500 mb-1">Medio de pago</label>
                <input type="text" value={reciboForm.medioPago} onChange={e => setReciboForm(f => ({ ...f, medioPago: e.target.value }))}
                  placeholder="WebPay / Nequi / Transferencia…" className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Fecha</label>
                <input type="date" value={reciboForm.fecha} onChange={e => setReciboForm(f => ({ ...f, fecha: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">
                  {reciboDos ? <>Monto total (todos los recibos) <span className="text-red-500">*</span></> : 'Monto'}
                </label>
                <input type="number" min={0} value={reciboForm.monto} onChange={e => setReciboForm(f => ({ ...f, monto: e.target.value.replace(/[^0-9.]/g, '') }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
                {reciboDos && sumaReciboDobles != null && Number(reciboForm.monto) > 0 && Math.round(Number(reciboForm.monto)) !== Math.round(sumaReciboDobles) && (
                  <p className="mt-1 text-[11px] font-medium text-amber-700">No coincide con la suma leída ({fmtPesos(sumaReciboDobles)}).</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Referencia</label>
                <input type="text" value={reciboForm.referencia} onChange={e => setReciboForm(f => ({ ...f, referencia: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Banco</label>
                <input type="text" value={reciboForm.banco} onChange={e => setReciboForm(f => ({ ...f, banco: e.target.value }))}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm" />
              </div>
            </div>

            <p className="text-[11px] text-gray-400">La lectura es un apoyo — revisa los datos antes de guardar. Se guardan en el financiero del contrato y como recibo de inscripción del contrato.</p>

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 flex items-center justify-end gap-3 bg-white border-t border-gray-100">
              <button type="button" onClick={() => setReciboModal(null)} disabled={reciboGuardando} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" onClick={handleGuardarRecibo} disabled={reciboGuardando || reciboSubiendo || reciboLeyendo}
                className="px-4 py-2 text-sm font-medium text-white bg-teal-600 rounded-lg hover:bg-teal-700 disabled:opacity-50">{reciboGuardando ? 'Guardando…' : 'Guardar en financiero'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
