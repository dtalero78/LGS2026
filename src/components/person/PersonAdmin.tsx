'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Person, Beneficiary } from '@/types'
import { formatDate } from '@/lib/utils'
import { UserPlusIcon } from '@heroicons/react/24/outline'
import { CheckCircleIcon } from '@heroicons/react/24/solid'
import { PermissionGuard } from '@/components/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { PersonPermission } from '@/types/permissions'
import { COUNTRY_CODES } from '@/lib/country-codes'
import { isContratoPrueba } from '@/components/common/ContratoPruebaBadge'
import KidsBeneficiarioModal, { KidsData } from '@/components/comercial/KidsBeneficiarioModal'
import ComentarioEstadoModal from '@/components/common/ComentarioEstadoModal'
import CambioContratoModal, { type CambioContrato } from '@/components/common/CambioContratoModal'
import { exigeComentarioEstado, comentarioValido, MIN_COMENTARIO_ESTADO } from '@/lib/comentario-aprobacion'
import { OPCIONES_ESTADO, PENDIENTE_COMERCIAL, LISTO_APROBACION, REQUISITO_LABEL, requisitosFaltantes, estadoVisible } from '@/lib/estado-aprobacion'

interface PersonAdminProps {
  person: Person
  beneficiaries: Beneficiary[]
}

// Plataformas activas (solo para dropdown Plataforma)
const PREFIJOS_PAISES = [
  { pais: "Chile", prefijo: "+56" },
  { pais: "Colombia", prefijo: "+57" },
  { pais: "Ecuador", prefijo: "+593" },
  { pais: "Perú", prefijo: "+51" },
]

// Indicativos telefónicos (selector de celular) — catálogo completo compartido.
const PREFIJOS_CELULAR = COUNTRY_CODES

/** Resultado de la matrícula en KIDS al aprobar un beneficiario Kids (para alert/resumen). */
/**
 * Ya NO muestra la contraseña inicial: desde 2026-10-10 KIDS manda al apoderado
 * el enlace donde el niño elige SU clave y agenda su Welcome, así que la inicial
 * deja de servir en cuanto crea su perfil.
 */
function mensajeKids(d: { kidsErrores?: string[]; kidsCredenciales?: { nombre: string; username: string | null; perfilEnviado?: boolean | null; perfilError?: string | null }[] }): string {
  if (d.kidsErrores?.length) {
    return `⚠️ Beneficiario Kids aprobado en LGS, pero NO quedó matriculado en KIDS:\n${d.kidsErrores.join('\n')}\n\nAvise a Tecnología para completar la matrícula.`
  }
  if (d.kidsCredenciales?.length) {
    return `✅ Beneficiario Kids aprobado y matriculado en su curso en KIDS.\n` +
      d.kidsCredenciales.map(c => {
        const perfil = c.perfilEnviado === true
          ? 'KIDS envió al apoderado por WhatsApp el enlace para crear el perfil y agendar el Welcome.'
          : c.perfilEnviado === false
            ? `⚠️ No se pudo enviar el enlace de perfil (${c.perfilError || 'error'}). Reenvíelo desde la ficha del niño en KIDS.`
            : ''
        return `${c.nombre}: usuario ${c.username || '—'}${perfil ? `\n   ${perfil}` : ''}`
      }).join('\n')
  }
  return '✅ Beneficiario Kids aprobado en LGS (KIDS no está conectado o ya estaba matriculado).'
}

const sinTildes =(s?: string | null) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
/** Prefijo celular del país del contrato (Chile → +56); +57 si no se reconoce. */
const prefijoDePais = (plataforma?: string | null) =>
  PREFIJOS_PAISES.find(p => sinTildes(p.pais) === sinTildes(plataforma))?.prefijo || '+57'

