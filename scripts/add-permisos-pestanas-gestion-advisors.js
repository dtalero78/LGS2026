/**
 * add-permisos-pestanas-gestion-advisors.js — Gestión Advisors: permisos por pestaña.
 * Cada pestaña tiene LECTOR y EDITOR:
 *   Consolidado  CONSOLIDADO_VER / CONSOLIDADO_EDITAR
 *   Detalle      DETALLE_VER     / DETALLE_EDITAR
 *   Advisors     ADVISORS_VER    / FICHA_PAGO (ya existía)
 *   Tarifas      TARIFAS_VER     / TARIFAS    (ya existía)
 * Para no dejar a nadie sin acceso, a cada rol que ya puede entrar (GESTION_ADVISORS.VER) le AGREGA
 * los LECTOR; a quien ya tiene VER_COMPENSACION o TARIFAS le agrega TARIFAS_VER; y los EDITOR solo
 * a quien ya tiene TODAS las acciones sueltas de ese grupo. Solo agrega, nunca quita.
 * Idempotente. Dry-run por defecto; --apply ejecuta en transacción.
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const APPLY = process.argv.includes('--apply');
const P = 'ADMINISTRACION.GESTION_ADVISORS.';
const tiene = (a, ...c) => c.every(x => a.includes(P + x));
const algun = (a, ...c) => c.some(x => a.includes(P + x));

function aAgregar(a) {
  const n = [];
  if (a.includes(P + 'VER')) n.push('CONSOLIDADO_VER', 'DETALLE_VER', 'ADVISORS_VER');
  if (algun(a, 'VER_COMPENSACION', 'TARIFAS')) n.push('TARIFAS_VER');
  if (tiene(a, 'FACTURA_DEVOLVER', 'VERIFICAR', 'REGISTRAR_PAGO')) n.push('CONSOLIDADO_EDITAR');
  if (tiene(a, 'AJUSTAR', 'HORAS_OK', 'BONO')) n.push('DETALLE_EDITAR');
  return n.map(x => P + x).filter(x => !a.includes(x));
}

(async () => {
  console.log(APPLY ? '== APPLY ==' : '== DRY-RUN (sin --apply no escribe) ==');
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''), ssl: { rejectUnauthorized: false } });
  await c.connect();
  try {
    const r = await c.query(`SELECT "rol","permisos" FROM "ROL_PERMISOS"`);
    const plan = [];
    for (const f of r.rows) {
      const a = Array.isArray(f.permisos) ? f.permisos : JSON.parse(f.permisos || '[]');
      if (f.rol === 'SUPER_ADMIN' || f.rol === 'ADMIN') { /* entran sin lista, pero se completan igual */ }
      const add = aAgregar(a);
      if (add.length) { plan.push([f.rol, add]); console.log(`  ${f.rol}: +${add.map(x => x.replace(P, '')).join(', ')}`); }
    }
    if (!plan.length) console.log('  Nada que agregar.');
    if (!APPLY) { console.log('\nCorrer con --apply para ejecutar.'); return; }
    await c.query('BEGIN');
    for (const [rol, add] of plan) {
      await c.query(`UPDATE "ROL_PERMISOS" SET "permisos" = (COALESCE("permisos"::jsonb,'[]'::jsonb) || $2::jsonb),
        "fechaActualizacion" = NOW(), "_updatedDate" = NOW() WHERE "rol" = $1`, [rol, JSON.stringify(add)]);
    }
    await c.query('COMMIT');
    console.log('\nListo.');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
