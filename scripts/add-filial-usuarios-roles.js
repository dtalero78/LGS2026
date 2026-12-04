/**
 * Filial de los usuarios comerciales + permisos de los roles comerciales (2026-12-03).
 *
 *  1. USUARIOS_ROLES."filial" (VARCHAR 80). Se edita en Gestión Usuarios; la usa
 *     lib/comercial-scope.ts (COMERCIAL_LIDER solo ve su filial y su escala).
 *  2. Precarga: a los usuarios de roles comerciales sin filial se les pone la de su ficha
 *     EQUIPO_COMERCIAL (la del CRM), por correo. Nunca pisa una filial ya puesta.
 *  3. Permisos:
 *     - CONTRATO_ONLY recibe los permisos de COMERCIAL (su filial sigue fija en Internacional).
 *     - COMERCIAL_LIDER y COMERCIAL_DIRECTOR: Matrículas (ver + detalle) y Libro de
 *       Producción (ver + pestaña Libro), si les faltan. Solo agrega, nunca quita.
 *
 * Uso: node scripts/add-filial-usuarios-roles.js            (dry-run)
 *      node scripts/add-filial-usuarios-roles.js --apply
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const ROLES_COMERCIALES = ['COMERCIAL', 'COMERCIAL_LIDER', 'COMERCIAL_DIRECTOR', 'CONTRATO_ONLY'];
const VER_MATRICULAS_Y_LIBRO = [
  'COMERCIAL.MATRICULAS.VER', 'COMERCIAL.MATRICULAS.DETALLE',
  'APROBACION.LIBRO_PRODUCCION.VER', 'APROBACION.LIBRO_PRODUCCION.LIBRO',
];

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  console.log(APPLY ? '== APLICANDO ==' : '== DRY-RUN (use --apply) ==');
  try {
    await c.query('BEGIN');
    // Una o varias filiales separadas por coma (un COMERCIAL_LIDER puede tener varias).
    await c.query(`ALTER TABLE "USUARIOS_ROLES" ADD COLUMN IF NOT EXISTS "filial" VARCHAR(300)`);
    await c.query(`ALTER TABLE "USUARIOS_ROLES" ALTER COLUMN "filial" TYPE VARCHAR(300)`);

    const pre = await c.query(
      `UPDATE "USUARIOS_ROLES" u SET "filial" = TRIM(e."filial")
         FROM "EQUIPO_COMERCIAL" e
        WHERE UPPER(u."rol") = ANY($1) AND COALESCE(TRIM(u."filial"),'') = ''
          AND LOWER(TRIM(e."correo")) = LOWER(TRIM(u."email")) AND COALESCE(TRIM(e."filial"),'') <> ''
        RETURNING u."email", u."rol", u."filial"`, [ROLES_COMERCIALES]);
    console.log(`Filial precargada desde EQUIPO_COMERCIAL: ${pre.rowCount}`);
    for (const r of pre.rows) console.log(`  ${r.rol.padEnd(20)} ${r.email} → ${r.filial}`);

    const sin = await c.query(
      `SELECT "rol","email" FROM "USUARIOS_ROLES" WHERE UPPER("rol") = ANY($1) AND COALESCE(TRIM("filial"),'') = '' ORDER BY "rol","email"`,
      [ROLES_COMERCIALES]);
    console.log(`Usuarios comerciales que quedan SIN filial: ${sin.rowCount}`);
    for (const r of sin.rows.filter((x) => x.rol !== 'COMERCIAL')) console.log(`  ${r.rol.padEnd(20)} ${r.email}`);

    const perm = async (rol) => {
      const r = await c.query(`SELECT "permisos" FROM "ROL_PERMISOS" WHERE "rol" = $1`, [rol]);
      if (!r.rows[0]) return null;
      const p = r.rows[0].permisos;
      return Array.isArray(p) ? p : (typeof p === 'string' ? JSON.parse(p) : []);
    };
    const agregar = async (rol, nuevos) => {
      const actuales = await perm(rol);
      if (!actuales) { console.log(`  ${rol}: no existe en ROL_PERMISOS`); return; }
      const faltan = nuevos.filter((x) => !actuales.includes(x));
      console.log(`  ${rol}: +${faltan.length} ${faltan.join(', ')}`);
      if (faltan.length) {
        await c.query(`UPDATE "ROL_PERMISOS" SET "permisos" = $2::jsonb WHERE "rol" = $1`, [rol, JSON.stringify([...actuales, ...faltan])]);
      }
    };
    console.log('Permisos:');
    await agregar('CONTRATO_ONLY', (await perm('COMERCIAL')) || []);
    await agregar('COMERCIAL_LIDER', VER_MATRICULAS_Y_LIBRO);
    await agregar('COMERCIAL_DIRECTOR', VER_MATRICULAS_Y_LIBRO);

    await c.query(APPLY ? 'COMMIT' : 'ROLLBACK');
    console.log(APPLY ? 'OK, aplicado.' : 'Nada escrito (ROLLBACK).');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('ERROR:', e.message);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
