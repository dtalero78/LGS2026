'use client'

import { Fragment, useState, useEffect, useCallback, useRef } from 'react'
import { normalizeNumeroId } from '@/lib/numeroid-normalize';
import { useParams, useRouter } from 'next/navigation'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { ComercialPermission } from '@/types/permissions'
import { api, handleApiError } from '@/hooks/use-api'
import toast from 'react-hot-toast'
import {
  PencilIcon,
  CheckIcon,
  XMarkIcon,
  ArrowLeftIcon,
  UserIcon,
  UsersIcon,
  BanknotesIcon,
  DocumentTextIcon,
  PhoneIcon,
  EyeIcon,
  IdentificationIcon,
  CalendarIcon,
  ShieldCheckIcon,
  PaperClipIcon,
  CheckBadgeIcon,
} from '@heroicons/react/24/outline'
import { fillContractTemplate, type ConsentDisplay } from '@/lib/contract-template-filler'
import { isContratoPrueba } from '@/components/common/ContratoPruebaBadge'
import DocumentosReciboModal from '@/components/common/DocumentosReciboModal'
import CondicionesCanjeModal from '@/components/comercial/CondicionesCanjeModal'
import { estadoVisible, requisitosFaltantes, esSinEstado, REQUISITO_LABEL } from '@/lib/estado-aprobacion'
import DejarListoAprobacionModal, { type EstadoListo } from '@/components/comercial/DejarListoAprobacionModal'

// ── Field definitions ──

interface FieldDef {
  campo: string
  label: string
  tipo?: 'text' | 'select' | 'readonly' | 'date'
  opciones?: string[]
  soloTitular?: boolean
}

const CAMPOS_TITULAR: FieldDef[] = [
  { campo: 'contrato', label: 'Numero de Contrato', tipo: 'readonly' },
  { campo: 'primerNombre', label: 'Primer Nombre' },
  { campo: 'segundoNombre', label: 'Segundo Nombre' },
  { campo: 'primerApellido', label: 'Primer Apellido' },
  { campo: 'segundoApellido', label: 'Segundo Apellido' },
  { campo: 'numeroId', label: 'Numero de ID' },
  { campo: 'fechaNacimiento', label: 'Fecha de Nacimiento', tipo: 'date' },
  { campo: 'plataforma', label: 'Plataforma', tipo: 'select', opciones: ['Chile', 'Colombia', 'Ecuador', 'Peru', 'Mosaico', 'Internacional'] },
  { campo: 'domicilio', label: 'Domicilio' },
  { campo: 'ciudad', label: 'Ciudad' },
  { campo: 'celular', label: 'Celular' },
  { campo: 'telefono', label: 'Telefono' },
  { campo: 'email', label: 'Email' },
  { campo: 'ingresos', label: 'Ingresos' },
  { campo: 'empresa', label: 'Empresa' },
  { campo: 'cargo', label: 'Cargo' },
  { campo: 'genero', label: 'Genero', tipo: 'select', opciones: ['Masculino', 'Femenino', 'Otro'] },
  { campo: 'medioPago', label: 'Medio de Pago' },
  { campo: 'asesor', label: 'Asesor Comercial' },
]

const CAMPOS_REFERENCIAS: FieldDef[] = [
  { campo: 'referenciaUno', label: 'Referencia 1' },
  { campo: 'parentezcoRefUno', label: 'Parentesco Ref 1' },
  { campo: 'telefonoRefUno', label: 'Telefono Ref 1' },
  { campo: 'referenciaDos', label: 'Referencia 2' },
  { campo: 'parentezcoRefDos', label: 'Parentesco Ref 2' },
  { campo: 'telefonoRefDos', label: 'Telefono Ref 2' },
]

const CAMPOS_BENEFICIARIO: FieldDef[] = [
  { campo: 'primerNombre', label: 'Primer Nombre' },
  { campo: 'segundoNombre', label: 'Segundo Nombre' },
  { campo: 'primerApellido', label: 'Primer Apellido' },
  { campo: 'segundoApellido', label: 'Segundo Apellido' },
  { campo: 'numeroId', label: 'Numero de ID' },
  { campo: 'fechaNacimiento', label: 'Fecha de Nacimiento', tipo: 'date' },
  { campo: 'celular', label: 'Celular' },
  { campo: 'email', label: 'Email' },
]

const CAMPOS_FINANCIERO: FieldDef[] = [
  { campo: 'totalPlan', label: 'Total del Plan' },
  { campo: 'pagoInscripcion', label: 'Pago Inscripcion' },
  { campo: 'saldo', label: 'Saldo' },
  { campo: 'numeroCuotas', label: 'Numero de Cuotas' },
  { campo: 'valorCuota', label: 'Valor Cuota' },
  { campo: 'formaPago', label: 'Forma de Pago' },
  { campo: 'fechaPago', label: 'Fecha de Pago', tipo: 'date' },
  { campo: 'medioPago', label: 'Medio de Pago' },
  { campo: 'vigencia', label: 'Vigencia' },
]

// ── Helpers ──

function formatValue(value: any, tipo?: string): string {
  if (value === null || value === undefined || value === '') return '—'
  if (tipo === 'date' && typeof value === 'string') {
    try {
      const d = new Date(value)
      if (!isNaN(d.getTime())) {
        return d.toLocaleDateString('es-CO', { day: '2-digit', month: 'long', year: 'numeric' })
      }
    } catch { /* ignore */ }
  }
  return String(value)
}

function formatDateForInput(value: any): string {
  if (!value) return ''
  try {
    const d = new Date(value)
    if (!isNaN(d.getTime())) return d.toISOString().split('T')[0]
  } catch { /* ignore */ }
  return String(value)
}

function fullName(person: any): string {
  return [person?.primerNombre, person?.segundoNombre, person?.primerApellido, person?.segundoApellido]
    .filter(Boolean).join(' ')
}

// ── Components ──

