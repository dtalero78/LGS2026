#!/usr/bin/env node

/**
 * Cron Worker para Digital Ocean App Platform
 *
 * Este script ejecuta tareas programadas usando node-cron.
 * Se despliega como un Worker separado en Digital Ocean.
 *
 * Tareas programadas:
 * - revertir-marca-opcional: Diariamente a las 8:00 PM Colombia (01:00 UTC)
 * - reconcile-pegados: Diariamente a las 9:00 PM Colombia (02:00 UTC)
 * - reactivate-onhold: Diariamente a las 10:00 PM Colombia (03:00 UTC)
 * - expire-contracts: Diariamente a las 11:00 PM Colombia (04:00 UTC)
 * - sync-nombrecompleto: Diariamente a las 00:00 Colombia (05:00 UTC) — genera/
 *   normaliza PEOPLE.nombreCompleto (contratos nuevos + desincronizados)
 * - papelera-libro: Diariamente a las 01:00 Colombia (06:00 UTC) — Papelera del Libro de
 *   Producción (devuelve, envía a los 15 días en Por resolver y borra a los 30 en la papelera)
 * - sync-equipo-comercial-crm: Diariamente a las 02:00 Colombia (07:00 UTC) — filial y
 *   escala de las fichas de los comerciales desde el CRM (el CRM manda)
 * - sync-guias-kids: Cada 15 minutos — usuario, clave y ficha de las guías de KIDS
 *   se reflejan en LGS (USUARIOS_ROLES + ADVISORS)
 * - recordatorio-welcome: Cada 15 minutos — WhatsApp a los inscritos de un WELCOME
 *   2 horas antes (plantilla recordatorio-welcome; sin repetidos)
 * - sence-envio-avance: Diariamente a las 23:00 hora Chile (America/Santiago),
 *   dentro de la ventana 22:00-00:00 que exige el instructivo de SENCE
 */

const cron = require('node-cron');

const NEXTAUTH_URL = process.env.NEXTAUTH_URL || 'https://lgs-plataforma.com';
const CRON_SECRET = process.env.CRON_SECRET;

// Interruptor solo para la corrida automatica de sence-envio-avance (23:00 Chile).
// Default 'true' (comportamiento actual, sin cambios). Poner SENCE_CRON_ENABLED=false
// como env var del worker "cron-worker" en Digital Ocean para que el cron programado
// NO dispare el POST/GET real esta noche, sin tocar el endpoint HTTP (se sigue pudiendo
// invocar a mano para pruebas manuales).
const SENCE_CRON_ENABLED = process.env.SENCE_CRON_ENABLED !== 'false';

/**
 * Obtiene timestamp en zona horaria local del sistema
 */
function getLocalTimestamp() {
  return new Date().toLocaleString();
}

if (!CRON_SECRET) {
  console.error('CRON_SECRET no esta configurado');
  process.exit(1);
}

console.log('Cron Worker iniciado');
console.log(`URL base: ${NEXTAUTH_URL}`);

/**
 * Revierte las marcas "Opcional" TEMPORALES que ya vencieron.
 * La vista de asignacion ya ignora las vencidas al consultarlas; este cron es
 * el que deja limpio el dato en la base.
 */
async function executeRevertirMarcaOpcional() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando revertir-marca-opcional...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/revertir-marca-opcional`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.revertidas} marca(s) revertida(s)`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Ejecuta el cron de reconciliacion nocturna de usuarios pegados.
 * Solo toca casos limpios (sin overrides, sin clrHistoric). Los demas
 * quedan listados en el informe Hold & Vigencias para revision manual.
 */
