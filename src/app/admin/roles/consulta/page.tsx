'use client'

import { useEffect, useMemo, useState } from 'react'
import DashboardLayout from '@/components/layout/DashboardLayout'
import { PermissionGuard } from '@/components/permissions/PermissionGuard'
import { MantenimientoPermission } from '@/types/permissions'
import { exportToExcel } from '@/lib/export-excel'
import { ArrowDownTrayIcon, EyeIcon, EyeSlashIcon, PencilSquareIcon, TrashIcon, KeyIcon, ArrowsRightLeftIcon } from '@heroicons/react/24/outline'

const PLATAFORMAS = ['Chile', 'Colombia', 'Ecuador', 'Perú', 'Internacional']
/** Roles comerciales: llevan FILIAL (COMERCIAL_LIDER solo ve los contratos de su filial y su escala). */
const ROLES_CON_FILIAL = ['COMERCIAL', 'COMERCIAL_LIDER', 'COMERCIAL_DIRECTOR', 'CONTRATO_ONLY']
const tieneFilial = (rol: string | null | undefined) => ROLES_CON_FILIAL.includes(String(rol || '').toUpperCase())

interface UserRow {
  _id: string
  email: string
  nombre: string | null
  apellido: string | null
  celular: string | null
  numberid: string | null
  password: string | null
  rol: string
  plataforma: string | null
  filial: string | null
  activo: boolean | null
}