function FieldDisplay({ field, value, editing, editValue, onEditChange }: {
  field: FieldDef
  value: any
  editing: boolean
  editValue: any
  onEditChange: (campo: string, val: any) => void
}) {
  if (!editing || field.tipo === 'readonly') {
    return (
      <div>
        <dt className="text-xs font-medium text-gray-500 uppercase tracking-wide">{field.label}</dt>
        <dd className="mt-1 text-sm text-gray-900">{formatValue(value, field.tipo)}</dd>
      </div>
    )
  }

  if (field.tipo === 'select' && field.opciones) {
    return (
      <div>
        <label className="text-xs font-medium text-gray-500 uppercase tracking-wide">{field.label}</label>
        <select
          value={editValue ?? ''}
          onChange={(e) => onEditChange(field.campo, e.target.value)}
          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-primary-500 focus:ring-primary-500 text-sm"
        >
          <option value="">Seleccionar...</option>
          {field.opciones.map((op) => (
            <option key={op} value={op}>{op}</option>
          ))}
        </select>
      </div>
    )
  }

  if (field.tipo === 'date') {
    return (
      <div>
        <label className="text-xs font-medium text-gray-500 uppercase tracking-wide">{field.label}</label>
        <input
          type="date"
          value={formatDateForInput(editValue)}
          onChange={(e) => onEditChange(field.campo, e.target.value)}
          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-primary-500 focus:ring-primary-500 text-sm"
        />
      </div>
    )
  }

  return (
    <div>
      <label className="text-xs font-medium text-gray-500 uppercase tracking-wide">{field.label}</label>
      <input
        type="text"
        value={editValue ?? ''}
        onChange={(e) => onEditChange(field.campo, e.target.value)}
        className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-primary-500 focus:ring-primary-500 text-sm"
      />
    </div>
  )
}

function SectionCard({ title, icon: Icon, color, children }: {
  title: string
  icon: React.ElementType
  color: string
  children: React.ReactNode
}) {
  return (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
      <div className={`px-4 py-3 ${color} flex items-center gap-2`}>
        <Icon className="h-5 w-5" />
        <h3 className="font-semibold text-sm">{title}</h3>
      </div>
      <div className="p-4">
        {children}
      </div>
    </div>
  )
}

/**
 * Panel de detalle del programa Kids de un beneficiario (curso + apoderado),
 * leído de KIDS_INSCRIPCIONES (adjuntado como `ben.kidsInscripcion` por el API).
 * Solo lectura — estos datos se editan en el proceso de contrato / app Kids.
 */