export default function PersonAdmin({ person, beneficiaries }: PersonAdminProps) {
  console.log('🧪 PersonAdmin render - Props:', {
    personId: person._id,
    beneficiariesCount: beneficiaries?.length || 0,
    beneficiaries
  })
  const [selectedEstado, setSelectedEstado] = useState(person.aprobacion || 'Pendiente')
  // Contrato de prueba (PRB-): solo ver/editar/adjuntar; no aprobar ni agregar beneficiarios.
  const esContratoDePrueba = isContratoPrueba(person.contrato)
  const [newComment, setNewComment] = useState('')
  const [showBeneficiaryForm, setShowBeneficiaryForm] = useState(false)
  const [newBeneficiaryId, setNewBeneficiaryId] = useState<string | null>(null)
  const [currentFormStep, setCurrentFormStep] = useState(1)
  // Nombre y numeroId son datos de IDENTIDAD: se propagan a varias tablas, por
  // eso cada uno tiene su permiso propio (aparte del genérico MODIFICAR).
  const { hasPermission } = usePermissions()
  const canEditarNombre = hasPermission(PersonPermission.EDITAR_NOMBRE)
  const canEditarNumeroId = hasPermission(PersonPermission.EDITAR_NUMERO_ID)

  const [beneficiaryData, setBeneficiaryData] = useState({
    primerNombre: '',
    segundoNombre: '',
    primerApellido: '',
    segundoApellido: '',
    numeroId: '',
    fechaNacimiento: '',
    edad: '',
    pais: '',
    domicilio: '',
    ciudad: '',
    celularPrefijo: '+57',
    celular: '',
    email: '',
    genero: ''
  })
  // Kids: switch en el alta de beneficiario (misma opción que Crear Contrato).
  const [kidsFeatureEnabled, setKidsFeatureEnabled] = useState(false)
  const [beneficiaryKids, setBeneficiaryKids] = useState(false)
  const [beneficiaryKidsData, setBeneficiaryKidsData] = useState<KidsData | null>(null)
  const [showKidsModal, setShowKidsModal] = useState(false)
  useEffect(() => {
    fetch('/api/admin/kids-config').then(r => r.json()).then(d => setKidsFeatureEnabled(!!d.active)).catch(() => setKidsFeatureEnabled(false))
  }, [])
  const [currentBeneficiaries, setCurrentBeneficiaries] = useState<Beneficiary[]>(beneficiaries)
  // Beneficiario que aún no es usuario académico (para el modal informativo).
  // enWelcome = tiene ficha pero está en WELCOME (aún no pasa a BN1).
  const [sinAcademico, setSinAcademico] = useState<{ nombre: string; enWelcome: boolean } | null>(null)
  // Aviso "ya hay un beneficiario activo con ese documento" al AGREGAR beneficiario.
  const [beneficiarioDuplicado, setBeneficiarioDuplicado] = useState<
    { numeroId: string; nombre?: string; contrato?: string; titularId?: string | null; aprobado?: boolean; mensaje?: string } | null
  >(null)
  const [verificandoDoc, setVerificandoDoc] = useState(false)
  const [approvingBeneficiaries, setApprovingBeneficiaries] = useState<Set<string>>(new Set())
  const [processStatus, setProcessStatus] = useState<Record<string, string>>({})
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [beneficiaryToDelete, setBeneficiaryToDelete] = useState<Beneficiary | null>(null)
  const [isDeletingBeneficiary, setIsDeletingBeneficiary] = useState(false)
  const [showEstadoModal, setShowEstadoModal] = useState(false)
  const [pendingEstado, setPendingEstado] = useState<string | null>(null)
  const [originalEstado, setOriginalEstado] = useState<string>(person.aprobacion || 'Pendiente')
  const [isUpdatingEstado, setIsUpdatingEstado] = useState(false)
  // Cambio de estado de un contrato YA APROBADO: motivo obligatorio + confirmación.
  const [estadoMotivo, setEstadoMotivo] = useState('')
  const [estadoAck, setEstadoAck] = useState(false)
  // Historial de cambios de aprobación del contrato (APROBACION_AUDIT).
  const [auditRegistros, setAuditRegistros] = useState<any[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const loadAudit = () => {
    if (!person._id) return
    setAuditLoading(true)
    fetch(`/api/postgres/people/${person._id}/aprobacion-audit`)
      .then(r => r.json())
      .then(d => setAuditRegistros(d?.success ? (d.registros || []) : []))
      .catch(() => setAuditRegistros([]))
      .finally(() => setAuditLoading(false))
  }
  useEffect(() => { loadAudit() }, [person._id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Estado de la matrícula KIDS de cada beneficiario Kids (KIDS_INSCRIPCIONES).
  const [kidsMatricula, setKidsMatricula] = useState<Record<string, { person: any; insc: any | null; kidsConfigurado: boolean }>>({})
  const [matriculaModal, setMatriculaModal] = useState<{ benId: string; initial: any } | null>(null)
  const [matriculando, setMatriculando] = useState(false)
  const loadKidsMatricula = (benId: string) => {
    fetch(`/api/postgres/people/${benId}/kids-matricula`)
      .then(r => r.json())
      .then(d => {
        if (!d?.success) return
        setKidsMatricula(prev => ({ ...prev, [benId]: { person: d.person, insc: d.inscripciones?.[0] || null, kidsConfigurado: !!d.kidsConfigurado } }))
      })
      .catch(() => null)
  }
  const kidsIdsKey = currentBeneficiaries.filter(b => b.kids).map(b => `${b._id}:${b.estado}`).join(',')
  useEffect(() => {
    currentBeneficiaries.filter(b => b.kids).forEach(b => loadKidsMatricula(b._id))
  }, [kidsIdsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const abrirMatricula = (benId: string) => {
    const km = kidsMatricula[benId]
    if (!km) return
    const p = km.person || {}
    const i = km.insc || {}
    const titularEsApoderado = !i.apoderadoDoc || String(i.apoderadoDoc).replace(/\W/g, '') === String(person.numeroId || '').replace(/\W/g, '')
    setMatriculaModal({
      benId,
      initial: {
        primerNombre: p.primerNombre, segundoNombre: p.segundoNombre, primerApellido: p.primerApellido,
        segundoApellido: p.segundoApellido, numeroId: p.numeroId,
        fechaNacimiento: p.fechaNacimiento ? String(p.fechaNacimiento).slice(0, 10) : '',
        email: p.email, celular: p.celular,
        // Curso/salón se vuelven a elegir (el anterior es el que falló); apoderado se conserva.
        kidsData: {
          titularEsApoderado,
          apoderado: i.apoderado || '', apoderadoApellidos: i.apoderadoApellidos || '', apoderadoDoc: i.apoderadoDoc || '',
          apoderadoTelefono: i.apoderadoTelefono || '', apoderadoMail: i.apoderadoMail || '', parentesco: i.parentesco || '',
        },
      },
    })
  }
  const guardarMatricula = async (v: any) => {
    if (!matriculaModal) return
    const benId = matriculaModal.benId
    setMatriculando(true)
    try {
      const r = await fetch(`/api/postgres/people/${benId}/kids-matricula`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kidsData: v.kidsData }),
      })
      const d = await r.json()
      if (r.ok && d.success) {
        setMatriculaModal(null)
        alert(d.estado === 'MATRICULADO' ? mensajeKids({ kidsCredenciales: d.kidsCredenciales }) : `✅ ${d.mensaje}`)
      } else {
        alert(`⚠️ No se pudo completar en KIDS:\n${d.error || 'error desconocido'}`)
      }
    } catch {
      alert('⚠️ Error de conexión al matricular en KIDS.')
    } finally {
      setMatriculando(false)
      loadKidsMatricula(benId)
    }
  }
  // "Modificar" de un beneficiario Kids: abre el modal Kids con sus datos + inscripción.
  const [kidsEdit, setKidsEdit] = useState<{ benId: string; initial: any; original: any; cursoFijo: string | null; enfocarApoderado?: boolean } | null>(null)
  const [guardandoKidsEdit, setGuardandoKidsEdit] = useState(false)
  // enfocarApoderado = botón "Apoderado": el mismo modal, abierto en esa sección.
  const abrirEdicionKids = async (benId: string, enfocarApoderado = false) => {
    try {
      const r = await fetch(`/api/postgres/people/${benId}/kids-matricula`)
      const d = await r.json()
      if (!d?.success) { alert(d?.error || 'No se pudieron cargar los datos Kids'); return }
      const p = d.person || {}
      const i = d.inscripciones?.[0] || {}
      const fechaNac = p.fechaNacimiento ? String(p.fechaNacimiento).slice(0, 10) : ''
      const original = {
        primerNombre: p.primerNombre || '', segundoNombre: p.segundoNombre || '',
        primerApellido: p.primerApellido || '', segundoApellido: p.segundoApellido || '',
        numeroId: p.numeroId || '', fechaNacimiento: fechaNac, email: p.email || '', celular: p.celular || '',
      }
      const titularEsApoderado = !i.apoderadoDoc || String(i.apoderadoDoc).replace(/\W/g, '') === String(person.numeroId || '').replace(/\W/g, '')
      setKidsEdit({
        benId,
        enfocarApoderado,
        original,
        cursoFijo: i.aprobadoEnKids
          ? 'Matriculado en KIDS: el cambio de curso o salón se hace en KIDS.'
          : i.enviadoAKids ? 'Reservado en KIDS: el cambio de curso o salón se hace en KIDS.' : null,
        initial: {
          ...original,
          kidsData: {
            titularEsApoderado,
            campaign: i.campaign || '', tipoCurso: i.tipoCurso || '', classroomId: i.classroomId || '',
            salonNombre: i.salonNombre || '', horario: i.horario || '',
            apoderado: i.apoderado || '', apoderadoApellidos: i.apoderadoApellidos || '', apoderadoDoc: i.apoderadoDoc || '',
            apoderadoTelefono: i.apoderadoTelefono || '', apoderadoMail: i.apoderadoMail || '', parentesco: i.parentesco || '',
          },
        },
      })
    } catch {
      alert('Error de conexión al cargar los datos Kids')
    }
  }
  const guardarEdicionKids = async (v: any) => {
    if (!kidsEdit || guardandoKidsEdit) return
    const { benId, original } = kidsEdit
    setGuardandoKidsEdit(true)
    try {
      // 1) Datos personales (mismo PATCH y mismas reglas de permiso que "Modificar").
      const now: Record<string, string> = {
        primerNombre: v.primerNombre || '', segundoNombre: v.segundoNombre || '',
        primerApellido: v.primerApellido || '', segundoApellido: v.segundoApellido || '',
        numeroId: (v.numeroId || '').toUpperCase().replace(/[.\s_]/g, '').trim(),
        fechaNacimiento: v.fechaNacimiento || '', email: v.email || '', celular: (v.celular || '').replace(/\D/g, ''),
      }
      const cambio = (k: string) => now[k] !== (original[k] || '')
      const cambiaNombre = ['primerNombre', 'segundoNombre', 'primerApellido', 'segundoApellido'].some(cambio)
      if (cambiaNombre && !canEditarNombre) { alert('No tiene permiso para cambiar el nombre del beneficiario.'); return }
      if (cambio('numeroId') && !canEditarNumeroId) { alert('No tiene permiso para cambiar el número de identificación.'); return }
      const patch: Record<string, any> = {}
      if (cambiaNombre) {
        patch.primerNombre = now.primerNombre; patch.segundoNombre = now.segundoNombre || null
        patch.primerApellido = now.primerApellido; patch.segundoApellido = now.segundoApellido || null
      }
      if (cambio('numeroId')) patch.numeroId = now.numeroId
      if (cambio('fechaNacimiento')) patch.fechaNacimiento = now.fechaNacimiento || null
      if (cambio('email')) patch.email = now.email
      if (cambio('celular')) patch.celular = now.celular
      if (Object.keys(patch).length) {
        const r = await fetch(`/api/postgres/people/${benId}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
        })
        const d = await r.json()
        if (!r.ok || !d.success) { alert(`No se pudieron guardar los datos del beneficiario:\n${d.error || 'error'}`); return }
        setCurrentBeneficiaries(prev => prev.map(b => b._id === benId ? {
          ...b, numeroId: now.numeroId, nombre: now.primerNombre,
          apellido: [now.primerApellido, now.segundoApellido].filter(Boolean).join(' '), celular: now.celular,
        } : b))
      }
      // 2) Datos Kids (curso solo si aún no está en KIDS; apoderado/parentesco siempre).
      const r2 = await fetch(`/api/postgres/people/${benId}/kids-matricula`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kidsData: v.kidsData }),
      })
      const d2 = await r2.json()
      if (!r2.ok || !d2.success) { alert(`Datos personales guardados, pero no los datos Kids:\n${d2.error || 'error'}`); return }
      setKidsEdit(null)
      if (d2.estado === 'MATRICULADO' && d2.kidsCredenciales) alert(mensajeKids({ kidsCredenciales: d2.kidsCredenciales }))
      else if (d2.estado === 'ERROR') alert(`⚠️ ${d2.mensaje}\n${d2.kidsError}`)
      else alert(`✅ Beneficiario Kids actualizado. ${d2.mensaje || ''}`)
    } catch {
      alert('Error de conexión al guardar el beneficiario Kids')
    } finally {
      setGuardandoKidsEdit(false)
      loadKidsMatricula(benId)
    }
  }
  const [isEditMode, setIsEditMode] = useState(false)
  const [editingBeneficiaryId, setEditingBeneficiaryId] = useState<string | null>(null)
  const [isTogglingContract, setIsTogglingContract] = useState(false)
  // Snapshot de los valores al abrir "Modificar" — se compara contra el form
  // para mostrar SOLO lo que cambió en el modal de confirmación.
  const [originalBeneficiary, setOriginalBeneficiary] = useState<Record<string, string>>({})
  const [showConfirmChangesModal, setShowConfirmChangesModal] = useState(false)
  const [pendingChanges, setPendingChanges] = useState<{ label: string; from: string; to: string }[]>([])
  const [isSavingBeneficiary, setIsSavingBeneficiary] = useState(false)
  // Confirmación antes de CREAR un beneficiario (el de edición ya tiene la suya).
  const [showConfirmAlta, setShowConfirmAlta] = useState(false)
  // Protección de historial: si el beneficiario recién agregado ya tomó el
  // programa antes (mismo numeroId, otro contrato), se archiva SIEMPRE su
  // historial como documento del titular y se limpia la ficha. El modal es
  // informativo (progreso → confirmación); solo ofrece salida si el PDF falla.
  const [proteccionModal, setProteccionModal] = useState<{ numeroId: string; contratoViejo: string | null; bookings: number; nombre: string } | null>(null)
  const [proteccionStatus, setProteccionStatus] = useState<'running' | 'done' | 'error'>('running')
  const [proteccionMsg, setProteccionMsg] = useState('')

  // Modal "Motivo de suspensión administrativa" — usado por el toggle del
  // contrato y por el botón "Inactivar" individual de beneficiario.
  // Cuando target.kind = 'contract'  → afecta titular + todos los beneficiarios
  // Cuando target.kind = 'beneficiary' → afecta sólo a ese beneficiario
  type SuspendTarget =
    | { kind: 'contract'; activate: boolean }
    | { kind: 'beneficiary'; activate: boolean; beneficiary: Beneficiary }
  const [suspendTarget, setSuspendTarget] = useState<SuspendTarget | null>(null)
  const [suspendMotivo, setSuspendMotivo] = useState('')
  const [isSubmittingSuspend, setIsSubmittingSuspend] = useState(false)
  // Vista previa de la inactivación (clases futuras, correo compartido, kid).
  type PreviewInact = { nombre: string; clasesFuturas: number; correoCompartidoCon: string | null; sigueEnOtroContrato: boolean; esKids: boolean }
  const [suspendPreview, setSuspendPreview] = useState<PreviewInact[] | null>(null)
  useEffect(() => {
    setSuspendPreview(null)
    if (!suspendTarget || suspendTarget.activate) return
    const objetivos = suspendTarget.kind === 'contract'
      ? [{ _id: person._id, nombre: `${person.primerNombre || ''} ${person.primerApellido || ''}`.trim() }, ...currentBeneficiaries.map(b => ({ _id: b._id, nombre: `${b.nombre} ${b.apellido}`.trim() }))]
      : [{ _id: suspendTarget.beneficiary._id, nombre: `${suspendTarget.beneficiary.nombre} ${suspendTarget.beneficiary.apellido}`.trim() }]
    let vigente = true
    Promise.all(objetivos.map(o =>
      fetch(`/api/postgres/students/${o._id}/toggle-status`).then(r => r.json()).then(d => d?.preview ? { nombre: o.nombre, ...d.preview } : null).catch(() => null)
    )).then(rs => { if (vigente) setSuspendPreview(rs.filter(Boolean) as PreviewInact[]) })
    return () => { vigente = false }
  }, [suspendTarget]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sincronizar las props con el estado local
  useEffect(() => {
    console.log('🔄 PersonAdmin: Beneficiaries props changed:', beneficiaries)
    setCurrentBeneficiaries(beneficiaries)
  }, [beneficiaries])

  // Mock comments
  const comments = [
    {
      _id: '1',
      tipo: 'Seguimiento',
      prioridad: 'Media',
      comentario: 'Cliente solicita información sobre horarios disponibles para beneficiario adicional.',
      autor: 'Ana García',
      fechaCreacion: '2024-08-15T10:30:00Z'
    },
    {
      _id: '2',
      tipo: 'Información',
      prioridad: 'Baja',
      comentario: 'Documentación completa recibida y verificada.',
      autor: 'Carlos López',
      fechaCreacion: '2024-08-10T14:15:00Z'
    }
  ]

  // Estados del selector (regla única en lib/estado-aprobacion). "Pendiente" se muestra
  // como "Pendiente aprobación"; "Devuelto" ya no se ofrece (solo aparece si el contrato
  // lo tiene); "Contrato nulo" exige el permiso propio MARCAR_CONTRATO_NULO.
  const canContratoNulo = hasPermission(PersonPermission.MARCAR_CONTRATO_NULO)
  const etiquetaEstado = (v: string) => OPCIONES_ESTADO.find(o => o.valor === v)?.etiqueta || v
  const iconoEstado = (v: string) => OPCIONES_ESTADO.find(o => o.valor === v)?.icono || (v === 'Devuelto' ? '🔁' : '')
  const estadoOptions = [
    ...OPCIONES_ESTADO.map(o => o.valor)
      .filter(v => v !== 'Contrato nulo' || canContratoNulo || originalEstado === 'Contrato nulo'),
    ...(originalEstado === 'Devuelto' ? ['Devuelto'] : []),
  ]
  // Estado visible: el guardado o, sin estado, "Listo para aprobación" / "Requisitos incompletos".
  const faltantesTitular = requisitosFaltantes(person)
  const estadoVisibleActual = estadoVisible(selectedEstado, faltantesTitular)

  // Estados que SOLO aplican antes de aprobar.
  // Post-aprobación el backend rechaza estos cambios con 400 + mensaje.
  const PRE_APPROVAL_ONLY = ['Contrato nulo', 'Devuelto', 'Rechazado', PENDIENTE_COMERCIAL]
  // Estados post-aprobación que requieren confirmación simple (sin bloqueo)
  const SIMPLE_CONFIRM_POST_APPROVAL = ['Pendiente', 'Retractado']

  // ── Regla "Aprobado → Pendiente" (revertir la aprobación) ──
  // Solo se permite mientras el contrato esté FRESCO. Bloqueo con OR: si ya pasó
  // un mes desde el inicio del contrato O algún beneficiario ya avanzó de WELCOME,
  // el cambio a "Pendiente" queda deshabilitado. El backend valida lo mismo.
  const baseFechaContrato = person.inicioContrato || person.fechaContrato || null
  const dentroDelMesContrato = (() => {
    if (!baseFechaContrato) return false
    const inicio = new Date(baseFechaContrato)
    if (Number.isNaN(inicio.getTime())) return false
    const limite = new Date(inicio.getTime())
    limite.setMonth(limite.getMonth() + 1)
    return Date.now() < limite.getTime()
  })()
  // ¿Algún beneficiario avanzó de WELCOME? (nivel real en ACADEMICA ≠ WELCOME y no vacío)
  const algunBeneficiarioAvanzo = currentBeneficiaries.some(b => {
    const nivel = (b.academicaNivel ?? b.nivel ?? '').toString().trim().toUpperCase()
    return nivel !== '' && nivel !== 'WELCOME'
  })
  const puedePendiente = dentroDelMesContrato && !algunBeneficiarioAvanzo
  const motivoBloqueoPendiente = (() => {
    const motivos: string[] = []
    if (!dentroDelMesContrato) motivos.push('ya pasó un mes desde el inicio del contrato')
    if (algunBeneficiarioAvanzo) motivos.push('algún beneficiario ya avanzó de WELCOME')
    return motivos.join(' y ')
  })()

  // Aprobar un beneficiario exige comentario (adición o reemplazo) — lib/comentario-aprobacion.
  const [benefAprobar, setBenefAprobar] = useState<{ id: string; nombre: string; textoInicial?: string } | null>(null)

  const handleApproveSpecificBeneficiary = async (beneficiaryId: string, motivo: string) => {
    if (!beneficiaryId) return

    setApprovingBeneficiaries(prev => new Set(prev).add(beneficiaryId))
    setProcessStatus(prev => ({ ...prev, [beneficiaryId]: 'Aprobando...' }))

    try {
      const response = await fetch(`/api/postgres/people/${beneficiaryId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo }),
      })

      const data = await response.json()

      if (response.ok && data.success) {
        setCurrentBeneficiaries(prev =>
          prev.map(ben =>
            ben._id === beneficiaryId ? { ...ben, estado: 'Aprobado', aprobacion: 'Aprobado' } : ben
          )
        )

        // Build status message based on what the server did
        const parts: string[] = ['Aprobado']
        if (data.academicCreated) parts.push('+ Registro académico')
        if (data.whatsappSent) parts.push('+ WhatsApp enviado ✅')
        if (data.titularAutoApproved) parts.push('+ Titular aprobado')

        const esKidsBen = data.esKids === true || String(data.whatsappError || '').includes('beneficiario KIDS')
        if (esKidsBen) {
          // Kid: no lleva ACADEMICA ni WhatsApp de LGS; lo que importa es su matrícula en KIDS.
          const msg = mensajeKids(data)
          if (data.kidsErrores?.length) parts.push('⚠️ NO matriculado en KIDS')
          else if (data.kidsCredenciales?.length) parts.push('+ Matriculado en KIDS ✅')
          if (msg) alert(msg)
        } else if (data.whatsappError) {
          // Show WhatsApp error prominently if it failed
          parts.push('⚠️ WhatsApp NO enviado')
          alert(`⚠️ Persona aprobada pero el WhatsApp NO se envió.\n\nError: ${data.whatsappError}\n\nDeberás enviar el mensaje manualmente.`)
        } else if (!data.whatsappSent && !data.whatsappError) {
          parts.push('(sin celular)')
        }

        setProcessStatus(prev => ({ ...prev, [beneficiaryId]: parts.join(' ') }))
        loadAudit()

        // If titular was auto-approved, update the titular estado in the UI
        if (data.titularAutoApproved) {
          setSelectedEstado('Aprobado')
          setOriginalEstado('Aprobado')
        }

        setTimeout(() => {
          setProcessStatus(prev => { const s = { ...prev }; delete s[beneficiaryId]; return s })
          setApprovingBeneficiaries(prev => { const s = new Set(prev); s.delete(beneficiaryId); return s })
        }, 5000)
      } else {
        console.error('❌ Error aprobando beneficiario:', data.error)
        setProcessStatus(prev => ({ ...prev, [beneficiaryId]: `Error: ${data.error || 'desconocido'} ❌` }))
        setTimeout(() => {
          setProcessStatus(prev => { const s = { ...prev }; delete s[beneficiaryId]; return s })
          setApprovingBeneficiaries(prev => { const s = new Set(prev); s.delete(beneficiaryId); return s })
        }, 3000)
      }
    } catch (error) {
      console.error('❌ Error aprobando beneficiario:', error)
      setProcessStatus(prev => ({ ...prev, [beneficiaryId]: 'Error ❌' }))
      setTimeout(() => {
        setProcessStatus(prev => { const s = { ...prev }; delete s[beneficiaryId]; return s })
        setApprovingBeneficiaries(prev => { const s = new Set(prev); s.delete(beneficiaryId); return s })
      }, 3000)
    }
  }

  const handleEstadoChange = (newEstado: string) => {
    console.log('=== handleEstadoChange INICIADO ===')
    console.log('Nuevo estado solicitado:', newEstado)
    console.log('Estado actual:', selectedEstado)

    // Bloqueo client-side: si el contrato ya está Aprobado, los estados
    // "pre-aprobación" no se permiten. El backend también lo rechaza.
    if (originalEstado === 'Aprobado' && PRE_APPROVAL_ONLY.includes(newEstado)) {
      alert(
        `No se puede cambiar a "${newEstado}" después de aprobar el contrato.\n\n` +
        `Estos estados (Contrato nulo, Pendiente Comercial, Rechazado) sólo aplican antes de aprobar.\n` +
        `Usa "Pendiente aprobación" (contrato reciente) o "Retractado".`
      )
      // Volver a sincronizar el dropdown con el estado real
      setSelectedEstado(originalEstado as any)
      return
    }

    // Bloqueo client-side: revertir Aprobado → Pendiente solo con contrato FRESCO
    // (dentro del mes de inicio Y todos los beneficiarios aún en WELCOME/sin nivel).
    if (originalEstado === 'Aprobado' && newEstado === 'Pendiente' && !puedePendiente) {
      alert(
        `No se puede pasar a "Pendiente aprobación": ${motivoBloqueoPendiente}.\n\n` +
        `Revertir la aprobación solo es posible mientras el contrato esté dentro del mes ` +
        `de inicio y los beneficiarios sigan en WELCOME o sin nivel.`
      )
      setSelectedEstado(originalEstado as any)
      return
    }

    // Guardar el estado pendiente y mostrar modal de confirmación
    setPendingEstado(newEstado)
    setEstadoMotivo('')
    setEstadoAck(false)
    setShowEstadoModal(true)
  }

  const handleAddComment = () => {
    if (newComment.trim()) {
      console.log('Adding comment:', newComment)
      // API call would go here
      setNewComment('')
    }
  }

  const handleDeleteBeneficiary = (beneficiary: Beneficiary) => {
    setBeneficiaryToDelete(beneficiary)
    setShowDeleteModal(true)
  }

  const handleInactivateBeneficiary = (beneficiary: Beneficiary) => {
    // El botón "Inactivar" individual abre el mismo modal de motivo que
    // el toggle del contrato. Pasa por /toggle-status (con suspenddata
    // + suspendcount) en lugar de PATCH directo a /people/[id].
    setSuspendTarget({ kind: 'beneficiary', activate: false, beneficiary })
    setSuspendMotivo('')
  }

  // Aviso tras agregar / eliminar un beneficiario: el servidor regenera el PDF del contrato.
  const [cambioContrato, setCambioContrato] = useState<CambioContrato | null>(null)

  const confirmDeleteBeneficiary = async () => {
    if (!beneficiaryToDelete) return

    setIsDeletingBeneficiary(true)

    try {
      const response = await fetch(`/api/postgres/people/${beneficiaryToDelete._id}`, {
        method: 'DELETE',
      })

      const data = await response.json()

      if (response.ok && data.success) {
        setCurrentBeneficiaries(prev =>
          prev.filter(b => b._id !== beneficiaryToDelete._id)
        )
        setShowDeleteModal(false)
        setBeneficiaryToDelete(null)
        if (data.pdfRegenerado) {
          setCambioContrato({
            titulo: 'Beneficiario eliminado', contrato: person.contrato, titularId: person._id,
            resumen: `Se eliminó a ${[beneficiaryToDelete.nombre, beneficiaryToDelete.apellido].filter(Boolean).join(' ')} (documento ${beneficiaryToDelete.numeroId || '—'}) del contrato.`,
          })
        }
        if (data.reservaKids) {
          alert(
            `Beneficiario eliminado de LGS.\n\n⚠️ Su reserva en KIDS (${data.reservaKids}) sigue ocupando el cupo del salón. ` +
            `Si lo vuelve a crear con el mismo documento, KIDS reutiliza esa reserva; si no, pida a coordinación KIDS que la cancele.`
          )
        }
      } else {
        console.error('❌ Error al eliminar beneficiario:', data.error)
      }
    } catch (error) {
      console.error('❌ Error eliminando beneficiario:', error)
    } finally {
      setIsDeletingBeneficiary(false)
    }
  }

  const cancelDeleteBeneficiary = () => {
    setShowDeleteModal(false)
    setBeneficiaryToDelete(null)
  }

  const confirmEstadoChange = async () => {
    if (!pendingEstado) return
    // Contrato ya aprobado: exige motivo (≥10) + confirmación explícita.
    if (originalEstado === 'Aprobado' && (estadoMotivo.trim().length < 10 || !estadoAck)) return
    // Contrato nulo: confirmación explícita (podrá borrarse con sus registros).
    if (pendingEstado === 'Contrato nulo' && !estadoAck) return
    // Cualquier estado distinto de Aprobado exige el motivo (lib/comentario-aprobacion).
    if (exigeComentarioEstado(pendingEstado, person.tipoUsuario) && !comentarioValido(estadoMotivo)) return

    console.log('=== CONFIRMACIÓN DE CAMBIO DE ESTADO INICIADA ===')
    console.log('Estado a aplicar:', pendingEstado)

    setIsUpdatingEstado(true)

    try {
      let response: Response
      let data: any

      if (pendingEstado === 'Aprobado') {
        // Use the approve endpoint for full approval flow
        // (creates ACADEMICA record + sends WhatsApp + auto-approves titular)
        response = await fetch(`/api/postgres/people/${person._id}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ motivo: estadoMotivo.trim() || undefined }),
        })
        data = await response.json()
      } else {
        // For other states, use the regular PATCH
        response = await fetch(`/api/postgres/people/${person._id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ aprobacion: pendingEstado, aprobacionMotivo: estadoMotivo.trim() || undefined })
        })
        data = await response.json()
      }

      if (response.ok && data.success) {
        setSelectedEstado(pendingEstado as any)
        setOriginalEstado(pendingEstado as any)
        setShowEstadoModal(false)
        setPendingEstado(null)
        setEstadoMotivo('')
        setEstadoAck(false)
        loadAudit()

        // Show WhatsApp feedback for approve action
        if (pendingEstado === 'Aprobado') {
          // Build summary message
          const lines: string[] = []

          // Titular WhatsApp status
          if (data.whatsappSent) {
            lines.push('✅ Titular aprobado y WhatsApp enviado.')
          } else if (data.whatsappError) {
            lines.push(`⚠️ Titular aprobado pero WhatsApp NO enviado: ${data.whatsappError}`)
          } else {
            lines.push('✅ Titular aprobado (sin celular para WhatsApp).')
          }

          // Beneficiaries approved (when titular is approved)
          if (data.beneficiariesApproved && data.beneficiariesApproved.length > 0) {
            lines.push(`\n👥 ${data.beneficiariesApproved.length} beneficiario(s) aprobados:`)
            for (const ben of data.beneficiariesApproved) {
              if (ben.kidsErrores?.length || ben.kidsCredenciales?.length || String(ben.whatsappError || '').includes('beneficiario KIDS')) {
                lines.push(`  🧒 ${ben.nombre} - ${mensajeKids(ben).replace(/\n+/g, ' ')}`)
              } else if (ben.whatsappSent) {
                lines.push(`  ✅ ${ben.nombre} - WhatsApp enviado`)
              } else if (ben.whatsappError) {
                lines.push(`  ⚠️ ${ben.nombre} - WhatsApp falló: ${ben.whatsappError}`)
              } else {
                lines.push(`  ✅ ${ben.nombre} - Aprobado (sin celular)`)
              }
            }

            // Update all beneficiaries to Aprobado in the UI
            setCurrentBeneficiaries(prev =>
              prev.map(ben => {
                const approved = data.beneficiariesApproved.find((b: any) => b.personId === ben._id)
                return approved ? { ...ben, estado: 'Aprobado', aprobacion: 'Aprobado' } : ben
              })
            )
          } else if (data.beneficiariesCount === 0) {
            lines.push('\nNo hay beneficiarios pendientes por aprobar.')
          }

          alert(lines.join('\n'))
        }
      } else {
        console.error('❌ Error al actualizar estado:', data.error)
        alert(`❌ Error al actualizar estado: ${data.error || 'Error desconocido'}`)
        setSelectedEstado(originalEstado as any)
      }
    } catch (error) {
      console.error('❌ Error actualizando estado:', error)
      setSelectedEstado(originalEstado as any)
    } finally {
      setIsUpdatingEstado(false)
    }
  }

  const cancelEstadoChange = () => {
    console.log('=== CANCELANDO CAMBIO DE ESTADO ===')

    // Restaurar estado original
    setSelectedEstado(originalEstado as any)

    // Cerrar modal
    setShowEstadoModal(false)
    setPendingEstado(null)
    setEstadoMotivo('')
    setEstadoAck(false)

    console.log('✓ Cambio de estado cancelado')
  }

  const handleToggleContractStatus = () => {
    // Abre el modal "Motivo" antes de ejecutar. La acción se ejecuta en
    // confirmSuspendAction cuando el usuario llena motivo y confirma.
    const activate = person.estadoInactivo === true // si está inactivo, queremos activar
    setSuspendTarget({ kind: 'contract', activate })
    setSuspendMotivo('')
  }

  /**
   * Ejecuta la suspensión/reactivación real (toggle del contrato o de un
   * beneficiario individual). Llama a /toggle-status pasando el motivo
   * obligatorio. Se invoca desde el botón "Confirmar" del modal.
   */
  const confirmSuspendAction = async () => {
    if (!suspendTarget) return
    if (!suspendMotivo.trim()) {
      alert('El motivo es obligatorio.')
      return
    }

    setIsSubmittingSuspend(true)
    if (suspendTarget.kind === 'contract') setIsTogglingContract(true)

    try {
      const motivo = suspendMotivo.trim()
      const ids = suspendTarget.kind === 'contract'
        ? [person._id, ...currentBeneficiaries.map(b => b._id)]
        : [suspendTarget.beneficiary._id]
      const activate = suspendTarget.activate

      let failures = 0
      const errores: string[] = []
      const detalle: string[] = []
      let vencidos = 0
      for (const id of ids) {
        const res = await fetch(`/api/postgres/students/${id}/toggle-status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active: activate, motivo }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.success) { failures++; if (data?.error) errores.push(data.error); continue }
        if (data.vencido) {
          vencidos++
          detalle.push(`• ${data.student?.primerNombre || ''} ${data.student?.primerApellido || ''}: NO se reactivó, su contrato está vencido. Extienda primero su vigencia.`)
          continue
        }
        const ef = data.efectos
        const nom = data.student ? `${data.student.primerNombre || ''} ${data.student.primerApellido || ''}`.trim() : id
        if (ef) {
          const partes: string[] = []
          if (ef.clasesCanceladas > 0) partes.push(`${ef.clasesCanceladas} clase(s) futura(s) cancelada(s)`)
          if (ef.login === 'COMPARTIDO_NO_BLOQUEADO') partes.push(`login NO bloqueado (correo compartido con ${ef.correoCompartidoCon})`)
          if (ef.login === 'SIGUE_EN_OTRO_CONTRATO') partes.push('sigue estudiando por otro contrato: login y clases intactos')
          if (ef.kids) partes.push(ef.kids.error ? `KIDS: error — ${ef.kids.error}` : ef.kids.aplicado ? `KIDS: ${activate ? 'reactivado' : 'suspendido'}` : `KIDS: sin cambio${ef.kids.detalle ? ` (${ef.kids.detalle})` : ef.kids.estado ? ` (${ef.kids.estado})` : ''}`)
          if (partes.length) detalle.push(`• ${nom}: ${partes.join('; ')}`)
        }
      }
      const resumen = detalle.length ? `\n\n${detalle.join('\n')}` : ''

      if (failures === 0) {
        if (suspendTarget.kind === 'contract') {
          alert(
            `✅ Contrato ${activate ? 'activado' : 'inactivado'} exitosamente\n\n` +
            `Personas actualizadas: ${ids.length - vencidos}${resumen}`
          )
          window.location.href = window.location.href
        } else {
          if (vencidos) { alert(`⚠️ No se reactivó.${resumen}`); setSuspendTarget(null); setSuspendMotivo(''); return }
          if (resumen) alert(`✅ Beneficiario ${activate ? 'reactivado' : 'inactivado'}.${resumen}`)
          // Beneficiario individual: actualizar lista local sin recargar
          const ben = suspendTarget.beneficiary
          setCurrentBeneficiaries(prev =>
            prev.map(b =>
              b._id === ben._id
                ? { ...b, estado: activate ? 'Aprobado' : ('Inactivo' as any), estadoInactivo: !activate }
                : b
            )
          )
          setSuspendTarget(null)
          setSuspendMotivo('')
        }
      } else {
        alert(`❌ Error al cambiar estado: ${failures} de ${ids.length} fallaron${errores.length ? `\n${errores.join('\n')}` : ''}${resumen}`)
      }
    } catch (error) {
      console.error('Error al cambiar estado:', error)
      alert('❌ Error al comunicarse con el servidor')
    } finally {
      setIsSubmittingSuspend(false)
      setIsTogglingContract(false)
    }
  }

  const cancelSuspendAction = () => {
    if (isSubmittingSuspend) return
    setSuspendTarget(null)
    setSuspendMotivo('')
  }

  const handleEditBeneficiary = async (beneficiaryId: string) => {
    // Beneficiario Kids → se modifica en el modal Kids (datos + curso + apoderado).
    if (currentBeneficiaries.find(b => b._id === beneficiaryId)?.kids) {
      await abrirEdicionKids(beneficiaryId)
      return
    }
    setIsEditMode(true)
    setEditingBeneficiaryId(beneficiaryId)

    try {
      const response = await fetch(`/api/postgres/people/${beneficiaryId}`)
      if (response.ok) {
        const result = await response.json()
        if (result.success && result.person) {
          const ben = result.person
          // fechaNacimiento es DATE puro en BD, pero puede llegar como ISO
          // ("2000-05-12T00:00:00.000Z"); <input type="date"> exige YYYY-MM-DD.
          const fechaNac = (ben.fechaNacimiento || '').toString().slice(0, 10)

          // Snapshot para el diff del modal de confirmación
          setOriginalBeneficiary({
            primerNombre: ben.primerNombre || '',
            segundoNombre: ben.segundoNombre || '',
            primerApellido: ben.primerApellido || '',
            segundoApellido: ben.segundoApellido || '',
            numeroId: ben.numeroId || '',
            fechaNacimiento: fechaNac,
            celular: ben.celular || '',
            domicilio: ben.domicilio || '',
            email: ben.email || '',
          })

          setBeneficiaryData({
            primerNombre: ben.primerNombre || '',
            segundoNombre: ben.segundoNombre || '',
            primerApellido: ben.primerApellido || '',
            segundoApellido: ben.segundoApellido || '',
            numeroId: ben.numeroId || '',
            fechaNacimiento: fechaNac,
            edad: ben.edad || '',
            pais: ben.pais || ben.plataforma || '',
            domicilio: ben.domicilio || '',
            ciudad: ben.ciudad || '',
            celularPrefijo: ben.celularPrefijo || '+57',
            celular: ben.celular || '',
            email: ben.email || '',
            genero: ben.genero || ''
          })

          setNewBeneficiaryId(beneficiaryId)
          setShowBeneficiaryForm(true)
          setCurrentFormStep(1)
        }
      }
    } catch (error) {
      console.error('Error loading beneficiary:', error)
    }
  }

  const handleAddBeneficiary = () => {
    setIsEditMode(false)
    setEditingBeneficiaryId(null)
    setBeneficiaryData({
      primerNombre: '',
      segundoNombre: '',
      primerApellido: '',
      segundoApellido: '',
      numeroId: '',
      fechaNacimiento: '',
      edad: '',
      // Precargado con la plataforma del titular (el beneficiario se suma a SU
      // contrato). Editable por si el beneficiario está en otro país.
      pais: person.plataforma || '',
      domicilio: '',
      ciudad: '',
      celularPrefijo: prefijoDePais(person.plataforma),
      celular: '',
      email: '',
      genero: ''
    })
    setNewBeneficiaryId('__new__')
    setBeneficiaryKids(false)
    setBeneficiaryKidsData(null)
    setShowBeneficiaryForm(true)
    setCurrentFormStep(1)
  }

  const handleBeneficiaryDataChange = (field: string, value: string) => {
    setBeneficiaryData(prev => ({ ...prev, [field]: value }))
  }

  const validateRequiredFields = (step: number): boolean => {
    if (step === 1) {
      return (
        beneficiaryData.primerNombre.trim() !== '' &&
        beneficiaryData.primerApellido.trim() !== '' &&
        beneficiaryData.numeroId.trim() !== '' &&
        beneficiaryData.pais !== ''
      )
    } else if (step === 2) {
      return (
        beneficiaryData.fechaNacimiento !== '' &&
        beneficiaryData.genero !== '' &&
        beneficiaryData.ciudad !== '' &&
        beneficiaryData.domicilio.trim() !== '' &&
        beneficiaryData.celular.trim() !== '' &&
        beneficiaryData.email.trim() !== ''
      )
    }
    return true
  }

  // Regla 2026-10-06: no se agrega un beneficiario si su documento ya es
  // beneficiario ACTIVO en un contrato vivo (el servidor también lo valida).
  // Devuelve true si se puede seguir.
  const verificarBeneficiarioActivo = async (numeroIdArg?: string): Promise<boolean> => {
    const numeroId = (numeroIdArg ?? beneficiaryData.numeroId).trim()
    if (!numeroId) return true
    setVerificandoDoc(true)
    try {
      const res = await fetch(`/api/postgres/contracts/verificar-documento?numeroId=${encodeURIComponent(numeroId)}`)
      const json = await res.json()
      const activo = (json?.registros || []).find((r: any) => r.tipoUsuario !== 'TITULAR')
      if (activo) {
        setBeneficiarioDuplicado({ numeroId, nombre: activo.nombre, contrato: activo.contrato, titularId: activo.titularId, aprobado: activo.situacion === 'APROBADO' })
        return false
      }
      return true
    } catch {
      return true // si la verificación falla, el servidor sigue bloqueando el duplicado
    } finally {
      setVerificandoDoc(false)
    }
  }

  const handleFormNext = async () => {
    // Validar campos obligatorios antes de avanzar
    if (validateRequiredFields(currentFormStep)) {
      // Al salir de los datos básicos de un beneficiario NUEVO: verificar el documento.
      if (currentFormStep === 1 && !isEditMode && !(await verificarBeneficiarioActivo())) return
      if (currentFormStep < 2) {
        setCurrentFormStep(currentFormStep + 1)
      }
    } else {
      alert('Por favor complete todos los campos obligatorios marcados con *')
    }
  }

  const handleFormPrev = () => {
    if (currentFormStep > 1) {
      setCurrentFormStep(currentFormStep - 1)
    }
  }

  /**
   * En modo EDICIÓN no guarda directo: calcula qué campos cambiaron respecto al
   * snapshot original y abre el modal de confirmación. El PATCH real lo hace
   * confirmSaveBeneficiary(). En modo CREAR sigue guardando directo.
   */
  const handleSaveBeneficiary = async () => {
    if (isEditMode && editingBeneficiaryId) {
      const normCel = (beneficiaryData.celular || '').replace(/\D/g, '')
      const campos: { key: string; label: string; now: string }[] = [
        { key: 'primerNombre',    label: 'Primer Nombre',            now: beneficiaryData.primerNombre || '' },
        { key: 'segundoNombre',   label: 'Segundo Nombre',           now: beneficiaryData.segundoNombre || '' },
        { key: 'primerApellido',  label: 'Primer Apellido',          now: beneficiaryData.primerApellido || '' },
        { key: 'segundoApellido', label: 'Segundo Apellido',         now: beneficiaryData.segundoApellido || '' },
        { key: 'numeroId',        label: 'Número de Identificación', now: (beneficiaryData.numeroId || '').toUpperCase().replace(/[.\s_]/g, '').trim() },
        { key: 'fechaNacimiento', label: 'Fecha de Nacimiento',      now: beneficiaryData.fechaNacimiento || '' },
        { key: 'celular',         label: 'Celular',                  now: normCel },
        { key: 'domicilio',       label: 'Domicilio',                now: beneficiaryData.domicilio || '' },
        { key: 'email',           label: 'Email',                    now: beneficiaryData.email || '' },
      ]
      const diffs = campos
        .filter(c => c.now !== (originalBeneficiary[c.key] || ''))
        .map(c => ({ label: c.label, from: originalBeneficiary[c.key] || '—', to: c.now || '—' }))

      if (diffs.length === 0) {
        alert('No hay cambios para guardar.')
        return
      }
      setPendingChanges(diffs)
      setShowConfirmChangesModal(true)
      return
    }
    // Alta: confirmar antes de crear (a qué contrato y a quién se agrega).
    setShowConfirmAlta(true)
  }

  const doSaveBeneficiary = async () => {
    const isEdit = isEditMode && !!editingBeneficiaryId
    // En CREAR: el celular es solo el número local, hay que concatenar el prefijo.
    //   "+57" + "3008021701" → "573008021701"
    // En EDITAR: el celular en BD ya incluye el prefijo (ej: "573008021701").
    //   El form lo carga completo en el input y el usuario lo edita tal cual.
    //   Si concatenáramos prefijo otra vez, se generaría un doble prefijo
    //   (bug que impedía cambiar el celular de beneficiarios existentes).
    const normalizedCelular = isEdit
      ? (beneficiaryData.celular || '').replace(/\D/g, '')
      : ((beneficiaryData.celularPrefijo || '') + (beneficiaryData.celular || '')).replace(/\D/g, '')

    try {
      let response: Response

      if (isEditMode && editingBeneficiaryId) {
        // PATCH — identificación + contacto. El backend normaliza numeroId y
        // propaga numeroId/email/celular/fechaNacimiento a ACADEMICA y
        // USUARIOS_ROLES (matcheando por los valores ANTERIORES).
        response = await fetch(`/api/postgres/people/${editingBeneficiaryId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            // Los campos de identidad se mandan SOLO con permiso: el backend
            // los exige igual, esto evita un 403 por enviarlos sin querer.
            ...(canEditarNombre ? {
              primerNombre: beneficiaryData.primerNombre,
              segundoNombre: beneficiaryData.segundoNombre || null,
              primerApellido: beneficiaryData.primerApellido,
              segundoApellido: beneficiaryData.segundoApellido || null,
            } : {}),
            ...(canEditarNumeroId ? { numeroId: beneficiaryData.numeroId } : {}),
            fechaNacimiento: beneficiaryData.fechaNacimiento || null,
            celular: normalizedCelular || undefined,
            domicilio: beneficiaryData.domicilio,
            email: beneficiaryData.email,
          })
        })
      } else {
        // POST - create new beneficiary in PEOPLE
        response = await fetch('/api/postgres/people', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            primerNombre: beneficiaryData.primerNombre,
            segundoNombre: beneficiaryData.segundoNombre || undefined,
            primerApellido: beneficiaryData.primerApellido,
            segundoApellido: beneficiaryData.segundoApellido || undefined,
            numeroId: beneficiaryData.numeroId,
            tipoUsuario: 'BENEFICIARIO',
            contrato: person.contrato || '',
            aprobacion: 'Pendiente',
            email: beneficiaryData.email || undefined,
            celular: normalizedCelular || undefined,
            fechaNacimiento: beneficiaryData.fechaNacimiento || undefined,
            ciudad: beneficiaryData.ciudad || undefined,
            domicilio: beneficiaryData.domicilio || undefined,
            // Campos del form (plataforma viene precargada con la del titular)
            plataforma: beneficiaryData.pais || undefined,
            // Campos heredados del titular — mismo criterio que Crear Contrato:
            // el beneficiario se suma al contrato del titular, así que hereda su
            // vínculo (titularId) y las fechas del contrato.
            titularId: person._id,
            inicioContrato: person.inicioContrato || undefined,
            fechaContrato: person.fechaContrato || undefined,
            finalContrato: person.finalContrato || undefined,
            vigencia: person.vigencia || undefined,
            fechaIngreso: new Date().toISOString(),
            // Kids: marca + datos de curso/apoderado (se guardan en KIDS_INSCRIPCIONES)
            kids: beneficiaryKids || undefined,
            kidsData: beneficiaryKids ? beneficiaryKidsData : undefined,
          })
        })
      }

      const result = await response.json()

      if (response.ok && result.success) {
        if (isEditMode && editingBeneficiaryId) {
          setCurrentBeneficiaries(prev =>
            prev.map(ben =>
              ben._id === editingBeneficiaryId
                ? { ...ben, celular: normalizedCelular || beneficiaryData.celular }
                : ben
            )
          )
        } else {
          // Add newly created beneficiary to the list
          const created = result.person
          const newBen: Beneficiary = {
            _id: created._id,
            numeroId: created.numeroId,
            nombre: created.primerNombre,
            apellido: [created.primerApellido, created.segundoApellido].filter(Boolean).join(' '),
            celular: (created.celular || '').replace(/\D/g, '') || created.celular || '',
            estado: 'Pendiente',
            fechaCreacion: created._createdDate || new Date().toISOString(),
            // Sin esto el kid recién creado se veía como adulto ("SIN REGISTRO
            // ACADÉMICO", clic a /student) hasta recargar la página.
            kids: created.kids === true,
            existeEnAcademica: false,
            academicaId: null,
          }
          setCurrentBeneficiaries(prev => [...prev, newBen])
          if (result.pdfRegenerado) {
            setCambioContrato({
              titulo: 'Beneficiario agregado', contrato: person.contrato, titularId: person._id,
              resumen: `Se agregó a ${[created.primerNombre, created.primerApellido].filter(Boolean).join(' ')} (documento ${created.numeroId}) como beneficiario${created.kids === true ? ' Kids' : ''}, pendiente de aprobación.`,
            })
          }

          // Kid: confirma la reserva en KIDS (si falló, al aprobarlo se reintenta).
          if (result.kidsReserva) {
            alert(result.kidsReserva.ok
              ? `✅ Beneficiario Kids creado y su cupo quedó RESERVADO en KIDS${beneficiaryKidsData?.salonNombre ? ` (${beneficiaryKidsData.salonNombre})` : ''}.\nAl aprobarlo quedará matriculado en el curso.`
              : `⚠️ Beneficiario Kids creado en LGS, pero KIDS no registró la reserva:\n${result.kidsReserva.error}\n\nAl aprobarlo se volverá a intentar.`)
          }

          // ¿Este documento ya tomó el programa antes? → SIEMPRE se archiva el
          // historial (informe como documento del titular) y se limpia la ficha.
          const numId = created.numeroId
          fetch(`/api/postgres/proteccion-historial/check?numeroId=${encodeURIComponent(numId)}&contratoNuevo=${encodeURIComponent(person.contrato || '')}`)
            .then(r => r.json())
            .then(cd => {
              if (cd?.success && cd.existeHistorial && cd.bookings > 0) {
                runProteccion({ numeroId: numId, contratoViejo: cd.contratoViejo, bookings: cd.bookings, nombre: `${created.primerNombre} ${created.primerApellido}`.trim() })
              }
            })
            .catch(() => {})
        }

        setShowBeneficiaryForm(false)
        setNewBeneficiaryId(null)
        setIsEditMode(false)
        setEditingBeneficiaryId(null)
        setBeneficiaryData({
          primerNombre: '', segundoNombre: '', primerApellido: '', segundoApellido: '',
          numeroId: '', fechaNacimiento: '', edad: '', pais: '', domicilio: '',
          ciudad: '', celularPrefijo: '+57', celular: '', email: '', genero: ''
        })
        setCurrentFormStep(1)
      } else if (!isEdit && response.status === 409) {
        // Beneficiario activo con el mismo documento (validación del servidor).
        setBeneficiarioDuplicado({ numeroId: beneficiaryData.numeroId.trim(), mensaje: result.error })
      } else {
        console.error('❌ Error guardando beneficiario:', result.error, result.details)
        alert(`Error: ${result.error || 'No se pudo guardar el beneficiario'}\n${result.details || ''}`)
      }
    } catch (error) {
      // Antes solo iba a la consola: el usuario no veía nada y el beneficiario no quedaba.
      console.error('❌ Error guardando beneficiario:', error)
      alert('No se pudo guardar el beneficiario (error de conexión o del servidor). Intente de nuevo; si persiste, avise a Tecnología.')
    }
  }

  const runProteccion = async (caso: { numeroId: string; contratoViejo: string | null; bookings: number; nombre: string }) => {
    setProteccionModal(caso)
    setProteccionStatus('running')
    setProteccionMsg('')
    try {
      const res = await fetch('/api/postgres/proteccion-historial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          numeroId: caso.numeroId,
          titularId: person._id,               // titular del contrato nuevo
          contratoViejo: caso.contratoViejo,
          contratoNuevo: person.contrato || null,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data.success) throw new Error(data?.error || `Error ${res.status}`)
      setProteccionMsg(`${data.eliminados?.bookings ?? 0} agendamiento(s) archivado(s) en el informe adjunto a la documentación del titular, y limpiado(s) de la ficha.`)
      setProteccionStatus('done')
    } catch (e: any) {
      setProteccionMsg(e?.message || String(e))
      setProteccionStatus('error')
    }
  }

  const getEstadoBadgeClass = (estado: string): string => {
    switch (estado) {
      case 'Aprobado':
        return 'badge-success'
      case 'Pendiente':
        return 'badge-warning'
      case 'Rechazado':
        return 'badge-danger'
      case 'ON HOLD':
        return 'badge-warning'
      case 'Eliminado':
        return 'badge-danger'
      case 'Inactivo':
        return 'badge-secondary'
      default:
        return 'badge-info'
    }
  }

  const getPrioridadBadgeClass = (prioridad: string): string => {
    switch (prioridad) {
      case 'Crítica':
        return 'badge-danger'
      case 'Alta':
        return 'badge-warning'
      case 'Media':
        return 'badge-info'
      case 'Baja':
        return 'badge-success'
      default:
        return 'badge-info'
    }
  }

  console.log('🔍 currentBeneficiaries antes del render:', currentBeneficiaries)

  return (
    <div className="space-y-8">
      {cambioContrato && <CambioContratoModal cambio={cambioContrato} onClose={() => setCambioContrato(null)} />}
      {/* Acciones (Contract-wide Actions) */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">⚙️ Acciones</h3>
        <div className="bg-gradient-to-r from-blue-50 to-purple-50 border-2 border-blue-200 rounded-lg p-6">
          <div className="flex items-center justify-between">
            <div className="flex-1">
              <div className="flex items-center gap-3 mb-2">
                <h4 className="text-base font-semibold text-gray-900">Estado del Contrato</h4>
                <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold ${
                  !person.estadoInactivo
                    ? 'bg-green-100 text-green-800 border border-green-300'
                    : 'bg-yellow-100 text-yellow-800 border border-yellow-300'
                }`}>
                  {!person.estadoInactivo ? '✅ ACTIVO' : '⚠️ INACTIVO'}
                </span>
              </div>
              <p className="text-sm text-gray-600 mb-1">
                Inactivar el contrato {person.contrato} afectará:
              </p>
              <ul className="text-xs text-gray-500 space-y-1 ml-4">
                <li>• Titular: {person.primerNombre} {person.primerApellido}</li>
                <li>• {currentBeneficiaries.length} beneficiario(s) asociado(s)</li>
                <li>• Actualización en bases de datos PEOPLE y ACADEMICA</li>
              </ul>
            </div>
            <PermissionGuard permission={PersonPermission.ACTIVAR_DESACTIVAR}>
              <div className="flex items-center gap-4 ml-6">
                <span className={`text-sm font-semibold ${!person.estadoInactivo ? 'text-green-600' : 'text-gray-400'}`}>
                  Activo
                </span>
                <button
                  onClick={handleToggleContractStatus}
                  disabled={isTogglingContract}
                  className={`relative inline-flex h-8 w-16 items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-offset-2 ${
                    isTogglingContract
                      ? 'bg-gray-300 cursor-not-allowed'
                      : !person.estadoInactivo
                        ? 'bg-green-600 hover:bg-green-700 focus:ring-green-500'
                        : 'bg-gray-300 hover:bg-gray-400 focus:ring-gray-400'
                  }`}
                  title={!person.estadoInactivo ? 'Inactivar contrato completo' : 'Activar contrato completo'}
                >
                  <span
                    className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform duration-200 shadow-md ${
                      !person.estadoInactivo ? 'translate-x-9' : 'translate-x-1'
                    }`}
                  />
                </button>
                <span className={`text-sm font-semibold ${person.estadoInactivo ? 'text-yellow-600' : 'text-gray-400'}`}>
                  Inactivo
                </span>
              </div>
            </PermissionGuard>
          </div>
        </div>

      </div>

      {esContratoDePrueba && (
        <div className="rounded-md border border-orange-400 bg-orange-50 px-4 py-3 text-sm text-orange-900">
          🧪 <strong>Contrato de prueba ({person.contrato}).</strong> Solo se puede ver, editar y adjuntar documentación. No se puede aprobar, agregar beneficiarios, agendar ni crear fichas en ACADEMICA.
        </div>
      )}

      {/* Titular Status */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">Estado del Titular</h3>
        <PermissionGuard permission={PersonPermission.CAMBIAR_ESTADO}>
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Estado Actual
                </label>
                <select
                  value={selectedEstado}
                  onChange={(e) => handleEstadoChange(e.target.value)}
                  className="input-field"
                >
                  {estadoOptions
                    // Si ya está Aprobado, ocultar opciones pre-aprobación
                    // ('Contrato nulo', 'Devuelto', 'Rechazado').
                    .filter(estado =>
                      (originalEstado !== 'Aprobado' || !PRE_APPROVAL_ONLY.includes(estado)) &&
                      // Contrato de prueba: no se puede aprobar.
                      !(esContratoDePrueba && estado === 'Aprobado')
                    )
                    .map((estado) => {
                      // Revertir Aprobado → Pendiente solo con contrato fresco.
                      const pendienteBloqueado =
                        originalEstado === 'Aprobado' && estado === 'Pendiente' && !puedePendiente
                      return (
                        <option key={estado} value={estado} disabled={pendienteBloqueado}>
                          {iconoEstado(estado)} {etiquetaEstado(estado)}
                          {estado === 'Devuelto' && ' (estado antiguo)'}
                          {pendienteBloqueado && ' (bloqueado)'}
                        </option>
                      )
                    })}
                </select>
              </div>
              <div className="flex items-center">
                <div>
                  <span className="text-sm font-medium text-gray-700">Estado Visible:</span>
                  <div className="mt-1">
                    <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      estadoVisibleActual === 'Aprobado' ? 'bg-green-100 text-green-800'
                      : estadoVisibleActual === LISTO_APROBACION ? 'bg-sky-100 text-sky-800'
                      : estadoVisibleActual === PENDIENTE_COMERCIAL ? 'bg-amber-100 text-amber-800'
                      : estadoVisibleActual === 'Requisitos incompletos' ? 'bg-orange-100 text-orange-800'
                      : 'bg-red-100 text-red-800'}`}>
                      {estadoVisibleActual}
                    </span>
                  </div>
                  {estadoVisibleActual === 'Requisitos incompletos' && (
                    <div className="mt-1 text-xs text-orange-800">
                      Falta: {faltantesTitular.map(k => REQUISITO_LABEL[k]).join(' · ')}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </PermissionGuard>
      </div>

      {/* Beneficiaries Management */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">Gestión de Beneficiarios</h3>
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-6">
          <div className="space-y-4">
          {currentBeneficiaries.map((beneficiary) => {
            const whatsappSent = (beneficiary as any).whatsappSent
            console.log(`🔄 Renderizando ${beneficiary.nombre}: estado=${beneficiary.estado}, whatsappSent=${whatsappSent}, celular=${beneficiary.celular}`)
            return (
            <div key={beneficiary._id} className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <div className="flex items-center space-x-3">
                    <button
                      type="button"
                      onClick={() => {
                        // Beneficiario Kids: NO es usuario del programa de adultos — no tiene
                        // (ni necesita) registro ACADEMICA. Su información vive en su propia
                        // ficha (badge KIDS + panel "Programa Kids"), así que la abrimos en vez
                        // de mostrar el aviso "Aún no es usuario académico".
                        if (beneficiary.kids) {
                          window.open(`/person/${beneficiary._id}`, '_blank', 'noopener,noreferrer')
                          return
                        }
                        const nivelAcad = String(beneficiary.academicaNivel || '').toUpperCase()
                        // Es usuario académico solo si tiene ficha Y ya pasó a un nivel real (no WELCOME).
                        const esAcademico = !!beneficiary.existeEnAcademica && !!beneficiary.academicaId && !!nivelAcad && nivelAcad !== 'WELCOME'
                        if (esAcademico) {
                          window.open(`/student/${beneficiary.academicaId}`, '_blank', 'noopener,noreferrer')
                        } else {
                          setSinAcademico({
                            nombre: `${beneficiary.nombre} ${beneficiary.apellido}`.trim(),
                            enWelcome: nivelAcad === 'WELCOME',
                          })
                        }
                      }}
                      title={beneficiary.kids ? 'Ver ficha del beneficiario Kids' : 'Ver perfil académico del beneficiario'}
                      className="font-medium text-gray-900 hover:text-blue-600 hover:underline text-left"
                    >
                      {beneficiary.nombre} {beneficiary.apellido}
                    </button>
                    <span className={`badge ${getEstadoBadgeClass(beneficiary.estado)}`}>
                      {beneficiary.estado}
                    </span>
                    {beneficiary.kids ? (
                      <>
                        <span className="badge bg-purple-100 text-purple-700">
                          USUARIO KIDS
                        </span>
                        {(() => {
                          const km = kidsMatricula[beneficiary._id]
                          if (!km || !km.kidsConfigurado) return null
                          const i = km.insc
                          if (i?.aprobadoEnKids) return <span className="badge bg-green-100 text-green-800" title={i.kidsUsername ? `Usuario KIDS: ${i.kidsUsername}` : undefined}>MATRICULADO EN KIDS{i.salonNombre ? ` · ${i.salonNombre}` : ''}</span>
                          if (i?.enviadoAKids) return <span className="badge bg-blue-100 text-blue-800">RESERVADO EN KIDS{i.salonNombre ? ` · ${i.salonNombre}` : ''}</span>
                          return <span className="badge bg-red-100 text-red-700" title={i?.errorKids || 'Sin inscripción Kids'}>SIN RESERVA EN KIDS</span>
                        })()}
                      </>
                    ) : !beneficiary.existeEnAcademica ? (
                      <span className="badge bg-red-100 text-red-700">
                        SIN REGISTRO ACADÉMICO
                      </span>
                    ) : String(beneficiary.academicaNivel || '').toUpperCase() === 'WELCOME' ? (
                      <span className="badge bg-amber-100 text-amber-700">
                        EN WELCOME
                      </span>
                    ) : null}
                    {beneficiary.estado === 'Aprobado' && whatsappSent && (
                      <div className="flex items-center space-x-1 text-green-600 bg-green-100 px-2 py-1 rounded" title="WhatsApp enviado">
                        <span className="text-sm">📱✅ WhatsApp Enviado</span>
                      </div>
                    )}
                  </div>
                  <div className="text-sm text-gray-500 mt-1">
                    ID: {beneficiary.numeroId} • Creado: {formatDate(beneficiary.fechaCreacion)}
                    {beneficiary.celular && ` • Tel: ${beneficiary.celular}`}
                  </div>
                  {beneficiary.kids && kidsMatricula[beneficiary._id]?.insc?.errorKids && !kidsMatricula[beneficiary._id]?.insc?.aprobadoEnKids && (
                    <div className="text-xs text-red-700 mt-1">⚠️ KIDS: {kidsMatricula[beneficiary._id].insc.errorKids}</div>
                  )}
                </div>
                <div className="flex items-center space-x-2">
                  {(() => {
                    // Kid sin matrícula en KIDS: sin reserva (falló o nunca se envió), o
                    // reservado pero ya aprobado en LGS (falta activarla) → reintentar.
                    const km = kidsMatricula[beneficiary._id]
                    if (!beneficiary.kids || esContratoDePrueba || !km?.kidsConfigurado || km.insc?.aprobadoEnKids) return null
                    const falta = !km.insc?.enviadoAKids || beneficiary.estado === 'Aprobado'
                    if (!falta) return null
                    return (
                      <PermissionGuard permission={PersonPermission.APROBAR}>
                        <button
                          onClick={() => abrirMatricula(beneficiary._id)}
                          className="inline-flex items-center px-4 py-1.5 border border-purple-600 text-sm font-medium rounded text-purple-700 bg-white hover:bg-purple-600 hover:text-white transition-colors"
                          title={beneficiary.estado === 'Aprobado' ? 'Crear la reserva y matricular al niño en su curso en KIDS' : 'Crear la reserva del cupo en KIDS'}
                        >
                          {beneficiary.estado === 'Aprobado' ? 'Matricular en KIDS' : 'Reservar en KIDS'}
                        </button>
                      </PermissionGuard>
                    )
                  })()}
                  <PermissionGuard permission={PersonPermission.MODIFICAR}>
                    <button
                      onClick={() => handleEditBeneficiary(beneficiary._id)}
                      className="inline-flex items-center px-4 py-1.5 border border-blue-600 text-sm font-medium rounded text-blue-600 bg-white hover:bg-blue-600 hover:text-white transition-colors"
                      title="Modificar beneficiario"
                    >
                      Modificar
                    </button>
                  </PermissionGuard>
                  {beneficiary.kids && (
                    <PermissionGuard permission={PersonPermission.MODIFICAR}>
                      <button
                        onClick={() => abrirEdicionKids(beneficiary._id, true)}
                        className="inline-flex items-center px-4 py-1.5 border border-fuchsia-600 text-sm font-medium rounded text-fuchsia-700 bg-white hover:bg-fuchsia-600 hover:text-white transition-colors"
                        title="Modificar el apoderado del niño (se actualiza también en KIDS)"
                      >
                        Apoderado
                      </button>
                    </PermissionGuard>
                  )}
                  {!esContratoDePrueba && ((!beneficiary.estado || beneficiary.estado === 'Pendiente') || approvingBeneficiaries.has(beneficiary._id)) && (
                    <PermissionGuard permission={PersonPermission.APROBAR}>
                      <button
                        onClick={() => setBenefAprobar({ id: beneficiary._id, nombre: `${beneficiary.nombre || ''} ${beneficiary.apellido || ''}`.trim(), textoInicial: (beneficiary as any).reemplazaA || undefined })}
                        disabled={approvingBeneficiaries.has(beneficiary._id)}
                        className="inline-flex items-center px-4 py-1.5 border border-black text-sm font-medium rounded text-black bg-white hover:bg-black hover:text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        {approvingBeneficiaries.has(beneficiary._id) ? (
                          <>
                            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-black mr-1.5"></div>
                            {processStatus[beneficiary._id] || 'Procesando...'}
                          </>
                        ) : (
                          'Aprobar'
                        )}
                      </button>
                    </PermissionGuard>
                  )}
                  {beneficiary.estado === 'Aprobado' ? (
                    <PermissionGuard permission={PersonPermission.ACTIVAR_DESACTIVAR}>
                      <button
                        onClick={() => handleInactivateBeneficiary(beneficiary)}
                        className="inline-flex items-center px-4 py-1.5 border border-orange-600 text-sm font-medium rounded text-orange-600 bg-white hover:bg-orange-600 hover:text-white transition-colors"
                        title="Inactivar beneficiario"
                      >
                        Inactivar
                      </button>
                    </PermissionGuard>
                  ) : beneficiary.estado === 'Inactivo' ? (
                    <div className="inline-flex items-center px-4 py-1.5 border border-gray-400 text-sm font-medium rounded text-gray-500 bg-gray-50 cursor-not-allowed">
                      Inactivo
                    </div>
                  ) : (
                    <PermissionGuard permission={PersonPermission.ELIMINAR}>
                      <button
                        onClick={() => handleDeleteBeneficiary(beneficiary)}
                        className="inline-flex items-center px-4 py-1.5 border border-red-600 text-sm font-medium rounded text-red-600 bg-white hover:bg-red-600 hover:text-white transition-colors"
                        title="Eliminar beneficiario"
                      >
                        Eliminar
                      </button>
                    </PermissionGuard>
                  )}
                </div>
              </div>
            </div>
            )
          })}

          {/* Add Beneficiary Button - Now at the bottom (oculto en contratos de prueba) */}
          {!esContratoDePrueba && (
          <PermissionGuard permission={PersonPermission.AGREGAR_BENEFICIARIO}>
            <div className="pt-4 flex justify-end">
              <button
                onClick={handleAddBeneficiary}
                className="btn-primary flex items-center space-x-2"
              >
                <UserPlusIcon className="h-4 w-4" />
                <span>Agregar Beneficiario</span>
              </button>
            </div>
          </PermissionGuard>
          )}
          </div>
        </div>
      </div>

      {/* Historial de cambios de aprobación (APROBACION_AUDIT) — debajo de los beneficiarios */}
      <PermissionGuard permission={PersonPermission.CAMBIAR_ESTADO}>
        <div>
          <h3 className="text-lg font-medium text-gray-900 mb-4">Historial de cambios de estado</h3>
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-6">
              {auditLoading ? (
                <p className="text-xs text-gray-400 italic">Cargando historial…</p>
              ) : auditRegistros.length === 0 ? (
                <p className="text-xs text-gray-400 italic">
                  Sin cambios registrados. (El registro de auditoría comenzó el 5-oct-2026; los cambios anteriores no quedaron guardados.)
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="text-left text-gray-500">
                        <th className="py-1 pr-3 font-medium">Fecha</th>
                        <th className="py-1 pr-3 font-medium">Persona</th>
                        <th className="py-1 pr-3 font-medium">Cambio</th>
                        <th className="py-1 pr-3 font-medium">Por</th>
                        <th className="py-1 pr-3 font-medium">Vía</th>
                        <th className="py-1 font-medium">Motivo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {auditRegistros.map((r: any) => (
                        <tr key={r._id} className="align-top">
                          <td className="py-1.5 pr-3 whitespace-nowrap text-gray-600">
                            {new Date(r._createdDate).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}
                          </td>
                          <td className="py-1.5 pr-3 text-gray-700">
                            {r.nombre || '—'}
                            <span className="ml-1 text-[10px] text-gray-400">{r.tipoUsuario === 'TITULAR' ? 'Titular' : r.tipoUsuario === 'BENEFICIARIO' ? 'Benef.' : ''}</span>
                          </td>
                          <td className="py-1.5 pr-3 whitespace-nowrap">
                            <span className="text-gray-500">{r.estadoAnterior || 'Sin estado'}</span>
                            <span className="mx-1 text-gray-400">→</span>
                            <span className="font-semibold text-gray-800">{r.estadoNuevo || 'Sin estado'}</span>
                          </td>
                          <td className="py-1.5 pr-3 text-gray-700">{r.usuarioNombre || r.usuarioEmail || '—'}</td>
                          <td className="py-1.5 pr-3 whitespace-nowrap text-gray-500">
                            {({
                              FICHA_ESTADO_TITULAR: 'Ficha · Estado',
                              APROBAR: 'Botón Aprobar',
                              APROBAR_CASCADA: 'Aprobación en cascada',
                              PANTALLA_APROBACION: 'Pantalla Aprobación',
                              WIX_LEGACY: 'Integración legacy',
                              SISTEMA: 'Sistema',
                            } as Record<string, string>)[r.origen] || r.origen}
                          </td>
                          <td className="py-1.5 text-gray-700 break-words max-w-xs">{r.motivo || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </div>
        </div>
      </PermissionGuard>

      {/* Beneficiary Form Modal */}
      {showBeneficiaryForm && newBeneficiaryId && (
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-medium text-gray-900">
                {isEditMode
                  ? `Modificar Beneficiario`
                  : `Crear Nuevo Beneficiario para ${person.primerNombre} ${person.primerApellido}`
                }
              </h3>
              <button
                onClick={() => {
                  setShowBeneficiaryForm(false)
                  setNewBeneficiaryId(null)
                  setCurrentFormStep(1)
                  setIsEditMode(false)
                  setEditingBeneficiaryId(null)
                }}
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>

            {/* Edit Mode: Only 3 fields */}
            {isEditMode ? (
              <div className="space-y-4">
                <h4 className="font-medium text-gray-900 mb-4">Nombres</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {([
                    ['primerNombre',    'Primer Nombre *'],
                    ['segundoNombre',   'Segundo Nombre'],
                    ['primerApellido',  'Primer Apellido *'],
                    ['segundoApellido', 'Segundo Apellido'],
                  ] as const).map(([campo, label]) => (
                    <div key={campo}>
                      <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
                      <input
                        type="text"
                        value={beneficiaryData[campo]}
                        onChange={(e) => handleBeneficiaryDataChange(campo, e.target.value)}
                        readOnly={!canEditarNombre}
                        disabled={!canEditarNombre}
                        className={'input-field' + (!canEditarNombre ? ' bg-gray-100 cursor-not-allowed text-gray-500' : '')}
                      />
                    </div>
                  ))}
                </div>
                {canEditarNombre ? (
                  <p className="text-xs text-amber-600 -mt-2">
                    ⚠️ El nombre se propaga a su <strong>registro académico</strong>, a sus <strong>listas de asistencia</strong> y a su <strong>usuario de acceso</strong>.
                  </p>
                ) : (
                  <p className="text-xs text-gray-500 -mt-2">
                    🔒 No tenés permiso para editar los nombres (<span className="font-mono">PERSON.INFO.EDITAR_NOMBRE</span>).
                  </p>
                )}

                <h4 className="font-medium text-gray-900 mb-4 pt-2">Identificación</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Número de Identificación *
                    </label>
                    <input
                      type="text"
                      value={beneficiaryData.numeroId}
                      onChange={(e) => handleBeneficiaryDataChange('numeroId', e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))}
                      readOnly={!canEditarNumeroId}
                      disabled={!canEditarNumeroId}
                      className={'input-field font-mono' + (!canEditarNumeroId ? ' bg-gray-100 cursor-not-allowed text-gray-500' : '')}
                      placeholder="Ej: 18201897-K"
                    />
                    {canEditarNumeroId ? (
                      <p className="text-xs text-amber-600 mt-1">
                        ⚠️ Es la llave que une al beneficiario con su registro académico. Al cambiarlo se actualiza también en ACADEMICA y en su usuario de acceso.
                      </p>
                    ) : (
                      <p className="text-xs text-gray-500 mt-1">
                        🔒 No tenés permiso para editar el número de identificación (<span className="font-mono">PERSON.INFO.EDITAR_NUMERO_ID</span>).
                      </p>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Fecha de Nacimiento
                    </label>
                    <input
                      type="date"
                      value={beneficiaryData.fechaNacimiento}
                      onChange={(e) => handleBeneficiaryDataChange('fechaNacimiento', e.target.value)}
                      className="input-field"
                    />
                  </div>
                </div>

                <h4 className="font-medium text-gray-900 mb-4 pt-2">Información de Contacto</h4>
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Celular *
                    </label>
                    <input
                      type="tel"
                      value={beneficiaryData.celular}
                      onChange={(e) => handleBeneficiaryDataChange('celular', e.target.value)}
                      className="input-field"
                      placeholder="Número de celular"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Domicilio *
                    </label>
                    <input
                      type="text"
                      value={beneficiaryData.domicilio}
                      onChange={(e) => handleBeneficiaryDataChange('domicilio', e.target.value)}
                      className="input-field"
                      placeholder="Dirección de domicilio"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      Email *
                    </label>
                    <input
                      type="email"
                      value={beneficiaryData.email}
                      onChange={(e) => handleBeneficiaryDataChange('email', e.target.value)}
                      className="input-field"
                      placeholder="Correo electrónico"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <>
                {/* Step 1: Basic Information */}
                {currentFormStep === 1 && (
                  <div className="space-y-4">
                    <h4 className="font-medium text-gray-900 mb-4">Información Básica</h4>
                    {kidsFeatureEnabled && (
                      <div className="flex items-center justify-between rounded-lg border border-purple-200 bg-purple-50 px-4 py-2">
                        <span className="text-sm font-semibold text-purple-800">🧒 ¿Es beneficiario Kids?</span>
                        {beneficiaryKids ? (
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-purple-700 bg-purple-100 rounded-full px-2 py-0.5">Kids ✓</span>
                            <button type="button" onClick={() => setShowKidsModal(true)} className="px-2 py-1 text-xs rounded border border-purple-300 bg-white text-purple-700">Editar datos</button>
                            <button type="button" onClick={() => { setBeneficiaryKids(false); setBeneficiaryKidsData(null) }} className="px-2 py-1 text-xs rounded border border-gray-300 bg-white text-gray-600">Quitar</button>
                          </div>
                        ) : (
                          <button type="button" onClick={() => setShowKidsModal(true)} className="px-3 py-1.5 text-sm font-semibold rounded-full bg-purple-600 text-white">Activar Kids</button>
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Primer Nombre *
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.primerNombre}
                          onChange={(e) => handleBeneficiaryDataChange('primerNombre', e.target.value)}
                          className="input-field"
                          placeholder="Primer nombre"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Segundo Nombre
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.segundoNombre}
                          onChange={(e) => handleBeneficiaryDataChange('segundoNombre', e.target.value)}
                          className="input-field"
                          placeholder="Segundo nombre"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Primer Apellido *
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.primerApellido}
                          onChange={(e) => handleBeneficiaryDataChange('primerApellido', e.target.value)}
                          className="input-field"
                          placeholder="Primer apellido"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Segundo Apellido
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.segundoApellido}
                          onChange={(e) => handleBeneficiaryDataChange('segundoApellido', e.target.value)}
                          className="input-field"
                          placeholder="Segundo apellido"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Número de Identificación *
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.numeroId}
                          onChange={(e) => handleBeneficiaryDataChange('numeroId', e.target.value)}
                          className="input-field"
                          placeholder="Número de ID"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Plataforma *
                        </label>
                        <select
                          value={beneficiaryData.pais}
                          onChange={(e) => handleBeneficiaryDataChange('pais', e.target.value)}
                          className="input-field"
                        >
                          <option value="">Seleccionar</option>
                          {PREFIJOS_PAISES.map(item => (
                            <option key={item.pais} value={item.pais}>
                              {item.pais}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {/* Step 2: Contact and Personal Information */}
                {currentFormStep === 2 && (
                  <div className="space-y-4">
                    <h4 className="font-medium text-gray-900 mb-4">Información Personal y Contacto</h4>
                    {beneficiaryKids && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900">
                        🧒 Datos Kids capturados{beneficiaryKidsData?.salonNombre ? ` (${beneficiaryKidsData.salonNombre})` : ''}, pero el beneficiario <strong>aún no está guardado</strong>:
                        complete género, ciudad y domicilio y pulse <strong>Crear Beneficiario</strong>.
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Fecha de Nacimiento *
                        </label>
                        <input
                          type="date"
                          value={beneficiaryData.fechaNacimiento}
                          onChange={(e) => handleBeneficiaryDataChange('fechaNacimiento', e.target.value)}
                          className="input-field"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Género *
                        </label>
                        <select
                          value={beneficiaryData.genero}
                          onChange={(e) => handleBeneficiaryDataChange('genero', e.target.value)}
                          className="input-field"
                        >
                          <option value="">Seleccionar</option>
                          <option value="Masculino">Masculino</option>
                          <option value="Femenino">Femenino</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Ciudad *
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.ciudad}
                          onChange={(e) => handleBeneficiaryDataChange('ciudad', e.target.value)}
                          className="input-field"
                          placeholder="Ciudad"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Domicilio *
                        </label>
                        <input
                          type="text"
                          value={beneficiaryData.domicilio}
                          onChange={(e) => handleBeneficiaryDataChange('domicilio', e.target.value)}
                          className="input-field"
                          placeholder="Dirección de domicilio"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Celular *
                        </label>
                        <div className="flex gap-2">
                          <select
                            value={beneficiaryData.celularPrefijo}
                            onChange={(e) => handleBeneficiaryDataChange('celularPrefijo', e.target.value)}
                            className="input-field w-48 flex-shrink-0"
                            title="Teclea el nombre del país para buscarlo"
                          >
                            {PREFIJOS_CELULAR.map(item => (
                              <option key={item.codigo} value={item.prefijo}>
                                {item.pais} ({item.prefijo})
                              </option>
                            ))}
                          </select>
                          <input
                            type="tel"
                            value={beneficiaryData.celular}
                            onChange={(e) => handleBeneficiaryDataChange('celular', e.target.value)}
                            className="input-field flex-1"
                            placeholder="Número de celular"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Email *
                        </label>
                        <input
                          type="email"
                          value={beneficiaryData.email}
                          onChange={(e) => handleBeneficiaryDataChange('email', e.target.value)}
                          className="input-field"
                          placeholder="Correo electrónico"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Form Navigation */}
            {isEditMode ? (
              <div className="flex justify-end mt-6 pt-4 border-t border-gray-200">
                <button
                  onClick={handleSaveBeneficiary}
                  disabled={!beneficiaryData.numeroId?.trim() || !beneficiaryData.celular || !beneficiaryData.domicilio || !beneficiaryData.email}
                  className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Guardar Cambios
                </button>
              </div>
            ) : (
              <>
                <div className="flex justify-between mt-6 pt-4 border-t border-gray-200">
                  <div className="flex space-x-2">
                    {currentFormStep > 1 && (
                      <button
                        onClick={handleFormPrev}
                        className="btn-secondary"
                      >
                        Anterior
                      </button>
                    )}
                  </div>

                  <div className="flex space-x-2">
                    {currentFormStep < 2 ? (
                      <button
                        onClick={handleFormNext}
                        disabled={verificandoDoc}
                        className="btn-primary disabled:opacity-50"
                      >
                        {verificandoDoc ? 'Verificando…' : 'Siguiente'}
                      </button>
                    ) : (
                      <div className="flex flex-col items-end gap-1">
                        <button
                          onClick={handleSaveBeneficiary}
                          disabled={!validateRequiredFields(2)}
                          className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          Crear Beneficiario
                        </button>
                        {!validateRequiredFields(2) && (
                          <span className="text-xs text-red-600">
                            Falta: {[
                              !beneficiaryData.fechaNacimiento && 'fecha de nacimiento',
                              !beneficiaryData.genero && 'género',
                              !beneficiaryData.ciudad && 'ciudad',
                              !beneficiaryData.domicilio.trim() && 'domicilio',
                              !beneficiaryData.celular.trim() && 'celular',
                              !beneficiaryData.email.trim() && 'email',
                            ].filter(Boolean).join(', ')}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Step indicator */}
                <div className="mt-4 flex justify-center">
                  <div className="flex space-x-2">
                    {[1, 2].map((step) => (
                      <div
                        key={step}
                        className={`w-3 h-3 rounded-full ${
                          step === currentFormStep ? 'bg-primary-600' :
                          step < currentFormStep ? 'bg-green-500' : 'bg-gray-300'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modal Kids: captura curso + apoderado (mismo del wizard de Crear Contrato) */}
      <KidsBeneficiarioModal
        open={showKidsModal}
        initial={{
          primerNombre: beneficiaryData.primerNombre,
          segundoNombre: beneficiaryData.segundoNombre,
          primerApellido: beneficiaryData.primerApellido,
          segundoApellido: beneficiaryData.segundoApellido,
          numeroId: beneficiaryData.numeroId,
          fechaNacimiento: beneficiaryData.fechaNacimiento,
          email: beneficiaryData.email,
          celular: beneficiaryData.celular,
          kidsData: beneficiaryKidsData || undefined,
        }}
        titularNombre={`${person.primerNombre || ''} ${person.segundoNombre || ''}`.trim()}
        titularApellidos={`${person.primerApellido || ''} ${person.segundoApellido || ''}`.trim()}
        titularDocumento={person.numeroId}
        titularEsEmpresa={(person as any).tipoPersona === 'Empresa'}
        titularCelular={person.celular}
        titularEmail={person.email}
        plataforma={person.plataforma}
        mostrarLlenos
        textoGuardar="Continuar →"
        onSave={async (v) => {
          // El modal pide el celular "solo dígitos" y suele venir con el indicativo
          // (56979615214); el form lo concatena con el prefijo → se quita si ya lo trae.
          const pref = (beneficiaryData.celularPrefijo || prefijoDePais(person.plataforma)).replace(/\D/g, '')
          const cel = (v.celular || '').replace(/\D/g, '')
          const celLocal = pref && cel.startsWith(pref) && cel.length > pref.length + 6 ? cel.slice(pref.length) : cel
          v = { ...v, celular: celLocal || v.celular }
          // Sincroniza al form los datos del beneficiario capturados en el modal.
          setBeneficiaryData(prev => ({
            ...prev,
            primerNombre: v.primerNombre ?? prev.primerNombre,
            segundoNombre: v.segundoNombre ?? prev.segundoNombre,
            primerApellido: v.primerApellido ?? prev.primerApellido,
            segundoApellido: v.segundoApellido ?? prev.segundoApellido,
            numeroId: v.numeroId ?? prev.numeroId,
            fechaNacimiento: v.fechaNacimiento ?? prev.fechaNacimiento,
            email: v.email ?? prev.email,
            celular: v.celular ?? prev.celular,
          }))
          setBeneficiaryKidsData(v.kidsData || null)
          setBeneficiaryKids(true)
          setShowKidsModal(false)
          // El modal NO guarda: lleva al paso 2 (género, ciudad, domicilio) donde se
          // pulsa "Crear Beneficiario". Antes se quedaba en el paso 1 y parecía guardado.
          if (!isEditMode && currentFormStep === 1 && v.numeroId && (await verificarBeneficiarioActivo(v.numeroId))) {
            setCurrentFormStep(2)
          }
        }}
        onCancel={() => {
          setShowKidsModal(false)
          if (!beneficiaryKidsData) setBeneficiaryKids(false)
        }}
      />

      {/* Matricular / reservar en KIDS un kid ya creado (corrige curso o salón). */}
      <KidsBeneficiarioModal
        open={!!matriculaModal}
        initial={matriculaModal?.initial}
        titularNombre={`${person.primerNombre || ''} ${person.segundoNombre || ''}`.trim()}
        titularApellidos={`${person.primerApellido || ''} ${person.segundoApellido || ''}`.trim()}
        titularDocumento={person.numeroId}
        titularEsEmpresa={(person as any).tipoPersona === 'Empresa'}
        titularCelular={person.celular}
        titularEmail={person.email}
        plataforma={person.plataforma}
        textoGuardar={matriculando ? 'Enviando a KIDS…' : 'Enviar a KIDS'}
        onSave={(v) => { if (!matriculando) guardarMatricula(v) }}
        onCancel={() => { if (!matriculando) setMatriculaModal(null) }}
      />

      {/* Modificar un beneficiario Kids: datos + curso + apoderado. */}
      <KidsBeneficiarioModal
        open={!!kidsEdit}
        initial={kidsEdit?.initial}
        titulo={kidsEdit?.enfocarApoderado ? 'Modificar apoderado' : 'Modificar beneficiario Kids'}
        enfocarApoderado={kidsEdit?.enfocarApoderado === true}
        cursoFijo={kidsEdit?.cursoFijo}
        titularNombre={`${person.primerNombre || ''} ${person.segundoNombre || ''}`.trim()}
        titularApellidos={`${person.primerApellido || ''} ${person.segundoApellido || ''}`.trim()}
        titularDocumento={person.numeroId}
        titularEsEmpresa={(person as any).tipoPersona === 'Empresa'}
        titularCelular={person.celular}
        titularEmail={person.email}
        plataforma={person.plataforma}
        textoGuardar={guardandoKidsEdit ? 'Guardando…' : 'Guardar cambios'}
        onSave={(v) => guardarEdicionKids(v)}
        onCancel={() => { if (!guardandoKidsEdit) setKidsEdit(null) }}
      />

      {/* Confirmación antes de AGREGAR un beneficiario */}
      {showConfirmAlta && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-lg p-6 max-w-md w-full">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Confirmar nuevo beneficiario</h3>
            <p className="text-sm text-gray-600 mb-4">Se va a agregar esta persona al contrato. Revise que sea el contrato correcto.</p>
            <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 mb-4 text-sm">
              <div className="px-3 py-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wide block">Beneficiario</span>{[beneficiaryData.primerNombre, beneficiaryData.segundoNombre, beneficiaryData.primerApellido, beneficiaryData.segundoApellido].filter(Boolean).join(' ')}</div>
              <div className="px-3 py-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wide block">Documento</span><span className="font-mono">{(beneficiaryData.numeroId || '').toUpperCase().replace(/[.\s_-]/g, '')}</span></div>
              <div className="px-3 py-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wide block">Contrato</span><span className="font-semibold">{person.contrato}</span></div>
              <div className="px-3 py-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wide block">Titular del contrato</span>{[person.primerNombre, person.primerApellido].filter(Boolean).join(' ')}</div>
            </div>
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => setShowConfirmAlta(false)} disabled={isSavingBeneficiary}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">Cancelar</button>
              <button type="button" disabled={isSavingBeneficiary}
                onClick={async () => {
                  setIsSavingBeneficiary(true)
                  try { await doSaveBeneficiary() } finally { setIsSavingBeneficiary(false); setShowConfirmAlta(false) }
                }}
                className="px-5 py-2 text-sm font-semibold text-white bg-primary-600 rounded-lg hover:bg-primary-700 disabled:opacity-50">
                {isSavingBeneficiary ? 'Agregando…' : 'Sí, agregar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmación de cambios del beneficiario */}
      {showConfirmChangesModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-lg p-6 max-w-lg w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-gray-900 mb-1">Confirmar cambios</h3>
            <p className="text-sm text-gray-600 mb-4">
              Vas a modificar {pendingChanges.length === 1 ? 'el siguiente campo' : `los siguientes ${pendingChanges.length} campos`} del beneficiario. Revisá antes de guardar.
            </p>

            <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 mb-4">
              {pendingChanges.map(c => (
                <div key={c.label} className="px-3 py-2.5">
                  <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">{c.label}</div>
                  <div className="flex items-center gap-2 text-sm flex-wrap">
                    <span className="line-through text-red-600 bg-red-50 px-1.5 py-0.5 rounded font-mono text-xs break-all">{c.from}</span>
                    <span className="text-gray-400">→</span>
                    <span className="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-mono text-xs font-semibold break-all">{c.to}</span>
                  </div>
                </div>
              ))}
            </div>

            {pendingChanges.some(c => c.label === 'Número de Identificación') && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3">
                <p className="text-xs text-amber-800">
                  ⚠️ Estás cambiando el <strong>número de identificación</strong>. Se actualizará también en <strong>ACADEMICA</strong> y en su <strong>usuario de acceso</strong> para no romper el vínculo.
                </p>
              </div>
            )}
            {pendingChanges.some(c => c.label.includes('Nombre') || c.label.includes('Apellido')) && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3">
                <p className="text-xs text-amber-800 font-semibold mb-1">
                  ⚠️ Estás cambiando el <strong>nombre</strong>. Se actualizará en todos estos lugares:
                </p>
                <ul className="text-xs text-amber-800 list-disc list-inside space-y-0.5">
                  <li>Su <strong>ficha académica</strong> (ACADEMICA)</li>
                  <li>Sus <strong>listas de asistencia</strong> — el nombre está copiado en cada clase agendada</li>
                  <li>Su <strong>usuario de acceso</strong> (con el que inicia sesión)</li>
                  <li>El <strong>registro financiero</strong> del contrato, si es el titular</li>
                </ul>
                <p className="text-xs text-amber-700 mt-1">
                  Se aplica todo junto: si algo falla, no se guarda ningún cambio.
                </p>
              </div>
            )}
            {pendingChanges.some(c => c.label === 'Email') && (
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 mb-3">
                <p className="text-xs text-blue-800">
                  ℹ️ Al cambiar el <strong>email</strong> también cambia el <strong>usuario con el que inicia sesión</strong>.
                </p>
              </div>
            )}

            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowConfirmChangesModal(false)}
                disabled={isSavingBeneficiary}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  setIsSavingBeneficiary(true)
                  try {
                    await doSaveBeneficiary()
                    setShowConfirmChangesModal(false)
                  } finally {
                    setIsSavingBeneficiary(false)
                  }
                }}
                disabled={isSavingBeneficiary}
                className="px-5 py-2 text-sm font-semibold text-white bg-primary-600 rounded-lg hover:bg-primary-700 disabled:opacity-50"
              >
                {isSavingBeneficiary ? 'Guardando…' : 'Confirmar cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteModal && beneficiaryToDelete && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="mb-4">
              <h3 className="text-lg font-medium text-gray-900">
                Eliminar Beneficiario
              </h3>
            </div>

            <div className="mb-4">
              <p className="text-sm text-gray-500">
                ¿Estás seguro de que quieres eliminar a{' '}
                <span className="font-medium text-gray-900">
                  {beneficiaryToDelete.nombre} {beneficiaryToDelete.apellido}
                </span>
                ?
              </p>
              <p className="text-sm text-gray-500 mt-2">
                Esta acción eliminará el beneficiario tanto de la plataforma como de Académica y no se puede deshacer.
              </p>
            </div>

            <div className="flex items-center space-x-3">
              <button
                onClick={cancelDeleteBeneficiary}
                disabled={isDeletingBeneficiary}
                className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancelar
              </button>
              <button
                onClick={confirmDeleteBeneficiary}
                disabled={isDeletingBeneficiary}
                className="flex-1 bg-red-600 border border-transparent rounded-md px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
              >
                {isDeletingBeneficiary ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Eliminando...
                  </>
                ) : (
                  'Eliminar'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Protección de Historial Modal (automático, informativo) */}
      {proteccionModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center mb-3">
              <div className={`flex-shrink-0 w-10 h-10 rounded-full flex items-center justify-center mr-3 ${proteccionStatus === 'error' ? 'bg-red-100' : proteccionStatus === 'done' ? 'bg-emerald-100' : 'bg-amber-100'}`}>
                <span className="text-xl">{proteccionStatus === 'error' ? '⚠️' : proteccionStatus === 'done' ? '✅' : '📚'}</span>
              </div>
              <h3 className="text-lg font-semibold text-gray-900">
                {proteccionStatus === 'done' ? 'Historial protegido'
                  : proteccionStatus === 'error' ? 'No se pudo proteger el historial'
                  : 'Protegiendo historial…'}
              </h3>
            </div>

            <div className="mb-4 text-sm text-gray-600 space-y-2">
              <p>
                <span className="font-medium text-gray-900">{proteccionModal.nombre}</span>{' '}
                (ID {proteccionModal.numeroId}) ya tomó el programa
                {proteccionModal.contratoViejo ? (
                  <> en el contrato <span className="font-medium text-gray-900">{proteccionModal.contratoViejo}</span></>
                ) : ' en un contrato anterior'}{' '}
                (<span className="font-medium text-gray-900">{proteccionModal.bookings} agendamiento(s)</span>).
              </p>

              {proteccionStatus === 'running' && (
                <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-md p-3 text-amber-800">
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-amber-600"></div>
                  Generando el informe (PDF), adjuntándolo a la documentación del titular y limpiando la ficha…
                </div>
              )}
              {proteccionStatus === 'done' && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-md p-3 text-emerald-800">
                  {proteccionMsg}
                </div>
              )}
              {proteccionStatus === 'error' && (
                <div className="bg-red-50 border border-red-200 rounded-md p-3 text-red-800">
                  {proteccionMsg}
                </div>
              )}
            </div>

            <div className="flex items-center space-x-3">
              {proteccionStatus === 'error' && (
                <button
                  onClick={() => runProteccion(proteccionModal)}
                  className="flex-1 bg-amber-600 border border-transparent rounded-md px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
                >
                  Reintentar
                </button>
              )}
              <button
                onClick={() => setProteccionModal(null)}
                disabled={proteccionStatus === 'running'}
                className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {proteccionStatus === 'done' ? 'Entendido' : proteccionStatus === 'error' ? 'Cerrar' : 'Espere…'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Estado Change Confirmation Modal */}
      {showEstadoModal && pendingEstado && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center mb-4">
              <div className="flex-shrink-0">
                <div className={`h-8 w-8 rounded-full flex items-center justify-center ${originalEstado === 'Aprobado' ? 'bg-red-100' : 'bg-blue-100'}`}>
                  <span className={`text-sm font-bold ${originalEstado === 'Aprobado' ? 'text-red-600' : 'text-blue-600'}`}>!</span>
                </div>
              </div>
              <div className="ml-3">
                <h3 className={`text-lg font-medium ${originalEstado === 'Aprobado' ? 'text-red-700' : 'text-gray-900'}`}>
                  {originalEstado === 'Aprobado' ? 'Advertencia: el contrato ya está APROBADO' : 'Confirmar Cambio de Estado'}
                </h3>
              </div>
            </div>

            <div className="mb-4">
              <p className="text-sm text-gray-500">
                ¿Estás seguro de que quieres cambiar el estado de{' '}
                <span className="font-medium text-gray-900">
                  {person.primerNombre} {person.primerApellido}
                </span>{' '}
                a{' '}
                <span className="font-medium text-gray-900">
                  {etiquetaEstado(pendingEstado)}
                </span>
                ?
              </p>
              {pendingEstado === 'Contrato nulo' && (
                <div className="mt-3 p-3 bg-red-50 border border-red-300 rounded text-xs text-red-800">
                  <strong>⚠ Contrato nulo:</strong> el contrato <strong>{person.contrato}</strong> se inactiva (titular y
                  beneficiarios) y <strong>podrá borrarse definitivamente con todos sus registros</strong> en la Limpieza de Anulados.
                  Si el problema lo puede corregir Comercial, use <strong>Pendiente Comercial</strong>.
                  <label className="flex items-start gap-2 mt-2">
                    <input type="checkbox" checked={estadoAck} onChange={(e) => setEstadoAck(e.target.checked)} className="mt-0.5" />
                    <span>Confirmo que este contrato es nulo y que podrá borrarse con sus registros.</span>
                  </label>
                </div>
              )}
              {pendingEstado === PENDIENTE_COMERCIAL && (
                <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-800">
                  El contrato vuelve a <strong>Comercial</strong> para corregir lo indicado en el motivo. No se inactiva a nadie
                  y se puede volver a aprobar.
                </div>
              )}
              {originalEstado === 'Aprobado' && pendingEstado === 'Pendiente' && (
                <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
                  <strong>🔒 Se bloqueará el login de los beneficiarios.</strong> Pasar a{' '}
                  <strong>Pendiente</strong> deja a{' '}
                  <strong>{currentBeneficiaries.length}</strong> beneficiario(s) sin acceso a la
                  plataforma (el titular no se ve afectado). Es reversible: al volver a{' '}
                  <strong>Aprobado</strong> se reactiva su acceso.
                </div>
              )}
              {originalEstado === 'Aprobado' && SIMPLE_CONFIRM_POST_APPROVAL.includes(pendingEstado) && (
                <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded text-xs text-amber-800">
                  <strong>⚠ Atención:</strong> el contrato ya está <strong>Aprobado</strong>.
                  Verifica que ningún beneficiario esté actualmente en clase activa y
                  que el contrato no tenga OnHold o extensión en curso antes de confirmar.
                </div>
              )}
              {['Devuelto', 'Rechazado'].includes(pendingEstado) && (
                <div className="mt-3 p-3 bg-gray-100 border border-gray-300 rounded text-xs text-gray-800">
                  <strong>🗑️ Depuración semanal:</strong> los contratos anulados (<em>{pendingEstado}</em>) se
                  <strong> borran definitivamente cada semana</strong> desde <em>Mantenimiento › Contratos › Limpieza de Anulados</em>.
                  Queda solo un registro de referencia para consulta. Si el contrato podría reactivarse, no lo anule.
                </div>
              )}
              {pendingEstado === 'Aprobado' && originalEstado !== 'Aprobado' && (
                <p className="mt-3 text-xs text-gray-600">
                  Queda registrado en el Seguimiento quién aprobó, con fecha y hora.
                </p>
              )}
              {(originalEstado === 'Aprobado' || exigeComentarioEstado(pendingEstado, person.tipoUsuario)) && (
                <div className="mt-4 space-y-3">
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Motivo del cambio <span className="text-red-600">*</span>
                    </label>
                    <textarea
                      value={estadoMotivo}
                      onChange={(e) => setEstadoMotivo(e.target.value)}
                      rows={3}
                      placeholder={originalEstado === 'Aprobado'
                        ? 'Explica por qué se cambia el estado de un contrato aprobado (mínimo 10 caracteres)'
                        : `¿Por qué pasa a "${pendingEstado}"? (mínimo ${MIN_COMENTARIO_ESTADO} caracteres)`}
                      className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:ring-2 focus:ring-red-400 focus:border-red-400"
                    />
                    <p className={`text-[11px] mt-0.5 ${estadoMotivo.trim().length >= MIN_COMENTARIO_ESTADO ? 'text-gray-400' : 'text-red-500'}`}>
                      {estadoMotivo.trim().length}/{MIN_COMENTARIO_ESTADO} caracteres mínimos · queda en el Seguimiento con tu usuario, fecha y hora.
                    </p>
                  </div>
                  {originalEstado === 'Aprobado' && <label className="flex items-start gap-2 text-xs text-gray-700">
                    <input
                      type="checkbox"
                      checked={estadoAck}
                      onChange={(e) => setEstadoAck(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>Entiendo que estoy cambiando un contrato <strong>aprobado</strong> y que el cambio queda registrado a mi nombre.</span>
                  </label>}
                </div>
              )}
              <p className="text-sm text-gray-500 mt-2">
                Este cambio se aplicará en la base de datos y será visible inmediatamente.
              </p>
            </div>

            <div className="flex items-center space-x-3">
              <button
                onClick={cancelEstadoChange}
                disabled={isUpdatingEstado}
                className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancelar
              </button>
              <button
                onClick={confirmEstadoChange}
                disabled={isUpdatingEstado
                  || (originalEstado === 'Aprobado' && (estadoMotivo.trim().length < 10 || !estadoAck))
                  || (pendingEstado === 'Contrato nulo' && !estadoAck)
                  || (exigeComentarioEstado(pendingEstado, person.tipoUsuario) && !comentarioValido(estadoMotivo))}
                className={`flex-1 border border-transparent rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center ${originalEstado === 'Aprobado' ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}
              >
                {isUpdatingEstado ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Actualizando...
                  </>
                ) : (
                  'Confirmar'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Aprobar beneficiario — comentario obligatorio (adición o reemplazo) */}
      {benefAprobar && (
        <ComentarioEstadoModal
          titulo={`Aprobar beneficiario: ${benefAprobar.nombre || 'beneficiario'}`}
          descripcion="Indica el motivo: adición de un beneficiario nuevo, reemplazo de uno existente (¿a quién reemplaza?), etc."
          estadoNuevo="Aprobado"
          onClose={() => setBenefAprobar(null)}
          onConfirm={async (c) => { const b = benefAprobar; setBenefAprobar(null); await handleApproveSpecificBeneficiary(b.id, c) }}
        />
      )}

      {/* Suspensión Administrativa — Modal de Motivo */}
      {suspendTarget && (() => {
        const isContract = suspendTarget.kind === 'contract'
        const activate = suspendTarget.activate
        const verbo = activate ? 'Reactivar' : 'Inactivar'
        const verboPasado = activate ? 'reactivado' : 'inactivado'
        const targetLabel = isContract
          ? `el contrato ${person.contrato || ''} (titular + ${currentBeneficiaries.length} beneficiario(s))`
          : `al beneficiario ${suspendTarget.beneficiary.nombre} ${suspendTarget.beneficiary.apellido}`
        const headerColor = activate ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'
        const btnColor = activate ? 'bg-green-600 hover:bg-green-700' : 'bg-yellow-600 hover:bg-yellow-700'
        return (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center mb-4">
                <div className={`h-8 w-8 rounded-full flex items-center justify-center ${headerColor}`}>
                  <span className="text-base">{activate ? '✓' : '⚠️'}</span>
                </div>
                <h3 className="ml-3 text-lg font-medium text-gray-900">
                  {verbo} {isContract ? 'Contrato' : 'Beneficiario'}
                </h3>
              </div>

              <div className="mb-4">
                <p className="text-sm text-gray-600 mb-3">
                  Vas a <strong>{verbo.toLowerCase()}</strong> {targetLabel}. Esta acción queda
                  registrada con tu usuario, fecha y motivo en el historial de la persona.
                </p>
                <label htmlFor="suspend-motivo" className="block text-sm font-medium text-gray-700 mb-1">
                  Motivo <span className="text-red-600">*</span>
                </label>
                <textarea
                  id="suspend-motivo"
                  value={suspendMotivo}
                  onChange={(e) => setSuspendMotivo(e.target.value)}
                  rows={3}
                  className="input-field"
                  placeholder={activate
                    ? 'Ej: Cliente regularizó pago / Cliente solicita reactivación'
                    : 'Ej: Cliente solicitó suspensión / Mora en pagos / Solicitud del titular'}
                  disabled={isSubmittingSuspend}
                />
                <p className="text-xs text-gray-500 mt-1">
                  El motivo será visible al hacer clic en el badge amarillo &quot;SUSPENDIDA&quot;.
                </p>
                {!activate && (
                  <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
                    <p className="font-semibold">Qué va a pasar:</p>
                    {!suspendPreview ? (
                      <p>Calculando…</p>
                    ) : (
                      <>
                        <p>• Se bloquea su acceso al panel y no podrá agendar. La vigencia del contrato sigue corriendo (no es un OnHold).</p>
                        {suspendPreview.map(p => (
                          <div key={p.nombre}>
                            {p.sigueEnOtroContrato ? (
                              <p>• <strong>{p.nombre}</strong>: sigue estudiando por otro contrato — no se tocan sus clases ni su login.</p>
                            ) : (
                              <>
                                {p.clasesFuturas > 0 && <p>• <strong>{p.nombre}</strong>: se cancelan <strong>{p.clasesFuturas}</strong> clase(s) futura(s) y se libera el cupo.</p>}
                                {p.correoCompartidoCon && <p>• <strong>{p.nombre}</strong>: su correo lo usa también <strong>{p.correoCompartidoCon}</strong> — su login NO se bloquea para no dejar sin acceso al otro.</p>}
                              </>
                            )}
                            {p.esKids && <p>• <strong>{p.nombre}</strong>: es Kids — su contrato en KIDS queda suspendido y su acceso a KIDS bloqueado.</p>}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center space-x-3">
                <button
                  type="button"
                  onClick={cancelSuspendAction}
                  disabled={isSubmittingSuspend}
                  className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={confirmSuspendAction}
                  disabled={isSubmittingSuspend || !suspendMotivo.trim()}
                  className={`flex-1 ${btnColor} border border-transparent rounded-md px-4 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center`}
                >
                  {isSubmittingSuspend ? (
                    <>
                      <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                      Aplicando...
                    </>
                  ) : (
                    `Confirmar ${verbo}`
                  )}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Modal: beneficiario que aún no es usuario académico */}
      {beneficiarioDuplicado && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold text-red-700">Ya hay un beneficiario activo con ese documento</h3>
            {beneficiarioDuplicado.mensaje ? (
              <p className="text-sm text-gray-700">{beneficiarioDuplicado.mensaje}</p>
            ) : (
              <p className="text-sm text-gray-700">
                El número de identificación <strong>{beneficiarioDuplicado.numeroId}</strong> ya es beneficiario activo:
                {' '}<strong>{beneficiarioDuplicado.nombre || 'sin nombre'}</strong>, contrato{' '}
                <strong>{beneficiarioDuplicado.contrato}</strong>
                {beneficiarioDuplicado.aprobado ? ' (aprobado)' : ' (pendiente de aprobación)'}.
              </p>
            )}
            <p className="text-sm text-gray-600">
              Una persona solo puede ser beneficiaria de un contrato vigente. Para agregarla aquí, el otro contrato debe
              estar finalizado, anulado o retractado.
            </p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex justify-end gap-2">
              {beneficiarioDuplicado.titularId && (
                <a
                  href={`/person/${encodeURIComponent(beneficiarioDuplicado.titularId)}`}
                  target="_blank" rel="noopener noreferrer"
                  className="px-4 py-2 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50"
                >
                  Ver ese contrato
                </a>
              )}
              <button
                type="button"
                onClick={() => setBeneficiarioDuplicado(null)}
                className="px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}

      {sinAcademico && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-sm w-full p-6 text-center space-y-4">
            <div className="text-4xl">🎓</div>
            <h3 className="text-lg font-bold text-gray-900">Aún no es usuario académico</h3>
            <p className="text-sm text-gray-600">
              {sinAcademico.enWelcome ? (
                <><strong>{sinAcademico.nombre}</strong> está en <strong>WELCOME</strong>. Será usuario académico cuando pase a <strong>BN1</strong> (tras asistir a su sesión Welcome).</>
              ) : (
                <><strong>{sinAcademico.nombre}</strong> aún no está con perfil académico.</>
              )}
            </p>
            <button
              type="button"
              onClick={() => setSinAcademico(null)}
              className="w-full px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700"
            >
              Entendido
            </button>
          </div>
        </div>
      )}

    </div>
  )
}