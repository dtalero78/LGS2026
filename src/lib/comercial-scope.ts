/**
 * Alcance comercial: qué contratos ve cada rol comercial en Comercial › Matrículas y en
 * Aprobación › Libro de Producción (2026-12-03).
 *
 *   COMERCIAL_LIDER → solo los contratos de SUS filiales (USUARIOS_ROLES.filial, una o varias
 *                     separadas por coma) en los que él
 *                     aparece en la escala comercial (Ejecutivo, Full Executive, Jefe de Grupo,
 *                     Gerente, Gerente de División, Sales Manager, Director de Zona o Director
 *                     Internacional) o que creó él mismo (PEOPLE.asesor = su correo).
 *                     Sin filial asignada no ve ninguno.
 *   Cualquier otro rol (COMERCIAL_DIRECTOR, Aprobación, admins…) → todos (sin filtro).
 *
 * Los nombres de la escala vienen del CRM como texto: se comparan sin tildes ni mayúsculas
 * y por palabras (todas las palabras del nombre de la escala deben estar en el nombre del
 * usuario, mínimo dos), para tolerar segundos nombres/apellidos.
 */
import 'server-only';
import { queryOne } from '@/lib/postgres';
import { nombreRealEscala } from '@/lib/escala-comercial';

export const ROLES_CON_ALCANCE = ['COMERCIAL_LIDER'] as const;

export interface AlcanceComercial {
  rol: string;
  email: string;
  /** Filiales del usuario (normalizadas). Un líder puede tener varias. */
  filiales: string[];
  /** Nombres del usuario como juegos de palabras normalizadas. */
  nombres: string[][];
}

const norm = (v: any) =>
  String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
const palabras = (v: any) => norm(v).split(' ').filter(Boolean);

/** null = sin restricción (ve todo). */
export async function alcanceComercial(session: any): Promise<AlcanceComercial | null> {
  const rol = String(session?.user?.role || '').toUpperCase();
  if (!(ROLES_CON_ALCANCE as readonly string[]).includes(rol)) return null;
  const email = String(session?.user?.email || '').trim().toLowerCase();
  const u = await queryOne<{ nombre: string | null; apellido: string | null; filial: string | null }>(
    `SELECT "nombre","apellido","filial" FROM "USUARIOS_ROLES" WHERE LOWER(TRIM("email")) = $1 LIMIT 1`, [email]);
  const eq = await queryOne<{ nombre: string | null }>(
    `SELECT "nombre" FROM "EQUIPO_COMERCIAL" WHERE LOWER(TRIM("correo")) = $1 LIMIT 1`, [email]).catch(() => null);
  const candidatos = [
    [u?.nombre, u?.apellido].filter(Boolean).join(' '),
    eq?.nombre,
    session?.user?.name,
  ].map(palabras).filter((p) => p.length >= 2);
  return { rol, email, filiales: separarFiliales(u?.filial).map(norm), nombres: candidatos };
}

/** USUARIOS_ROLES.filial guarda una o varias filiales separadas por coma. */
export function separarFiliales(v: any): string[] {
  return String(v ?? '').split(',').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Palabras que el CRM pega al nombre (p. ej. «JULIAN MOLINA ECUADOR») y no son del nombre. */
const PALABRAS_IGNORADAS = new Set(['CHILE', 'COLOMBIA', 'ECUADOR', 'PERU', 'INTERNACIONAL']);

/** ¿El nombre de la escala corresponde al usuario? */
function esElUsuario(alcance: AlcanceComercial, nombreEscala: any): boolean {
  const p = palabras(nombreRealEscala(String(nombreEscala ?? ''))).filter((w) => !PALABRAS_IGNORADAS.has(w));
  if (p.length < 2) return false;
  return alcance.nombres.some((n) => p.every((w) => n.includes(w)));
}

export interface FilaAlcance {
  filial?: string | null;
  asesor?: string | null;
  asesorCreadorContrato?: string | null;
  fullExecutive?: string | null;
  jefeGrupo?: string | null;
  gerente?: string | null;
  gerenteDivision?: string | null;
  salesManager?: string | null;
  directorZona?: string | null;
  directorInternacional?: string | null;
}

/** ¿El contrato (fila del titular) entra en el alcance del usuario? */
export function enAlcance(alcance: AlcanceComercial | null, f: FilaAlcance): boolean {
  if (!alcance) return true;
  if (!alcance.filiales.includes(norm(f.filial))) return false;
  if (String(f.asesor || '').trim().toLowerCase() === alcance.email) return true;
  return [f.asesorCreadorContrato, f.fullExecutive, f.jefeGrupo, f.gerente, f.gerenteDivision,
    f.salesManager, f.directorZona, f.directorInternacional].some((n) => esElUsuario(alcance, n));
}
