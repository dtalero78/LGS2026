#!/usr/bin/env node
/**
 * Llena Director de Zona / Director Internacional (cargos DIRECTOR_ZONA / DIRECTOR_INTERNACIONAL
 * del CRM) en los contratos ya creados y en las fichas de EQUIPO_COMERCIAL.
 *
 * Cómo: al ejecutivo del contrato se le busca el usuario del CRM (por el correo del asesor; si no,
 * por el nombre del Ej. Training cuando coincide con UN solo usuario) y se sube por la jerarquía de
 * supervisores (User.supervisorId) hasta encontrar cada director. Solo LLENA lo que está vacío: nunca
 * pisa un valor ya escrito (ni toca los demás niveles). Se omiten contratos de prueba (PRB-).
 *
 * Uso (dry-run por defecto; --apply escribe):
 *   node scripts/backfill-directores-escala.js [--desde=2026-11-30] [--apply]
 * --desde (fecha de creación del contrato, default 2026-11-30 = vigencia Diciembre). Para contratos
 * viejos úsese con cuidado: la jerarquía del CRM es la de HOY, no la del día de la matrícula.
 * Requiere acceso al firewall de lgs-db y lgs-crm-db (IP del equipo).
 */
const { Client } = require('pg');
const { execSync } = require('child_process');
const https = require('https');
require('dotenv').config({ path: '.env.local', quiet: true });

const DB = '08d65733-6811-420c-a0a1-a71d6b3b9c6d', CRM = 'a337f528-676a-4872-abd0-a85293d5ffc1';
const APPLY = process.argv.includes('--apply');
const DESDE = (process.argv.find(a => a.startsWith('--desde=')) || '--desde=2026-11-30').split('=')[1];
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const limpio = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const sinSsl = u => u.replace(/[?&]sslmode=[^&]*/g, '');
const sh = cmd => { try { return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return ''; } };
const getIP = () => new Promise((res, rej) => https.get('https://api.ipify.org', r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d.trim())); }).on('error', rej));

(async () => {
  const ip = await getIP();
  for (const c of [DB, CRM]) sh(`doctl databases firewalls append ${c} --rule ip_addr:${ip}`);
  await new Promise(r => setTimeout(r, 9000));
  const crmUrl = execSync(`doctl databases connection ${CRM} --format URI --no-header`).toString().trim().replace(/\/[^/?]*(\?|$)/, '/defaultdb$1');
  const crm = new Client({ connectionString: sinSsl(crmUrl), ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  const db = new Client({ connectionString: sinSsl(process.env.DATABASE_URL), ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000 });
  try {
    await crm.connect(); await db.connect();
    const users = (await crm.query(`SELECT id,email,"firstName" f,"lastName" l,position::text pos,"isActive" act,"supervisorId" sup FROM "User"`)).rows;
    const byId = new Map(users.map(u => [u.id, u]));
    const nom = u => limpio(`${u.f || ''} ${u.l || ''}`);
    const porCorreo = new Map(); for (const u of users) { const k = norm(u.email); if (k && (!porCorreo.has(k) || u.act)) porCorreo.set(k, u); }
    const porNombre = new Map(); for (const u of users) { const k = norm(nom(u)); if (k) porNombre.set(k, [...(porNombre.get(k) || []), u]); }
    const dirs = u => {
      const out = { dz: '', di: '' }; let c = u, g = 0;
      while (c && g++ < 20) { if (c.pos === 'DIRECTOR_ZONA' && !out.dz) out.dz = nom(c); if (c.pos === 'DIRECTOR_INTERNACIONAL' && !out.di) out.di = nom(c); c = c.sup ? byId.get(c.sup) : null; }
      return out;
    };
    const buscar = (correo, ej) => porCorreo.get(norm(correo)) || (porNombre.get(norm(ej)) || []).filter(u => u.act).length === 1 && (porNombre.get(norm(ej)) || []).find(u => u.act) || null;

    // ── Contratos (titulares) ──
    const rows = (await db.query(
      `SELECT "_id","contrato","asesor","asesorCreadorContrato" ej,"directorZona" dz,"directorInternacional" di
         FROM "PEOPLE" WHERE "tipoUsuario"='TITULAR' AND COALESCE("contrato",'')<>'' AND "contrato" NOT LIKE 'PRB-%'
          AND "fechaCreacion" >= $1::date AND ("directorZona" IS NULL OR "directorInternacional" IS NULL OR TRIM("directorZona")='' OR TRIM("directorInternacional")='')
        ORDER BY "fechaCreacion"`, [DESDE])).rows;
    const cambios = [];
    for (const r of rows) {
      const u = buscar(r.asesor, r.ej);
      if (!u) { console.log(`· ${r.contrato}: sin usuario en el CRM (${r.asesor})`); continue; }
      const d = dirs(u);
      const dz = limpio(r.dz) ? null : d.dz || null, di = limpio(r.di) ? null : d.di || null;
      if (dz || di) cambios.push({ id: r._id, contrato: r.contrato, dz, di });
      else console.log(`· ${r.contrato}: el CRM no tiene directores sobre ${nom(u)}`);
    }
    console.log(`\nContratos desde ${DESDE} a completar: ${cambios.length} de ${rows.length} con algún director vacío`);
    cambios.forEach(c => console.log(`  ${c.contrato}  Zona=${c.dz || '(igual)'}  Internacional=${c.di || '(igual)'}`));

    // ── Fichas EQUIPO_COMERCIAL ──
    const fichas = (await db.query(
      `SELECT "_id","correo","nombre","directorZona" dz,"directorInternacional" di FROM "EQUIPO_COMERCIAL"
        WHERE "directorZona" IS NULL OR "directorInternacional" IS NULL OR TRIM("directorZona")='' OR TRIM("directorInternacional")=''`)).rows;
    const cf = [];
    for (const f of fichas) {
      const u = porCorreo.get(norm(f.correo)); if (!u) continue;
      const d = dirs(u);
      const dz = limpio(f.dz) ? null : d.dz || null, di = limpio(f.di) ? null : d.di || null;
      if (dz || di) cf.push({ id: f._id, nombre: f.nombre, dz, di });
    }
    console.log(`Fichas EQUIPO_COMERCIAL a completar: ${cf.length}`);

    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply.'); return; }
    await db.query('BEGIN');
    for (const c of cambios) await db.query(
      `UPDATE "PEOPLE" SET "directorZona"=COALESCE($2,"directorZona"),"directorInternacional"=COALESCE($3,"directorInternacional"),"_updatedDate"=NOW() WHERE "_id"=$1`, [c.id, c.dz, c.di]);
    for (const c of cf) await db.query(
      `UPDATE "EQUIPO_COMERCIAL" SET "directorZona"=COALESCE($2,"directorZona"),"directorInternacional"=COALESCE($3,"directorInternacional"),"_updatedDate"=NOW() WHERE "_id"=$1`, [c.id, c.dz, c.di]);
    await db.query('COMMIT');
    console.log('\nAplicado.');
  } catch (e) {
    try { await db.query('ROLLBACK'); } catch {}
    console.error(e.message); process.exitCode = 1;
  } finally {
    await crm.end().catch(() => {}); await db.end().catch(() => {});
    for (const c of [DB, CRM]) {
      const l = sh(`doctl databases firewalls list ${c}`);
      for (const line of l.split('\n')) if (line.includes(ip)) { const u = line.trim().split(/\s+/)[0]; sh(`doctl databases firewalls remove ${c} --uuid ${u}`); }
    }
    console.log('🔒 firewall limpiado');
  }
})();
