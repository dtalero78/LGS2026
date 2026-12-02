/**
 * Reemplaza el usuario genérico del CRM «SALES OCEANO OCEANO» por la persona real
 * (Patricio Donoso, Sales Manager de la filial África — confirmado 2026-12-02) en la
 * escala comercial de los titulares (PEOPLE) y de las fichas EQUIPO_COMERCIAL.
 * Desde este cambio, completarEscala() (src/lib/escala-comercial.ts) ya lo traduce al
 * entrar desde el CRM; este script corrige lo guardado antes.
 *
 *   node scripts/corregir-sales-oceano.js            # dry-run: cuenta y muestra
 *   node scripts/corregir-sales-oceano.js --apply    # escribe (transacción + backup en docs/)
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const { Client } = require('pg');

const DESDE = 'SALES OCEANO OCEANO';
const HACIA = 'Patricio Donoso';
const COLS = ['fullExecutive', 'jefeGrupo', 'gerente', 'gerenteDivision', 'salesManager', 'directorZona', 'directorInternacional'];
const APPLY = process.argv.includes('--apply');

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  const cond = COLS.map(col => `UPPER(TRIM("${col}")) = $1`).join(' OR ');
  const people = (await c.query(`SELECT "_id", contrato, ${COLS.map(x => `"${x}"`).join(',')} FROM "PEOPLE" WHERE ${cond}`, [DESDE])).rows;
  const equipo = (await c.query(`SELECT "_id", nombre, correo, ${COLS.filter(x => x !== 'gerenteDivision' || true).map(x => `"${x}"`).join(',')} FROM "EQUIPO_COMERCIAL" WHERE ${cond}`, [DESDE])).rows;
  const porCol = (rows) => Object.fromEntries(COLS.map(col => [col, rows.filter(r => String(r[col] || '').trim().toUpperCase() === DESDE).length]).filter(([, n]) => n));
  console.log(`PEOPLE: ${people.length} filas`, porCol(people));
  console.log(`EQUIPO_COMERCIAL: ${equipo.length} fichas`, porCol(equipo));

  if (!APPLY) { console.log('\nDry-run. Usa --apply para escribir.'); await c.end(); return; }

  const backup = `docs/backup-sales-oceano-${Date.now()}.json`;
  fs.writeFileSync(backup, JSON.stringify({ people, equipo }, null, 2));
  try {
    await c.query('BEGIN');
    for (const tabla of ['PEOPLE', 'EQUIPO_COMERCIAL']) {
      for (const col of COLS) {
        const r = await c.query(
          `UPDATE "${tabla}" SET "${col}" = $2, "_updatedDate" = NOW() WHERE UPPER(TRIM("${col}")) = $1`, [DESDE, HACIA]);
        if (r.rowCount) console.log(`  ${tabla}.${col}: ${r.rowCount}`);
      }
    }
    await c.query('COMMIT');
    console.log(`\nAplicado. Backup: ${backup}`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('ROLLBACK:', e.message);
    process.exitCode = 1;
  }
  await c.end();
})();
