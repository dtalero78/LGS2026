'use client'

import { useEffect, useState } from 'react'
import { Person } from '@/types'
import { formatDate } from '@/lib/utils'
import { ArrowDownTrayIcon, ArrowUpTrayIcon, DocumentTextIcon, PhotoIcon, BanknotesIcon, ClipboardDocumentListIcon, ClockIcon, PencilSquareIcon } from '@heroicons/react/24/outline'
import { PermissionGuard } from '@/components/permissions'
import { PersonPermission, ComercialPermission, AprobacionPermission } from '@/types/permissions'
import { usePermissions } from '@/hooks/usePermissions'
import { api, handleApiError } from '@/hooks/use-api'
import toast from 'react-hot-toast'
import PersonContractViewer from './PersonContractViewer'
import SuspendidaBadge from '@/components/common/SuspendidaBadge'
import DocumentosReciboModal from '@/components/common/DocumentosReciboModal'
import SeguimientoContratoModal from '@/components/common/SeguimientoContratoModal'
import NotasComercialModal from '@/components/common/NotasComercialModal'
import StudentOnHold from '@/components/student/StudentOnHold'
import ExtensionVigencia from '@/components/student/ExtensionVigencia'

interface PersonGeneralProps {
  person: Person
  /** Si true, muestra el badge "SUSPENDIDA" en la fila de botones. */
  isSuspendida?: boolean
}

