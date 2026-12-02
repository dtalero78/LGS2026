'use client'

import { useEffect, useState, useCallback } from 'react'
import toast from 'react-hot-toast'
import { CheckBadgeIcon, TrashIcon, PlusIcon, DocumentTextIcon, PaperClipIcon, ArrowTopRightOnSquareIcon, ArrowUpTrayIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Person, FinancialData } from '@/types'
import { formatCurrency } from '@/lib/utils'
import { PermissionGuard } from '@/components/permissions'
import { PersonPermission } from '@/types/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { api, handleApiError } from '@/hooks/use-api'
import PagoTitularWizard from './PagoTitularWizard'
import { fechaBaseContrato as calcFechaBaseContrato } from '@/lib/cambio-contado'
import { calcularMora } from '@/lib/mora'
import { asignarPagos, montoDe } from '@/lib/cuotas-pagos'

interface PersonFinancialProps {
  person: Person
  financialData?: FinancialData
}

interface RecaudoUser {
  _id: string
  email: string
  nombre: string
  rol: string
  activo: boolean
}

const GESTOR_ROLES = ['RECAUDO_ASIST', 'RECAUDOS_JEFE']
// Roles que pueden aparecer en PAGOS_TITULARES.gestorRecaudo (cuota#0 = comercial; resto = recaudo)
const DISPLAY_ROLES = ['RECAUDO_ASIST', 'RECAUDOS_JEFE', 'COMERCIAL', 'SUPER_ADMIN', 'ADMIN']
const ROLE_LABEL: Record<string, string> = {
  RECAUDO_ASIST: 'Asistente',
  RECAUDOS_JEFE: 'Jefe',
  COMERCIAL: 'Comercial',
  SUPER_ADMIN: 'Admin',
  ADMIN: 'Admin',
}

