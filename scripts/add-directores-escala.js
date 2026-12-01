#!/usr/bin/env node
/**
 * Migración idempotente: dos niveles más en la escala comercial (por encima del Sales Manager),
 * los cargos DIRECTOR_ZONA y DIRECTOR_INTERNACIONAL del CRM:
 *   PEOPLE."directorZona", PEOPLE."directorInternacional"                 (TEXT, solo el titular)
 *   EQUIPO_COMERCIAL."directorZona", EQUIPO_COMERCIAL."directorInternacional"
 * Dry-run por defecto; --apply para ejecutar. NUNCA DDL en el request path.
 */
const { Client } = require('pg');
const { execSync } = require('child_process');
const https = require('https');
require('dotenv').config({ path: '.env.local', quiet: true });

const CLUSTER = '08d65733-6811-420c-a0a1-a71d6b3b9c6d';
const APPLY = process.argv.includes('--apply');
const TABLAS = ['PEOPLE', 'EQUIPO_COMERCIAL'];
const COLS = ['directorZona', 'directorInternacional'];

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
    const faltan = [];
    for (const t of TABLAS) for (const col of COLS) {
      const ok = (await c.query(`SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`, [t, col])).rows.length > 0;
      console.log(`${t}."${col}": ${ok ? 'YA EXISTE' : 'FALTA'}`);
      if (!ok) faltan.push([t, col]);
    }
    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply.'); return; }
    await c.query('BEGIN');
    for (const [t, col] of faltan) await c.query(`ALTER TABLE "${t}" ADD COLUMN IF NOT EXISTS "${col}" TEXT`);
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
