'use client'

import { useState, useEffect } from 'react'
import { Student } from '@/types'
import { formatDate, calcularEdad } from '@/lib/utils'
import { MessageCircle, Loader2, Check, AlertCircle } from 'lucide-react'
import { ArrowUpTrayIcon, DocumentTextIcon } from '@heroicons/react/24/outline'
import { PermissionGuard } from '@/components/permissions'
import { PersonPermission, StudentPermission } from '@/types/permissions'
import { api, handleApiError } from '@/hooks/use-api'
import toast from 'react-hot-toast'
import SuspendidaBadge from '@/components/common/SuspendidaBadge'

interface StudentGeneralProps {
  student: Student
  /** Si true, muestra el badge "SUSPENDIDA" en la fila de botones. */
  isSuspendida?: boolean
}

/** Badge con el número de veces que se envió un mensaje. */
function Contador({ n, color }: { n: number; color: string }) {
  return (
    <span
      title={`Enviado ${n} ${n === 1 ? 'vez' : 'veces'}`}
      className={`inline-flex items-center justify-center min-w-[1.75rem] h-6 px-1.5 rounded-full text-xs font-bold ${color}`}
    >
      {n}
    </span>
  )
}

export default function StudentGeneral({ student, isSuspendida }: StudentGeneralProps) {
  const [sendingWhatsApp, setSendingWhatsApp] = useState(false)
  const [whatsAppSent, setWhatsAppSent] = useState(false)
  const [whatsAppError, setWhatsAppError] = useState<string | null>(null)
  const [sendingProfileOnly, setSendingProfileOnly] = useState(false)
  const [profileOnlySent, setProfileOnlySent] = useState(false)
  const [sendingReagendar, setSendingReagendar] = useState(false)
  const [reagendarSent, setReagendarSent] = useState(false)
  const [msgCounts, setMsgCounts] = useState<{ welcome: number; soloPerfil: number; reagendar: number }>({ welcome: 0, soloPerfil: 0, reagendar: 0 })
  const [showDocuments, setShowDocuments] = useState(false)
  const [uploadingFiles, setUploadingFiles] = useState<string[]>([])
  const [editingPassword, setEditingPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)
  const [displayPassword, setDisplayPassword] = useState(student.claveLogin || student.clave || '')

  // The PEOPLE _id for document API calls
  const peopleId = (student as any).peopleId || student._id

  // Contadores de envío de mensajes (guardados en ACADEMICA por student._id).
  useEffect(() => {
    if (!student?._id) return
    fetch(`/api/postgres/students/${student._id}/msg-counts`)
      .then(r => r.json())
      .then(d => setMsgCounts({ welcome: Number(d.welcome ?? 0), soloPerfil: Number(d.soloPerfil ?? 0), reagendar: Number(d.reagendar ?? 0) }))
      .catch(() => { /* deja en 0 */ })
  }, [student?._id])

  // ── SENCE ──────────────────────────────────────────────────────
  const [sence, setSence] = useState<boolean>(!!(student as any).sence)
  const [senceCode, setSenceCode] = useState<string>((student as any).senceCode || '')
  const [showDesmarcar, setShowDesmarcar] = useState(false)
  const [showCodeModal, setShowCodeModal] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [codeConfirm, setCodeConfirm] = useState(false) // paso 2 del modal de código
  const [senceProcessing, setSenceProcessing] = useState(false)

  // Toggle de Franquicia SENCE: marca si está en NO, desmarca si está en SÍ.
  const doToggleSence = async () => {
    setSenceProcessing(true)
    try {
      if (sence) {
        await api.post(`/api/postgres/students/${student._id}/sence`, { action: 'desmarcar' })
        setSence(false); setSenceCode('')
        toast.success('Franquicia SENCE desmarcada')
      } else {
        await api.post(`/api/postgres/students/${student._id}/sence`, { action: 'marcar' })
        setSence(true)
        toast.success('Franquicia SENCE marcada')
      }
      setShowDesmarcar(false)
    } catch (e) { handleApiError(e) }
    finally { setSenceProcessing(false) }
  }

  const doSaveCode = async () => {
    const code = codeInput.trim()
    if (!code) return
    setSenceProcessing(true)
    try {
      await api.post(`/api/postgres/students/${student._id}/sence`, { action: 'set-code', code })
      setSenceCode(code); setShowCodeModal(false); setCodeConfirm(false); setCodeInput('')
      toast.success('Código SENCE guardado')
    } catch (e) { handleApiError(e) }
    finally { setSenceProcessing(false) }
  }

  const [docs, setDocs] = useState(() => {
    const rawDocs: any[] = (student as any).documentacion || []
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
        const uploadRes = await fetch(`/api/contracts/${peopleId}/upload-url`, {
          method: 'POST',
          body: formData,
        })
        if (!uploadRes.ok) {
          const err = await uploadRes.json().catch(() => ({}))
          throw new Error(err.error || `Upload failed: ${uploadRes.status}`)
        }
        const { publicUrl } = await uploadRes.json()
        const saved = await api.post(`/api/contracts/${peopleId}/documents`, {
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

  const handlePasswordSave = async () => {
    if (!newPassword || newPassword.length < 4) {
      toast.error('La clave debe tener al menos 4 caracteres')
      return
    }
    setSavingPassword(true)
    try {
      await api.put(`/api/postgres/students/${student._id}/change-password`, { password: newPassword })
      setDisplayPassword(newPassword)
      setEditingPassword(false)
      setShowPasswordConfirm(false)
      setNewPassword('')
      toast.success('Clave actualizada correctamente')
    } catch (err) {
      handleApiError(err, 'Error actualizando clave')
    } finally {
      setSavingPassword(false)
    }
  }

  // Los 3 botones (Crea Perfil con Welcome / Crear solo perfil / Reagendar Welcome)
  // están pensados para nivel WELCOME. Si el usuario no lo está, pedir confirmación.
  const confirmIfNotWelcome = (): boolean => {
    if (String(student.nivel || '').toUpperCase() === 'WELCOME') return true
    return window.confirm('El usuario no está en nivel WELCOME. ¿Está seguro de enviar el mensaje?')
  }

  const handleSendWhatsApp = async () => {
    if (!confirmIfNotWelcome()) return
    if (!student.celular && !student.telefono) {
      setWhatsAppError('Este estudiante no tiene número de teléfono registrado')
      setTimeout(() => setWhatsAppError(null), 5000)
      return
    }

    setSendingWhatsApp(true)
    setWhatsAppError(null)

    try {
      const phoneNumber = student.celular || student.telefono
      const fullName = `${student.primerNombre} ${student.segundoNombre || ''} ${student.primerApellido} ${student.segundoApellido || ''}`.trim()

      const response = await fetch('/api/wix/sendWelcomeWhatsApp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          celular: phoneNumber,
          beneficiarioId: student._id,
          nombre: fullName
        })
      })

      const data = await response.json()

      if (data.success) {
        setWhatsAppSent(true)
        setMsgCounts(c => ({ ...c, welcome: typeof data.contador === 'number' ? data.contador : c.welcome + 1 }))
        toast.success('WhatsApp de bienvenida enviado exitosamente')

        // Reset success state after 3 seconds
        setTimeout(() => setWhatsAppSent(false), 3000)
      } else {
        throw new Error(data.error || 'Error al enviar WhatsApp')
      }
    } catch (error: any) {
      console.error('❌ Error enviando WhatsApp:', error)
      setWhatsAppError(error.message || 'Error al enviar mensaje de WhatsApp')
      setTimeout(() => setWhatsAppError(null), 5000)
    } finally {
      setSendingWhatsApp(false)
    }
  }

  const handleSendProfileOnly = async () => {
    if (!confirmIfNotWelcome()) return
    if (!student.celular && !student.telefono) {
      setWhatsAppError('Este estudiante no tiene número de teléfono registrado')
      setTimeout(() => setWhatsAppError(null), 5000)
      return
    }

    setSendingProfileOnly(true)
    setWhatsAppError(null)

    try {
      const phoneNumber = student.celular || student.telefono
      const fullName = `${student.primerNombre} ${student.segundoNombre || ''} ${student.primerApellido} ${student.segundoApellido || ''}`.trim()

      const response = await fetch('/api/wix/sendWelcomeWhatsApp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          celular: phoneNumber,
          beneficiarioId: student._id,
          nombre: fullName,
          noWelcome: true,
        }),
      })

      const data = await response.json()

      if (data.success) {
        setProfileOnlySent(true)
        setMsgCounts(c => ({ ...c, soloPerfil: typeof data.contador === 'number' ? data.contador : c.soloPerfil + 1 }))
        toast.success('Link de perfil enviado exitosamente')
        setTimeout(() => setProfileOnlySent(false), 3000)
      } else {
        throw new Error(data.error || 'Error al enviar WhatsApp')
      }
    } catch (error: any) {
      setWhatsAppError(error.message || 'Error al enviar mensaje de WhatsApp')
      setTimeout(() => setWhatsAppError(null), 5000)
    } finally {
      setSendingProfileOnly(false)
    }
  }

  const handleSendReagendar = async () => {
    if (!confirmIfNotWelcome()) return
    if (!student.celular && !student.telefono) {
      setWhatsAppError('Este estudiante no tiene número de teléfono registrado')
      setTimeout(() => setWhatsAppError(null), 5000)
      return
    }

    setSendingReagendar(true)
    setWhatsAppError(null)

    try {
      const phoneNumber = student.celular || student.telefono
      const fullName = `${student.primerNombre} ${student.segundoNombre || ''} ${student.primerApellido} ${student.segundoApellido || ''}`.trim()

      const response = await fetch('/api/wix/sendReagendarWhatsApp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          celular: phoneNumber,
          beneficiarioId: student._id,
          nombre: fullName,
        }),
      })

      const data = await response.json()

      if (data.success) {
        setReagendarSent(true)
        setMsgCounts(c => ({ ...c, reagendar: typeof data.contador === 'number' ? data.contador : c.reagendar + 1 }))
        toast.success('WhatsApp de reagendar Welcome enviado')
        setTimeout(() => setReagendarSent(false), 3000)
      } else {
        throw new Error(data.error || 'Error al enviar WhatsApp')
      }
    } catch (error: any) {
      setWhatsAppError(error.message || 'Error al enviar mensaje de WhatsApp')
      setTimeout(() => setWhatsAppError(null), 5000)
    } finally {
      setSendingReagendar(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Action Buttons - Documents + Suspendida badge */}
      <div className="flex items-center flex-wrap gap-3">
        <PermissionGuard permission={PersonPermission.VER_DOCUMENTACION}>
          <button
            onClick={() => setShowDocuments(true)}
            className="btn-secondary flex items-center space-x-2"
          >
            <DocumentTextIcon className="h-4 w-4" />
            <span>Ver Documentación</span>
          </button>
        </PermissionGuard>
        <PermissionGuard permission={PersonPermission.VER_DOCUMENTACION}>
          <button
            onClick={openFileChooser}
            disabled={uploadingFiles.length > 0}
            className="btn-secondary flex items-center space-x-2"
          >
            <ArrowUpTrayIcon className="h-4 w-4" />
            <span>{uploadingFiles.length > 0 ? `Subiendo (${uploadingFiles.length})...` : 'Agregar Documentación'}</span>
          </button>
        </PermissionGuard>
        <SuspendidaBadge
          show={!!isSuspendida}
          suspenddata={(student as any).suspenddata ?? null}
          suspendcount={(student as any).suspendcount}
        />
      </div>

      {/* Personal Information */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">Datos Personales</h3>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
          {/* Columnas 1-2: datos personales en 2 columnas */}
          <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">Primer Nombre</label>
              <p className="mt-1 text-sm text-gray-900">{student.primerNombre || 'No especificado'}</p>
            </div>
            {student.segundoNombre && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Segundo Nombre</label>
                <p className="mt-1 text-sm text-gray-900">{student.segundoNombre}</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700">Primer Apellido</label>
              <p className="mt-1 text-sm text-gray-900">{student.primerApellido || 'No especificado'}</p>
            </div>
            {student.segundoApellido && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Segundo Apellido</label>
                <p className="mt-1 text-sm text-gray-900">{student.segundoApellido}</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700">Número de Documento</label>
              <p className="mt-1 text-sm text-gray-900">{student.numeroId}</p>
            </div>
            {student.celular && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Celular</label>
                <p className="mt-1 text-sm text-gray-900">{student.celular}</p>
              </div>
            )}
            {student.email && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Email</label>
                <p className="mt-1 text-sm text-gray-900">{student.email}</p>
              </div>
            )}
            {student.fechaNacimiento && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Fecha de Nacimiento</label>
                <p className="mt-1 text-sm text-gray-900">{formatDate(student.fechaNacimiento)}</p>
              </div>
            )}
            {(() => {
              const edadRaw = (student as any).edad
              const edad = calcularEdad(student.fechaNacimiento, edadRaw != null ? Number(edadRaw) : undefined)
              return edad != null ? (
                <div>
                  <label className="block text-sm font-medium text-gray-700">Edad</label>
                  <p className="mt-1 text-sm text-gray-900">{edad} años</p>
                </div>
              ) : null
            })()}
          </div>

          {/* Columna 3: Franquicia SENCE, Tipo de Usuario, Plataforma */}
          <div className="space-y-4">
            <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Franquicia SENCE</label>
                <div className="mt-1 flex items-center gap-2">
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${sence ? 'bg-orange-100 text-orange-800' : 'bg-gray-100 text-gray-600'}`}>
                    {sence ? 'SÍ' : 'NO'}
                  </span>
                  {sence && senceCode && <span className="text-xs text-gray-500">Código: <span className="font-mono text-gray-700">{senceCode}</span></span>}
                </div>
              </div>
            {/* Botones Franquicia SENCE — gateados por STUDENT.GENERAL.FRANQUICIA_SENCE */}
            <PermissionGuard permission={StudentPermission.FRANQUICIA_SENCE}>
              <div className="flex flex-wrap items-center gap-2">
                {/* Naranja: toggle marcar/desmarcar (siempre activo, con modal de confirmación) */}
                <button
                  type="button"
                  onClick={() => setShowDesmarcar(true)}
                  disabled={senceProcessing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-orange-600 text-white hover:bg-orange-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Franquicia SENCE
                </button>
                {/* Código: solo habilitado cuando la Franquicia está en SÍ */}
                <button
                  type="button"
                  onClick={() => { setCodeInput(senceCode || ''); setCodeConfirm(false); setShowCodeModal(true) }}
                  disabled={!sence || senceProcessing}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Código Franquicia SENCE
                </button>
              </div>
            </PermissionGuard>
            {whatsAppError && (
              <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-lg">
                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                <p className="text-xs text-red-700">{whatsAppError}</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700">Tipo de Usuario</label>
              <span className="mt-1 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-accent-100 text-accent-800">
                {student.tipoUsuario}
              </span>
            </div>
            {student.plataforma && (
              <div>
                <label className="block text-sm font-medium text-gray-700">Plataforma</label>
                <span className="mt-1 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-primary-100 text-primary-800">
                  {student.plataforma}
                </span>
              </div>
            )}
          </div>

          {/* Columna 4: botones */}
          {student.celular && (
            <div className="flex flex-col items-start gap-2">
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSendWhatsApp}
                disabled={sendingWhatsApp || whatsAppSent}
                className={`
                  inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md
                  transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed
                  ${whatsAppSent
                    ? 'bg-green-100 text-green-700 hover:bg-green-200'
                    : 'bg-green-600 text-white hover:bg-green-700 active:bg-green-800'
                  }
                `}
              >
                {sendingWhatsApp ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Enviando...</span>
                  </>
                ) : whatsAppSent ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Enviado</span>
                  </>
                ) : (
                  <>
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Crea Perfil con Welcome</span>
                  </>
                )}
              </button>
              <Contador n={msgCounts.welcome} color="bg-green-100 text-green-700" />
              </div>
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSendProfileOnly}
                disabled={sendingProfileOnly || profileOnlySent}
                className={`
                  inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md
                  transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed
                  ${profileOnlySent
                    ? 'bg-blue-100 text-blue-700 hover:bg-blue-200'
                    : 'bg-blue-600 text-white hover:bg-blue-700 active:bg-blue-800'
                  }
                `}
              >
                {sendingProfileOnly ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Enviando...</span>
                  </>
                ) : profileOnlySent ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Enviado</span>
                  </>
                ) : (
                  <>
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Crear solo perfil</span>
                  </>
                )}
              </button>
              <Contador n={msgCounts.soloPerfil} color="bg-blue-100 text-blue-700" />
              </div>
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSendReagendar}
                disabled={sendingReagendar || reagendarSent}
                className={`
                  inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-md
                  transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed
                  ${reagendarSent
                    ? 'bg-purple-100 text-purple-700 hover:bg-purple-200'
                    : 'bg-purple-600 text-white hover:bg-purple-700 active:bg-purple-800'
                  }
                `}
              >
                {sendingReagendar ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Enviando...</span>
                  </>
                ) : reagendarSent ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Enviado</span>
                  </>
                ) : (
                  <>
                    <MessageCircle className="w-3.5 h-3.5" />
                    <span>Reagendar Welcome</span>
                  </>
                )}
              </button>
              <Contador n={msgCounts.reagendar} color="bg-purple-100 text-purple-700" />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Academic Information */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">Información Académica</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <div>
            <label className="block text-sm font-medium text-gray-700">Nivel</label>
            <span className="mt-1 inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-primary-100 text-primary-800">
              {student.nivel}
            </span>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">Step Actual</label>
            <span className="mt-1 inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-accent-100 text-accent-800">
              {student.step}
            </span>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">Clave Login</label>
            {editingPassword ? (
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="text"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nueva clave"
                  className="px-3 py-1 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
                  autoFocus
                />
                <button
                  onClick={() => { if (newPassword.length >= 4) setShowPasswordConfirm(true); else toast.error('Mínimo 4 caracteres') }}
                  className="px-3 py-1 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700"
                >
                  Guardar
                </button>
                <button
                  onClick={() => { setEditingPassword(false); setNewPassword('') }}
                  className="px-3 py-1 text-sm bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300"
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-2">
                <span className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-green-100 text-green-800">
                  {displayPassword || '—'}
                </span>
                <button
                  onClick={() => { setEditingPassword(true); setNewPassword(displayPassword) }}
                  className="p-1 text-gray-400 hover:text-primary-600 hover:bg-gray-100 rounded"
                  title="Editar clave"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                  </svg>
                </button>
              </div>
            )}
          </div>
          {student.asesor && (
            <div>
              <label className="block text-sm font-medium text-gray-700">Asesor</label>
              <p className="mt-1 text-sm text-gray-900">{student.asesor}</p>
            </div>
          )}
        </div>
      </div>

      {/* Contract Information */}
      {student.contrato && (
        <div>
          <h3 className="text-lg font-medium text-gray-900 mb-4">Información del Contrato</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div>
              <label className="block text-sm font-medium text-gray-700">Número de Contrato</label>
              <p className="mt-1 text-sm text-gray-900">{student.contrato}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Fecha de Creación</label>
              <p className="mt-1 text-sm text-gray-900">{formatDate(student.fechaCreacion)}</p>
            </div>
          </div>
        </div>
      )}

      {/* System Information */}
      <div>
        <h3 className="text-lg font-medium text-gray-900 mb-4">Información del Sistema</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-medium text-gray-700">ID del Sistema</label>
            <p className="mt-1 text-sm text-gray-500 font-mono">{student._id}</p>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">Fecha de Registro</label>
            <p className="mt-1 text-sm text-gray-900">{formatDate(student.fechaCreacion)}</p>
          </div>
        </div>
      </div>

      {/* Documents Modal */}
      {showDocuments && (
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-4xl w-full mx-4 max-h-96 overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-medium text-gray-900">Documentación del Estudiante</h3>
              <button
                onClick={() => setShowDocuments(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {docs.map((doc, index) => (
                <div key={index} className="border border-gray-200 rounded-lg p-4 hover:bg-gray-50">
                  <div className="flex items-center space-x-3">
                    {doc.tipo?.startsWith('image/') ? (
                      <img src={doc.url} alt={doc.nombre} className="h-12 w-12 rounded object-cover flex-shrink-0 border border-gray-200" />
                    ) : (
                      <DocumentTextIcon className="h-8 w-8 text-red-400 flex-shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{doc.nombre}</p>
                      <p className="text-xs text-gray-500">{doc.tipo?.startsWith('image/') ? 'Imagen' : 'PDF'}</p>
                    </div>
                  </div>
                  <a
                    href={doc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 text-sm text-primary-600 hover:text-primary-800 block"
                  >
                    Ver documento
                  </a>
                </div>
              ))}
            </div>
            {docs.length === 0 && (
              <p className="text-sm text-gray-500 text-center py-8">
                No hay documentos disponibles
              </p>
            )}
          </div>
        </div>
      )}

      {/* Password Change Confirmation Modal */}
      {showPasswordConfirm && (
        <div className="fixed inset-0 bg-gray-500 bg-opacity-75 flex items-center justify-center z-50">
          <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-medium text-gray-900 mb-2">Confirmar cambio de clave</h3>
            <p className="text-sm text-gray-600 mb-1">
              Vas a cambiar la clave de login de <strong>{student.primerNombre} {student.primerApellido}</strong>.
            </p>
            <p className="text-sm text-gray-600 mb-4">
              Nueva clave: <strong className="font-mono">{newPassword}</strong>
            </p>
            <p className="text-xs text-amber-600 mb-4">
              Esto actualizará la clave en ACADEMICA y en el sistema de login (USUARIOS_ROLES).
            </p>
            <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-4 bg-white border-t border-gray-100 flex justify-end gap-3">
              <button
                onClick={() => setShowPasswordConfirm(false)}
                disabled={savingPassword}
                className="px-4 py-2 text-sm bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300"
              >
                Cancelar
              </button>
              <button
                onClick={handlePasswordSave}
                disabled={savingPassword}
                className="px-4 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700 disabled:opacity-50 flex items-center gap-2"
              >
                {savingPassword && <Loader2 className="h-4 w-4 animate-spin" />}
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Franquicia SENCE — confirmación del toggle (marcar / desmarcar) */}
      {showDesmarcar && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">
              {sence ? 'Desmarcar Franquicia SENCE' : 'Marcar Franquicia SENCE'}
            </h3>
            {sence ? (
              senceCode ? (
                <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  ⚠️ Este usuario tiene un <b>código SENCE</b>: <span className="font-mono">{senceCode}</span>.
                  Al desmarcar la Franquicia SENCE, <b>se borrará el código</b> de la ficha. Esta acción no se puede deshacer.
                </div>
              ) : (
                <p className="mb-4 text-sm text-gray-600">Se <b>desmarcará</b> la Franquicia SENCE (sence = NO) en PEOPLE y ACADEMICA para este documento.</p>
              )
            ) : (
              <p className="mb-4 text-sm text-gray-600">Se <b>marcará</b> la Franquicia SENCE (sence = SÍ) en PEOPLE y ACADEMICA para este documento. Luego podrás capturar el código.</p>
            )}
            <div className="flex items-center gap-3">
              <button onClick={() => setShowDesmarcar(false)} disabled={senceProcessing}
                className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button onClick={doToggleSence} disabled={senceProcessing}
                className="flex-1 bg-orange-600 text-white rounded-md px-4 py-2 text-sm font-medium hover:bg-orange-700 disabled:opacity-50 inline-flex items-center justify-center gap-2">
                {senceProcessing && <Loader2 className="h-4 w-4 animate-spin" />}
                {sence ? (senceCode ? 'Desmarcar y borrar código' : 'Desmarcar') : 'Marcar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Ingresar código SENCE (2 pasos) */}
      {showCodeModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg p-6 max-w-md w-full max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-gray-900 mb-3">Código Franquicia SENCE</h3>
            {!codeConfirm ? (
              <>
                <label className="block text-sm font-medium text-gray-700 mb-1">Código (alfanumérico)</label>
                <input
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.replace(/[^A-Za-z0-9-]/g, ''))}
                  placeholder="Ej: ABC123"
                  autoFocus
                  className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 font-mono"
                />
                <div className="mt-4 flex items-center gap-3">
                  <button onClick={() => setShowCodeModal(false)} className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancelar</button>
                  <button onClick={() => setCodeConfirm(true)} disabled={!codeInput.trim()}
                    className="flex-1 bg-indigo-600 text-white rounded-md px-4 py-2 text-sm font-medium hover:bg-indigo-700 disabled:opacity-50">Continuar</button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-gray-600 mb-2">Vas a guardar el siguiente código SENCE en la ficha:</p>
                <div className="mb-4 rounded-md border border-indigo-200 bg-indigo-50 p-3 text-center">
                  <span className="font-mono text-lg text-indigo-800">{codeInput.trim()}</span>
                </div>
                <div className="flex items-center gap-3">
                  <button onClick={() => setCodeConfirm(false)} disabled={senceProcessing}
                    className="flex-1 bg-white border border-gray-300 rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Volver</button>
                  <button onClick={doSaveCode} disabled={senceProcessing}
                    className="flex-1 bg-indigo-600 text-white rounded-md px-4 py-2 text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 inline-flex items-center justify-center gap-2">
                    {senceProcessing && <Loader2 className="h-4 w-4 animate-spin" />}
                    Confirmar y guardar
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}