export default function PersonFinancial({ person, financialData }: PersonFinancialProps) {
  const isTitular = person.tipoUsuario === 'TITULAR'

  // Gestor de recaudo state
  const [gestorRecaudoId, setGestorRecaudoId] = useState<string | null>(person.gestorRecaudo ?? null)
  // Marca manual "Opcional" — alimenta columna Opcional de /dashboard/recaudos/asignacion
  const [marcaOpcional, setMarcaOpcional] = useState<string | null>((person as any).marcaOpcional ?? null)
  const [togglingOpcional, setTogglingOpcional] = useState(false)
  // Modal de la marca Opcional: al MARCAR hay que elegir si es definitiva o
  // temporal (y hasta cuándo). Al quitarla no se pregunta nada.
  const [showOpcionalModal, setShowOpcionalModal] = useState(false)
  const [opcionalTipo, setOpcionalTipo] = useState<'definitivo' | 'temporal'>('definitivo')
  const [opcionalHasta, setOpcionalHasta] = useState('')
  const [marcaOpcionalHasta, setMarcaOpcionalHasta] = useState<string | null>((person as any).marcaOpcionalHasta ?? null)
  /** Sólo usuarios con rol RECAUDO_* (poblar dropdown del modal Asignar Ejecutivo) */
  const [recaudoUsers, setRecaudoUsers] = useState<RecaudoUser[]>([])
  /** Lista ampliada (incluye COMERCIAL/ADMIN) para resolver el _id de cualquier
   *  gestorRecaudo guardado en PAGOS_TITULARES.gestorRecaudo (cuota#0 = comercial) */
  const [displayUsers, setDisplayUsers] = useState<RecaudoUser[]>([])
  const [loadingUsers, setLoadingUsers] = useState(false)
  const [showAssignModal, setShowAssignModal] = useState(false)
  const [selectedUserId, setSelectedUserId] = useState<string>('')
  const [saving, setSaving] = useState(false)

  // Pagos del titular state
  const { hasPermission, isRole } = usePermissions()
  const canVerPagos = hasPermission(PersonPermission.PAGOS_VER)
  // SuperAdmin/Admin ve siempre las acciones (incluso sobre pagos validados),
  // resto de roles solo ve acciones sobre pagos pendientes.
  const isAdmin = isRole('SUPER_ADMIN' as any) || isRole('ADMIN' as any)
  // RECAUDO_ASIST: rol operativo de captura — sólo registra pagos e imprime
  // recibos. No valida (lo hace el JEFE / financiero) ni elimina pagos.
  const isRecaudoAsist = isRole('RECAUDO_ASIST' as any)
  const [pagos, setPagos] = useState<any[]>([])
  const [loadingPagos, setLoadingPagos] = useState(false)
  const [showWizard, setShowWizard] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; nombre: string } | null>(null)
  const [validateModal, setValidateModal] = useState<{ id: string; numCuota: number | null } | null>(null)
  const [facturaInput, setFacturaInput] = useState('')
  const [validating, setValidating] = useState(false)
  const canRegistrarPago = hasPermission(PersonPermission.PAGOS_REGISTRAR)
  const canRecibo = hasPermission(PersonPermission.PAGOS_RECIBO)
  // Modal de documentos adjuntos del pago (ver + adjuntar después de registrar)
  const [docsModal, setDocsModal] = useState<{ pago: any } | null>(null)
  const [uploadingDoc, setUploadingDoc] = useState(false)

  // Cambio Estado Cartera modal state
  const [showCarteraModal, setShowCarteraModal] = useState(false)
  const [carteraNuevoTipo, setCarteraNuevoTipo] = useState<string>('')
  const [carteraMotivo, setCarteraMotivo] = useState('')
  const [carteraConfirm, setCarteraConfirm] = useState(false)
  const [savingCartera, setSavingCartera] = useState(false)

  // Estado de Cuenta (genera PDF con clave = documento del titular)
  const [showEstadoCuenta, setShowEstadoCuenta] = useState(false)
  const [ecModo, setEcModo] = useState<'mes' | 'total'>('mes')
  const [ecMes, setEcMes] = useState<string>(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })
  const generarEstadoCuenta = () => {
    const qs = new URLSearchParams({ idPeople: person._id, modo: ecModo })
    if (ecModo === 'mes' && ecMes) qs.set('mes', ecMes)
    window.open(`/api/postgres/pagos-titulares/estado-cuenta?${qs.toString()}`, '_blank', 'noopener,noreferrer')
    setShowEstadoCuenta(false)
  }

  const loadPagos = useCallback(async () => {
    if (!isTitular) return
    setLoadingPagos(true)
    try {
      const data = await api.get<{ pagos: any[] }>(`/api/postgres/pagos-titulares?idPeople=${person._id}`)
      setPagos(data.pagos || [])
    } catch (err) {
      console.warn('[PersonFinancial] No se pudieron cargar pagos:', err)
    } finally {
      setLoadingPagos(false)
    }
  }, [isTitular, person._id])

  useEffect(() => {
    if (isTitular && canVerPagos) loadPagos()
  }, [isTitular, canVerPagos, loadPagos])

  // Adjuntar documentos a un pago ya registrado: sube a Spaces (reusa el
  // endpoint de contratos) y los agrega vía el endpoint dedicado de pagos.
  const handleAttachDocs = async (files: File[]) => {
    if (!docsModal || !files.length) return
    setUploadingDoc(true)
    try {
      const nuevos: any[] = []
      for (const file of files) {
        const fd = new FormData()
        fd.append('file', file)
        const res = await fetch(`/api/contracts/${person._id}/upload-url`, { method: 'POST', body: fd })
        const j = await res.json()
        if (!res.ok || !j?.publicUrl) throw new Error(j?.details || j?.error || `Error subiendo ${file.name}`)
        nuevos.push({ url: j.publicUrl, nombre: file.name, tipo: file.type, fechaSubida: new Date().toISOString() })
      }
      const data = await api.post<{ pago: any }>(
        `/api/postgres/pagos-titulares/${docsModal.pago._id}/documentos`,
        { documentos: nuevos }
      )
      toast.success(`${nuevos.length} documento(s) adjuntado(s)`)
      setDocsModal({ pago: data.pago })
      loadPagos()
    } catch (err: any) {
      toast.error(`No se pudo adjuntar: ${err?.message || ''}`)
    } finally {
      setUploadingDoc(false)
    }
  }

  // Eliminar un documento adjunto del pago (en caso de error). Quita la entrada
  // del array y borra el archivo de Spaces (best-effort en el backend).
  const handleDeleteDoc = async (url: string) => {
    if (!docsModal) return
    if (!window.confirm('¿Eliminar este documento del pago? Esta acción no se puede deshacer.')) return
    try {
      const res = await fetch(`/api/postgres/pagos-titulares/${docsModal.pago._id}/documentos`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      })
      const j = await res.json()
      if (!res.ok) throw new Error(j?.error || 'Error eliminando documento')
      toast.success('Documento eliminado')
      setDocsModal({ pago: j.pago })
      loadPagos()
    } catch (err: any) {
      toast.error(`No se pudo eliminar: ${err?.message || ''}`)
    }
  }

  const openDocsPicker = () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = 'image/jpeg,image/jpg,image/png,image/webp,image/heic,application/pdf'
    input.onchange = () => handleAttachDocs(Array.from(input.files || []))
    input.click()
  }

  const openValidarModal = (id: string, numCuota: number | null) => {
    setFacturaInput('')
    setValidateModal({ id, numCuota })
  }

  // YYYY-MM-DD en TZ local del navegador (evita corrimiento UTC al guardar fechas)
  const getLocalToday = () => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }

  const handleValidarPago = async () => {
    if (!validateModal) return
    const factura = facturaInput.trim()
    if (!factura) { toast.error('Número de factura requerido'); return }
    setValidating(true)
    try {
      await api.post(`/api/postgres/pagos-titulares/${validateModal.id}/validar`, {
        numeroFactura: factura,
        fechaValidacion: getLocalToday(),
      })
      toast.success('Pago validado')
      setValidateModal(null)
      setFacturaInput('')
      loadPagos()
    } catch (err) {
      handleApiError(err, 'Error al validar pago')
    } finally {
      setValidating(false)
    }
  }

  const handleGenerarRecibo = async (id: string) => {
    const tid = toast.loading('Generando recibo…')
    try {
      const data = await api.post<{ pdfUrl: string; numeroRecibo: string }>(
        `/api/postgres/pagos-titulares/${id}/recibo`, {}
      )
      toast.success(`Recibo ${data.numeroRecibo} generado`, { id: tid })
      if (data.pdfUrl) window.open(data.pdfUrl, '_blank', 'noopener,noreferrer')
      loadPagos()
    } catch (err) {
      toast.dismiss(tid)
      handleApiError(err, 'Error generando recibo')
    }
  }

  const handleDeletePago = async () => {
    if (!confirmDelete) return
    try {
      await api.delete(`/api/postgres/pagos-titulares/${confirmDelete.id}`)
      toast.success('Pago eliminado')
      setConfirmDelete(null)
      loadPagos()
    } catch (err) {
      handleApiError(err, 'Error al eliminar pago')
    }
  }

  const loadRecaudoUsers = useCallback(async () => {
    setLoadingUsers(true)
    try {
      // Carga ampliada (recaudo + comercial + admin) — para resolver nombre del gestor en cada pago
      const data = await api.get<{ users: RecaudoUser[] }>(
        `/api/postgres/users/by-role?roles=${DISPLAY_ROLES.join(',')}&activeOnly=true`
      )
      const allUsers = data.users || []
      setDisplayUsers(allUsers)
      // Subset para el dropdown de Asignar Ejecutivo (sólo roles de Recaudo)
      setRecaudoUsers(allUsers.filter(u => GESTOR_ROLES.includes(u.rol)))
    } catch (err) {
      console.warn('[PersonFinancial] No se pudieron cargar usuarios de recaudo:', err)
    } finally {
      setLoadingUsers(false)
    }
  }, [])

  // Load list once on mount (titulares only — otherwise the dropdown is irrelevant)
  useEffect(() => {
    if (isTitular) loadRecaudoUsers()
  }, [isTitular, loadRecaudoUsers])

  const currentGestor = recaudoUsers.find(u => u._id === gestorRecaudoId) || null

  // Asesor Comercial que creó el contrato. Prioridad: asesorCreadorContrato
  // (NOMBRE guardado al crear el contrato) → nombre resuelto desde el email
  // (PEOPLE.asesor vía displayUsers) → valor crudo (email).
  const asesorCreador = ((person as any).asesorCreadorContrato || '').toString().trim()
  const asesorRaw = ((person as any).asesor || '').toString().trim()
  const asesorUser = asesorRaw
    ? displayUsers.find(u => (u.email || '').toLowerCase() === asesorRaw.toLowerCase()) || null
    : null
  const asesorNombre = asesorCreador || asesorUser?.nombre || asesorRaw || ''

  const openAssignModal = () => {
    setSelectedUserId(gestorRecaudoId || '')
    setShowAssignModal(true)
  }

  const handleSaveGestor = async () => {
    setSaving(true)
    try {
      const payload = { gestorRecaudo: selectedUserId || null }
      await api.patch(`/api/postgres/people/${person._id}`, payload)
      setGestorRecaudoId(selectedUserId || null)
      setShowAssignModal(false)
      toast.success(selectedUserId ? 'Ejecutivo de Recaudos asignado' : 'Asignación removida')
    } catch (err) {
      handleApiError(err, 'Error al asignar gestor de recaudo')
    } finally {
      setSaving(false)
    }
  }

  // ─── Cambio Estado Cartera ─────────────────────────────────────────────
  const openCarteraModal = () => {
    setCarteraNuevoTipo('')
    setCarteraMotivo('')
    setCarteraConfirm(false)
    setShowCarteraModal(true)
  }

  /**
   * Click en el botón "Opcional".
   *   - Si ya está marcado  → lo quita directo (quitar no necesita decisión).
   *   - Si no está marcado  → abre el modal para elegir definitivo o temporal.
   */
  const handleToggleOpcional = () => {
    if (marcaOpcional === 'OPC') {
      aplicarOpcional(null, null)
      return
    }
    setOpcionalTipo('definitivo')
    setOpcionalHasta('')
    setShowOpcionalModal(true)
  }

  /** Escribe la marca. `hasta` con fecha = temporal; null = definitiva. */
  const aplicarOpcional = async (valor: 'OPC' | null, hasta: string | null) => {
    setTogglingOpcional(true)
    try {
      const data = await api.post<{ marcaOpcional: string | null; marcaOpcionalHasta: string | null; temporal: boolean }>(
        `/api/postgres/people/${person._id}/marca-opcional`,
        { valor, hasta },
      )
      setMarcaOpcional(data.marcaOpcional ?? null)
      setMarcaOpcionalHasta(data.marcaOpcionalHasta ?? null)
      setShowOpcionalModal(false)
      if (!data.marcaOpcional) {
        toast.success('Marca OPC removida')
      } else if (data.temporal) {
        toast.success(`Marcado como OPC hasta el ${fmtFechaCorta(data.marcaOpcionalHasta)}`)
      } else {
        toast.success('Marcado como OPC (definitivo)')
      }
    } catch (err) {
      handleApiError(err, 'Error al cambiar marca Opcional')
    } finally {
      setTogglingOpcional(false)
    }
  }

  /** 'YYYY-MM-DD' → 'DD/MM/AAAA' para los mensajes. */
  const fmtFechaCorta = (f: string | null) => {
    if (!f) return ''
    const [y, m, d] = f.slice(0, 10).split('-')
    return d && m && y ? `${d}/${m}/${y}` : f
  }

  const handleCambiarCartera = async () => {
    if (!carteraNuevoTipo || !carteraMotivo.trim() || !carteraConfirm) return
    setSavingCartera(true)
    try {
      await api.post(`/api/postgres/people/${person._id}/cambio-cartera`, {
        nuevoTipo: carteraNuevoTipo,
        motivo: carteraMotivo.trim(),
      })
      toast.success('Estado de cartera actualizado')
      setShowCarteraModal(false)
      loadPagos()   // recarga para refrescar el badge desde cuota#0
    } catch (err) {
      handleApiError(err, 'Error al cambiar estado de cartera')
    } finally {
      setSavingCartera(false)
    }
  }

  // ── Financial data parsing (existing logic, unchanged) ──────────────────
  let financial: any
  let paymentProgress: number

  if (financialData) {
    const data = financialData as any
    const parseCurrency = (value: string | number) => {
      if (!value) return 0
      if (typeof value === 'number') return value
      const cleaned = value.replace(/\./g, '').replace(',', '.')
      return parseFloat(cleaned) || 0
    }
    const cuotaInicialParsed = parseCurrency(data.pagoInscripcion)
    const numeroCuotas = parseInt(data.numeroCuotas) || 0
    const cuotasPagadas = parseInt(data.cuotasPagadas) || 0
    financial = {
      contrato: data.contrato || person.contrato,
      tarifa: parseCurrency(data.valorCuota),
      cuotas: numeroCuotas,
      cuotasPagadas,
      saldo: parseCurrency(data.saldo),
      fechaUltimoPago: data.fechaPago || '',
      totalPlan: parseCurrency(data.totalPlan),
      cuotaInicial: cuotaInicialParsed,
      formaPago: data.medioPago || data.formaPago || 'No especificado',
      // PEOPLE.plan es la fuente más confiable (los 2,033 titulares canónicos viven ahí).
      // FINANCIEROS.plan solo está poblado en ~34 contratos por desajuste legacy con
      // PEOPLE.contrato. Damos prioridad a person.plan y caemos a FINANCIEROS si falta.
      plan: (person as any)?.plan || data.plan || 'No disponible',
      inscripcionPagada: data.inscripcionPagada || 'No',
      montoTotal: parseCurrency(data.totalPlan),
      montoPendiente: parseCurrency(data.saldo),
      // Cuotas restantes = total de cuotas del contrato − cuotas validadas
      // (FINANCIEROS.cuotasPagadas se mantiene al día por syncFinancieroSaldo)
      cuotasRestantes: Math.max(0, numeroCuotas - cuotasPagadas),
    }
    const montoPagado = financial.montoTotal - financial.montoPendiente
    paymentProgress = financial.montoTotal > 0 ? (montoPagado / financial.montoTotal) * 100 : 0
  } else {
    financial = {
      contrato: person.contrato, tarifa: 350000, cuotas: 12, cuotasPagadas: 8,
      saldo: 1400000, fechaUltimoPago: '2024-08-15', estado: 'Al día',
    }
    paymentProgress = (financial.cuotasPagadas / financial.cuotas) * 100
  }
  // Suppress unused warning — paymentProgress is computed for parity with original
  void paymentProgress

  // PEOPLE.plan tiene prioridad sobre FINANCIEROS.plan (más confiable).
  // Se aplica POST if/else para cubrir también el caso sin financialData
  // (titulares sin fila en FINANCIEROS — caso TIARE NUÑEZ y similares).
  financial.plan = (person as any)?.plan || financial.plan || 'No disponible'

  // ── Derivados del listado de pagos para mostrar en "Información de Pagos" ──
  // Cuotas pagadas = cuotas COMPLETAS con los pagos validados (abonos sumados,
  // el descuento completa la cuota). Regla única: src/lib/cuotas-pagos.ts.
  const planCuotas = {
    inscripcion: montoDe((financialData as any)?.pagoInscripcion),
    valorCuota: montoDe((financialData as any)?.valorCuota),
    numeroCuotas: parseInt((financialData as any)?.numeroCuotas) || 0,
  }
  const cuotasPagadasReales = asignarPagos({
    ...planCuotas, pagos: pagos.filter((p: any) => p.validado === true),
  }).cuotasCompletas
  // Con todos los pagos registrados (validados o no): mora y "Abono parcial".
  const asigRegistrados = asignarPagos({ ...planCuotas, pagos })
  // Estado Cartera: leído del registro cuota #0 (donde se guarda el tipo de
  // cartera del contrato). Default 'normal' si no hay cuota #0.
  const cuotaCero: any = pagos.find((p: any) => Number(p.numCuota) === 0)
  const estadoCartera = String(cuotaCero?.tipoCartera || 'normal').toLowerCase()
  // Vocabulario canónico (mayo 2026): Normal/Prejuridico/UltimoPago/Penalidad.
  // Legacy: juridico/castigada se mantienen para lectura de datos históricos.
  const ESTADO_CARTERA_META: Record<string, { label: string; cls: string }> = {
    normal:      { label: 'Normal',       cls: 'bg-green-100 text-green-800' },
    prejuridico: { label: 'Prejurídico',  cls: 'bg-red-100 text-red-800' },
    ultimopago:  { label: 'Último Pago',  cls: 'bg-purple-100 text-purple-800' },
    penalidad:   { label: 'Penalidad',    cls: 'bg-orange-100 text-orange-800' },
    // Legacy — sólo render
    juridico:    { label: 'Jurídico (legacy)',   cls: 'bg-gray-200 text-gray-700' },
    castigada:   { label: 'Castigada (legacy)',  cls: 'bg-gray-200 text-gray-700' },
  }
  const estadoMeta = ESTADO_CARTERA_META[estadoCartera] || { label: estadoCartera, cls: 'bg-gray-100 text-gray-800' }

  // Corte de Pago: día del mes de FINANCIEROS.fechaPago (fecha del primer corte).
  const fechaCorteRaw = (financialData as any)?.fechaPago as string | undefined
  const diaCorte = fechaCorteRaw && !isNaN(new Date(fechaCorteRaw).getTime())
    ? new Date(fechaCorteRaw).getUTCDate()
    : null

  // Estado del pago del corte actual (badge junto a "Corte de Pago"):
  //   - Azul "En tiempo": el corte de este mes aún no pasa y la cuota no está pagada
  //   - Verde "Pagado":   la cuota del período actual ya está pagada (registrada) o saldo ≤ 0
  //   - Rojo "En mora":   el corte ya pasó y hay cuota(s) vencida(s) sin pagar
  // Regla compartida con el bloqueo de certificados y Recaudos › Usuarios en mora:
  // ver calcularMora() en src/lib/mora.ts.
  const corteEstado: { label: string; cls: string } | null = (() => {
    const mora = calcularMora({
      fechaPago: fechaCorteRaw,
      numeroCuotas: financial?.cuotas,
      cuotasRegistradas: asigRegistrados.cuotasCompletas,
      saldo: (financialData as any)?.saldo,
    })
    if (!mora) return null
    if (mora.estado === 'PAGADO') return { label: 'Pagado', cls: 'bg-green-100 text-green-800' }
    if (mora.estado === 'EN_TIEMPO') return { label: 'En tiempo', cls: 'bg-blue-100 text-blue-800' }
    return { label: 'En mora', cls: 'bg-red-100 text-red-800' }
  })()

  return (
    <div className="space-y-6">
      {/* Financial Summary — gateado por PERSON.FINANCIERA.RESUMEN_VER */}
      <PermissionGuard permission={PersonPermission.RESUMEN_FINANCIERO_VER}>
      <div>
        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <h3 className="text-lg font-medium text-gray-900">💳 Resumen Financiero del Titular</h3>
          {isTitular && (
            <div className="flex items-center gap-2 flex-wrap">
              <PermissionGuard permission={PersonPermission.ESTADO_CUENTA}>
                <button
                  type="button"
                  onClick={() => setShowEstadoCuenta(true)}
                  title="Generar Estado de Cuenta en PDF (protegido con el documento del titular)"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-600 text-white rounded-md hover:bg-indigo-700"
                >
                  📄 Estado de Cuenta
                </button>
              </PermissionGuard>
              <PermissionGuard permission={PersonPermission.ASIGNAR_GESTOR_RECAUDO}>
                <button
                  type="button"
                  onClick={openAssignModal}
                  disabled={loadingUsers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-purple-600 text-white rounded-md hover:bg-purple-700 disabled:opacity-50"
                >
                  💼 {currentGestor ? 'Reasignar Ejecutivo' : 'Asigna Ejecut. Recaudos'}
                </button>
              </PermissionGuard>
              <PermissionGuard permission={PersonPermission.CAMBIO_ESTADO_CARTERA}>
                <button
                  type="button"
                  onClick={openCarteraModal}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-orange-600 text-white rounded-md hover:bg-orange-700"
                >
                  🔄 Cambio Estado Cartera
                </button>
              </PermissionGuard>
              <PermissionGuard permission={PersonPermission.MARCAR_OPCIONAL}>
                <button
                  type="button"
                  onClick={handleToggleOpcional}
                  disabled={togglingOpcional}
                  title={marcaOpcional === 'OPC'
                    ? 'Quitar marca OPC (toggle)'
                    : 'Marcar como OPC para destacar en /dashboard/recaudos/asignacion'}
                  className={
                    `inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md disabled:opacity-50 ` +
                    (marcaOpcional === 'OPC'
                      ? 'bg-orange-100 text-orange-800 border border-orange-300 hover:bg-orange-200'
                      : 'bg-white text-orange-700 border border-orange-300 hover:bg-orange-50')
                  }
                >
                  {marcaOpcional === 'OPC'
                    ? (marcaOpcionalHasta ? `✓ Opcional · hasta ${fmtFechaCorta(marcaOpcionalHasta)}` : '✓ Opcional (OPC)')
                    : 'Opcional'}
                </button>
              </PermissionGuard>
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
          {/* Valor Plan — total contractual del programa */}
          <div className="bg-primary-50 border border-primary-200 rounded-lg p-4">
            <div className="text-sm font-medium text-primary-600">Valor Plan</div>
            <div className="text-2xl font-bold text-primary-900">
              {financialData ? formatCurrency(financial.totalPlan) : 'No disponible'}
            </div>
          </div>
          {/* Inscripción — valor pagado al firmar (cuota #0) */}
          <div className="bg-accent-50 border border-accent-200 rounded-lg p-4">
            <div className="text-sm font-medium text-accent-600">Inscripción</div>
            <div className="text-2xl font-bold text-accent-900">
              {financialData ? formatCurrency(financial.cuotaInicial) : 'No disponible'}
            </div>
          </div>
          {/* Saldo a la Firma — congelado: totalPlan − inscripción */}
          <div className="bg-warning-50 border border-warning-200 rounded-lg p-4">
            <div className="text-sm font-medium text-warning-600">Saldo a la Firma</div>
            <div className="text-2xl font-bold text-warning-900">
              {financialData
                ? formatCurrency(Math.max(0, (financial.totalPlan || 0) - (financial.cuotaInicial || 0)))
                : 'No disponible'}
            </div>
          </div>
          {/* Total Cuotas — número de cuotas pactado en el contrato */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="text-sm font-medium text-blue-600">Total Cuotas</div>
            <div className="text-2xl font-bold text-blue-900">
              {financialData ? (financial.cuotas || 0) : 'No disponible'}
            </div>
          </div>
          {/* Saldo a la Fecha — calculado: lo que queda debiendo HOY (FINANCIEROS.saldo,
              mantenido al día por syncFinancieroSaldo desde los pagos validados) */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4">
            <div className="text-sm font-medium text-emerald-600">Saldo a la Fecha</div>
            <div className="text-2xl font-bold text-emerald-900">
              {financialData ? formatCurrency(financial.saldo) : 'No disponible'}
            </div>
          </div>
        </div>
      </div>
      </PermissionGuard>

      {/* Payment Information — gateado por PERSON.FINANCIERA.INFO_PAGOS_VER */}
      <PermissionGuard permission={PersonPermission.INFO_PAGOS_VER}>
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">💰 Información de Pagos</h3>
        <div className="bg-white border border-gray-200 rounded-lg p-6">
          {/* Asesor Comercial · Ejecutivo de Recaudos · Estado Cartera · Corte de Pago
              Columnas proporcionales: más ancho a las de texto largo (Asesor,
              Ejecutivo, Corte) y menos al badge corto (Estado Cartera). */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[1.3fr_1.6fr_0.7fr_1.2fr] gap-6 mb-4 pb-4 border-b border-gray-200">
            {/* Asesor Comercial (only for TITULAR) */}
            {isTitular && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Asesor Comercial</label>
                {asesorNombre ? (
                  <span className="text-sm font-semibold text-gray-900">{asesorNombre}</span>
                ) : (
                  <p className="text-sm text-gray-400 italic">—</p>
                )}
              </div>
            )}

            {/* Ejecutivo de Recaudos (only for TITULAR) */}
            {isTitular && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Ejecutivo de Recaudos</label>
                {loadingUsers && !currentGestor ? (
                  <p className="text-sm text-gray-400 italic">Cargando…</p>
                ) : currentGestor ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-purple-100 text-purple-800">
                      {ROLE_LABEL[currentGestor.rol] || currentGestor.rol}
                    </span>
                    <span className="text-sm font-semibold text-gray-900">{currentGestor.nombre}</span>
                    <span className="text-xs text-gray-500">· {currentGestor.email}</span>
                  </div>
                ) : (
                  <p className="text-sm text-amber-700 italic">⚠️ Pendiente asignar Ejecutivo de Recaudos</p>
                )}
              </div>
            )}

            {/* Estado Cartera */}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Estado Cartera</label>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${estadoMeta.cls}`}>
                {estadoMeta.label}
              </span>
            </div>

            {/* Corte de Pago (FINANCIEROS.fechaPago — día del mes) + estado del período */}
            {isTitular && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Corte de Pago</label>
                {diaCorte ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-gray-900">
                      Día {diaCorte} de cada mes
                    </span>
                    {corteEstado && (
                      <span
                        title={
                          corteEstado.label === 'Pagado' ? 'Cuota del período actual pagada'
                          : corteEstado.label === 'En mora' ? 'El corte ya pasó y hay cuota(s) sin pagar'
                          : 'El corte de este mes aún no vence'
                        }
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${corteEstado.cls}`}
                      >
                        {corteEstado.label}
                      </span>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 italic">—</p>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div>
              <label className="block text-sm font-medium text-gray-700">Método de Pago</label>
              <p className="mt-1 text-sm text-gray-900">
                {financialData ? financial.formaPago : 'No disponible'}
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Tipo de Plan</label>
              <p className="mt-1 text-sm text-gray-900">
                {financialData ? financial.plan : 'No disponible'}
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Cuotas Pagadas</label>
              <p className="mt-1 text-sm text-gray-900 font-semibold">
                {cuotasPagadasReales}{financial.cuotas ? ` / ${financial.cuotas}` : ''}
              </p>
              {(() => {
                const parcial = asigRegistrados.cuotas.find(c => c.n > 0 && !c.completa && c.cubierto > 0.5)
                return parcial ? (
                  <p className="mt-0.5 text-xs text-amber-700">
                    Cuota {parcial.n}: abonado {formatCurrency(parcial.cubierto)}, faltan {formatCurrency(parcial.falta)}
                  </p>
                ) : null
              })()}
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Total del Plan</label>
              <p className="mt-1 text-sm text-gray-900">
                {financialData ? formatCurrency(financial.totalPlan) : 'No disponible'}
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Inscripción Pagada</label>
              <p className="mt-1 text-sm text-gray-900">
                {financialData && financial.cuotaInicial > 0
                  ? formatCurrency(financial.cuotaInicial)
                  : 'No disponible'}
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Valor Cuota</label>
              <p className="mt-1 text-sm text-gray-900 font-semibold">
                {financialData && financial.tarifa > 0
                  ? formatCurrency(financial.tarifa)
                  : 'No disponible'}
              </p>
            </div>
          </div>

        </div>
      </div>
      </PermissionGuard>

      {/* ── Pagos del Titular ─────────────────────────────────────────────── */}
      {isTitular && (
        <PermissionGuard permission={PersonPermission.PAGOS_VER}>
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-medium text-gray-900">📑 Pagos del Titular</h3>
              <PermissionGuard permission={PersonPermission.PAGOS_REGISTRAR}>
                <button
                  type="button"
                  onClick={() => setShowWizard(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-purple-600 text-white rounded-md hover:bg-purple-700"
                >
                  <PlusIcon className="h-4 w-4" /> Registrar Pago
                </button>
              </PermissionGuard>
            </div>

            <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
              {loadingPagos ? (
                <p className="p-6 text-sm text-gray-400 italic text-center">Cargando pagos…</p>
              ) : pagos.length === 0 ? (
                <p className="p-6 text-sm text-gray-400 italic text-center">No hay pagos registrados</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50 border-b border-gray-200">
                      <tr>
                        <th className="px-3 py-2 text-center font-medium text-gray-700"># Cuota</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Fecha</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Banco</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Gestor</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Realizado por</th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700">Valor Pagado</th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700">Descuento</th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700">Saldo</th>
                        <th className="px-3 py-2 text-center font-medium text-gray-700">Validado</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Fecha Validación</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700">Validado por</th>
                        <th className="px-3 py-2 text-left font-medium text-gray-700"># Factura</th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {(() => {
                        // Running balance por fila — saldo del contrato DESPUÉS
                        // de aplicar los pagos VALIDADOS hasta esta fila inclusive
                        // (orden cronológico por fechaPago + _createdDate).
                        // Coincide con la lógica de syncFinancieroSaldo (Opción 2).
                        const runningMap = new Map<string, number>()
                        if (financial?.totalPlan) {
                          const asc = [...pagos].sort((a: any, b: any) => {
                            const da = (a.fechaPago || '').slice(0, 10) + (a._createdDate || '')
                            const db = (b.fechaPago || '').slice(0, 10) + (b._createdDate || '')
                            return da.localeCompare(db)
                          })
                          let running = Number(financial.totalPlan) || 0
                          for (const pp of asc) {
                            if (pp.validado) {
                              const paid = (Number(pp.valorPagado) || 0) + (Number(pp.descuento) || 0)
                              running = Math.max(0, running - paid)
                            }
                            runningMap.set(pp._id, running)
                          }
                        }
                        return pagos.map((p: any) => {
                        const fechaPago = p.fechaPago
                          ? new Date(p.fechaPago).toLocaleDateString('es', { timeZone: 'UTC' })
                          : '—'
                        const fechaValidacion = p.fechaValidacion
                          ? new Date(p.fechaValidacion).toLocaleDateString('es', { timeZone: 'UTC' })
                          : '—'
                        // PAGOS_TITULARES.gestorRecaudo puede ser _id de USUARIOS_ROLES
                        // (comercial en cuota#0, recaudo en otras) o un email crudo de fallback
                        const gestor = displayUsers.find(u => u._id === p.gestorRecaudo)
                          || displayUsers.find(u => u.email === p.gestorRecaudo)
                        const gestorLabel = gestor ? gestor.nombre : (p.gestorRecaudo || '—')
                        // Saldo a mostrar: running balance si fue calculado (validado),
                        // sino conserva el saldo per-cuota almacenado para pagos pendientes
                        const saldoDisplay = runningMap.has(p._id)
                          ? runningMap.get(p._id)!
                          : (p.saldo != null ? Number(p.saldo) : null)
                        return (
                          <tr key={p._id} className="hover:bg-gray-50">
                            <td className="px-3 py-2 text-center text-gray-900 font-medium">
                              {p.numCuota ?? '—'}
                              {p.numPago != null && (
                                <span className="block text-[10px] font-normal text-gray-500 whitespace-nowrap">Pago N° {p.numPago}</span>
                              )}
                              {p.abono && (
                                <span className="block mt-0.5 mx-auto w-fit px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-800">
                                  Abono
                                </span>
                              )}
                              {/* Pago doble (retirado): las filas históricas se siguen
                                  marcando como adelanto para que se lean juntas. */}
                              {p.pagoDoble && (
                                <span className="block mt-0.5 mx-auto w-fit px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-100 text-indigo-800 whitespace-nowrap">
                                  Adelanto cuota
                                </span>
                              )}
                              {p.cambioContado && (
                                <span className="block mt-0.5 mx-auto w-fit px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-teal-100 text-teal-800">
                                  Contado
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-gray-900">{fechaPago}</td>
                            <td className="px-3 py-2 text-gray-700 text-xs">{p.banco || '—'}</td>
                            <td className="px-3 py-2 text-gray-700">
                              {gestor ? (
                                <div className="flex items-center gap-1.5">
                                  <span className="inline-flex px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-purple-100 text-purple-800">
                                    {ROLE_LABEL[gestor.rol] || gestor.rol}
                                  </span>
                                  <span className="text-xs">{gestor.nombre}</span>
                                </div>
                              ) : (
                                <span className="text-xs text-gray-400 italic">{gestorLabel}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-gray-700">
                              {p.realizadopor ? (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-100 text-teal-800">
                                  {p.realizadopor}
                                </span>
                              ) : (
                                <span className="text-xs text-gray-400">—</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right text-gray-900 font-medium">{p.valorPagado ? formatCurrency(p.valorPagado) : '—'}</td>
                            <td className="px-3 py-2 text-right text-gray-600">{p.descuento ? formatCurrency(p.descuento) : '—'}</td>
                            <td className="px-3 py-2 text-right text-amber-900 font-medium">{saldoDisplay != null ? formatCurrency(saldoDisplay) : '—'}</td>
                            <td className="px-3 py-2 text-center">
                              {p.validado ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                                  <CheckBadgeIcon className="h-3.5 w-3.5" /> Sí
                                </span>
                              ) : (
                                <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">
                                  No
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-gray-700 text-xs">{fechaValidacion}</td>
                            <td className="px-3 py-2 text-gray-700 text-xs" title={p.validadoPor || ''}>
                              {p.validadoPor ? p.validadoPor.split('@')[0] : '—'}
                            </td>
                            <td className="px-3 py-2 text-gray-700 text-xs">{p.numeroFactura || '—'}</td>
                            <td className="px-3 py-2 text-right">
                              <div className="flex items-center justify-end gap-1">
                                {/* Documentos: ver/adjuntar evidencia del pago (incluso ya validado) */}
                                <button
                                  type="button"
                                  onClick={() => setDocsModal({ pago: p })}
                                  title={`Documentos del pago${Array.isArray(p.documentosAdjuntos) && p.documentosAdjuntos.length ? ` (${p.documentosAdjuntos.length})` : ''}`}
                                  className="relative p-1 text-gray-500 hover:text-gray-800"
                                >
                                  <PaperClipIcon className="h-4 w-4" />
                                  {Array.isArray(p.documentosAdjuntos) && p.documentosAdjuntos.length > 0 && (
                                    <span className="absolute -top-1.5 -right-1.5 bg-indigo-600 text-white text-[9px] leading-none rounded-full px-1 py-0.5">
                                      {p.documentosAdjuntos.length}
                                    </span>
                                  )}
                                </button>
                                {/* Recibo: disponible apenas se registra el pago (NO requiere validado).
                                    Para RECAUDO_ASIST ésta es la única acción visible. */}
                                <PermissionGuard permission={PersonPermission.PAGOS_RECIBO}>
                                  <button
                                    type="button"
                                    onClick={() => handleGenerarRecibo(p._id)}
                                    title={p.numeroRecibo ? `Descargar recibo ${p.numeroRecibo}` : 'Generar recibo de pago'}
                                    className="p-1 text-indigo-600 hover:text-indigo-800"
                                  >
                                    <DocumentTextIcon className="h-4 w-4" />
                                  </button>
                                </PermissionGuard>
                                {/* Validar: visible si no está validado (cualquier rol con permiso),
                                    EXCEPTO RECAUDO_ASIST que sólo registra/imprime — la validación
                                    contable es responsabilidad del jefe/financiero. */}
                                {!p.validado && !isRecaudoAsist && (
                                  <PermissionGuard permission={PersonPermission.PAGOS_VALIDAR}>
                                    <button
                                      type="button"
                                      onClick={() => openValidarModal(p._id, p.numCuota ?? null)}
                                      title="Validar pago"
                                      className="p-1 text-green-600 hover:text-green-800"
                                    >
                                      <CheckBadgeIcon className="h-4 w-4" />
                                    </button>
                                  </PermissionGuard>
                                )}
                                {/* Eliminar: visible para pagos pendientes (cualquier rol con permiso)
                                    o siempre para SuperAdmin/Admin (pueden borrar validados también).
                                    RECAUDO_ASIST nunca puede borrar, ni siquiera pagos pendientes que
                                    él mismo registró. */}
                                {(!p.validado || isAdmin) && !isRecaudoAsist && (
                                  <PermissionGuard permission={PersonPermission.PAGOS_ELIMINAR}>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDelete({ id: p._id, nombre: `cuota ${p.numCuota ?? ''}${p.validado ? ' (validado)' : ''}` })}
                                      title={p.validado ? 'Eliminar pago validado (acción de admin)' : 'Eliminar pago'}
                                      className="p-1 text-red-500 hover:text-red-700"
                                    >
                                      <TrashIcon className="h-4 w-4" />
                                    </button>
                                  </PermissionGuard>
                                )}
                              </div>
                            </td>
                          </tr>
                        )
                      })
                      })()}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </PermissionGuard>
      )}

      {/* ── Wizard Registrar Pago ──────────────────────────────────────────── */}
      {showWizard && (
        <PagoTitularWizard
          isOpen={showWizard}
          onClose={() => setShowWizard(false)}
          titular={{
            _id: person._id,
            numeroId: person.numeroId,
            contrato: person.contrato,
            plataforma: person.plataforma,
            gestorRecaudo: gestorRecaudoId,
            primerNombre: person.primerNombre,
            primerApellido: person.primerApellido,
            plan: (person as any).plan ?? null,
          }}
          fechaBaseContrato={calcFechaBaseContrato(person as any)}
          // Las fechas sueltas son SOLO para el desglose del modal (mostrar de
          // dónde salen los días); la base del cálculo es la creación del contrato.
          fechasContrato={{
            creacion: (person as any)._createdDate ?? null,
            aprobacion: (person as any).fechaIngreso ?? null,
            contrato: (person as any).inicioContrato ?? (person as any).fechaContrato ?? null,
          }}
          gestorLabel={currentGestor ? `${currentGestor.nombre} · ${ROLE_LABEL[currentGestor.rol] || currentGestor.rol}` : null}
          existingPagos={pagos}
          // "Saldo a la Fecha" del wizard = FINANCIEROS.saldo dinámico
          // (lo que queda debiendo HOY, ya mantenido por syncFinancieroSaldo).
          // El wizard lo usa para mostrar el campo read-only y computar
          // "Saldo después de pago" en vivo.
          saldoActual={Number(financial?.saldo ?? 0)}
          onCreated={loadPagos}
        />
      )}

      {/* ── Validar Pago (captura # Factura) ───────────────────────────────── */}
      {validateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900">✅ Validar Pago</h3>
            <p className="text-sm text-gray-600">
              Confirma la validación del pago{validateModal.numCuota != null ? ` (cuota ${validateModal.numCuota})` : ''}.
              Ingresa el <strong>número de factura</strong>; la fecha de validación quedará registrada como hoy.
            </p>
            <div>
              <label htmlFor="factura-input" className="block text-sm font-medium text-gray-700 mb-1">
                # Factura <span className="text-red-500">*</span>
              </label>
              <input
                id="factura-input"
                type="text"
                value={facturaInput}
                onChange={e => setFacturaInput(e.target.value.replace(/[^A-Za-z0-9\-]/g, ''))}
                autoFocus
                placeholder="Alfanumérico"
                className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500"
              />
            </div>
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
              ⚠️ Una vez validado, el pago no se puede editar ni eliminar.
            </p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => { setValidateModal(null); setFacturaInput('') }}
                disabled={validating}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleValidarPago}
                disabled={validating || !facturaInput.trim()}
                className="px-4 py-2 text-sm font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50"
              >
                {validating ? 'Validando…' : 'Validar Pago'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirm Delete Pago ────────────────────────────────────────────── */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900">⚠️ Eliminar Pago</h3>
            <p className="text-sm text-gray-600">
              ¿Confirmas eliminar este pago ({confirmDelete.nombre})? Esta acción es irreversible.
            </p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDeletePago}
                className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700"
              >
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Documentos del Pago (ver + adjuntar, incluso ya validado) ──────── */}
      {docsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <PaperClipIcon className="h-5 w-5 text-gray-500" />
                Documentos del pago{docsModal.pago.numCuota != null ? ` · cuota ${docsModal.pago.numCuota}` : ''}
              </h3>
              <button type="button" onClick={() => setDocsModal(null)} title="Cerrar" className="text-gray-400 hover:text-gray-600">
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            {Array.isArray(docsModal.pago.documentosAdjuntos) && docsModal.pago.documentosAdjuntos.length > 0 ? (
              <ul className="space-y-3">
                {docsModal.pago.documentosAdjuntos.map((d: any, i: number) => {
                  const isImg = (d.tipo || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|gif)$/i.test(d.url || '')
                  return (
                    <li key={i} className="border border-gray-200 rounded-lg p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">{d.nombre || `Documento ${i + 1}`}</p>
                          <p className="text-[11px] text-gray-500">{d.tipo || 'archivo'}{d.fechaSubida ? ` · ${new Date(d.fechaSubida).toLocaleDateString('es')}` : ''}</p>
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5">
                          <a href={d.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded hover:bg-blue-700">
                            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" /> Abrir
                          </a>
                          {canRegistrarPago && (
                            <button
                              type="button"
                              onClick={() => handleDeleteDoc(d.url)}
                              title="Eliminar documento"
                              className="inline-flex items-center px-2 py-1 text-xs font-medium text-red-600 bg-red-50 rounded hover:bg-red-100"
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {isImg && (
                        <a href={d.url} target="_blank" rel="noopener noreferrer" className="block mt-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={d.url} alt={d.nombre || 'documento'} className="max-h-40 rounded border border-gray-100 object-contain" />
                        </a>
                      )}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="text-sm text-gray-400 italic">Este pago no tiene documentos adjuntos.</p>
            )}

            {canRegistrarPago && (
              <div className="border-t border-gray-100 pt-3">
                <button
                  type="button"
                  disabled={uploadingDoc}
                  onClick={openDocsPicker}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50"
                >
                  <ArrowUpTrayIcon className="h-4 w-4" /> {uploadingDoc ? 'Subiendo…' : 'Adjuntar documentos'}
                </button>
                <p className="text-[11px] text-gray-400 mt-1">JPG, PNG, WEBP, HEIC o PDF (máx 20MB c/u). Permitido incluso en pagos validados.</p>
              </div>
            )}

            <div className="flex items-center justify-between pt-1 border-t border-gray-100">
              {canRecibo ? (
                <button
                  type="button"
                  onClick={() => handleGenerarRecibo(docsModal.pago._id)}
                  title={docsModal.pago.numeroRecibo ? `Descargar recibo ${docsModal.pago.numeroRecibo}` : 'Generar e imprimir recibo de pago'}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700 mt-3"
                >
                  <DocumentTextIcon className="h-4 w-4" /> Imprimir recibo
                </button>
              ) : <span />}
              <button type="button" onClick={() => setDocsModal(null)} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 mt-3">
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Cambio Estado Cartera ──────────────────────────────────── */}
      {showCarteraModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900">🔄 Cambio Estado Cartera</h3>

            {/* Warning */}
            <div className="bg-amber-50 border border-amber-200 rounded p-3 text-xs text-amber-900">
              ⚠️ Esta acción cambia el tipo de cartera del titular y queda registrada
              en el log de auditoría con tu usuario, fecha y motivo. <strong>El cambio es
              inmediato</strong> — afecta visualización en /dashboard/recaudos y reportes.
            </div>

            <div>
              <p className="text-xs text-gray-500 mb-1">Estado actual</p>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${estadoMeta.cls}`}>
                {estadoMeta.label}
              </span>
            </div>

            <div>
              <label htmlFor="cartera-nuevo-tipo" className="block text-sm font-medium text-gray-700 mb-1">
                Nuevo Estado <span className="text-red-500">*</span>
              </label>
              <select
                id="cartera-nuevo-tipo"
                value={carteraNuevoTipo}
                onChange={e => setCarteraNuevoTipo(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-orange-500 focus:border-orange-500"
              >
                <option value="">— Selecciona —</option>
                <option value="normal">Normal</option>
                <option value="prejuridico">Prejurídico</option>
                <option value="ultimopago">Último Pago</option>
                <option value="penalidad">Penalidad</option>
              </select>
            </div>

            <div>
              <label htmlFor="cartera-motivo" className="block text-sm font-medium text-gray-700 mb-1">
                Motivo <span className="text-red-500">*</span>
              </label>
              <textarea
                id="cartera-motivo"
                rows={3}
                value={carteraMotivo}
                onChange={e => setCarteraMotivo(e.target.value)}
                placeholder="Ej: titular no atiende llamadas hace 30 días — escalar a Prejurídico"
                className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-orange-500 focus:border-orange-500"
              />
              <p className="text-xs text-gray-500 mt-1">
                El motivo queda guardado en el log de auditoría y no se puede editar después.
              </p>
            </div>

            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={carteraConfirm}
                onChange={e => setCarteraConfirm(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-orange-600 focus:ring-orange-500"
              />
              <span className="text-sm text-gray-800">
                Confirmo el cambio de estado de cartera para este titular
              </span>
            </label>

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCarteraModal(false)}
                disabled={savingCartera}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleCambiarCartera}
                disabled={savingCartera || !carteraNuevoTipo || !carteraMotivo.trim() || !carteraConfirm}
                className="px-4 py-2 text-sm font-semibold text-white bg-orange-600 rounded-lg hover:bg-orange-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {savingCartera && (
                  <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                )}
                {savingCartera ? 'Guardando…' : 'Confirmar Cambio'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Asignar Ejecutivo de Recaudos ──────────────────────────── */}
      {showAssignModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900">💼 Asignar Ejecutivo de Recaudos</h3>
            <p className="text-sm text-gray-500">
              Selecciona un usuario con rol Recaudo (Asistente o Jefe). Solo se muestran usuarios activos.
            </p>

            <div>
              <label htmlFor="gestor-recaudo-select" className="block text-sm font-medium text-gray-700 mb-1">
                Ejecutivo
              </label>
              <select
                id="gestor-recaudo-select"
                value={selectedUserId}
                onChange={e => setSelectedUserId(e.target.value)}
                title="Selecciona el ejecutivo de recaudos a asignar"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-purple-500 focus:border-purple-500"
              >
                <option value="">— Sin asignar —</option>
                {recaudoUsers.map(u => (
                  <option key={u._id} value={u._id}>
                    {u.nombre} · {ROLE_LABEL[u.rol] || u.rol}
                  </option>
                ))}
              </select>
              {recaudoUsers.length === 0 && !loadingUsers && (
                <p className="text-xs text-amber-700 mt-1">No hay usuarios activos con rol Recaudo</p>
              )}
            </div>

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowAssignModal(false)}
                disabled={saving}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveGestor}
                disabled={saving}
                className="px-4 py-2 text-sm font-medium text-white bg-purple-600 rounded-lg hover:bg-purple-700 disabled:opacity-50"
              >
                {saving ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: marca Opcional (definitiva o temporal) ─────────────────── */}
      {showOpcionalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md p-5 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-1">Marcar como Opcional</h3>
            <p className="text-sm text-gray-500 mb-4">
              El titular quedará destacado con <strong>OPC</strong> en la vista de Recaudos.
            </p>

            <div className="space-y-2 mb-4">
              <label className={'flex items-start gap-2 p-3 rounded-lg border cursor-pointer ' +
                (opcionalTipo === 'definitivo' ? 'border-amber-400 bg-amber-50' : 'border-gray-200')}>
                <input
                  type="radio"
                  name="opcionalTipo"
                  checked={opcionalTipo === 'definitivo'}
                  onChange={() => setOpcionalTipo('definitivo')}
                  className="mt-1"
                />
                <span className="text-sm">
                  <span className="font-semibold text-gray-900">Definitivo</span>
                  <span className="block text-gray-600">
                    La marca queda puesta hasta que alguien la quite a mano.
                  </span>
                </span>
              </label>

              <label className={'flex items-start gap-2 p-3 rounded-lg border cursor-pointer ' +
                (opcionalTipo === 'temporal' ? 'border-amber-400 bg-amber-50' : 'border-gray-200')}>
                <input
                  type="radio"
                  name="opcionalTipo"
                  checked={opcionalTipo === 'temporal'}
                  onChange={() => setOpcionalTipo('temporal')}
                  className="mt-1"
                />
                <span className="text-sm">
                  <span className="font-semibold text-gray-900">Temporal</span>
                  <span className="block text-gray-600">
                    Vence en la fecha que elijas y <strong>vuelve sola</strong> al estado anterior.
                  </span>
                </span>
              </label>
            </div>

            {opcionalTipo === 'temporal' && (
              <label className="block mb-4">
                <span className="block text-sm font-medium text-gray-700 mb-1">Vigente hasta *</span>
                <input
                  type="date"
                  value={opcionalHasta}
                  min={new Date().toISOString().slice(0, 10)}
                  onChange={e => setOpcionalHasta(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
                />
                <span className="block text-xs text-gray-500 mt-1">
                  Ese día la marca sigue vigente; se retira al día siguiente.
                </span>
              </label>
            )}

            <div className="sticky bottom-0 -mx-5 -mb-5 px-5 py-4 bg-white border-t border-gray-100 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowOpcionalModal(false)}
                disabled={togglingOpcional}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => aplicarOpcional('OPC', opcionalTipo === 'temporal' ? opcionalHasta : null)}
                disabled={togglingOpcional || (opcionalTipo === 'temporal' && !opcionalHasta)}
                className="px-5 py-2 text-sm font-semibold text-white bg-amber-600 rounded-lg hover:bg-amber-700 disabled:opacity-50"
              >
                {togglingOpcional ? 'Guardando…' : 'Marcar como OPC'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Estado de Cuenta (elige Mes o Total → genera PDF con clave) ── */}
      {showEstadoCuenta && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900">📄 Estado de Cuenta</h3>
            <p className="text-sm text-gray-500">
              Genera el estado de cuenta del titular en PDF. El archivo sale
              <strong> protegido con contraseña</strong>: la clave para abrirlo es el
              <strong> número de documento del titular</strong>.
            </p>

            <div className="space-y-2">
              <label className={'flex items-start gap-2 p-3 rounded-lg border cursor-pointer ' +
                (ecModo === 'mes' ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200')}>
                <input type="radio" name="ecModo" checked={ecModo === 'mes'} onChange={() => setEcModo('mes')} className="mt-1" />
                <span className="text-sm">
                  <span className="font-semibold text-gray-900">Por mes</span>
                  <span className="block text-gray-600">Movimientos del mes elegido + próximo pago y último pago.</span>
                </span>
              </label>
              <label className={'flex items-start gap-2 p-3 rounded-lg border cursor-pointer ' +
                (ecModo === 'total' ? 'border-indigo-400 bg-indigo-50' : 'border-gray-200')}>
                <input type="radio" name="ecModo" checked={ecModo === 'total'} onChange={() => setEcModo('total')} className="mt-1" />
                <span className="text-sm">
                  <span className="font-semibold text-gray-900">Total (consolidado)</span>
                  <span className="block text-gray-600">Todos los movimientos del contrato (inscripción + todas las cuotas).</span>
                </span>
              </label>
            </div>

            {ecModo === 'mes' && (
              <label className="block">
                <span className="block text-sm font-medium text-gray-700 mb-1">Mes *</span>
                <input
                  type="month"
                  value={ecMes}
                  onChange={e => setEcMes(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
              </label>
            )}

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowEstadoCuenta(false)}
                className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={generarEstadoCuenta}
                disabled={ecModo === 'mes' && !ecMes}
                className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
              >
                Generar PDF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
