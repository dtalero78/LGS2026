/**
 * create-bonos-advisor.js — Bono de advisors (Gestión Advisors).
 *  - Tabla BONOS_ADVISOR: una marca por advisor y mes (se paga el mes siguiente).
 *  - Permiso ADMINISTRACION.GESTION_ADVISORS.BONO para ACADEMICO_JEFE y SUPER_ADMIN
 *    (solo AGREGA, nunca quita).
 * Idempotente. Dry-run por defecto; --apply ejecuta en transacción.
 * Uso: node scripts/create-bonos-advisor.js [--apply]
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const PERMISO = 'ADMINISTRACION.GESTION_ADVISORS.BONO';
const ROLES = ['ACADEMICO_JEFE', 'SUPER_ADMIN'];

const SQL = [
  `CREATE TABLE IF NOT EXISTS "BONOS_ADVISOR" (
     "_id"              VARCHAR(64) PRIMARY KEY,
     "advisorId"        VARCHAR(64) NOT NULL,
     "periodo"          VARCHAR(7)  NOT NULL,           -- mes en que se marca (se paga el siguiente)
     "monto"            NUMERIC(14,2) NOT NULL CHECK ("monto" > 0),
     "moneda"           VARCHAR(3)  NOT NULL,           -- CLP | COP | USD
     "marcadoPor"       VARCHAR(150),
     "marcadoPorNombre" VARCHAR(150),
     "_createdDate"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     CONSTRAINT "bonos_advisor_uq" UNIQUE ("advisorId", "periodo")
   )`,
  `CREATE INDEX IF NOT EXISTS "idx_bonos_advisor_periodo" ON "BONOS_ADVISOR" ("periodo")`,
];

(async () => {
  console.log(APPLY ? '== APPLY ==' : '== DRY-RUN (sin --apply no escribe) ==');
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const t = await c.query(`SELECT to_regclass('public."BONOS_ADVISOR"') AS t`);
    console.log(`  Tabla BONOS_ADVISOR: ${t.rows[0].t ? 'ya existe' : 'SE CREA'}`);
    const plan = [];
    for (const rol of ROLES) {
      const r = await c.query(`SELECT "permisos" FROM "ROL_PERMISOS" WHERE "rol" = $1`, [rol]);
      const actual = r.rows[0] ? (Array.isArray(r.rows[0].permisos) ? r.rows[0].permisos : JSON.parse(r.rows[0].permisos || '[]')) : null;
      const agrega = !!actual && !actual.includes(PERMISO);
      if (agrega) plan.push(rol);
      console.log(`  ${rol}: ${!actual ? 'NO existe (se omite)' : agrega ? `agrega ${PERMISO}` : 'ya lo tiene'}`);
    }
    if (!APPLY) { console.log('\nCorrer con --apply para ejecutar.'); return; }

    await c.query('BEGIN');
    for (const s of SQL) await c.query(s);
    for (const rol of plan) {
      await c.query(
        `UPDATE "ROL_PERMISOS" SET "permisos" = (COALESCE("permisos"::jsonb, '[]'::jsonb) || $2::jsonb),
                "fechaActualizacion" = NOW(), "_updatedDate" = NOW() WHERE "rol" = $1`,
        [rol, JSON.stringify([PERMISO])]);
    }
    await c.query('COMMIT');
    console.log('\nListo.');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
