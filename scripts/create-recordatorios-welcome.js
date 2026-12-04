/**
 * Tabla RECORDATORIOS_WELCOME (2026-12-04): un registro por inscripción (booking) a la que
 * el cron `recordatorio-welcome` ya le envió (o intentó enviar) el recordatorio de su
 * Sesión de Bienvenida 2 horas antes. Evita que el aviso se repita.
 *
 * Uso: node scripts/create-recordatorios-welcome.js            (dry-run)
 *      node scripts/create-recordatorios-welcome.js --apply
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  console.log(APPLY ? '== APLICANDO ==' : '== DRY-RUN (use --apply) ==');
  try {
    await c.query('BEGIN');
    await c.query(`
      CREATE TABLE IF NOT EXISTS "RECORDATORIOS_WELCOME" (
        "bookingId"   VARCHAR(80) PRIMARY KEY,
        "eventoId"    VARCHAR(80) NOT NULL,
        "eventoDia"   TIMESTAMPTZ,
        "academicaId" VARCHAR(80),
        "numeroId"    VARCHAR(40),
        "nombre"      VARCHAR(200),
        "celular"     VARCHAR(30),
        "ok"          BOOLEAN NOT NULL DEFAULT false,
        "error"       TEXT,
        "intentos"    INTEGER NOT NULL DEFAULT 1,
        "enviadoEn"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
    await c.query(`CREATE INDEX IF NOT EXISTS "idx_recordatorios_welcome_evento" ON "RECORDATORIOS_WELCOME" ("eventoId")`);
    console.log('Tabla RECORDATORIOS_WELCOME + índice por evento: OK');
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
