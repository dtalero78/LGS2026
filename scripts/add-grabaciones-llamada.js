#!/usr/bin/env node
/**
 * Migración idempotente para "Grabaciones de la llamada" del contrato:
 *   1. PEOPLE."grabaciones" JSONB (nullable) — array de {key,nombre,tipo,tamano,tamanoOriginal,subidoPor,subidoEn}
 *      del TITULAR. Los archivos viven en Spaces `grabaciones-llamadas/<titular>/…` (ACL privada).
 *   2. Permisos PERSON.INFO.VER_GRABACION / SUBIR_GRABACION / ELIMINAR_GRABACION en ROL_PERMISOS
 *      para los roles de Aprobación (los admins pasan por bypass).
 *
 * Dry-run por defecto; --apply para ejecutar. NUNCA DDL en el request path.
 */
const { Client } = require('pg');
const { execSync } = require('child_process');
const https = require('https');
require('dotenv').config({ path: '.env.local', quiet: true });

const CLUSTER = '08d65733-6811-420c-a0a1-a71d6b3b9c6d';
const APPLY = process.argv.includes('--apply');
const PERMS = ['PERSON.INFO.VER_GRABACION', 'PERSON.INFO.SUBIR_GRABACION', 'PERSON.INFO.ELIMINAR_GRABACION'];
const ROLES = ['APROBACION_GESTOR', 'APROBACION_CONTRATOS'];

function getPublicIP(){ return new Promise((res,rej)=>{ https.get('https://api.ipify.org',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>res(d.trim()));}).on('error',rej); }); }
const sh = cmd => { try { return execSync(cmd,{stdio:['ignore','pipe','ignore']}).toString(); } catch { return ''; } };
async function fwAdd(ip){ process.stdout.write(`🔓 ${ip}...`); sh(`doctl databases firewalls append ${CLUSTER} --rule ip_addr:${ip}`); await new Promise(r=>setTimeout(r,9000)); console.log(' ok'); }
function fwRemove(ip){ const l=sh(`doctl databases firewalls list ${CLUSTER}`); const u=l.split('\n').find(x=>x.includes(ip))?.trim().split(/\s+/)[0]; if(u){ sh(`doctl databases firewalls remove ${CLUSTER} --uuid ${u}`); console.log(`🔒 ${ip} removida`);} }

(async () => {
  let ip = null;
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g,''), ssl:{rejectUnauthorized:false}, connectionTimeoutMillis:15000 });
  try {
    ip = await getPublicIP(); await fwAdd(ip);
    await c.connect();

    const hasCol = (await c.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name='PEOPLE' AND column_name='grabaciones'`)).rows.length > 0;
    console.log(`Columna PEOPLE."grabaciones": ${hasCol ? 'YA EXISTE' : 'FALTA'}`);

    const roles = (await c.query(`SELECT rol, permisos FROM "ROL_PERMISOS" WHERE rol = ANY($1)`, [ROLES])).rows;
    const faltan = roles.map(r => {
      const actuales = Array.isArray(r.permisos) ? r.permisos : JSON.parse(r.permisos || '[]');
      return { rol: r.rol, actuales, agregar: PERMS.filter(p => !actuales.includes(p)) };
    });
    faltan.forEach(f => console.log(`Rol ${f.rol}: agregar ${f.agregar.length ? f.agregar.join(', ') : '(nada, ya los tiene)'}`));
    const noExisten = ROLES.filter(r => !roles.find(x => x.rol === r));
    if (noExisten.length) console.log('Roles inexistentes:', noExisten.join(', '));

    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply.'); return; }
    await c.query('BEGIN');
    if (!hasCol) await c.query(`ALTER TABLE "PEOPLE" ADD COLUMN IF NOT EXISTS "grabaciones" JSONB`);
    for (const f of faltan) {
      if (!f.agregar.length) continue;
      await c.query(`UPDATE "ROL_PERMISOS" SET permisos = $2::jsonb WHERE rol = $1`, [f.rol, JSON.stringify([...f.actuales, ...f.agregar])]);
    }
    await c.query('COMMIT');
    console.log('\nAplicado.');
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch {}
    console.error(e.message); process.exitCode = 1;
  } finally {
    await c.end().catch(() => {});
    if (ip) fwRemove(ip);
  }
})();
