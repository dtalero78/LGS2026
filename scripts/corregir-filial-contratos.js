/**
 * corregir-filial-contratos.js
 *
 * Corrige PEOPLE.filial de los TITULARES creados SIN el enlace firmado del CRM (sin
 * escala: salesManager y gerente vacíos), cuya filial quedó vacía o salió de la ficha
 * desactualizada del comercial. Fuente: EQUIPO_COMERCIAL.filial del asesor (ya
 * sincronizada con el CRM por sync-equipo-comercial-crm.js); si no se puede resolver y
 * el país tiene UNA sola filial activa, esa.
 *
 * No toca: contratos que llegaron por el enlace del CRM (su filial es la del día de la
 * matrícula), contratos PRB-, la filial "Internacional", ni contratos anteriores a la
 * vigencia comercial anterior a la actual (o a --desde=YYYY-MM-DD).
 * Cada corrección queda en el Seguimiento (CONTRATO_EVENTOS, MATRICULA).
 *
 * Dry-run por defecto; --apply escribe en una transacción con respaldo en docs/.
 *   node scripts/corregir-filial-contratos.js [--apply]
 */
require('dotenv').config({ path: '.env.local', quiet: true });
const { Client } = require('pg');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const APPLY = process.argv.includes('--apply');
const norm = (s) => String(s || '').trim().toLowerCase();

(async () => {
  const c = new Client({
    connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ''),
    ssl: { rejectUnauthorized: false },
  });
  await c.connect();
  try {
    // Alcance: desde la vigencia ANTERIOR a la actual (o --desde=YYYY-MM-DD). Los contratos
    // más viejos (carga inicial del libro) no se tocan: la ficha de hoy no dice su filial de entonces.
    const arg = process.argv.find((a) => a.startsWith('--desde='));
    const desde = arg ? new Date(arg.slice(8)) : (await c.query(
      `SELECT "inicio" AS d FROM "VIGENCIAS_COMERCIALES" WHERE "inicio" <= NOW() ORDER BY "inicio" DESC OFFSET 1 LIMIT 1`)).rows[0].d;
    const catalogo = (await c.query(`SELECT "nombre", "plataforma" FROM "FILIALES" WHERE "activo" = true`)).rows;
    const delPais = (pais) => catalogo.filter((f) => norm(f.plataforma) === norm(pais)).map((f) => f.nombre);

    const filas = (await c.query(
      `SELECT p."_id", p."contrato", p."plataforma", p."filial", p."asesor", p."fechaCreacion",
              p."primerNombre", p."primerApellido", e."filial" AS "filialFicha"
         FROM "PEOPLE" p
         LEFT JOIN "EQUIPO_COMERCIAL" e ON LOWER(TRIM(e."correo")) = LOWER(TRIM(p."asesor"))
        WHERE p."tipoUsuario" = 'TITULAR'
          AND p."fechaCreacion" >= $1
          AND COALESCE(p."contrato", '') NOT LIKE 'PRB-%'
          AND COALESCE(TRIM(p."salesManager"), '') = '' AND COALESCE(TRIM(p."gerente"), '') = ''
          AND LOWER(COALESCE(p."filial", '')) <> 'internacional'
        ORDER BY p."fechaCreacion"`, [desde])).rows;

    const cambios = [], sinResolver = [];
    for (const f of filas) {
      const opciones = delPais(f.plataforma);
      let nueva = opciones.find((o) => norm(o) === norm(f.filialFicha)) || null;
      let fuente = 'ficha del comercial';
      if (!nueva && opciones.length === 1) { nueva = opciones[0]; fuente = 'única filial del país'; }
      if (!nueva) { if (!f.filial) sinResolver.push(f); continue; }
      if (norm(nueva) === norm(f.filial)) continue;
      cambios.push({ ...f, nueva, fuente });
    }

    console.log(`Titulares sin enlace del CRM desde ${desde.toISOString().slice(0, 10)}: ${filas.length} · a corregir: ${cambios.length}`);
    console.table(cambios.map((x) => ({ contrato: x.contrato, pais: x.plataforma, antes: x.filial || '·', despues: x.nueva, fuente: x.fuente })));
    if (sinResolver.length) {
      console.log('Sin filial y sin forma de resolverla (no se tocan):');
      console.table(sinResolver.map((x) => ({ contrato: x.contrato, pais: x.plataforma, asesor: x.asesor })));
    }
    if (!APPLY) { console.log('\nDry-run: nada escrito. Use --apply para aplicar.'); return; }

    const backup = path.join('docs', `backup-corregir-filial-contratos-${Date.now()}.json`);
    fs.writeFileSync(backup, JSON.stringify(cambios.map((x) => ({ _id: x._id, contrato: x.contrato, antes: x.filial, despues: x.nueva })), null, 2));
    await c.query('BEGIN');
    for (const x of cambios) {
      await c.query(`UPDATE "PEOPLE" SET "filial" = $2, "_updatedDate" = NOW() WHERE "_id" = $1`, [x._id, x.nueva]);
      await c.query(
        `INSERT INTO "CONTRATO_EVENTOS" ("_id","titularId","contrato","personaId","personaNombre","tipoUsuario",
           "categoria","accion","detalle","datos","usuarioEmail","usuarioNombre","usuarioRol")
         VALUES ($1,$2,$3,$2,$4,'TITULAR','MATRICULA','Corrección de filial',$5,$6,'sistema','Sistema',NULL)`,
        [`cev_${crypto.randomUUID()}`, x._id, x.contrato, `${x.primerNombre || ''} ${x.primerApellido || ''}`.trim(),
         `Filial ${x.filial || 'vacía'} → ${x.nueva} (${x.fuente}, sincronizada con el CRM)`,
         JSON.stringify({ cambios: { filial: { antes: x.filial ?? null, despues: x.nueva } } })]);
    }
    await c.query('COMMIT');
    console.log(`\nAplicado: ${cambios.length} contratos. Respaldo: ${backup}`);
  } catch (err) {
    try { await c.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    await c.end();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
