#!/usr/bin/env node
/**
 * Permisos de "Notas Comercial" del contrato (se guardan en CONTRATO_EVENTOS, categoria NOTA_COMERCIAL;
 * no hay columnas nuevas):
 *   PERSON.INFO.NOTA_COMERCIAL_VER     → roles que ya ven el Libro de Producción (APROBACION.LIBRO_PRODUCCION.VER)
 *   PERSON.INFO.NOTA_COMERCIAL_AGREGAR → roles de Aprobación (APROBACION_GESTOR, APROBACION_CONTRATOS)
 * Los admins pasan por bypass. Dry-run por defecto; --apply para ejecutar.
 */
const { Client } = require('pg');
const { execSync } = require('child_process');
const https = require('https');
require('dotenv').config({ path: '.env.local', quiet: true });

const CLUSTER = '08d65733-6811-420c-a0a1-a71d6b3b9c6d';
const APPLY = process.argv.includes('--apply');
const VER = 'PERSON.INFO.NOTA_COMERCIAL_VER';
const AGREGAR = 'PERSON.INFO.NOTA_COMERCIAL_AGREGAR';
const ROLES_AGREGAR = ['APROBACION_GESTOR', 'APROBACION_CONTRATOS'];

function getPublicIP(){ return new Promise((res,rej)=>{ https.get('https://api.ipify.org',r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>res(d.trim()));}).on('error',rej); }); }
const sh = cmd => { try { return execSync(cmd,{stdio:['ignore','pipe','ignore']}).toString(); } catch { return ''; } };
async function fwAdd(ip){ process.stdout.write(`🔓 ${ip}...`); sh(`doctl databases firewalls append ${CLUSTER} --rule ip_addr:${ip}`); await new Promise(r=>setTimeout(r,9000)); console.log(' ok'); }
function fwRemove(ip){ const l=sh(`doctl databases firewalls list ${CLUSTER}`); const u=l.split('\n').find(x=>x.includes(ip))?.trim().split(/\s+/)[0]; if(u){ sh(`doctl databases firewalls remove ${CLUSTER} --uuid ${u}`); console.log(`🔒 ${ip} removida`);} }
const lista = p => (Array.isArray(p) ? p : JSON.parse(p || '[]'));

(async () => {
  let ip = null;
  const c = new Client({ connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g,''), ssl:{rejectUnauthorized:false}, connectionTimeoutMillis:15000 });
  try {
    ip = await getPublicIP(); await fwAdd(ip);
    await c.connect();
    const roles = (await c.query(`SELECT rol, permisos FROM "ROL_PERMISOS"`)).rows;
    const cambios = [];
    for (const r of roles) {
      const act = lista(r.permisos);
      const add = [];
      if (act.includes('APROBACION.LIBRO_PRODUCCION.VER') && !act.includes(VER)) add.push(VER);
      if (ROLES_AGREGAR.includes(r.rol)) { if (!act.includes(VER) && !add.includes(VER)) add.push(VER); if (!act.includes(AGREGAR)) add.push(AGREGAR); }
      if (add.length) { cambios.push({ rol: r.rol, act, add }); console.log(`Rol ${r.rol}: agregar ${add.join(', ')}`); }
    }
    if (!cambios.length) console.log('Nada que agregar.');
    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply.'); return; }
    await c.query('BEGIN');
    for (const x of cambios) await c.query(`UPDATE "ROL_PERMISOS" SET permisos = $2::jsonb WHERE rol = $1`, [x.rol, JSON.stringify([...x.act, ...x.add])]);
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