function ConsultaUserRol() {
  const [roles, setRoles] = useState<{ rol: string; total: number }[]>([])
  const [rol, setRol] = useState<string>('')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [users, setUsers] = useState<UserRow[]>([])
  const [loading, setLoading] = useState(false)
  const [showClaves, setShowClaves] = useState(false)
  const [error, setError] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)

  // Modal Editar
  const [editUser, setEditUser] = useState<UserRow | null>(null)
  const [editForm, setEditForm] = useState({ nombre: '', apellido: '', celular: '', numberid: '', plataforma: '', filial: '' })
  const [editMotivo, setEditMotivo] = useState('')
  const [isSaving, setIsSaving] = useState(false)

  // Modal Eliminar
  const [deleteUser, setDeleteUser] = useState<UserRow | null>(null)
  const [deleteMotivo, setDeleteMotivo] = useState('')
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

  // Modal Cambiar clave
  const [pwdUser, setPwdUser] = useState<UserRow | null>(null)
  const [pwdValue, setPwdValue] = useState('')
  const [pwdShow, setPwdShow] = useState(true)
  const [pwdMotivo, setPwdMotivo] = useState('')
  const [isPwdSaving, setIsPwdSaving] = useState(false)

  // Modal Cambiar rol
  const [rolUser, setRolUser] = useState<UserRow | null>(null)
  const [rolNuevo, setRolNuevo] = useState('')
  const [rolMotivo, setRolMotivo] = useState('')
  const [isRolSaving, setIsRolSaving] = useState(false)
  const [catalogo, setCatalogo] = useState<{ rol: string; descripcion: string | null }[]>([])
  const [filiales, setFiliales] = useState<{ nombre: string; plataforma: string }[]>([])

  useEffect(() => {
    fetch('/api/postgres/filiales?todas=1')
      .then(r => r.json())
      .then(d => { if (d?.success) setFiliales(d.catalogo || []) })
      .catch(() => {})
  }, [])

  // Cargar roles (para el dropdown) al montar.
  useEffect(() => {
    fetch('/api/postgres/users/consulta')
      .then(r => r.json())
      .then(async d => {
        if (!d?.success) return
        // Suma los roles del catálogo que aún no tienen cuentas (p. ej. un rol recién creado), con (0).
        const cat = await fetch('/api/postgres/users/consulta?catalogo=1').then(r => r.json()).catch(() => null)
        const lista: { rol: string; total: number }[] = d.roles || []
        for (const c of (cat?.catalogo || [])) if (!lista.some(x => x.rol === c.rol)) lista.push({ rol: c.rol, total: 0 })
        setRoles(lista.sort((x, y) => x.rol.localeCompare(y.rol)))
      })
      .catch(() => {})
  }, [])

  // Debounce búsqueda.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 400)
    return () => clearTimeout(t)
  }, [search])

  // Cargar usuarios cuando cambia rol o búsqueda.
  useEffect(() => {
    if (!rol) { setUsers([]); return }
    setLoading(true); setError('')
    const qs = new URLSearchParams({ rol, ...(debouncedSearch ? { search: debouncedSearch } : {}) })
    fetch(`/api/postgres/users/consulta?${qs}`)
      .then(r => r.json())
      .then(d => {
        if (!d?.success) throw new Error(d?.error || 'Error')
        setUsers(d.users || [])
      })
      .catch(e => setError(e?.message || 'No se pudo cargar'))
      .finally(() => setLoading(false))
  }, [rol, debouncedSearch])

  const nombreCompleto = (u: UserRow) => [u.nombre, u.apellido].filter(Boolean).join(' ').trim()

  // Activar / desactivar la cuenta de acceso (USUARIOS_ROLES.activo). Desactivar
  // BLOQUEA el login de esa cuenta. Pide confirmación y actualiza la fila en vivo.
  const toggleActivo = async (u: UserRow) => {
    const isActive = u.activo !== false
    const next = !isActive
    const msg = next
      ? `¿ACTIVAR la cuenta ${u.email}?`
      : `¿DESACTIVAR la cuenta ${u.email}?\n\nEsto BLOQUEA su login Y le cambia la clave por una nueva.`
    if (!confirm(msg)) return
    setSavingId(u._id)
    try {
      const res = await fetch('/api/postgres/users/consulta', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: u._id, activo: next }),
      })
      const d = await res.json()
      if (!res.ok || !d?.success) throw new Error(d?.error || `Error ${res.status}`)
      setUsers(prev => prev.map(x => (x._id === u._id ? { ...x, activo: d.activo, password: d.password ?? x.password } : x)))
      if (!next && d.password) {
        setShowClaves(true)
        alert(`Cuenta desactivada. Nueva clave: ${d.password}`)
      }
    } catch (e: any) {
      alert(e?.message || 'No se pudo cambiar el estado')
    } finally {
      setSavingId(null)
    }
  }

  // ── Editar campos (rellenar vacíos / modificar) ──
  const openEdit = (u: UserRow) => {
    setEditUser(u)
    setEditForm({
      nombre: u.nombre || '',
      apellido: u.apellido || '',
      celular: u.celular || '',
      numberid: u.numberid || '',
      plataforma: u.plataforma || '',
      filial: u.filial || '',
    })
    setEditMotivo('')
  }
  const saveEdit = async () => {
    if (!editUser) return
    setIsSaving(true)
    try {
      const res = await fetch('/api/postgres/users/consulta', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editUser._id,
          nombre: editForm.nombre,
          apellido: editForm.apellido,
          celular: editForm.celular,
          numberid: editForm.numberid,
          plataforma: editForm.plataforma,
          ...(tieneFilial(editUser.rol) ? { filial: editForm.filial } : {}),
          motivo: editMotivo,
        }),
      })
      const d = await res.json()
      if (!res.ok || !d?.success) throw new Error(d?.error || `Error ${res.status}`)
      if (d.user) setUsers(prev => prev.map(x => (x._id === editUser._id ? { ...x, ...d.user } : x)))
      setEditUser(null)
    } catch (e: any) {
      alert(e?.message || 'No se pudo guardar')
    } finally {
      setIsSaving(false)
    }
  }

  // ── Cambiar clave (fija una clave elegida, texto plano como el resto) ──
  const openPwd = (u: UserRow) => { setPwdUser(u); setPwdValue(''); setPwdMotivo(''); setPwdShow(true) }
  const generarClave = () => {
    // 10 chars alfanuméricos (sin caracteres ambiguos) — sugerencia editable.
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
    let s = ''
    for (let i = 0; i < 10; i++) s += abc[Math.floor(Math.random() * abc.length)]
    setPwdValue(s); setPwdShow(true)
  }
  const savePwd = async () => {
    if (!pwdUser) return
    if (pwdValue.trim().length < 4) { alert('La clave debe tener al menos 4 caracteres.'); return }
    setIsPwdSaving(true)
    try {
      const res = await fetch('/api/postgres/users/consulta', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: pwdUser._id, password: pwdValue.trim(), motivo: pwdMotivo }),
      })
      const d = await res.json()
      if (!res.ok || !d?.success) throw new Error(d?.error || `Error ${res.status}`)
      const nueva = d.password ?? pwdValue.trim()
      setUsers(prev => prev.map(x => (x._id === pwdUser._id ? { ...x, password: nueva } : x)))
      setShowClaves(true)
      setPwdUser(null); setPwdValue(''); setPwdMotivo('')
    } catch (e: any) {
      alert(e?.message || 'No se pudo cambiar la clave')
    } finally {
      setIsPwdSaving(false)
    }
  }

  // ── Cambiar rol (motivo obligatorio + auditoría; rige al volver a iniciar sesión) ──
  const openRol = (u: UserRow) => {
    setRolUser(u); setRolNuevo(''); setRolMotivo('')
    if (catalogo.length === 0) {
      fetch('/api/postgres/users/consulta?catalogo=1')
        .then(r => r.json())
        .then(d => { if (d?.success) setCatalogo(d.catalogo || []) })
        .catch(() => {})
    }
  }
  const saveRol = async () => {
    if (!rolUser || !rolNuevo) return
    setIsRolSaving(true)
    try {
      const res = await fetch('/api/postgres/users/consulta', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rolUser._id, rol: rolNuevo, motivo: rolMotivo.trim() }),
      })
      const d = await res.json()
      if (!res.ok || !d?.success) throw new Error(d?.error || `Error ${res.status}`)
      // Sale del listado si se está filtrando por el rol anterior.
      setUsers(prev => rol !== '__ALL__'
        ? prev.filter(x => x._id !== rolUser._id)
        : prev.map(x => (x._id === rolUser._id ? { ...x, rol: d.rol } : x)))
      setRolUser(null)
      alert(`Rol cambiado a ${d.rol}. El usuario lo verá al volver a iniciar sesión.`)
    } catch (e: any) {
      alert(e?.message || 'No se pudo cambiar el rol')
    } finally {
      setIsRolSaving(false)
    }
  }

  // ── Eliminar cuenta (con motivo obligatorio + auditoría) ──
  const confirmDelete = async () => {
    if (!deleteUser) return
    if (!deleteMotivo.trim()) { alert('El motivo es obligatorio.'); return }
    setIsDeleting(true)
    try {
      const res = await fetch('/api/postgres/users/consulta', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: deleteUser._id, motivo: deleteMotivo.trim() }),
      })
      const d = await res.json()
      if (!res.ok || !d?.success) throw new Error(d?.error || `Error ${res.status}`)
      setUsers(prev => prev.filter(x => x._id !== deleteUser._id))
      setDeleteUser(null); setDeleteMotivo(''); setDeleteConfirm(false)
    } catch (e: any) {
      alert(e?.message || 'No se pudo eliminar')
    } finally {
      setIsDeleting(false)
    }
  }

  const exportar = () => {
    exportToExcel<UserRow>(
      users,
      [
        { header: 'Email', accessor: u => u.email },
        { header: 'Nombre', accessor: u => nombreCompleto(u) },
        { header: 'Teléfono', accessor: u => u.celular || '' },
        { header: 'Usuario', accessor: u => u.numberid || '' },
        { header: 'Clave', accessor: u => u.password || '' },
        { header: 'Rol', accessor: u => u.rol },
        { header: 'Plataforma', accessor: u => u.plataforma || '' },
        { header: 'Filial', accessor: u => (tieneFilial(u.rol) ? u.filial || '' : '') },
        { header: 'Activo', accessor: u => (u.activo === false ? 'No' : 'Sí') },
      ],
      `usuarios-${rol === '__ALL__' ? 'todos' : rol}`,
    )
  }

  const total = users.length
  const esLider = String(editUser?.rol || '').toUpperCase() === 'COMERCIAL_LIDER'

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Gestión Usuarios — Consulta por Rol</h1>
        <p className="mt-1 text-gray-600">Email, nombre, teléfono, usuario y clave de las cuentas de acceso (USUARIOS_ROLES). Edita o elimina cada cuenta desde la columna Acciones.</p>
        <a href="/admin/roles/create" className="mt-2 inline-flex items-center gap-1.5 text-sm font-medium text-indigo-600 hover:text-indigo-800">
          ➕ Crear una cuenta de acceso (estudiante, administrativo, advisor o comercial)
        </a>
      </div>

      {/* Filtros */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 mb-4 flex flex-wrap items-end gap-4">
        <div className="flex-1 min-w-[220px]">
          <label className="block text-sm font-medium text-gray-700 mb-1">Rol</label>
          <select
            value={rol}
            onChange={e => setRol(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-primary-500 focus:border-primary-500"
          >
            <option value="">Seleccionar rol…</option>
            <option value="__ALL__">— Todos los roles —</option>
            {roles.map(r => (
              <option key={r.rol} value={r.rol}>{r.rol} ({r.total})</option>
            ))}
          </select>
        </div>
        <div className="flex-1 min-w-[220px]">
          <label className="block text-sm font-medium text-gray-700 mb-1">Buscar (nombre, email, usuario, teléfono)</label>
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Escribe para filtrar…"
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-primary-500 focus:border-primary-500"
          />
        </div>
        <button
          onClick={() => setShowClaves(v => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200"
          title={showClaves ? 'Ocultar claves' : 'Mostrar claves'}
        >
          {showClaves ? <EyeSlashIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
          {showClaves ? 'Ocultar claves' : 'Mostrar claves'}
        </button>
        <button
          onClick={exportar}
          disabled={users.length === 0}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-emerald-600 rounded-md hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <ArrowDownTrayIcon className="h-4 w-4" /> Exportar CSV
        </button>
      </div>

      {/* Resultados */}
      {error && <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {!rol ? (
        <div className="text-center text-gray-500 py-16 bg-white border border-gray-200 rounded-lg">
          Selecciona un rol para ver los usuarios.
        </div>
      ) : loading ? (
        <div className="text-center text-gray-500 py-16">Cargando…</div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2 text-sm text-gray-500 border-b border-gray-100">
            {total} usuario(s){total >= 5000 ? ' (mostrando los primeros 5000)' : ''}
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50">
                <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                  <th className="px-4 py-2">Email</th>
                  <th className="px-4 py-2">Nombre</th>
                  <th className="px-4 py-2">Teléfono</th>
                  <th className="px-4 py-2">Usuario</th>
                  <th className="px-4 py-2">Clave</th>
                  <th className="px-4 py-2">Rol</th>
                  <th className="px-4 py-2">Plataforma</th>
                  <th className="px-4 py-2">Filial</th>
                  <th className="px-4 py-2">Activo</th>
                  <th className="px-4 py-2 sticky right-0 bg-gray-50 shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.15)]">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {users.map((u, idx) => (
                  <tr key={u.email + idx} className="hover:bg-gray-50">
                    <td className="px-4 py-2 text-gray-900">{u.email}</td>
                    <td className="px-4 py-2">{nombreCompleto(u) || '—'}</td>
                    <td className="px-4 py-2">{u.celular || '—'}</td>
                    <td className="px-4 py-2">{u.numberid || '—'}</td>
                    <td className="px-4 py-2 font-mono text-xs">{showClaves ? (u.password || '—') : '••••••••'}</td>
                    <td className="px-4 py-2"><span className="inline-block px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-xs">{u.rol}</span></td>
                    <td className="px-4 py-2">{u.plataforma || '—'}</td>
                    <td className="px-4 py-2">{tieneFilial(u.rol) ? (u.filial || <span className="text-amber-600 text-xs">Sin filial</span>) : '—'}</td>
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => toggleActivo(u)}
                        disabled={savingId === u._id}
                        title={u.activo === false ? 'Clic para ACTIVAR la cuenta' : 'Clic para DESACTIVAR (bloquea login y cambia la clave)'}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border transition disabled:opacity-50 ${
                          u.activo === false
                            ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                            : 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'
                        }`}
                      >
                        {savingId === u._id ? '…' : (u.activo === false ? 'No' : 'Sí')}
                      </button>
                    </td>
                    <td className="px-4 py-2 sticky right-0 bg-white shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.15)]">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(u)}
                          title="Editar campos"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
                        >
                          <PencilSquareIcon className="h-3.5 w-3.5" /> Editar
                        </button>
                        <button
                          type="button"
                          onClick={() => openPwd(u)}
                          title="Cambiar clave"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100"
                        >
                          <KeyIcon className="h-3.5 w-3.5" /> Clave
                        </button>
                        {u.rol !== 'ESTUDIANTE' && u.rol !== 'ADVISOR' && (
                          <button
                            type="button"
                            onClick={() => openRol(u)}
                            title="Cambiar rol"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                          >
                            <ArrowsRightLeftIcon className="h-3.5 w-3.5" /> Rol
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => { setDeleteUser(u); setDeleteMotivo(''); setDeleteConfirm(false) }}
                          title="Eliminar cuenta"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                        >
                          <TrashIcon className="h-3.5 w-3.5" /> Eliminar
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {users.length === 0 && (
                  <tr><td colSpan={10}className="px-4 py-8 text-center text-gray-400">Sin usuarios para este filtro.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── Modal Editar ── (esLider: varias filiales con casillas) */}
      {editUser && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-lg w-full overflow-hidden">
            <div className="bg-blue-600 px-6 py-4">
              <h2 className="text-lg font-bold text-white">Editar cuenta de acceso</h2>
              <p className="text-blue-100 text-xs mt-0.5 break-all">{editUser.email} · {editUser.rol}</p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
                ⚠️ Este cambio solo afecta la <b>cuenta de acceso</b> (USUARIOS_ROLES) y queda registrado en la auditoría.
                Completar <b>Teléfono</b> y <b>Usuario</b> habilita el reset de contraseña por WhatsApp.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Nombre</label>
                  <input type="text" value={editForm.nombre}
                    onChange={e => setEditForm(f => ({ ...f, nombre: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Apellido</label>
                  <input type="text" value={editForm.apellido}
                    onChange={e => setEditForm(f => ({ ...f, apellido: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Teléfono <span className="text-xs text-gray-400">(solo números, con indicativo)</span></label>
                  <input type="tel" value={editForm.celular}
                    onChange={e => setEditForm(f => ({ ...f, celular: e.target.value.replace(/\D/g, '') }))}
                    placeholder="Ej: 56912345678"
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Usuario <span className="text-xs text-gray-400">(N° identificación)</span></label>
                  <input type="text" value={editForm.numberid}
                    onChange={e => setEditForm(f => ({ ...f, numberid: e.target.value.toUpperCase().replace(/[.\s]/g, '') }))}
                    placeholder="Ej: 12345678K"
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Plataforma</label>
                  <select value={editForm.plataforma}
                    onChange={e => setEditForm(f => ({ ...f, plataforma: e.target.value }))}
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                    <option value="">— Sin plataforma —</option>
                    {PLATAFORMAS.map(p => <option key={p} value={p}>{p}</option>)}
                    {editForm.plataforma && !PLATAFORMAS.includes(editForm.plataforma) && (
                      <option value={editForm.plataforma}>{editForm.plataforma}</option>
                    )}
                  </select>
                </div>
                {tieneFilial(editUser.rol) && (
                  <div className="sm:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {esLider ? 'Filiales' : 'Filial'}{' '}
                      <span className="text-xs text-gray-400">{esLider ? '(puede marcar varias; ve los contratos de estas filiales donde aparece en la escala)' : ''}</span>
                    </label>
                    {esLider ? (
                      <div className="border border-gray-300 rounded-md p-2 max-h-48 overflow-y-auto space-y-2">
                        {Array.from(new Set(filiales.map(x => x.plataforma))).map(pl => (
                          <div key={pl}>
                            <p className="text-[11px] font-semibold uppercase text-gray-400">{pl}</p>
                            <div className="flex flex-wrap gap-x-4 gap-y-1">
                              {filiales.filter(x => x.plataforma === pl).map(x => {
                                const marcadas = editForm.filial.split(',').map(s => s.trim()).filter(Boolean)
                                const on = marcadas.includes(x.nombre)
                                return (
                                  <label key={pl + x.nombre} className="inline-flex items-center gap-1.5 text-sm">
                                    <input type="checkbox" checked={on}
                                      onChange={() => setEditForm(f => {
                                        const cur = f.filial.split(',').map(s => s.trim()).filter(Boolean)
                                        const nx = on ? cur.filter(n => n !== x.nombre) : [...cur, x.nombre]
                                        return { ...f, filial: nx.join(', ') }
                                      })} />
                                    {x.nombre}
                                  </label>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                    <select value={editForm.filial}
                      onChange={e => setEditForm(f => ({ ...f, filial: e.target.value }))}
                      className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                      <option value="">— Sin filial —</option>
                      {Array.from(new Set(filiales.map(x => x.plataforma))).map(pl => (
                        <optgroup key={pl} label={pl}>
                          {filiales.filter(x => x.plataforma === pl).map(x => <option key={pl + x.nombre} value={x.nombre}>{x.nombre}</option>)}
                        </optgroup>
                      ))}
                      {editForm.filial && !filiales.some(x => x.nombre === editForm.filial) && (
                        <option value={editForm.filial}>{editForm.filial}</option>
                      )}
                    </select>
                    )}
                  </div>
                )}
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Motivo <span className="text-xs text-gray-400">(opcional, queda en la auditoría)</span></label>
                  <input type="text" value={editMotivo}
                    onChange={e => setEditMotivo(e.target.value)}
                    placeholder="Ej: completar datos de contacto"
                    className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              </div>
            </div>
            <div className="px-6 py-4 bg-gray-50 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setEditUser(null)} disabled={isSaving}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" onClick={saveEdit} disabled={isSaving}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 rounded-md hover:bg-blue-700 disabled:opacity-50">
                {isSaving ? 'Guardando…' : 'Guardar cambios'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Cambiar clave ── */}
      {pwdUser && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-amber-500 px-6 py-4">
              <h2 className="text-lg font-bold text-white">Cambiar clave</h2>
              <p className="text-amber-50 text-xs mt-0.5 break-all">{pwdUser.email} · {pwdUser.rol}</p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
                🔑 Fija una clave nueva para esta cuenta de acceso. Reemplaza la anterior de inmediato y queda registrada en la auditoría (sin guardar el valor).
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Nueva clave <span className="text-xs text-gray-400">(mínimo 4 caracteres)</span></label>
                <div className="flex gap-2">
                  <input
                    type={pwdShow ? 'text' : 'password'}
                    value={pwdValue}
                    onChange={e => setPwdValue(e.target.value)}
                    placeholder="Escribe o genera una clave"
                    autoComplete="new-password"
                    className="flex-1 px-3 py-2 border border-gray-300 rounded-md text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <button type="button" onClick={() => setPwdShow(v => !v)} title={pwdShow ? 'Ocultar' : 'Mostrar'}
                    className="px-2 py-2 border border-gray-300 rounded-md text-gray-600 hover:bg-gray-50">
                    {pwdShow ? <EyeSlashIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                  </button>
                  <button type="button" onClick={generarClave} title="Generar clave aleatoria"
                    className="px-3 py-2 border border-amber-200 bg-amber-50 text-amber-700 rounded-md text-sm font-medium hover:bg-amber-100 whitespace-nowrap">
                    Generar
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Motivo <span className="text-xs text-gray-400">(opcional, queda en la auditoría)</span></label>
                <input type="text" value={pwdMotivo}
                  onChange={e => setPwdMotivo(e.target.value)}
                  placeholder="Ej: el usuario olvidó su clave"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
              </div>
            </div>
            <div className="px-6 py-4 bg-gray-50 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setPwdUser(null)} disabled={isPwdSaving}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" onClick={savePwd} disabled={isPwdSaving || pwdValue.trim().length < 4}
                className="px-4 py-2 text-sm font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {isPwdSaving ? 'Guardando…' : 'Guardar clave'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Cambiar rol ── */}
      {rolUser && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-indigo-600 px-6 py-4">
              <h2 className="text-lg font-bold text-white">Cambiar rol</h2>
              <p className="text-indigo-100 text-xs mt-0.5 break-all">{rolUser.email} · rol actual <b>{rolUser.rol}</b></p>
            </div>
            <div className="px-6 py-5 space-y-4">
              <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 text-xs text-indigo-800">
                El usuario pasa a tener los permisos del rol nuevo y pierde los del anterior. Lo verá al
                <b> volver a iniciar sesión</b>. Queda registrado en la auditoría.
                {rolUser.rol === 'ADVISOR' && <> Su ficha de advisor no se modifica.</>}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Rol nuevo</label>
                <select value={rolNuevo} onChange={e => setRolNuevo(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  <option value="">{catalogo.length ? 'Seleccionar rol…' : 'Cargando roles…'}</option>
                  {catalogo.filter(c => c.rol !== rolUser.rol && c.rol !== 'ESTUDIANTE' && c.rol !== 'ADVISOR').map(c => (
                    <option key={c.rol} value={c.rol}>{c.rol}{c.descripcion ? ` — ${c.descripcion}` : ''}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Motivo <span className="text-red-500">*</span> <span className="text-xs text-gray-400">(mínimo 10 caracteres)</span></label>
                <input type="text" value={rolMotivo} onChange={e => setRolMotivo(e.target.value)}
                  placeholder="Ej: ascendido a líder comercial"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
              </div>
            </div>
            <div className="px-6 py-4 bg-gray-50 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setRolUser(null)} disabled={isRolSaving}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" onClick={saveRol} disabled={isRolSaving || !rolNuevo || rolMotivo.trim().length < 10}
                className="px-4 py-2 text-sm font-semibold text-white bg-indigo-600 rounded-md hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {isRolSaving ? 'Guardando…' : 'Cambiar rol'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Eliminar ── */}
      {deleteUser && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-2xl max-w-md w-full overflow-hidden">
            <div className="bg-red-600 px-6 py-4">
              <h2 className="text-lg font-bold text-white">Eliminar cuenta de acceso</h2>
            </div>
            <div className="px-6 py-5 space-y-3">
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
                <b>🔴 Acción irreversible.</b> Se eliminará la cuenta de acceso de{' '}
                <b className="break-all">{deleteUser.email}</b> ({deleteUser.rol}). El usuario no podrá volver a iniciar sesión.
                Queda un respaldo en la auditoría (recuperable manualmente).
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Motivo <span className="text-red-500">*</span></label>
                <textarea value={deleteMotivo} onChange={e => setDeleteMotivo(e.target.value)} rows={2}
                  placeholder="Explica por qué se elimina esta cuenta"
                  className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-red-500" />
              </div>
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={deleteConfirm} onChange={e => setDeleteConfirm(e.target.checked)} className="mt-0.5" />
                Confirmo que quiero eliminar esta cuenta de acceso.
              </label>
            </div>
            <div className="px-6 py-4 bg-gray-50 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteUser(null)} disabled={isDeleting}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50">
                Cancelar
              </button>
              <button type="button" onClick={confirmDelete} disabled={isDeleting || !deleteConfirm || !deleteMotivo.trim()}
                className="px-4 py-2 text-sm font-semibold text-white bg-red-600 rounded-md hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed">
                {isDeleting ? 'Eliminando…' : 'Eliminar cuenta'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default function ConsultaUserRolPage() {
  return (
    <DashboardLayout>
      <PermissionGuard permission={MantenimientoPermission.CREAR_ROL} showDefaultMessage>
        <ConsultaUserRol />
      </PermissionGuard>
    </DashboardLayout>
  )
}
