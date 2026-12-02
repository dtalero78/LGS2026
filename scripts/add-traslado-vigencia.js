/**
 * Traslado de vigencia del Libro de Producción (2026-12-02).
 *
 * PEOPLE (solo se usa en el TITULAR):
 *   - "vigenciaLocal"   TIMESTAMP sin zona: fecha-hora LOCAL (del país) con la que el contrato
 *                       se ubica en vigencia y semana cuando fue trasladado. NULL = manda la
 *                       fecha de creación (regla normal).
 *   - "vigenciaTraslado" JSONB: { desde:{anio,mes,semana}, hacia:{anio,mes,semana}, motivo, por, en }
 * + índice parcial para traer los trasladados de un rango.
 *
 *   node scripts/add-traslado-vigencia.js           # dry-run: muestra el SQL
 *   node scripts/add-traslado-vigencia.js --apply   # lo ejecuta (idempotente)
 */
require('dotenv').config({ path: '.env.local' });
const { Client } = require('pg');

const SQL = [
  `ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "vigenciaLocal" TIMESTAMP`,
  `ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "vigenciaTraslado" JSONB`,
  `CREATE INDEX IF NOT EXISTS idx_people_vigencia_local ON "PEOPLE" ("vigenciaLocal") WHERE "vigenciaLocal" IS NOT NULL`,
];

(async () => {
  if (!process.argv.includes('--apply')) {
    console.log('Dry-run. SQL a ejecutar:\n' + SQL.join(';\n') + ';\n\nUsa --apply.');
    return;
  }
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  for (const s of SQL) { await c.query(s); console.log('OK', s); }
  await c.end();
})();
