/**
 * create-rol-coordinador-academico-senior.js — Crea el rol COORDINADOR_ACADEMICO_SENIOR
 * copiando los permisos (y descripción) de COORDINADOR_ACADEMICO.
 * Idempotente: si el rol ya existe NO lo toca. Dry-run por defecto; --apply escribe.
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const APPLY = process.argv.includes('--apply');
const ORIGEN = 'COORDINADOR_ACADEMICO', NUEVO = 'COORDINADOR_ACADEMICO_SENIOR';
(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const cols = (await c.query(`SELECT column_name FROM information_schema.columns WHERE table_name='ROL_PERMISOS'`)).rows.map(r => r.column_name);
    console.log('Columnas:', cols.join(', '));
    const o = (await c.query(`SELECT * FROM "ROL_PERMISOS" WHERE "rol"=$1`, [ORIGEN])).rows[0];
    if (!o) throw new Error(`No existe ${ORIGEN}`);
    const ya = (await c.query(`SELECT 1 FROM "ROL_PERMISOS" WHERE "rol"=$1`, [NUEVO])).rowCount;
    const perm = Array.isArray(o.permisos) ? o.permisos : JSON.parse(o.permisos || '[]');
    console.log(`${ORIGEN}: ${perm.length} permisos. ${NUEVO}: ${ya ? 'YA EXISTE (se omite)' : 'SE CREA'}`);
    if (!APPLY || ya) return;
    const row = { ...o, rol: NUEVO };
    if (cols.includes('_id')) row._id = require('crypto').randomUUID();
    if (cols.includes('descripcion')) row.descripcion = `${o.descripcion || ORIGEN} (senior)`;
    if (cols.includes('permisos')) row.permisos = JSON.stringify(perm);
    for (const k of ['_createdDate', '_updatedDate', 'fechaCreacion', 'fechaActualizacion']) if (cols.includes(k)) row[k] = new Date();
    const keys = Object.keys(row).filter(k => cols.includes(k));
    await c.query(`INSERT INTO "ROL_PERMISOS" (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map(k => row[k]));
    console.log('Rol creado.');
  } finally { await c.end(); }
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