function KidsInscripcionPanel({ insc }: { insc: any }) {
  if (!insc) {
    return (
      <p className="mt-3 text-xs text-fuchsia-700/70 italic">
        Beneficiario Kids — sin detalle de inscripción registrado.
      </p>
    )
  }
  const apoderado = [insc.apoderado, insc.apoderadoApellidos].filter(Boolean).join(' ')
  const filas: { label: string; value: any }[] = [
    { label: 'Campaña', value: insc.campaign },
    { label: 'Tipo de curso', value: insc.tipoCurso },
    { label: 'Salón', value: insc.salonNombre },
    { label: 'Horario', value: insc.horario },
    { label: 'Apoderado', value: apoderado },
    { label: 'Documento apoderado', value: insc.apoderadoDoc },
    { label: 'Parentesco', value: insc.parentesco },
    { label: 'Teléfono apoderado', value: insc.apoderadoTelefono },
    { label: 'Correo apoderado', value: insc.apoderadoMail },
  ].filter(f => f.value != null && String(f.value).trim() !== '')

  return (
    <div className="mt-3 rounded-lg border border-fuchsia-200 bg-fuchsia-50 p-3">
      <p className="text-[11px] font-bold uppercase tracking-wide text-fuchsia-700 mb-2">
        🧒 Programa Kids
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        {filas.map(f => (
          <div key={f.label}>
            <dt className="text-[10px] uppercase tracking-wide text-fuchsia-700/70">{f.label}</dt>
            <dd className="text-sm text-gray-800 break-words">{String(f.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// ── Main Page ──

export default function ContratoDetailPage() {
  const params = useParams()
  const router = useRouter()
  const titularId = params.id as string

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const { isRole, hasPermission } = usePermissions()

  // Data
  const [titular, setTitular] = useState<any>(null)
  // Regla 2026-10-06: un contrato APROBADO solo lo edita SUPER_ADMIN (el servidor
  // también lo valida); el resto del staff solo edita contratos sin aprobar.
  const contratoAprobado = String(titular?.aprobacion || '').toUpperCase().startsWith('APROBAD')
  const puedeEditarContrato = !contratoAprobado || isRole('SUPER_ADMIN')
  const [beneficiarios, setBeneficiarios] = useState<any[]>([])
  const [financial, setFinancial] = useState<any>(null)
  const [asesorInfo, setAsesorInfo] = useState<{ nombre?: string; email?: string } | null>(null)

  // Edit state
  const [editTitular, setEditTitular] = useState<Record<string, any>>({})
  const [editBeneficiarios, setEditBeneficiarios] = useState<Record<string, Record<string, any>>>({})
  const [editFinancial, setEditFinancial] = useState<Record<string, any>>({})

  // Contract preview modal
  const [showContractModal, setShowContractModal] = useState(false)
  // Confirmación al cerrar el modal del contrato: recuerda firmar/enviar/imprimir
  const [showCloseConfirm, setShowCloseConfirm] = useState(false)
  const [contractHtml, setContractHtml] = useState('')
  const [loadingTemplate, setLoadingTemplate] = useState(false)

  // WhatsApp sending
  const [sendingWhatsApp, setSendingWhatsApp] = useState(false)
  const [whatsAppStatus, setWhatsAppStatus] = useState<'idle' | 'sent' | 'error'>('idle')

  // PDF sending
  const [sendingPdf, setSendingPdf] = useState(false)
  const [pdfStatus, setPdfStatus] = useState<'idle' | 'sent' | 'error'>('idle')

  // Documentación + Recibo de inscripción — modal unificado compartido
  // (mismo componente que /person/[id] y Matrículas)
  const [showDocReciboModal, setShowDocReciboModal] = useState(false)
  // Contrato de CANJE: ver / corregir sus condiciones (modal propio).
  const [showCondicionesCanje, setShowCondicionesCanje] = useState(false)

  // Consent status
  const [consentStatus, setConsentStatus] = useState<ConsentDisplay | null>(null)
  const [approvingConsent, setApprovingConsent] = useState(false)
  const [showAutoApproveModal, setShowAutoApproveModal] = useState(false)

  const loadConsentStatus = useCallback(async () => {
    try {
      const data = await api.get(`/api/consent/${titularId}/status`)
      setConsentStatus(data)
    } catch {
      // Consent status is optional — don't block the page
    }
  }, [titularId])

  const loadData = useCallback(async () => {
    try {
      setLoading(true)
      setError('')
      const data = await api.get(`/api/postgres/contracts/${titularId}`)
      setTitular(data.titular)
      setBeneficiarios(data.beneficiarios || [])
      setFinancial(data.financial || null)
      setAsesorInfo(data.asesorInfo || null)
    } catch (err: any) {
      setError(err.message || 'Error cargando contrato')
      handleApiError(err, 'Error cargando contrato')
    } finally {
      setLoading(false)
    }
  }, [titularId])

  // "Dejar listo para aprobación": lista de comprobación (incluye "PDF enviado" y la
  // última confirmación) — no bloquea la carga de la página.
  const [listo, setListo] = useState<EstadoListo | null>(null)
  const [showListo, setShowListo] = useState(false)
  const [reabrirListo, setReabrirListo] = useState(false)
  const loadListo = useCallback(async () => {
    try { setListo(await api.get(`/api/postgres/contracts/${titularId}/listo-aprobacion`)) } catch { /* opcional */ }
  }, [titularId])
  // Recarga silenciosa del titular (sin la pantalla de carga) tras firmar / subir / generar.
  const refrescarTitular = useCallback(async () => {
    try { const d = await api.get(`/api/postgres/contracts/${titularId}`); if (d?.titular) setTitular(d.titular) } catch { /* silencioso */ }
  }, [titularId])

  useEffect(() => {
    loadData()
    loadConsentStatus()
    loadListo()
  }, [loadData, loadConsentStatus, loadListo])

  // Refetch silencioso del titular al abrir la confirmación de cierre — el
  // indicador "PDF archivado en Drive" lee PEOPLE.driveFileId, que puede haber
  // cambiado (auto-archivado tras la firma OTP, Enviar PDF, regeneración).
  useEffect(() => {
    if (!showCloseConfirm) return
    ;(async () => {
      try {
        const d = await api.get(`/api/postgres/contracts/${titularId}`)
        if (d?.titular) setTitular(d.titular)
      } catch { /* silencioso — se muestra el dato en memoria */ }
    })()
  }, [showCloseConfirm, titularId])

  // Poll consent status — only after sending WhatsApp, stops after 10 min or when signed
  const [pollingActive, setPollingActive] = useState(false)
  const pollingStartRef = useRef<number>(0)
  const POLLING_TIMEOUT_MS = 5 * 60 * 1000 // 5 minutes

  useEffect(() => {
    if (!pollingActive || consentStatus?.hasConsent) {
      setPollingActive(false)
      return
    }
    const interval = setInterval(async () => {
      // Stop after 10 minutes
      if (Date.now() - pollingStartRef.current > POLLING_TIMEOUT_MS) {
        setPollingActive(false)
        return
      }
      try {
        const data = await api.get(`/api/consent/${titularId}/status`)
        if (data?.hasConsent) {
          setConsentStatus(data)
          setPollingActive(false)
          toast.success('El cliente ha firmado el consentimiento declarativo')
        }
      } catch { /* ignore polling errors */ }
    }, 15000)
    return () => clearInterval(interval)
  }, [titularId, pollingActive, consentStatus?.hasConsent])

  // Re-generate contract preview when consent status changes
  const templateCacheRef = useRef<string | null>(null)
  useEffect(() => {
    if (showContractModal && templateCacheRef.current && consentStatus?.hasConsent) {
      const filled = fillContractTemplate(
        templateCacheRef.current, titular, beneficiarios, financial,
        consentStatus || undefined, asesorInfo,
      )
      setContractHtml(filled)
    }
  }, [consentStatus, showContractModal, titular, beneficiarios, financial, asesorInfo])

  // Open contract preview modal
  const openContractPreview = async () => {
    if (!titular?.plataforma) {
      toast.error('El titular no tiene plataforma asignada')
      return
    }
    try {
      setLoadingTemplate(true)
      setShowContractModal(true)
      const data = await api.get(
        `/api/postgres/contracts/template?plataforma=${encodeURIComponent(titular.plataforma)}${(titular as any).tipoContrato ? `&tipoContrato=${encodeURIComponent((titular as any).tipoContrato)}` : ''}`
      )
      templateCacheRef.current = data.template
      const filled = fillContractTemplate(data.template, titular, beneficiarios, financial, consentStatus || undefined, asesorInfo)
      setContractHtml(filled)
    } catch (err) {
      handleApiError(err, 'Error cargando plantilla del contrato')
      setShowContractModal(false)
    } finally {
      setLoadingTemplate(false)
    }
  }

  // Send contract link via WhatsApp
  const sendContractWhatsApp = async () => {
    const celular = titular?.celular || titular?.telefono
    if (!celular) {
      toast.error('El titular no tiene numero de celular registrado')
      return
    }

    try {
      setSendingWhatsApp(true)
      setWhatsAppStatus('idle')

      // Build the contract URL - use the Wix contract page URL (same as original flow)
      const contractUrl = `https://lgs-plataforma.com/contrato/${titularId}`
      const nombre = titular?.primerNombre || ''

      const message =
        `Hola ${nombre}:\n\n` +
        `*¡Tu contrato con Let's Go Speak ya está listo!*\n\n` +
        `Para revisarlo y firmarlo sigue este enlace:\n\n` +
        `${contractUrl}\n\n` +
        `Si tienes alguna pregunta, no dudes en contactarnos.`

      await api.post('/api/wix/sendWhatsApp', {
        toNumber: celular,
        messageBody: message,
      })

      toast.success('Contrato enviado por WhatsApp')
      setWhatsAppStatus('sent')
      // Start polling for consent — customer may sign soon
      if (!consentStatus?.hasConsent) {
        pollingStartRef.current = Date.now()
        setPollingActive(true)
      }
    } catch (err) {
      handleApiError(err, 'Error enviando WhatsApp')
      setWhatsAppStatus('error')
    } finally {
      setSendingWhatsApp(false)
    }
  }

  // Send contract PDF via WhatsApp
  const sendContractPdf = async () => {
    try {
      setSendingPdf(true)
      setPdfStatus('idle')
      await api.post(`/api/contracts/${titularId}/send-pdf`, {})
      toast.success('PDF enviado por WhatsApp')
      setPdfStatus('sent')
    } catch (err) {
      handleApiError(err, 'Error enviando PDF')
      setPdfStatus('error')
    } finally {
      setSendingPdf(false)
    }
  }

  // Documentación + Recibo: el modal compartido (DocumentosReciboModal) maneja
  // internamente la carga/subida/borrado de documentos y del recibo (con su IA
  // y sus gates de permiso). Aquí solo abrimos/cerramos el modal.

  // Auto-approve consent — shows warning modal first
  const autoApproveConsent = () => setShowAutoApproveModal(true)

  const confirmAutoApprove = async () => {
    setShowAutoApproveModal(false)
    try {
      setApprovingConsent(true)
      await api.post(`/api/consent/${titularId}/auto-approve`)
      toast.success('Consentimiento aprobado automáticamente')
      await loadConsentStatus()
    } catch (err) {
      handleApiError(err, 'Error aprobando consentimiento')
    } finally {
      setApprovingConsent(false)
    }
  }

  // Enter edit mode
  const startEditing = () => {
    // Seed edit state with current values
    const titFields: Record<string, any> = {}
    for (const f of [...CAMPOS_TITULAR, ...CAMPOS_REFERENCIAS]) {
      if (f.tipo !== 'readonly') {
        titFields[f.campo] = titular?.[f.campo] ?? ''
      }
    }
    titFields['observacionesContrato'] = titular?.observacionesContrato ?? ''
    setEditTitular(titFields)

    const benEdits: Record<string, Record<string, any>> = {}
    for (const ben of beneficiarios) {
      const fields: Record<string, any> = {}
      for (const f of CAMPOS_BENEFICIARIO) {
        fields[f.campo] = ben[f.campo] ?? ''
      }
      benEdits[ben._id] = fields
    }
    setEditBeneficiarios(benEdits)

    if (financial) {
      const finFields: Record<string, any> = {}
      for (const f of CAMPOS_FINANCIERO) {
        finFields[f.campo] = financial[f.campo] ?? ''
      }
      setEditFinancial(finFields)
    }

    setEditing(true)
  }

  const cancelEditing = () => {
    setEditing(false)
    setEditTitular({})
    setEditBeneficiarios({})
    setEditFinancial({})
  }

  const saveChanges = async () => {
    try {
      setSaving(true)

      // Build changes (only send fields that actually changed)
      const titularChanges: Record<string, any> = {}
      for (const [key, val] of Object.entries(editTitular)) {
        const orig = titular?.[key]
        if (val !== (orig ?? '')) {
          titularChanges[key] = val === '' ? null : val
        }
      }

      const beneficiariosChanges: any[] = []
      for (const [benId, fields] of Object.entries(editBeneficiarios)) {
        const original = beneficiarios.find((b: any) => b._id === benId)
        if (!original) continue
        const changes: Record<string, any> = { _id: benId }
        let hasChanges = false
        for (const [key, val] of Object.entries(fields)) {
          if (val !== (original[key] ?? '')) {
            changes[key] = val === '' ? null : val
            hasChanges = true
          }
        }
        if (hasChanges) beneficiariosChanges.push(changes)
      }

      const financialChanges: Record<string, any> = {}
      if (financial) {
        for (const [key, val] of Object.entries(editFinancial)) {
          const orig = financial[key]
          if (val !== (orig ?? '')) {
            financialChanges[key] = val === '' ? null : val
          }
        }
      }

      const hasAnyChanges =
        Object.keys(titularChanges).length > 0 ||
        beneficiariosChanges.length > 0 ||
        Object.keys(financialChanges).length > 0

      if (!hasAnyChanges) {
        toast('No hay cambios para guardar')
        setEditing(false)
        return
      }

      await api.put(`/api/postgres/contracts/${titularId}`, {
        titular: Object.keys(titularChanges).length > 0 ? titularChanges : undefined,
        beneficiarios: beneficiariosChanges.length > 0 ? beneficiariosChanges : undefined,
        financial: Object.keys(financialChanges).length > 0 ? financialChanges : undefined,
      })

      toast.success('Contrato actualizado exitosamente')
      setEditing(false)
      await loadData()
    } catch (err) {
      handleApiError(err, 'Error guardando cambios')
    } finally {
      setSaving(false)
    }
  }

  // ── Render ──

  if (loading) {
    return (
      <DashboardLayout>
        <div className="max-w-6xl mx-auto animate-pulse">
          <div className="h-8 bg-gray-200 rounded w-1/3 mb-4" />
          <div className="h-4 bg-gray-200 rounded w-1/2 mb-8" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-64 bg-gray-100 rounded-lg" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    )
  }

  if (error || !titular) {
    return (
      <DashboardLayout>
        <div className="max-w-6xl mx-auto">
          <div className="bg-red-50 border border-red-200 rounded-lg p-6 text-center">
            <h2 className="text-lg font-semibold text-red-700 mb-2">Error cargando contrato</h2>
            <p className="text-red-600 mb-4">{error || 'No se encontro el titular'}</p>
            <button
              onClick={() => router.back()}
              className="inline-flex items-center gap-2 px-4 py-2 bg-red-100 text-red-700 rounded-md hover:bg-red-200"
            >
              <ArrowLeftIcon className="h-4 w-4" />
              Volver
            </button>
          </div>
        </div>
      </DashboardLayout>
    )
  }

  return (
    <DashboardLayout>
      <PermissionGuard permission={ComercialPermission.MODIFICAR_CONTRATO}>
        <div className="max-w-6xl mx-auto">
          {isContratoPrueba(titular.contrato) && (
            <div className="mb-4 rounded-md border border-orange-400 bg-orange-50 px-4 py-3 text-sm text-orange-900">
              🧪 <strong>Contrato de prueba ({titular.contrato}).</strong> Solo se puede <strong>ver, editar y adjuntar documentación</strong>. No aplican solicitar firma, enviar PDF, imprimir, autoaprobar ni aprobar.
            </div>
          )}
          {/* Header */}
          <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
                <DocumentTextIcon className="h-7 w-7 text-primary-600" />
                Contrato {titular.contrato || '—'}
              </h1>
              <p className="text-gray-500 mt-1">
                Titular: {fullName(titular)} &middot; {titular.numeroId}
              </p>
            </div>
            <div className="flex flex-wrap items-stretch justify-end gap-2">
              <button
                onClick={openContractPreview}
                disabled={loadingTemplate}
                title="Ver contrato, proceso de finalización con el titular, envío para firma y envío de PDF"
                className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-emerald-600 text-white rounded-md hover:bg-emerald-700 text-sm font-medium disabled:opacity-50"
              >
                <EyeIcon className="h-4 w-4 shrink-0" />
                {loadingTemplate ? 'Cargando...' : 'Ver Contrato'}
              </button>
              <button
                onClick={() => setShowDocReciboModal(true)}
                className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-md hover:bg-emerald-200 text-sm font-medium"
                title="Subir documentos y recibo de pago de la inscripción"
              >
                <PaperClipIcon className="h-4 w-4 shrink-0" />
                Documentación y recibo
              </button>
              {titular.tipoContrato === 'CANJE' && (
                <button
                  onClick={() => setShowCondicionesCanje(true)}
                  className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-fuchsia-600 text-white rounded-md hover:bg-fuchsia-700 text-sm font-medium"
                  title="Ver y corregir las condiciones del contrato de canje"
                >
                  🤝 Condiciones del canje
                </button>
              )}
              {!editing ? (
                puedeEditarContrato ? (
                  <button
                    onClick={startEditing}
                    title="Opción para corregir datos del contrato, con excepción de la información financiera"
                    className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-primary-600 text-white rounded-md hover:bg-primary-700 text-sm font-medium"
                  >
                    <PencilIcon className="h-4 w-4 shrink-0" />
                    Editar Contrato
                  </button>
                ) : (
                  <span
                    className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-gray-100 text-gray-500 rounded-md text-sm font-medium cursor-not-allowed"
                    title="Contrato aprobado: solo un Super Administrador puede modificarlo"
                  >
                    <PencilIcon className="h-4 w-4 shrink-0" />
                    Aprobado · solo Super Admin edita
                  </span>
                )
              ) : (
                <>
                  <button
                    onClick={cancelEditing}
                    disabled={saving}
                    className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 text-sm font-medium"
                  >
                    <XMarkIcon className="h-4 w-4 shrink-0" />
                    Cancelar
                  </button>
                  <button
                    onClick={saveChanges}
                    disabled={saving}
                    className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-green-600 text-white rounded-md hover:bg-green-700 text-sm font-medium disabled:opacity-50"
                  >
                    <CheckIcon className="h-4 w-4 shrink-0" />
                    {saving ? 'Guardando...' : 'Guardar Cambios'}
                  </button>
                </>
              )}
              {/* "Dejar listo para aprobación" (2026-11-27): sin estado abre la lista de
                  comprobación (DejarListoAprobacionModal); con cualquier otro estado es solo
                  una etiqueta — esos estados los gestiona Aprobación. El estado sigue siendo
                  el calculado (lib/estado-aprobacion); la confirmación solo queda en el Seguimiento. */}
              {(() => {
                if (!esSinEstado(titular.aprobacion)) {
                  const est = estadoVisible(titular.aprobacion, [])
                  const cls = est === 'Aprobado' ? 'text-green-800' : est === 'Pendiente Comercial' ? 'text-amber-800' : 'text-red-800'
                  return (
                    <span className="inline-flex flex-col items-center justify-center text-center leading-tight w-48 min-h-[3rem] px-2 text-sm" title="Estado de aprobación">
                      <span className={`inline-flex items-center gap-1.5 font-semibold ${cls}`}><CheckBadgeIcon className="h-4 w-4 shrink-0" />Estado: {est}</span>
                      <span className="text-[11px] text-gray-500">lo gestiona Aprobación</span>
                    </span>
                  )
                }
                // Faltantes: los de la regla + "Sin enviar" (solo se exige aquí).
                const falt = listo
                  ? listo.requisitos.filter(r => !r.ok).map(r => r.clave === 'ENVIADO' ? 'Sin enviar' : REQUISITO_LABEL[r.clave as keyof typeof REQUISITO_LABEL])
                  : requisitosFaltantes(titular).map(k => REQUISITO_LABEL[k])
                const confirmado = !!listo?.confirmacion && falt.length === 0
                const cls = falt.length ? 'bg-orange-100 text-orange-900 border-orange-400 hover:bg-orange-200'
                  : 'bg-sky-100 text-sky-900 border-sky-400 hover:bg-sky-200'
                return (
                  <button
                    type="button"
                    onClick={() => setShowListo(true)}
                    className={`inline-flex flex-col items-center justify-center text-center leading-tight w-48 min-h-[3rem] px-3 py-1.5 border rounded-md text-sm font-semibold ${cls}`}
                    title={falt.length ? 'Falta: ' + falt.join(', ') : 'Comprobar y confirmar'}
                  >
                    <span className="inline-flex items-center gap-1.5"><CheckBadgeIcon className="h-4 w-4 shrink-0" />{confirmado ? '✓ Listo para aprobación' : 'Dejar listo para aprobación'}</span>
                    {falt.length > 0 && <span className="text-[11px] font-normal">{falt.join(' · ')}</span>}
                    {confirmado && listo?.confirmacion && (
                      <span className="text-[11px] font-normal">Confirmado por {listo.confirmacion.por} el {new Date(listo.confirmacion.fecha).toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit' })}</span>
                    )}
                  </button>
                )
              })()}
              {!consentStatus?.hasConsent && !isContratoPrueba(titular.contrato) && (
                <PermissionGuard permission={ComercialPermission.APROBACION_AUTONOMA}>
                  <button
                    type="button"
                    onClick={autoApproveConsent}
                    disabled={approvingConsent}
                    title="Opción de Superadmin"
                    className="inline-flex items-center justify-center text-center leading-tight gap-2 w-48 min-h-[3rem] px-3 py-1.5 bg-red-600 text-white rounded-md hover:bg-red-700 text-sm font-medium disabled:opacity-50"
                  >
                    <ShieldCheckIcon className="h-4 w-4 shrink-0" />
                    {approvingConsent ? 'Aprobando...' : 'Auto-Aprobar Consentimiento'}
                  </button>
                </PermissionGuard>
              )}
            </div>
          </div>

          {/* Consent status banner */}
          {consentStatus?.hasConsent && consentStatus.consent && (
            <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <ShieldCheckIcon className="h-6 w-6 text-blue-600 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h3 className="text-sm font-bold text-blue-800 uppercase">
                    Consentimiento Declarativo Verificado
                    {consentStatus.consent.tipoAprobacion === 'AUTOMATICA' && (
                      <span className="ml-2 text-xs font-normal bg-blue-200 text-blue-700 px-2 py-0.5 rounded-full">
                        Aprobacion Automatica
                      </span>
                    )}
                  </h3>
                  <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs text-blue-700">
                    {consentStatus.consent.numeroDocumento && (
                      <div>
                        <span className="font-medium">Documento:</span>{' '}
                        {normalizeNumeroId(consentStatus.consent.numeroDocumento)}
                      </div>
                    )}
                    {consentStatus.consent.timestampAcceptacion && (
                      <div>
                        <span className="font-medium">Fecha:</span>{' '}
                        {new Date(consentStatus.consent.timestampAcceptacion).toLocaleString('es-CO')}
                      </div>
                    )}
                    {consentStatus.consent.celularValidado && (
                      <div>
                        <span className="font-medium">Celular:</span>{' '}
                        {consentStatus.consent.celularValidado}
                      </div>
                    )}
                    {consentStatus.hash && (
                      <div>
                        <span className="font-medium">Hash:</span>{' '}
                        {consentStatus.hash.substring(0, 16)}...
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Contract sections grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

            {/* Titular - Datos Personales */}
            <SectionCard
              title="Datos del Titular"
              icon={UserIcon}
              color="bg-blue-50 text-blue-800"
            >
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                {CAMPOS_TITULAR.map((field) => (
                  <FieldDisplay
                    key={field.campo}
                    field={field}
                    value={titular[field.campo]}
                    editing={editing}
                    editValue={editTitular[field.campo]}
                    onEditChange={(campo, val) => setEditTitular(prev => ({ ...prev, [campo]: val }))}
                  />
                ))}
              </dl>
            </SectionCard>

            {/* Referencias */}
            <SectionCard
              title="Referencias"
              icon={PhoneIcon}
              color="bg-purple-50 text-purple-800"
            >
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                {/* Una referencia por bloque: nombre | parentesco y, debajo, su teléfono
                    (la celda vacía junto al teléfono deja la Referencia 2 en su propia fila). */}
                {CAMPOS_REFERENCIAS.map((field) => (
                  <Fragment key={field.campo}>
                    <FieldDisplay
                      field={field}
                      value={titular[field.campo]}
                      editing={editing}
                      editValue={editTitular[field.campo]}
                      onEditChange={(campo, val) => setEditTitular(prev => ({ ...prev, [campo]: val }))}
                    />
                    {field.campo.startsWith('telefonoRef') && <div aria-hidden="true" />}
                  </Fragment>
                ))}
              </dl>
              {/* Observaciones */}
              <div className="mt-4 pt-4 border-t border-gray-100">
                <FieldDisplay
                  field={{ campo: 'observacionesContrato', label: 'Observaciones del Contrato' }}
                  value={titular.observacionesContrato}
                  editing={editing}
                  editValue={editTitular['observacionesContrato']}
                  onEditChange={(campo, val) => setEditTitular(prev => ({ ...prev, [campo]: val }))}
                />
              </div>
            </SectionCard>

            {/* Beneficiarios */}
            <SectionCard
              title={`Beneficiarios (${beneficiarios.length})`}
              icon={UsersIcon}
              color="bg-green-50 text-green-800"
            >
              {beneficiarios.length === 0 ? (
                <p className="text-sm text-gray-500 italic">No hay beneficiarios registrados</p>
              ) : (
                <div className="space-y-4">
                  {beneficiarios.map((ben: any, idx: number) => (
                    <div key={ben._id} className={idx > 0 ? 'pt-4 border-t border-gray-100' : ''}>
                      <p className="text-xs font-semibold text-green-700 mb-2 flex items-center gap-2">
                        <span>Beneficiario {idx + 1}: {fullName(ben)}</span>
                        {ben.kids && (
                          <span className="inline-block bg-fuchsia-100 text-fuchsia-700 text-[10px] font-bold px-2 py-0.5 rounded-full">
                            🧒 KIDS
                          </span>
                        )}
                      </p>
                      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                        {CAMPOS_BENEFICIARIO.map((field) => (
                          <FieldDisplay
                            key={`${ben._id}-${field.campo}`}
                            field={field}
                            value={ben[field.campo]}
                            editing={editing}
                            editValue={editBeneficiarios[ben._id]?.[field.campo]}
                            onEditChange={(campo, val) =>
                              setEditBeneficiarios(prev => ({
                                ...prev,
                                [ben._id]: { ...prev[ben._id], [campo]: val }
                              }))
                            }
                          />
                        ))}
                      </dl>
                      {ben.kids && <KidsInscripcionPanel insc={ben.kidsInscripcion} />}
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>

            {/* Financiero */}
            <SectionCard
              title="Informacion Financiera"
              icon={BanknotesIcon}
              color="bg-amber-50 text-amber-800"
            >
              {!financial ? (
                <p className="text-sm text-gray-500 italic">No hay datos financieros registrados</p>
              ) : (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                  {CAMPOS_FINANCIERO.map((field) => (
                    <FieldDisplay
                      key={field.campo}
                      field={field}
                      value={financial[field.campo]}
                      editing={editing}
                      editValue={editFinancial[field.campo]}
                      onEditChange={(campo, val) => setEditFinancial(prev => ({ ...prev, [campo]: val }))}
                    />
                  ))}
                </dl>
              )}
            </SectionCard>

          </div>

          {/* Contract info footer */}
          <div className="mt-6 bg-gray-50 rounded-lg border border-gray-200 p-4 text-xs text-gray-500">
            <div className="flex flex-wrap gap-4">
              {titular._createdDate && (
                <span className="flex items-center gap-1">
                  <CalendarIcon className="h-3.5 w-3.5" />
                  Creado: {new Date(titular._createdDate).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' })}
                </span>
              )}
              {titular._updatedDate && (
                <span className="flex items-center gap-1">
                  <CalendarIcon className="h-3.5 w-3.5" />
                  Actualizado: {new Date(titular._updatedDate).toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric' })}
                </span>
              )}
              <span className="flex items-center gap-1">
                <IdentificationIcon className="h-3.5 w-3.5" />
                ID: {titular._id}
              </span>
            </div>
          </div>

          {/* ── Contract Preview Modal ── */}
          {showContractModal && (
            <div className="fixed inset-0 z-50 overflow-y-auto">
              <div className="flex min-h-full items-start justify-center p-4 pt-10">
                {/* Backdrop — también pasa por la confirmación de cierre */}
                <div
                  className="fixed inset-0 bg-black/50 transition-opacity"
                  onClick={() => setShowCloseConfirm(true)}
                />

                {/* Modal panel */}
                <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-2xl">
                  {/* Modal header */}
                  <div className="sticky top-0 z-10 flex items-center justify-between px-6 py-4 bg-white border-b border-gray-200 rounded-t-xl">
                    <div>
                      <h2 className="text-lg font-bold text-gray-900">
                        Contrato {titular.contrato}
                      </h2>
                      <p className="text-sm text-gray-500">
                        Plataforma: {titular.plataforma} &middot; {fullName(titular)}
                      </p>
                    </div>
                    <button
                      type="button"
                      title="Cerrar"
                      onClick={() => setShowCloseConfirm(true)}
                      className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
                    >
                      <XMarkIcon className="h-6 w-6" />
                    </button>
                  </div>

                  {/* Modal body */}
                  <div className="px-8 py-6 max-h-[75vh] overflow-y-auto">
                    {loadingTemplate ? (
                      <div className="flex items-center justify-center py-20">
                        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary-600" />
                      </div>
                    ) : (
                      <div className="prose prose-sm max-w-none whitespace-pre-wrap font-serif text-gray-800 leading-relaxed text-justify">
                        {contractHtml}
                      </div>
                    )}
                  </div>

                  {/* Modal footer */}
                  <div className="sticky bottom-0 flex items-center justify-between px-6 py-4 bg-gray-50 border-t border-gray-200 rounded-b-xl">
                    {/* WhatsApp status */}
                    <div className="text-sm">
                      {whatsAppStatus === 'sent' && (
                        <span className="text-green-600 font-medium">Enviado por WhatsApp</span>
                      )}
                      {whatsAppStatus === 'error' && (
                        <span className="text-red-600 font-medium">Error al enviar</span>
                      )}
                      {pdfStatus === 'sent' && (
                        <span className="text-blue-600 font-medium">PDF enviado</span>
                      )}
                      {pdfStatus === 'error' && (
                        <span className="text-red-600 font-medium">Error al enviar PDF</span>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      {!isContratoPrueba(titular.contrato) && (<>
                      <button
                        onClick={sendContractWhatsApp}
                        disabled={sendingWhatsApp || !titular?.celular}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                        title={!titular?.celular ? 'El titular no tiene celular registrado' : ''}
                      >
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                        </svg>
                        {sendingWhatsApp ? 'Enviando...' : 'Solicitar firma'}
                      </button>
                      <button
                        onClick={sendContractPdf}
                        disabled={sendingPdf || !titular?.celular}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                        title={!titular?.celular ? 'El titular no tiene celular registrado' : 'Genera el PDF y lo envía por WhatsApp (~15s)'}
                      >
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                        </svg>
                        {sendingPdf ? 'Generando PDF...' : 'Enviar PDF'}
                      </button>
                      <button
                        onClick={() => {
                          if (typeof window !== 'undefined') {
                            const printWindow = window.open('', '_blank')
                            if (printWindow) {
                              printWindow.document.write(`
                                <html>
                                  <head>
                                    <title>Contrato ${titular.contrato}</title>
                                    <style>
                                      body { font-family: Georgia, serif; padding: 40px; line-height: 1.6; white-space: pre-wrap; font-size: 14px; color: #1a1a1a; }
                                      @media print { body { padding: 20px; } }
                                    </style>
                                  </head>
                                  <body>${contractHtml.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</body>
                                </html>
                              `)
                              printWindow.document.close()
                              printWindow.print()
                            }
                          }
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-yellow-400 text-gray-900 rounded-md hover:bg-yellow-500 text-sm font-medium"
                      >
                        Imprimir
                      </button>
                      </>)}
                      <button
                        onClick={() => setShowCloseConfirm(true)}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-purple-600 text-white rounded-md hover:bg-purple-700 text-sm font-medium"
                      >
                        Cerrar
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Confirmación al cerrar: recordar firmar / enviar / imprimir */}
              {showCloseConfirm && (
                <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-lg p-6 max-w-md w-full shadow-2xl max-h-[90vh] overflow-y-auto">
                    <h3 className="text-lg font-semibold text-gray-900 mb-2">¿Cerrar el contrato?</h3>
                    <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                      ⚠️ Asegúrese de que el contrato esté <b>firmado</b> y <b>enviado al usuario</b>, y si así lo requiere, <b>imprimirlo</b>.
                    </div>
                    <div className="mb-4 space-y-1.5 text-sm">
                      <p className="flex items-center gap-2">
                        {consentStatus?.hasConsent
                          ? <><span className="text-green-600 font-bold">✓</span> <span className="text-gray-700">Consentimiento firmado</span></>
                          : <><span className="text-red-500 font-bold">✗</span> <span className="text-gray-700">Consentimiento <b>sin firmar</b></span></>}
                      </p>
                      <p className="flex items-center gap-2">
                        {(titular?.driveFileId || pdfStatus === 'sent')
                          ? <><span className="text-green-600 font-bold">✓</span> <span className="text-gray-700">PDF del contrato archivado en el Drive</span></>
                          : <><span className="text-red-500 font-bold">✗</span> <span className="text-gray-700">PDF <b>no archivado</b> en el Drive — use &quot;Enviar PDF&quot;</span></>}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => setShowCloseConfirm(false)}
                        className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                      >
                        Volver
                      </button>
                      <button
                        onClick={() => { setShowCloseConfirm(false); setShowContractModal(false) }}
                        className="flex-1 bg-purple-600 text-white rounded-md px-4 py-2 text-sm font-medium hover:bg-purple-700"
                      >
                        Aceptar y cerrar
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Documentación y recibo — modal unificado compartido ── */}
        <DocumentosReciboModal
          open={showDocReciboModal}
          personId={titularId}
          grabacionesSoloSuperAdmin
          subtitulo={`${fullName(titular)} · Contrato ${titular.contrato || '—'}`}
          onClose={() => {
            setShowDocReciboModal(false)
            // Cambió documentación/recibo: se recarga y, si venía de "Dejar listo", se vuelve allí.
            refrescarTitular(); loadListo()
            if (reabrirListo) { setReabrirListo(false); setShowListo(true) }
          }}
        />

        {/* ── Dejar listo para aprobación ── */}
        {showListo && (
          <DejarListoAprobacionModal
            titularId={titularId}
            onClose={() => { setShowListo(false); loadListo() }}
            onCambio={() => { refrescarTitular(); loadConsentStatus(); loadListo() }}
            onAbrirDocumentos={() => { setShowListo(false); setReabrirListo(true); setShowDocReciboModal(true) }}
            onEnviarPdf={async () => { await sendContractPdf(); refrescarTitular(); loadListo() }}
            enviandoPdf={sendingPdf}
          />
        )}

        {/* ── Condiciones del canje (solo contratos CANJE) ── */}
        <CondicionesCanjeModal
          open={showCondicionesCanje}
          titularId={titularId}
          subtitulo={`${fullName(titular)} · Contrato ${titular.contrato || '—'}`}
          condiciones={titular.condicionesCanje}
          puedeEditar={hasPermission(ComercialPermission.CONTRATO_CANJE) && puedeEditarContrato}
          firmado={!!titular.hashConsentimiento}
          onClose={() => setShowCondicionesCanje(false)}
          onSaved={(c) => setTitular((t: any) => ({ ...t, condicionesCanje: c }))}
        />
      </PermissionGuard>

      {/* ── Auto-Aprobar Consentimiento — Modal de advertencia ── */}
      {showAutoApproveModal && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full overflow-hidden">
            {/* Header rojo */}
            <div className="bg-red-600 px-6 py-4 flex items-center gap-3">
              <div className="flex-shrink-0 bg-white bg-opacity-20 rounded-full p-2">
                <ShieldCheckIcon className="h-6 w-6 text-white" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white uppercase tracking-wide">⚠️ ADVERTENCIA</h2>
                <p className="text-red-100 text-sm">Acción restringida — Área de Tecnología</p>
              </div>
            </div>

            {/* Cuerpo */}
            <div className="px-6 py-5 space-y-4">
              <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-800 leading-relaxed">
                <p className="font-semibold mb-2">Este proceso es de uso exclusivo del Área de Tecnología.</p>
                <p>
                  La auto-aprobación de consentimiento omite la verificación OTP del cliente y genera
                  registros de auditoría que quedan grabados con su identificación, fecha, hora
                  y número de contrato.
                </p>
              </div>
              <p className="text-gray-700 text-sm">
                Para continuar, debe contar con autorización expresa del <strong>Área de Tecnología</strong>.
                Si no la tiene, haga clic en <strong>No, cancelar</strong>.
              </p>
              <p className="text-gray-500 text-xs">
                Contrato: <span className="font-mono font-semibold">{titular?.contrato || '—'}</span>
              </p>
            </div>

            {/* Acciones */}
            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowAutoApproveModal(false)}
                className="px-5 py-2 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-100 text-sm font-medium"
              >
                No, cancelar
              </button>
              <button
                type="button"
                onClick={confirmAutoApprove}
                className="px-5 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 text-sm font-semibold"
              >
                Sí, tengo autorización — Continuar
              </button>
            </div>
          </div>
        </div>
      )}
    </DashboardLayout>
  )
}
