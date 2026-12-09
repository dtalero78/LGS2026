/**
 * Subtipo del contrato de CANJE: PEOPLE."tipoCanje" ('SERVICIOS' | 'EMPLEADO').
 *
 *  1. ADD COLUMN IF NOT EXISTS "tipoCanje" TEXT.
 *  2. Rellena los CANJE existentes (titular y beneficiarios): EMPLEADO si su única
 *     condición es "Beneficio Empresarial" / "Cortesía de la empresa"; el resto SERVICIOS.
 *
 * Ejecutar ANTES de desplegar (el servidor escribe esta columna al crear un canje).
 * Dry-run por defecto (BEGIN…ROLLBACK); --apply hace COMMIT.
 *   node scripts/add-tipo-canje.js [--apply]
 */
require('dotenv').config({ path: '.env.local' });
const { Client } = require('pg');
const APPLY = process.argv.includes('--apply');

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query(`ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "tipoCanje" TEXT`);
    const emp = await c.query(`
      UPDATE "PEOPLE" t SET "tipoCanje" = 'EMPLEADO'
       WHERE UPPER(COALESCE(t."tipoContrato",'')) = 'CANJE' AND t."tipoCanje" IS NULL
         AND t."tipoUsuario" = 'TITULAR'
         AND jsonb_typeof(t."condicionesCanje") = 'array' AND jsonb_array_length(t."condicionesCanje") = 1
         AND (t."condicionesCanje"->>0) IN ('Beneficio Empresarial','Cortesía de la empresa')
       RETURNING t."contrato"`);
    const ser = await c.query(`
      UPDATE "PEOPLE" t SET "tipoCanje" = 'SERVICIOS'
       WHERE UPPER(COALESCE(t."tipoContrato",'')) = 'CANJE' AND t."tipoCanje" IS NULL AND t."tipoUsuario" = 'TITULAR'
       RETURNING t."contrato"`);
    // Beneficiarios: el mismo subtipo que su titular.
    const ben = await c.query(`
      UPDATE "PEOPLE" b SET "tipoCanje" = t."tipoCanje"
        FROM "PEOPLE" t
       WHERE b."tipoUsuario" = 'BENEFICIARIO' AND UPPER(COALESCE(b."tipoContrato",'')) = 'CANJE'
         AND t."tipoUsuario" = 'TITULAR' AND t."contrato" = b."contrato"
         AND b."tipoCanje" IS DISTINCT FROM t."tipoCanje"`);
    console.log(`Empleado: ${emp.rowCount} (${emp.rows.map(r => r.contrato).join(', ')})`);
    console.log(`Servicios: ${ser.rowCount} (${ser.rows.map(r => r.contrato).join(', ')})`);
    console.log(`Beneficiarios alineados: ${ben.rowCount}`);
    await c.query(APPLY ? 'COMMIT' : 'ROLLBACK');
    console.log(APPLY ? 'APLICADO.' : 'DRY-RUN (nada guardado). Use --apply.');
  } catch (e) { await c.query('ROLLBACK'); console.error(e); process.exitCode = 1; }
  finally { await c.end(); }
})();
