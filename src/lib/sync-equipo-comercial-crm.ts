/**
 * Sincroniza las fichas de los comerciales (EQUIPO_COMERCIAL) con el CRM. El CRM manda.
 *
 * Fuente: tabla "User" del CRM (cluster lgs-crm-db, base defaultdb), por correo:
 *   - filial ← User.filial, solo si existe (activa) en FILIALES del país de la ficha.
 *     Es la misma filial que el CRM manda en el enlace firmado.
 *   - escala ← jerarquía de supervisores (User.supervisorId), por cargo:
 *     FULL_EXECUTIVE → fullExecutive, JEFE_GRUPO → jefeGrupo, GERENTE → gerente,
 *     SALES_MANAGER → salesManager, DIRECTOR_ZONA → directorZona, DIRECTOR_INTERNACIONAL → directorInternacional
 *     (la persona cuenta en su propio nivel)
 *     + completarEscala (src/lib/escala-comercial.ts). Solo si el CRM entrega algún cargo.
 *
 * No toca: activo, nombre, correo, plataforma, gerenteDivision, logins ni contratos (PEOPLE).
 * Fichas sin usuario en el CRM: no se tocan. Comerciales del CRM sin ficha: no se crean
 * (la ficha nace con su primer contrato).
 *
 * Lo usa el cron nocturno /api/cron/sync-equipo-comercial-crm (07:00 UTC). Conexión al
 * CRM: CRM_DATABASE_URL (usuario de solo lectura). Versión manual con vista previa:
 * scripts/sync-equipo-comercial-crm.js.
 */
import 'server-only';
import { Pool } from 'pg';
import { queryMany, withTransaction } from '@/lib/postgres';
import { completarEscala } from '@/lib/escala-comercial';

const MIN_USUARIOS_ACTIVOS = 30; // salvaguarda: si el CRM devuelve menos, no se cambia nada

const CARGO: Record<string, 'fe' | 'tm' | 'ge' | 's1' | 'dz' | 'di'> = {
  FULL_EXECUTIVE: 'fe', JEFE_GRUPO: 'tm', GERENTE: 'ge', SALES_MANAGER: 's1',
  DIRECTOR_ZONA: 'dz', DIRECTOR_INTERNACIONAL: 'di',
};
const COL = { fe: 'fullExecutive', tm: 'jefeGrupo', ge: 'gerente', s1: 'salesManager', dz: 'directorZona', di: 'directorInternacional' } as const;
type Campo = 'filial' | (typeof COL)[keyof typeof COL];

const norm = (s: any) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const limpio = (s: any) => String(s ?? '').replace(/\s+/g, ' ').trim();

interface UsuarioCrm {
  id: string; email: string | null; firstName: string | null; lastName: string | null;
  pos: string; isActive: boolean; filial: string | null; supervisorId: string | null;
}

export interface CambioFicha {
  _id: string; nombre: string; correo: string;
  antes: Partial<Record<Campo, string | null>>; despues: Partial<Record<Campo, string | null>>;
}

export interface ResultadoSyncCrm {
  fichas: number; sinCrm: number; cambios: CambioFicha[]; aplicado: boolean;
}

function escalaDe(u: UsuarioCrm, byId: Map<string, UsuarioCrm>) {
  const out = { fe: '', tm: '', ge: '', s1: '', dz: '', di: '' };
  let cur: UsuarioCrm | undefined = u;
  let guard = 0;
  while (cur && guard++ < 20) {
    const k = CARGO[cur.pos];
    if (k && !out[k]) out[k] = limpio(`${cur.firstName || ''} ${cur.lastName || ''}`);
    cur = cur.supervisorId ? byId.get(cur.supervisorId) : undefined;
  }
  return completarEscala(out);
}

async function leerCrm(): Promise<UsuarioCrm[]> {
  const url = process.env.CRM_DATABASE_URL;
  if (!url) throw new Error('CRM_DATABASE_URL no está configurada');
  // Pool de una conexión que se cierra al terminar (no queda abierto entre corridas).
  const crm = new Pool({
    connectionString: url.replace(/[?&]sslmode=[^&]*/g, ''),
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
    max: 1,
  });
  try {
    return (await crm.query(
      `SELECT id, email, "firstName", "lastName", position::text AS pos, "isActive", filial, "supervisorId"
         FROM "User"`)).rows;
  } finally {
    await crm.end().catch(() => {});
  }
}

export async function sincronizarEquipoComercialCrm(opts: { aplicar: boolean }): Promise<ResultadoSyncCrm> {
  const users = await leerCrm();
  const activos = users.filter((u) => u.isActive).length;
  if (activos < MIN_USUARIOS_ACTIVOS) {
    throw new Error(`El CRM devolvió solo ${activos} usuarios activos (mínimo ${MIN_USUARIOS_ACTIVOS}); no se cambia nada`);
  }
  const byId = new Map(users.map((u) => [u.id, u]));
  const byMail = new Map<string, UsuarioCrm>();
  for (const u of users) { const k = norm(u.email); if (k && (!byMail.has(k) || u.isActive)) byMail.set(k, u); }

  const fichas = await queryMany<any>(
    `SELECT "_id", "nombre", "correo", "plataforma", "filial", "fullExecutive", "jefeGrupo", "gerente", "salesManager", "directorZona", "directorInternacional"
       FROM "EQUIPO_COMERCIAL"`);
  const catalogo = await queryMany<{ nombre: string; plataforma: string }>(
    `SELECT "nombre", "plataforma" FROM "FILIALES" WHERE "activo" = true`);
  const filialDelPais = (nombre: string, pais: string) =>
    catalogo.find((f) => norm(f.nombre) === norm(nombre) && norm(f.plataforma) === norm(pais))?.nombre || null;

  let sinCrm = 0;
  const cambios: CambioFicha[] = [];
  for (const e of fichas) {
    const u = byMail.get(norm(e.correo));
    if (!u) { sinCrm++; continue; }
    const despues: CambioFicha['despues'] = {};
    if (u.filial) {
      const f = filialDelPais(u.filial, e.plataforma);
      if (f && norm(f) !== norm(e.filial)) despues.filial = f;
    }
    const esc = escalaDe(u, byId);
    if (Object.values(esc).some(Boolean)) {
      for (const k of Object.keys(COL) as (keyof typeof COL)[]) {
        if (norm(esc[k]) !== norm(e[COL[k]])) despues[COL[k]] = esc[k] || null;
      }
    }
    const campos = Object.keys(despues) as Campo[];
    if (campos.length) {
      cambios.push({
        _id: e._id, nombre: e.nombre, correo: e.correo, despues,
        antes: Object.fromEntries(campos.map((k) => [k, e[k] ?? null])),
      });
    }
  }

  if (opts.aplicar && cambios.length) {
    await withTransaction(async (client) => {
      for (const c of cambios) {
        const campos = Object.keys(c.despues) as Campo[];
        const asign = campos.map((k, i) => `"${k}" = $${i + 2}`);
        if (campos.some((k) => k !== 'filial')) asign.push(`"escalaActualizada" = NOW()`);
        await client.query(
          `UPDATE "EQUIPO_COMERCIAL" SET ${asign.join(', ')}, "_updatedDate" = NOW() WHERE "_id" = $1`,
          [c._id, ...campos.map((k) => c.despues[k] ?? null)]);
      }
    });
  }
  return { fichas: fichas.length, sinCrm, cambios, aplicado: opts.aplicar };
}
