/**
 * sync-equipo-comercial-crm.js
 *
 * Versión MANUAL (con vista previa) de la sincronización nocturna. La que corre cada
 * noche es src/lib/sync-equipo-comercial-crm.ts (cron sync-equipo-comercial-crm,
 * 07:00 UTC); si se cambia una regla, cambiarla en los dos.
 *
 * Actualiza las fichas de los comerciales (EQUIPO_COMERCIAL) con lo que hoy dice el CRM
 * (cluster lgs-crm-db, base defaultdb, tabla "User"), emparejando por correo:
 *
 *   - filial  ← User.filial del CRM, solo si esa filial existe (activa) en el catálogo
 *               FILIALES del país de la ficha. Es la misma filial que el CRM manda en
 *               el enlace firmado (verificado 2026-11-30: 100% de coincidencia).
 *   - escala  ← jerarquía de supervisores del CRM (User.supervisorId), por cargo:
 *               FULL_EXECUTIVE → fullExecutive, JEFE_GRUPO → jefeGrupo,
 *               GERENTE → gerente, SALES_MANAGER → salesManager (incluye a la persona
 *               en su propio nivel) + completarEscala (regla de src/lib/escala-comercial.ts).
 *               gerenteDivision no se toca (el CRM nunca lo manda).
 *               Solo si el CRM entrega algún cargo.
 *
 * No toca: activo, nombre, correo, plataforma, login, ni contratos (PEOPLE).
 * Fichas sin usuario en el CRM: se listan y no se tocan.
 *
 * Conexión al CRM: variable CRM_DATABASE_URL (no está en .env.local; p. ej.
 *   doctl databases connection a337f528-676a-4872-abd0-a85293d5ffc1 --format URI
 *   cambiando la base a defaultdb). Ambas BD exigen la IP en su firewall.
 *
 * Dry-run por defecto; --apply escribe en una transacción y deja respaldo en docs/.
 *   CRM_DATABASE_URL=... node scripts/sync-equipo-comercial-crm.js
 *   CRM_DATABASE_URL=... node scripts/sync-equipo-comercial-crm.js --apply
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');

const APPLY = process.argv.includes('--apply');
const ssl = { rejectUnauthorized: false };
const sinSsl = (u) => u.replace(/[?&]sslmode=[^&]*/g, '');
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const limpio = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const CARGO = { FULL_EXECUTIVE: 'fullExecutive', JEFE_GRUPO: 'jefeGrupo', GERENTE: 'gerente', SALES_MANAGER: 'salesManager' };
const COLS = ['fullExecutive', 'jefeGrupo', 'gerente', 'salesManager'];

function escalaCrm(u, byId) {
  const out = { fullExecutive: '', jefeGrupo: '', gerente: '', salesManager: '' };
  let cur = u, guard = 0;
  while (cur && guard++ < 20) {
    const k = CARGO[cur.pos];
    if (k && !out[k]) out[k] = limpio(`${cur.firstName || ''} ${cur.lastName || ''}`);
    cur = byId.get(cur.supervisorId);
  }
  // completarEscala: niveles vacíos entre el último con nombre y el gerente = gerente.
  if (out.gerente && !out.jefeGrupo) {
    out.jefeGrupo = out.gerente;
    if (!out.fullExecutive) out.fullExecutive = out.gerente;
  }
  return out;
}

(async () => {
  if (!process.env.CRM_DATABASE_URL) throw new Error('Falta CRM_DATABASE_URL');
  const crm = new Client({ connectionString: sinSsl(process.env.CRM_DATABASE_URL), ssl });
  const lgs = new Client({ connectionString: sinSsl(process.env.DATABASE_URL), ssl });
  await crm.connect();
  await lgs.connect();
  try {
    const users = (await crm.query(
      `SELECT id, email, "firstName", "lastName", position::text AS pos, "isActive", pais, filial, "supervisorId"
         FROM "User"`)).rows;
    const byId = new Map(users.map((u) => [u.id, u]));
    const byMail = new Map();
    for (const u of users) { const k = norm(u.email); if (!byMail.has(k) || u.isActive) byMail.set(k, u); }

    const fichas = (await lgs.query(`SELECT * FROM "EQUIPO_COMERCIAL" ORDER BY "nombre"`)).rows;
    const catalogo = (await lgs.query(`SELECT "nombre", "plataforma" FROM "FILIALES" WHERE "activo" = true`)).rows;
    const filialDelPais = (nombre, pais) =>
      catalogo.find((f) => norm(f.nombre) === norm(nombre) && norm(f.plataforma) === norm(pais))?.nombre || null;

    const cambios = [], sinCrm = [], filialFuera = [];
    for (const e of fichas) {
      const u = byMail.get(norm(e.correo));
      if (!u) { sinCrm.push(e); continue; }
      const set = {};
      if (u.filial) {
        const f = filialDelPais(u.filial, e.plataforma);
        if (!f) filialFuera.push({ nombre: e.nombre, plataforma: e.plataforma, filialCRM: u.filial, paisCRM: u.pais });
        else if (norm(f) !== norm(e.filial)) set.filial = f;
      }
      const esc = escalaCrm(u, byId);
      if (COLS.some((k) => esc[k])) {
        for (const k of COLS) if (norm(esc[k]) !== norm(e[k])) set[k] = esc[k] || null;
      }
      if (Object.keys(set).length) {
        cambios.push({ e, set, antes: Object.fromEntries(Object.keys(set).map((k) => [k, e[k] ?? null])) });
      }
    }

    const nFil = cambios.filter((c) => 'filial' in c.set).length;
    const nEsc = cambios.filter((c) => COLS.some((k) => k in c.set)).length;
    console.log(`Fichas: ${fichas.length} · sin usuario en el CRM: ${sinCrm.length} · con cambios: ${cambios.length} (filial ${nFil}, escala ${nEsc})`);
    console.table(cambios.map(({ e, set, antes }) => ({
      nombre: e.nombre,
      campos: Object.keys(set).join(','),
      antes: Object.keys(set).map((k) => antes[k] ?? '·').join(' | '),
      despues: Object.keys(set).map((k) => set[k] ?? '·').join(' | '),
    })));
    if (filialFuera.length) { console.log('Filial del CRM que no está en el catálogo del país de la ficha (no se toca):'); console.table(filialFuera); }
    if (sinCrm.length) { console.log('Sin usuario en el CRM (no se tocan):'); console.table(sinCrm.map((e) => ({ nombre: e.nombre, correo: e.correo, plataforma: e.plataforma, filial: e.filial }))); }

    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply para aplicar.'); return; }

    const backup = path.join('docs', `backup-sync-equipo-comercial-crm-${Date.now()}.json`);
    fs.writeFileSync(backup, JSON.stringify(cambios.map(({ e, antes, set }) => ({ _id: e._id, correo: e.correo, antes, despues: set })), null, 2));
    await lgs.query('BEGIN');
    for (const { e, set } of cambios) {
      const keys = Object.keys(set);
      const asign = keys.map((k, i) => `"${k}" = $${i + 2}`);
      if (keys.some((k) => COLS.includes(k))) asign.push(`"escalaActualizada" = NOW()`);
      await lgs.query(
        `UPDATE "EQUIPO_COMERCIAL" SET ${asign.join(', ')}, "_updatedDate" = NOW() WHERE "_id" = $1`,
        [e._id, ...keys.map((k) => set[k])]);
    }
    await lgs.query('COMMIT');
    console.log(`\nAplicado: ${cambios.length} fichas. Respaldo: ${backup}`);
  } catch (err) {
    try { await lgs.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    await crm.end();
    await lgs.end();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