export default function PersonGeneral({ person, isSuspendida }: PersonGeneralProps) {
  // Botón "Resumen": permiso propio PERSON.INFO.RESUMEN, o (como antes) Matrículas VER + DETALLE.
  const { hasPermission } = usePermissions()
  const [showDocuments, setShowDocuments] = useState(false)
  const [showRecibo, setShowRecibo] = useState(false)
  const [showDocReciboModal, setShowDocReciboModal] = useState(false)
  const [showSeguimiento, setShowSeguimiento] = useState(false)
  const [showNotas, setShowNotas] = useState(false)
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([])

  // Recibo de inscripción (PEOPLE.reciboInscripcion, INDEPENDIENTE de la documentación).
  const reciboInsc = (() => {
    const raw = (person as any).reciboInscripcion
    if (!raw) return null
    if (typeof raw === 'string') { try { return JSON.parse(raw) } catch { return null } }
    return raw
  })()

  // Descargar contrato PDF
  const downloadContrato = () => {
    if (!person._id) {
      alert('No se puede descargar el contrato: ID no disponible')
      return
    }
    // Endpoint unificado: respeta el interruptor bsl/LGS de archivado.
    window.open(`/api/contracts/${person._id}/download-pdf`, '_blank')
  }

  // Ver documentación
  const viewDocuments = () => {
    setShowDocuments(true)
  }

  const [docs, setDocs] = useState(() => {
    const rawDocs: any[] = (person as any).documentacion || []
    return rawDocs.map((entry: any) => {
      if (typeof entry === 'string') {
        const urlMatch = entry.match(/wix:image:\/\/v1\/([^/]+)\//)
        const url = urlMatch ? `https://static.wixstatic.com/media/${urlMatch[1]}` : entry
        const nameMatch = entry.match(/\/([^/#]+?)(?:#|$)/)
        const nombre = nameMatch ? decodeURIComponent(nameMatch[1]) : 'Documento'
        const tipo = entry.includes('.pdf') ? 'application/pdf' : 'image/jpeg'
        return { url, nombre, tipo }
      }
      return entry as { url: string; nombre: string; tipo?: string; fechaSubida?: string }
    })
  })

  const handleFileUpload = async (files: File[]) => {
    if (!files.length) return
    for (const file of files) {
      setUploadingFiles(prev => [...prev, file.name])
      try {
        const formData = new FormData()
        formData.append('file', file)
        const uploadRes = await fetch(`/api/contracts/${person._id}/upload-url`, {
          method: 'POST',
          body: formData,
        })
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({}))
          throw new Error(err.error || `Upload failed: ${uploadRes.status}`)
        }
        const { publicUrl } = await uploadRes.json()
        const saved = await api.post(`/api/contracts/${person._id}/documents`, {
          url: publicUrl,
          nombre: file.name,
          tipo: file.type,
        })
        setDocs(saved.documentacion || [])
        toast.success(`${file.name} subido`)
      } catch (err) {
        handleApiError(err, `Error subiendo ${file.name}`)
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
      handleFileUpload(Array.from(input.files || []))
      document.body.removeChild(input)
    })
    input.click()
  }

  // ── Programa Kids (solo beneficiarios Kids) ──
  // `kidsInscripcion` lo adjunta el API de people/[id] desde KIDS_INSCRIPCIONES.
  const esKids = (person as any).kids === true
  const esBeneficiarioKids = esKids && (person as any).tipoUsuario === 'BENEFICIARIO'
  const ki = (person as any).kidsInscripcion || null

  // Estado real del niño en KIDS2026 (situacion CURSANDO/SUSPENDIDO/NO_CURSANDO).
  // Se consulta aparte para que KIDS lento/caído no frene la ficha.
  const [kidsEstado, setKidsEstado] = useState<any | null>(null)
  const [kidsEstadoLoading, setKidsEstadoLoading] = useState(false)
  useEffect(() => {
    if (!esKids || !person._id) return
    let cancel = false
    setKidsEstadoLoading(true)
    fetch(`/api/postgres/people/${person._id}/kids-estado`)
      .then(r => r.json())
      .then(d => { if (!cancel) setKidsEstado(d) })
      .catch(() => { if (!cancel) setKidsEstado({ estado: 'ERROR', mensaje: 'No se pudo consultar KIDS' }) })
      .finally(() => { if (!cancel) setKidsEstadoLoading(false) })
    return () => { cancel = true }
  }, [esKids, person._id])

  const KIDS_SITUACION: Record<string, { label: string; cls: string }> = {
    CURSANDO: { label: 'KIDS: Cursando', cls: 'bg-green-100 text-green-800 border-green-200' },
    SUSPENDIDO: { label: 'KIDS: Suspendido (contrato en pausa)', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
    NO_CURSANDO: { label: 'KIDS: No cursando', cls: 'bg-red-100 text-red-800 border-red-200' },
  }
  const kidsFilas: { label: string; value: string }[] = ki
    ? ([
        ['Campaña', ki.campaign],
        ['Curso', ki.tipoCurso],
        ['Salón', ki.salonNombre],
        ['Horario', ki.horario],
        ['Apoderado', [ki.apoderado, ki.apoderadoApellidos].filter(Boolean).join(' ').trim()],
        ['Documento apoderado', ki.apoderadoDoc],
        ['Parentesco', ki.parentesco],
        ['Teléfono apoderado', ki.apoderadoTelefono],
        ['Correo apoderado', ki.apoderadoMail],
      ] as Array<[string, any]>)
        .filter(([, v]) => v != null && String(v).trim() !== '')
        .map(([label, value]) => ({ label, value: String(value) }))
    : []

  return (
    <div className="space-y-8">
      {/* Action Buttons + Suspendida badge */}
      <div className="flex items-center flex-wrap gap-3">
        {/* Resumen de la matrícula (misma vista de Comercial › Matrículas, con
            "Ver ficha" / "Ver usuario"). Acepta el _id del titular o de un beneficiario. */}
        {(hasPermission(PersonPermission.RESUMEN as any) ||
          (hasPermission(ComercialPermission.MATRICULAS_VER as any) && hasPermission(ComercialPermission.MATRICULAS_DETALLE as any))) && (
          <a
            href={`/dashboard/comercial/matriculas/${person._id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-md hover:bg-indigo-700 text-sm font-medium"
            title="Ver el resumen de la matrícula"
          >
            <ClipboardDocumentListIcon className="h-4 w-4" />
            Resumen
          </a>
        )}
        {/* Seguimiento del contrato: bitácora de titular + beneficiarios (carga al abrir). */}
        {hasPermission(PersonPermission.SEGUIMIENTO as any) && (
          <button type="button" onClick={() => setShowSeguimiento(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-amber-400 text-gray-900 rounded-md hover:bg-amber-500 text-sm font-medium"
            title="Ver todo lo que ha pasado con el contrato: quién y cuándo">
            <ClockIcon className="h-4 w-4" />
            Seguimiento
          </button>
        )}
        {showSeguimiento && <SeguimientoContratoModal personaId={person._id} onClose={() => setShowSeguimiento(false)} />}
        {/* Notas Comercial: notas inmutables del contrato (hoy las escribe Aprobación). */}
        {hasPermission(PersonPermission.NOTA_COMERCIAL_VER as any) && (
          <button type="button" onClick={() => setShowNotas(true)}
            className="inline-flex items-center gap-2 px-4 py-2 bg-sky-400 text-gray-900 rounded-md hover:bg-sky-300 text-sm font-medium"
            title="Notas comerciales del contrato">
            <PencilSquareIcon className="h-4 w-4" />
            Notas Comercial
          </button>
        )}
        {showNotas && <NotasComercialModal personaId={person._id} onClose={() => setShowNotas(false)} />}
        <PermissionGuard permission={PersonPermission.VER_CONTRATO}>
          <PersonContractViewer person={person as any} />
        </PermissionGuard>
        {/* Beneficiario Kids: el contrato y su documentación/recibo se gestionan
            desde la ficha del TITULAR; aquí no se ofrecen. */}
        {!esBeneficiarioKids && (
          <PermissionGuard permission={PersonPermission.DESCARGAR_CONTRATO}>
            <button
              onClick={downloadContrato}
              className="btn-primary flex items-center space-x-2"
            >
              <ArrowDownTrayIcon className="h-4 w-4" />
              <span>Descargar Contrato</span>
            </button>
          </PermissionGuard>
        )}
        {!esBeneficiarioKids && (
          <PermissionGuard permission={PersonPermission.VER_DOCUMENTACION}>
            <button
              onClick={() => setShowDocReciboModal(true)}
              className="btn-secondary flex items-center space-x-2"
              title="Ver, subir documentación y recibo"
            >
              <DocumentTextIcon className="h-4 w-4" />
              <span>Documentación y recibo</span>
            </button>
          </PermissionGuard>
        )}
        <SuspendidaBadge
          show={!!isSuspendida}
          suspenddata={person.suspenddata ?? null}
          suspendcount={person.suspendcount}
        />
      </div>

      {/* Main Layout - Two Columns */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Left Column - Personal Data */}
        <div>
          <h3 className="text-lg font-medium text-gray-900 mb-4">👤 Datos Personales</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">Primer Nombre</label>
              <p className="mt-1 text-sm text-gray-900">{person.primerNombre || 'No especificado'}</p>
            </div>
            {person.segundoNombre && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Segundo Nombre</label>
                <p className="mt-1 text-sm text-gray-900">{person.segundoNombre}</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700">Primer Apellido</label>
              <p className="mt-1 text-sm text-gray-900">{person.primerApellido || 'No especificado'}</p>
            </div>
            {person.segundoApellido && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Segundo Apellido</label>
                <p className="mt-1 text-sm text-gray-900">{person.segundoApellido}</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700">Número de Documento</label>
              <p className="mt-1 text-sm text-gray-900">{person.numeroId}</p>
            </div>
            {person.fechaNacimiento && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Fecha de Nacimiento</label>
                <p className="mt-1 text-sm text-gray-900">{formatDate(person.fechaNacimiento)}</p>
              </div>
            )}
            {person.plataforma && (
              <div>
                <label className="block text-sm font-medium text-gray-700">País/Plataforma</label>
                <span className="mt-1 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary-100 text-primary-800">
                  {person.plataforma}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right Column - Contact and Location */}
        <div>
          <h3 className="text-lg font-medium text-gray-900 mb-4">📍 Contacto y Ubicación</h3>
          <div className="space-y-4">
            {person.celular && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Celular</label>
                <p className="mt-1 text-sm text-gray-900">{person.celular}</p>
              </div>
            )}
            {person.email && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Email</label>
                <p className="mt-1 text-sm text-gray-900">{person.email}</p>
              </div>
            )}
            {person.domicilio && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Domicilio</label>
                <p className="mt-1 text-sm text-gray-900">{person.domicilio}</p>
              </div>
            )}
            {person.ciudad && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Ciudad</label>
                <p className="mt-1 text-sm text-gray-900">{person.ciudad}</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Libro de Producción (solo titular): casillas manuales + escalera comercial del día de la matrícula */}
      {(person as any).tipoUsuario === 'TITULAR' && <LibroProduccionTitular person={person} />}

      {/* Programa Kids (beneficiarios Kids) */}
      {esKids && (
        <div>
          <h3 className="text-lg font-medium text-fuchsia-700 mb-4 flex items-center gap-2">
            🧒 Programa Kids
          </h3>
          {/* Estado en KIDS2026 (situacion) */}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {kidsEstadoLoading ? (
              <span className="text-sm text-gray-500 italic">Consultando estado en KIDS…</span>
            ) : kidsEstado?.estado === 'OK' && kidsEstado.situacion && KIDS_SITUACION[kidsEstado.situacion] ? (
              <>
                <span className={`inline-flex items-center px-3 py-1 rounded-full border text-sm font-semibold ${KIDS_SITUACION[kidsEstado.situacion].cls}`}>
                  {KIDS_SITUACION[kidsEstado.situacion].label}
                </span>
                {kidsEstado.detalle && <span className="text-sm text-gray-600">{kidsEstado.detalle}</span>}
              </>
            ) : kidsEstado?.estado === 'SIN_REGISTRO' ? (
              <span className="inline-flex items-center px-3 py-1 rounded-full border text-sm font-semibold bg-gray-100 text-gray-700 border-gray-200">
                Sin registro en KIDS
              </span>
            ) : kidsEstado ? (
              <span className="text-sm text-gray-500 italic">
                Estado KIDS no disponible{kidsEstado.mensaje ? ` — ${kidsEstado.mensaje}` : ''}
              </span>
            ) : null}
          </div>
          {kidsFilas.length > 0 ? (
            <div className="rounded-lg border border-fuchsia-200 bg-fuchsia-50 p-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
                {kidsFilas.map(f => (
                  <div key={f.label}>
                    <label className="block text-sm font-medium text-gray-700">{f.label}</label>
                    <p className="mt-1 text-sm text-gray-900 break-words">{f.value}</p>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-sm text-gray-500 italic">Beneficiario Kids — sin detalle de inscripción registrado.</p>
          )}
          {/* OnHold del kid: el mismo de LGS, sincronizado con KIDS2026 (src/lib/kids-onhold.ts).
              Un kid no tiene ficha académica en LGS, por eso va aquí y no en /student/[id]. */}
          {esBeneficiarioKids && (
            <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
              <ExtensionVigencia
                peopleId={person._id}
                nombre={[(person as any).primerNombre, (person as any).primerApellido].filter(Boolean).join(' ')}
                finalContrato={(person as any).finalContrato || null}
                vigencia={(person as any).vigencia ?? null}
                extensionCount={Number((person as any).extensionCount) || 0}
                extensionHistory={Array.isArray((person as any).extensionHistory) ? (person as any).extensionHistory : []}
              />
              <StudentOnHold
                studentId={person._id}
                peopleId={person._id}
                numeroId={String((person as any).numeroId || '')}
                estadoInactivo={(person as any).estadoInactivo === true}
                currentFechaOnHold={(person as any).fechaOnHold || null}
                currentFechaFinOnHold={(person as any).fechaFinOnHold || null}
                onHoldCount={Number((person as any).onHoldCount) || 0}
                onHoldHistory={Array.isArray((person as any).onHoldHistory) ? (person as any).onHoldHistory : []}
              />
              <p className="lg:col-span-2 text-xs text-gray-500">
                La extensión de vigencia y el OnHold se aplican también en KIDS2026 (misma fecha final; en OnHold el niño queda en pausa y sin acceso allá), y los que se hagan en KIDS se reflejan aquí.
              </p>
            </div>
          )}
        </div>
      )}

      {/* System Details */}
      <div className="bg-gray-50 rounded-lg p-4">
        <h4 className="text-sm font-medium text-gray-800 mb-2">Detalles del Sistema</h4>
        <div className="text-xs text-gray-500 space-y-1">
          <p>• ID del Sistema: {person._id}</p>
          <p>• Fecha de Registro: {formatDate(person.fechaCreacion)}</p>
          <p>• Última Actualización: {formatDate(person.fechaCreacion)}</p>
        </div>
      </div>

      {/* Modal unificado Documentación + Recibo (mismo de Matrículas) */}
      <DocumentosReciboModal
        open={showDocReciboModal}
        personId={person._id ?? null}
        subtitulo={`${[person.primerNombre, person.primerApellido].filter(Boolean).join(' ')}${person.contrato ? ` · Contrato ${person.contrato}` : ''}`}
        onClose={() => setShowDocReciboModal(false)}
      />
    </div>
  )
}

function getEstadoBadgeClass(estado: string): string {
  switch (estado) {
    case 'Aprobado':
      return 'badge-success'
    case 'Pendiente':
      return 'badge-warning'
    case 'Rechazado':
      return 'badge-danger'
    case 'Contrato nulo':
      return 'badge-danger'
    case 'Devuelto':
      return 'badge-warning'
    default:
      return 'badge-info'
  }
}
/**
 * Bloque "Libro de Producción" de la ficha del titular: casillas Suscripción de pago y
 * Prixus (PATCH /api/postgres/libro-produccion/[id]/casillas, permiso
 * APROBACION.LIBRO_PRODUCCION.CASILLAS) y la escalera comercial del día de la
 * matrícula (solo lectura; la llena el CRM al crear el contrato).
 */
function LibroProduccionTitular({ person }: { person: Person }) {
  const p = person as any
  const { hasPermission } = usePermissions()
  const puede = hasPermission(AprobacionPermission.LIBRO_PRODUCCION_CASILLAS as any)
  const [casillas, setCasillas] = useState({ suscripcionPago: p.suscripcionPago === true, prixus: p.prixus === true })
  const [guardando, setGuardando] = useState(false)

  const marcar = async (campo: 'suscripcionPago' | 'prixus', valor: boolean) => {
    setGuardando(true)
    try {
      const res = await fetch(`/api/postgres/libro-produccion/${person._id}/casillas`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [campo]: valor }),
      })
      const j = await res.json()
      if (!res.ok || !j?.success) throw new Error(j?.details || j?.error || `Error ${res.status}`)
      setCasillas({ suscripcionPago: j.casillas.suscripcionPago, prixus: j.casillas.prixus })
      toast.success('Guardado')
    } catch (e: any) {
      toast.error(`No se pudo guardar: ${e?.message || ''}`)
    } finally {
      setGuardando(false)
    }
  }

  const escalera: [string, string | null | undefined][] = [
    ['Full Executive', p.fullExecutive], ['Jefe de grupo', p.jefeGrupo], ['Gerente', p.gerente],
    ['Gerente división', p.gerenteDivision], ['Sales Manager', p.salesManager], ['Filial', p.filial],
    ['Origen matrícula', p.origenMatricula],
  ]
  const conEscalera = escalera.some(([, v]) => v)

  return (
    <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-4">
      <h3 className="text-lg font-medium text-gray-900 mb-3">📒 Libro de Producción</h3>
      <div className="flex flex-wrap gap-6 mb-3">
        {([['suscripcionPago', 'Suscripción de pago'], ['prixus', 'Prixus']] as const).map(([k, l]) => (
          <label key={k} className={`inline-flex items-center gap-2 text-sm text-gray-800 ${puede ? 'cursor-pointer' : 'opacity-80'}`}>
            <input type="checkbox" checked={casillas[k]} disabled={!puede || guardando}
              onChange={e => marcar(k, e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-indigo-600" />
            {l}
          </label>
        ))}
      </div>
      {conEscalera ? (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-2">
          {escalera.map(([l, v]) => (
            <div key={l}>
              <div className="text-xs font-medium text-gray-500">{l}</div>
              <div className="text-sm text-gray-900">{v || '—'}</div>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-gray-500">Escalera comercial sin registrar (la envía el CRM al crear el contrato).</p>
      )}
    </div>
  )
}