async function executeReconcilePegados() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando reconcile-pegados...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/reconcile-pegados`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.message}`);
      console.log(`   Procesados: ${data.processed}, Exitosos: ${data.successful}, Fallidos: ${data.failed}`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Ejecuta el cron de reactivacion de OnHold
 */
async function executeReactivateOnHold() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando reactivate-onhold...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/reactivate-onhold`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.message}`);
      console.log(`   Procesados: ${data.processed}, Exitosos: ${data.successful}, Fallidos: ${data.failed}`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Ejecuta el cron de expiracion de contratos
 */
async function executeExpireContracts() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando expire-contracts...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/expire-contracts`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.message}`);
      console.log(`   Procesados: ${data.processed}, Exitosos: ${data.successful}, Fallidos: ${data.failed}`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Ejecuta el cron de generacion/normalizacion de PEOPLE.nombreCompleto
 * (contratos nuevos + re-normalizar los desincronizados). Presentacion.
 */
async function executeSyncNombreCompleto() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando sync-nombrecompleto...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/sync-nombrecompleto`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.message}`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Papelera del Libro de Producción (devolver / enviar / borrar a los 30 días)
 */
async function executePapeleraLibro() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando papelera-libro...`);
  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/papelera-libro`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${CRON_SECRET}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    if (response.ok && data.success) console.log(`[${timestamp}] Completado: ${data.message}`);
    else console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Fichas de los comerciales ← CRM (filial y escala; el CRM manda)
 */
async function executeSyncEquipoComercialCrm() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando sync-equipo-comercial-crm...`);
  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/sync-equipo-comercial-crm`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${CRON_SECRET}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    if (response.ok && data.success) console.log(`[${timestamp}] Completado: ${data.message}`);
    else console.error(`[${timestamp}] Error: ${data.details || data.error || 'Unknown error'}`);
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

/**
 * Guías de KIDS → LGS (usuario, clave cifrada, estado y ficha)
 */
async function executeSyncGuiasKids() {
  const timestamp = getLocalTimestamp();
  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/sync-guias-kids`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${CRON_SECRET}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    if (response.ok && data.success) console.log(`[${timestamp}] sync-guias-kids: ${data.message}`);
    else console.error(`[${timestamp}] sync-guias-kids error: ${data.error || 'Unknown error'}`);
  } catch (error) {
    console.error(`[${timestamp}] sync-guias-kids error de conexion:`, error.message);
  }
}

/**
 * Recordatorio de la Sesion de Bienvenida (WELCOME) 2 h antes, por WhatsApp
 */
async function executeRecordatorioWelcome() {
  const timestamp = getLocalTimestamp();
  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/recordatorio-welcome`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${CRON_SECRET}`, 'Content-Type': 'application/json' }
    });
    const data = await response.json();
    if (response.ok && data.success) {
      if (data.eventos) console.log(`[${timestamp}] recordatorio-welcome: ${data.message}`);
    } else {
      console.error(`[${timestamp}] recordatorio-welcome error: ${data.details || data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] recordatorio-welcome error de conexion:`, error.message);
  }
}

/**
 * Ejecuta el cron de envio nocturno de avance de alumnos SENCE a SIC
 */
async function executeSenceEnvioAvance() {
  const timestamp = getLocalTimestamp();
  console.log(`\n[${timestamp}] Ejecutando sence-envio-avance...`);

  try {
    const response = await fetch(`${NEXTAUTH_URL}/api/cron/sence-envio-avance`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${CRON_SECRET}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();

    if (response.ok && data.success) {
      console.log(`[${timestamp}] Completado: ${data.message}`);
      console.log(`   Procesados: ${data.processed}, Exitosos: ${data.successful}, Fallidos: ${data.failed}`);
    } else {
      console.error(`[${timestamp}] Error: ${data.error || 'Unknown error'}`);
    }
  } catch (error) {
    console.error(`[${timestamp}] Error de conexion:`, error.message);
  }
}

// Programar tareas
// ================

// Revertir marcas Opcional vencidas: Diariamente a las 01:00 UTC (8:00 PM Colombia)
cron.schedule('0 1 * * *', executeRevertirMarcaOpcional, {
  scheduled: true,
  timezone: 'UTC'
});

// Reconciliar pegados (casos limpios): Diariamente a las 02:00 UTC (9:00 PM Colombia)
cron.schedule('0 2 * * *', executeReconcilePegados, {
  scheduled: true,
  timezone: 'UTC'
});

// Reactivar OnHold: Diariamente a las 03:00 UTC (10:00 PM Colombia)
cron.schedule('0 3 * * *', executeReactivateOnHold, {
  scheduled: true,
  timezone: 'UTC'
});

// Expirar contratos: Diariamente a las 04:00 UTC (11:00 PM Colombia)
cron.schedule('0 4 * * *', executeExpireContracts, {
  scheduled: true,
  timezone: 'UTC'
});

// Generar/normalizar nombreCompleto: Diariamente a las 05:00 UTC (00:00 Colombia)
cron.schedule('0 5 * * *', executeSyncNombreCompleto, {
  scheduled: true,
  timezone: 'UTC'
});

// Papelera del Libro de Producción: Diariamente a las 06:00 UTC (01:00 Colombia)
cron.schedule('0 6 * * *', executePapeleraLibro, {
  scheduled: true,
  timezone: 'UTC'
});

// Fichas de los comerciales ← CRM: Diariamente a las 07:00 UTC (02:00 Colombia)
cron.schedule('0 7 * * *', executeSyncEquipoComercialCrm, {
  scheduled: true,
  timezone: 'UTC'
});

// Guías de KIDS → LGS: cada 15 minutos
cron.schedule('*/15 * * * *', executeSyncGuiasKids, {
  scheduled: true,
  timezone: 'UTC'
});

// Recordatorio WELCOME 2 h antes: cada 15 minutos (una consulta liviana si no hay WELCOME)
cron.schedule('*/15 * * * *', executeRecordatorioWelcome, {
  scheduled: true,
  timezone: 'UTC'
});

// Envio de avance SENCE: Diariamente a las 23:00 hora Chile (dentro de la
// ventana 22:00-00:00 que exige el instructivo). Unica tarea con timezone
// distinta a UTC porque el requisito de SENCE esta expresado en hora Chile.
cron.schedule('0 23 * * *', () => {
  if (!SENCE_CRON_ENABLED) {
    console.log(`\n[${getLocalTimestamp()}] sence-envio-avance OMITIDO (SENCE_CRON_ENABLED=false)`);
    return;
  }
  executeSenceEnvioAvance();
}, {
  scheduled: true,
  timezone: 'America/Santiago'
});

console.log('Tareas programadas:');
console.log('   - reconcile-pegados: Diariamente a las 02:00 UTC (9:00 PM Colombia)');
console.log('   - reactivate-onhold: Diariamente a las 03:00 UTC (10:00 PM Colombia)');
console.log('   - expire-contracts: Diariamente a las 04:00 UTC (11:00 PM Colombia)');
console.log('   - sync-nombrecompleto: Diariamente a las 05:00 UTC (00:00 Colombia)');
console.log('   - papelera-libro: Diariamente a las 06:00 UTC (01:00 Colombia)');
console.log('   - sync-equipo-comercial-crm: Diariamente a las 07:00 UTC (02:00 Colombia)');
console.log('   - sync-guias-kids: Cada 15 minutos');
console.log('   - recordatorio-welcome: Cada 15 minutos (WELCOME que empiezan en <= 2 h)');
console.log(`   - sence-envio-avance: Diariamente a las 23:00 hora Chile (America/Santiago) [${SENCE_CRON_ENABLED ? 'ACTIVO' : 'SILENCIADO via SENCE_CRON_ENABLED=false'}]`);

// Ejecutar inmediatamente si se pasa el argumento --run-now
if (process.argv.includes('--run-now')) {
  console.log('\nEjecutando inmediatamente (--run-now)...');
  executeReconcilePegados();
  executeReactivateOnHold();
  executeExpireContracts();
  executeSenceEnvioAvance();
}

// Ejecutar solo reconcile-pegados si se pasa --reconcile-pegados
if (process.argv.includes('--reconcile-pegados')) {
  console.log('\nEjecutando reconcile-pegados...');
  executeReconcilePegados();
}

// Ejecutar solo expire-contracts si se pasa --expire-contracts
if (process.argv.includes('--expire-contracts')) {
  console.log('\nEjecutando expire-contracts...');
  executeExpireContracts();
}

// Ejecutar solo reactivate-onhold si se pasa --reactivate-onhold
if (process.argv.includes('--reactivate-onhold')) {
  console.log('\nEjecutando reactivate-onhold...');
  executeReactivateOnHold();
}

// Ejecutar solo sence-envio-avance si se pasa --sence-envio-avance
if (process.argv.includes('--sence-envio-avance')) {
  console.log('\nEjecutando sence-envio-avance...');
  executeSenceEnvioAvance();
}

// Ejecutar solo sync-nombrecompleto si se pasa --sync-nombrecompleto
if (process.argv.includes('--sync-nombrecompleto')) {
  console.log('\nEjecutando sync-nombrecompleto...');
  executeSyncNombreCompleto();
}

// Mantener el proceso vivo
console.log('\nWorker en ejecucion. Presiona Ctrl+C para detener.\n');
