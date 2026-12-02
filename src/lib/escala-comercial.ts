/**
 * Completa los niveles vacíos de la escala comercial (client-safe, sin imports de servidor).
 *
 * Escala (de menor a mayor): Full Executive (`fe`) → Jefe de Grupo (`tm`) → Gerente (`ge`)
 * → Gerente de División (`gd`) → Sales Manager (`s1`).
 *
 * Regla: si entre el último nivel con nombre (Full Executive o Jefe de Grupo) y el gerente
 * quedan niveles vacíos, se llenan con el nombre del gerente (el ejecutivo reporta directo a
 * él). Lo que queda POR DEBAJO de un nivel con nombre no se toca (si la persona es Jefe de
 * Grupo, su Full Executive sigue vacío) ni lo que está POR ENCIMA del gerente.
 */
/**
 * Usuarios genéricos del CRM que en realidad son una persona. «SALES OCEANO OCEANO» es el
 * Sales Manager de la filial África en el CRM = Patricio Donoso (confirmado 2026-12-02).
 */
const ALIAS_ESCALA: Record<string, string> = {
  'SALES OCEANO OCEANO': 'Patricio Donoso',
}
const claveAlias = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase()

/** Reemplaza un nombre de la escala por la persona real si es un usuario genérico del CRM. */
export function nombreRealEscala<V extends string | null | undefined>(v: V): V | string {
  if (!v) return v
  return ALIAS_ESCALA[claveAlias(String(v))] ?? v
}

export function completarEscala<T extends { fe?: string | null; tm?: string | null; ge?: string | null }>(entrada: T): T {
  const escala = { ...entrada } as T
  for (const k of Object.keys(escala)) {
    const v = (escala as any)[k]
    if (typeof v === 'string') (escala as any)[k] = nombreRealEscala(v)
  }
  const ge = String(escala.ge ?? '').trim()
  if (!ge) return escala
  const niveles: ('fe' | 'tm')[] = ['fe', 'tm']
  let base = -1
  niveles.forEach((k, i) => { if (String(escala[k] ?? '').trim()) base = i })
  if (base === 1) return escala
  const out = { ...escala }
  for (let i = base + 1; i < 2; i++) (out as any)[niveles[i]] = ge
  return out
}
