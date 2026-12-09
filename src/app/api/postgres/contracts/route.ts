import 'server-only';
import { handlerWithAuth, successResponse } from '@/lib/api-helpers';
import { query, withTransaction } from '@/lib/postgres';
import { ValidationError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { syncFinancieroSaldo } from '@/services/pagos-titulares.service';
import { checkBeneficiarioUnico, anularBeneficiariosViejos } from '@/lib/beneficiario-unico';
import { kidsIntake, validarSalonesDelPais } from '@/lib/kids-intake';
import { buildKidsReservation, plataformaToCountryCode, toISODate, errorEdadCursoKids } from '@/lib/kids-mapping';
import { normalizarTelefono } from '@/lib/telefono';
import { formatearPersona } from '@/lib/formato-campos';
import { CRM_LADDER_COLUMNS, CRM_LADDER_KEYS, ladderFromEnvelope } from '@/lib/crm-bridge';
import { completarEscala } from '@/lib/escala-comercial';
import { filialFijaDeRol } from '@/lib/filial-fija';
import { requirePermission } from '@/lib/api-permissions';
import { registrarEventoContrato } from '@/lib/contrato-eventos';
import { ComercialPermission } from '@/types/permissions';
import { CONDICION_CANJE_EMPLEADO, normalizarTipoCanje } from '@/lib/canje';
import crypto from 'crypto';

const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

/**
 * Respaldo para `EQUIPO_COMERCIAL.nombre` (NOT NULL) cuando el contrato no trae
 * el nombre del comercial. Se trata como "vacío" en el upsert: si más adelante
 * llega un contrato con el nombre real, lo reemplaza.
 */
const NOMBRE_COMERCIAL_PLACEHOLDER = 'Nombre Comercial';

/**
 * Registra al comercial que creó el contrato en EQUIPO_COMERCIAL.
 *
 *   correo     ← titular.asesor (EMAIL — es la llave, índice único ci)
 *   nombre     ← titular.asesorCreadorContrato
 *   plataforma ← titular.plataforma
 *
 * Se salta si `asesor` no es un email válido (dato legacy: hay contratos viejos
 * donde ese campo guarda el nombre — ver scripts/fix-asesor-nombre-en-campo-email.js).
 *
 * ON CONFLICT: si el comercial YA existe (p.ej. dado de alta en "Crea UserRol"
 * con clave/filial/usuarioRolId), NO se pisa nada — solo se rellenan `nombre` y
 * `plataforma` si estaban vacíos. Nunca toca clave/filial/usuarioRolId/activo.
 *
 * Best-effort: cualquier error se loguea y se ignora (el contrato ya está creado).
 */
async function upsertEquipoComercial(titular: any, contrato: string): Promise<void> {
  try {
    const correo = String(titular?.asesor ?? '').trim().toLowerCase();
    if (!correo || !isEmail(correo)) return;

    // `nombre` es NOT NULL: si no vino el nombre, se guarda un placeholder.
    const nombre = String(titular?.asesorCreadorContrato ?? '').trim() || NOMBRE_COMERCIAL_PLACEHOLDER;
    const plataforma = String(titular?.plataforma ?? '').trim() || null;

    // El nombre guardado se considera "vacío" si está en blanco O si es el
    // placeholder → así un contrato posterior con el nombre real lo reemplaza,
    // en vez de quedar pegado para siempre. Un nombre real nunca se pisa.
    await query(
      `INSERT INTO "EQUIPO_COMERCIAL"
         ("_id", "nombre", "correo", "plataforma", "activo", "_createdDate", "_updatedDate")
       VALUES ($1, $2, $3, $4, true, NOW(), NOW())
       ON CONFLICT (LOWER(TRIM("correo"))) DO UPDATE
         SET "nombre"     = COALESCE(NULLIF(NULLIF(TRIM("EQUIPO_COMERCIAL"."nombre"), ''), $5), EXCLUDED."nombre"),
             "plataforma" = COALESCE(NULLIF(TRIM("EQUIPO_COMERCIAL"."plataforma"), ''), EXCLUDED."plataforma"),
             "_updatedDate" = NOW()`,
      [crypto.randomUUID(), nombre, correo, plataforma, NOMBRE_COMERCIAL_PLACEHOLDER]
    );
  } catch (err: any) {
    console.warn(`[contracts] EQUIPO_COMERCIAL upsert falló para ${contrato}:`, err?.message || err);
  }
}

/**
 * Guarda en EQUIPO_COMERCIAL la escala vigente del ejecutivo cuando el contrato llega
 * con el enlace firmado del CRM (misma verificación de firma que la escalera del
 * contrato). Solo reemplaza si el CRM mandó algún cargo; cada contrato nuevo desde el
 * CRM la actualiza. Best-effort (columnas: scripts/add-escala-equipo-comercial.js).
 */
async function guardarEscalaEquipo(crmBridge: any, titular: any): Promise<void> {
  try {
    const correo = String(titular?.asesor ?? '').trim().toLowerCase();
    const firmada = ladderFromEnvelope(crmBridge, correo);
    if (!firmada || !correo) return;
    const ladder = completarEscala(firmada);
    const v = (k: 'fe' | 'tm' | 'ge' | 'gd' | 's1') => ladder[k].trim().slice(0, CRM_LADDER_COLUMNS[k].max) || null;
    const vals = [v('fe'), v('tm'), v('ge'), v('gd'), v('s1')];
    if (!vals.some(Boolean)) return;
    await query(
      `UPDATE "EQUIPO_COMERCIAL"
          SET "fullExecutive" = $2, "jefeGrupo" = $3, "gerente" = $4, "gerenteDivision" = $5,
              "salesManager" = $6, "escalaActualizada" = NOW(), "_updatedDate" = NOW()
        WHERE LOWER(TRIM("correo")) = $1`,
      [correo, ...vals]);
  } catch (err: any) {
    console.warn('[contracts] escala de EQUIPO_COMERCIAL no se guardó:', err?.message || err);
  }
}

function parseMoney(v: any): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  const cleaned = String(v).replace(/\./g, '').replace(',', '.').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

const CODIGOS_PAIS: Record<string, string> = {
  'Chile': '01',
  'Colombia': '02',
  'Ecuador': '03',
  'Perú': '04',
};

/**
 * Generate next contract number server-side (atomic, avoids race conditions).
 *
 * - esPrueba=false → `<CODIGO_PAIS>-NNNNN-YY` (consecutivo del país, excluye PRB-).
 * - esPrueba=true  → `PRB-NNNNN-YY` (consecutivo INDEPENDIENTE para pruebas,
 *                    NO contamina el secuencial real, plataforma ignorada para el número).
 */
type SqlRunner = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;

async function generateContractNumber(plataforma: string, esPrueba: boolean, run: SqlRunner = query): Promise<string> {
  const anoActual = new Date().getFullYear().toString().slice(-2);

  if (esPrueba) {
    const patron = `PRB-%-${anoActual}`;
    const result = await run(
      `SELECT MAX(CAST(SPLIT_PART("contrato", '-', 2) AS INTEGER)) AS max_num
       FROM "PEOPLE"
       WHERE "contrato" LIKE $1
         AND SPLIT_PART("contrato", '-', 2) ~ '^[0-9]+$'`,
      [patron]
    );
    const maxNumero = result.rows[0]?.max_num || 0;
    const siguiente = (maxNumero + 1).toString().padStart(5, '0');
    return `PRB-${siguiente}-${anoActual}`;
  }

  const codigoPais = CODIGOS_PAIS[plataforma];
  if (!codigoPais) throw new ValidationError(`País no válido: ${plataforma}`);

  const patron = `${codigoPais}-%-${anoActual}`;

  const result = await run(
    `SELECT MAX(CAST(SPLIT_PART("contrato", '-', 2) AS INTEGER)) AS max_num
     FROM "PEOPLE"
     WHERE "contrato" LIKE $1
       AND "contrato" NOT LIKE 'PRB-%'
       AND SPLIT_PART("contrato", '-', 2) ~ '^[0-9]+$'`,
    [patron]
  );

  const maxNumero = result.rows[0]?.max_num || 9999;
  const siguiente = (maxNumero + 1).toString().padStart(5, '0');
  return `${codigoPais}-${siguiente}-${anoActual}`;
}

const VALID_TIPO_PLAN = ['Contado', 'Credito', 'Colaborador', 'Empresa', 'Canje'] as const;
type TipoPlan = typeof VALID_TIPO_PLAN[number];
function normalizeTipoPlan(v: any): TipoPlan | null {
  if (!v) return null;
  const s = String(v).trim();
  return (VALID_TIPO_PLAN as readonly string[]).includes(s) ? (s as TipoPlan) : null;
}

export const POST = handlerWithAuth(async (request, _ctx, session) => {
  const { titular, financial, beneficiarios, titularEsBeneficiario, sence, clientToday, esContratoPrueba, crmBridge } = await request.json();
  const esPrueba = esContratoPrueba === true;
  // Tipo de persona del titular (defensa server-side): 'Empresa' | 'Persona Natural'.
  const tipoPersona = String(titular?.tipoPersona || '').trim() === 'Empresa' ? 'Empresa' : 'Persona Natural';
  const esEmpresa = tipoPersona === 'Empresa';
  // Franquicia SENCE: solo Empresa + Chile (defensa server-side). El código NO se
  // captura a nivel del titular — se captura por beneficiario.
  const esChile = String(titular?.plataforma || '').trim().toLowerCase() === 'chile';
  const senceVal = sence === true && esChile && esEmpresa;
  // Una empresa nunca es beneficiaria (no toma el programa) — defensa server-side.
  const titularBenef = esEmpresa ? false : (titularEsBeneficiario === true);

  // Plataforma sólo es obligatoria para contratos REALES; en pruebas se permite sin plataforma.
  if (!esPrueba && !titular?.plataforma) throw new ValidationError('plataforma is required');
  // En modo Empresa el titular no tiene apellido (la razón social va en primerNombre).
  if (!titular?.numeroId || !titular?.primerNombre || (!esEmpresa && !titular?.primerApellido)) {
    throw new ValidationError('titular with numeroId and primerNombre is required');
  }
  // Todo beneficiario lleva documento (antes se guardaban sin él y quedaban sin ficha académica).
  const benefSinDoc = (Array.isArray(beneficiarios) ? beneficiarios : []).find((b: any) => !String(b?.numeroId ?? '').trim());
  if (benefSinDoc) {
    throw new ValidationError(`El beneficiario ${`${benefSinDoc.primerNombre || ''} ${benefSinDoc.primerApellido || ''}`.trim() || 'sin nombre'} no tiene número de documento`);
  }

  // Formato de los datos (regla única de lib/formato-campos): nombres en Nombre Propio,
  // email en minúsculas, etc. En Empresa la razón social (primerNombre) solo se limpia.
  Object.assign(titular, formatearPersona(titular, { empresa: esEmpresa }));
  for (const b of Array.isArray(beneficiarios) ? beneficiarios : []) {
    if (b && typeof b === 'object') Object.assign(b, formatearPersona(b));
  }

  // Teléfonos con indicativo (regla única de lib/telefono): país de residencia del
  // titular y, si no vino, la plataforma del contrato.
  const paisTel = titular.pais || titular.plataforma;
  for (const k of ['celular', 'telefono', 'telRefUno', 'telRefDos', 'replegalcel']) {
    if (titular[k] !== undefined) titular[k] = normalizarTelefono(titular[k], paisTel);
  }
  for (const b of Array.isArray(beneficiarios) ? beneficiarios : []) {
    if (b?.celular !== undefined) b.celular = normalizarTelefono(b.celular, paisTel);
    if (b?.kidsData?.apoderadoTelefono !== undefined) {
      b.kidsData.apoderadoTelefono = normalizarTelefono(b.kidsData.apoderadoTelefono, paisTel);
    }
  }

  // CANJE: contrato pagado con compromisos publicitarios (botón CANJE de Crear
  // Contrato, permiso propio). Valor del programa informativo, sin inscripción ni
  // cuotas, forma de pago 'Canje', duración que se digita (1 a 12 meses) y
  // condiciones escritas a mano. Se imprime con la plantilla de canje del país.
  const canje = financial?.canje === true;
  let condicionesCanje: string[] = [];
  // Subtipo: SERVICIOS (compromisos publicitarios, valor y condiciones escritas) o
  // EMPLEADO (cortesía de la empresa: valor 0 y condición fija).
  const tipoCanje = normalizarTipoCanje(financial?.tipoCanje);
  if (canje) {
    await requirePermission(session, ComercialPermission.CONTRATO_CANJE);
    if (esPrueba) throw new ValidationError('Un contrato de prueba no puede ser de canje.');
    if (financial?.modulo === true) throw new ValidationError('Un contrato CANJE no puede ser MODULO.');
    if (tipoCanje === 'EMPLEADO') {
      // Empleado: el servidor impone valor 0 y la condición fija, llegue lo que llegue.
      financial.totalPlan = 0;
      condicionesCanje = [CONDICION_CANJE_EMPLEADO];
    } else {
      if (!(parseMoney(financial?.totalPlan) > 0)) throw new ValidationError('Indica el valor del programa del canje.');
      condicionesCanje = (Array.isArray(financial?.condicionesCanje) ? financial.condicionesCanje : [])
        .map((c: any) => String(c ?? '').trim()).filter(Boolean);
    }
    if (!condicionesCanje.length) throw new ValidationError('Escribe al menos una condición del canje.');
    if (condicionesCanje.length > 20) throw new ValidationError('Máximo 20 condiciones de canje.');
    if (condicionesCanje.some(c => c.length > 300)) throw new ValidationError('Cada condición del canje admite hasta 300 caracteres.');
    // Sin inscripción ni cuotas: nada que validar en Recaudos ni mora que calcular.
    // Fecha de pago = fecha del contrato (el día en que se crea, en la fecha local de quien lo crea).
    const hoyCliente = typeof clientToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clientToday)
      ? clientToday : new Date().toISOString().slice(0, 10);
    Object.assign(financial, { tipoPlan: 'Canje', pagoInscripcion: 0, numeroCuotas: 0, valorCuota: 0, saldo: 0, medioPago: 'Canje', fechaPago: hoyCliente });
  }

  // tipoPlan (Contado / Credito / Colaborador / Canje) — se valida y propaga a 3 tablas
  const tipoPlan = normalizeTipoPlan(financial?.tipoPlan);
  if (financial?.tipoPlan && !tipoPlan) {
    throw new ValidationError(`tipoPlan debe ser uno de: ${VALID_TIPO_PLAN.join(', ')}`);
  }
  if (tipoPlan === 'Canje' && !canje) throw new ValidationError('El plan Canje solo se crea con el botón CANJE.');

  // Vigencia del contrato nuevo: 3 a 12 meses (3 = MODULO); un CANJE, 1 a 12.
  const vigenciaNum = parseInt(String(financial?.vigencia ?? ''), 10);
  const vigenciaMin = canje ? 1 : 3;
  if (!Number.isInteger(vigenciaNum) || vigenciaNum < vigenciaMin || vigenciaNum > 12) {
    throw new ValidationError(`La vigencia debe estar entre ${vigenciaMin} y 12 meses`);
  }
  // MODULO → PEOPLE.modulo (titular + beneficiarios); siempre con vigencia de 3 meses.
  const modulo = financial?.modulo === true;
  if (modulo && vigenciaNum !== 3) {
    throw new ValidationError('Un contrato MODULO debe tener vigencia de 3 meses');
  }

  // Kids (2026-10-06): con KIDS2026 conectado, cada beneficiario kid debe traer un
  // salón (classroomId) elegido del catálogo; sin él la reserva no se enviaba y el
  // kid quedaba solo en LGS. Se valida ANTES de crear nada.
  if (!esPrueba && kidsIntake.isConfigured() && Array.isArray(beneficiarios)) {
    const sinSalon = beneficiarios.filter((b: any) => b?.kids === true && !b?.kidsData?.classroomId);
    if (sinSalon.length) {
      throw new ValidationError(
        `Falta elegir campaña, curso y salón de KIDS para: ${sinSalon.map((b: any) => `${b.primerNombre || ''} ${b.primerApellido || ''}`.trim()).join(', ')}.`);
    }
    // Edad vs curso (misma regla que KIDS: Junior 6–9, Youngster 10–13).
    for (const b of beneficiarios.filter((x: any) => x?.kids === true && x?.kidsData?.tipoCurso)) {
      const errEdad = errorEdadCursoKids(b.fechaNacimiento, b.kidsData.tipoCurso);
      if (errEdad) throw new ValidationError(`${`${b.primerNombre || ''} ${b.primerApellido || ''}`.trim()}: ${errEdad}`);
    }
    // Salón del país del contrato: Chile → salones de Chile; resto → los otros.
    const errPais = await validarSalonesDelPais(titular?.plataforma,
      beneficiarios.filter((b: any) => b?.kids === true)
        .map((b: any) => ({ classroomId: b?.kidsData?.classroomId, nombre: b?.kidsData?.salonNombre })));
    if (errPais) throw new ValidationError(errPais);
  }

  // Invariante: un documento solo puede ser BENEFICIARIO en un contrato vivo.
  // Los que serán beneficiarios en ESTE contrato: los listados + el titular si
  // titularEsBeneficiario. Si ya es beneficiario en un contrato APROBADO vivo →
  // ConflictError (bloquea). Si es un borrador SIN APROBAR vivo → se anula (queda
  // válido el nuevo). FINALIZADA/anulado/inactivo se ignoran (re-matrícula).
  // No aplica a contratos de prueba (PRB-).
  if (!esPrueba) {
    const benefNumeroIds: (string | null | undefined)[] = [];
    if (titularBenef) benefNumeroIds.push(titular.numeroId);
    if (Array.isArray(beneficiarios)) benefNumeroIds.push(...beneficiarios.map((b: any) => b?.numeroId));
    const { anular } = await checkBeneficiarioUnico(benefNumeroIds);
    if (anular.length) await anularBeneficiariosViejos(anular.map(r => r._id));
  }

  // Calculate finalContrato = today + vigencia months
  const vigenciaMeses = parseInt(financial?.vigencia || '0', 10);
  const fechaInicio = new Date();
  const fechaFinal = new Date(fechaInicio);
  if (vigenciaMeses > 0) {
    fechaFinal.setMonth(fechaFinal.getMonth() + vigenciaMeses);
  }
  const finalContrato = vigenciaMeses > 0 ? fechaFinal.toISOString().split('T')[0] : null;

  // 1. Número de contrato + TITULAR en UNA transacción con bloqueo por país/año.
  // El número se asigna AQUÍ (después de las verificaciones), nunca en el
  // formulario. El advisory lock serializa a dos creaciones simultáneas del mismo
  // país: la segunda espera, ve el MAX ya actualizado y toma el siguiente — así
  // no se repiten números. pg_advisory_xact_lock se libera solo al COMMIT/ROLLBACK
  // (compatible con PgBouncer en modo transaction).
  // Si es prueba → PRB-NNNNN-YY (consecutivo independiente, no afecta el real).
  const titularId = ids.person();
  const lockKey = `contrato-seq:${esPrueba ? 'PRB' : (CODIGOS_PAIS[titular.plataforma] ?? titular.plataforma)}:${new Date().getFullYear()}`;
  const { contrato, titularResult } = await withTransaction(async (client) => {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [lockKey]);
  const contrato = await generateContractNumber(titular.plataforma, esPrueba, (sql, params) => client.query(sql, params));
  const titularResult = await client.query(
    `INSERT INTO "PEOPLE" ("_id", "numeroId", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido",
      "email", "celular", "telefono", "fechaNacimiento", "domicilio", "ciudad",
      "plataforma", "ingresos", "empresa", "cargo", "genero",
      "referenciaUno", "parentezcoRefUno", "telefonoRefUno", "referenciaDos", "parentezcoRefDos", "telefonoRefDos",
      "asesor", "asesorCreadorContrato", "tipoUsuario", "contrato", "vigencia", "fechaContrato", "finalContrato", "plan", "sence", "tipoPersona", "rubro", "replegal", "replegalcargo", "replegalid", "replegalcel", "modulo", "estado", "origen", "_createdDate", "_updatedDate")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$29,'TITULAR',$25,$26,NOW(),$27::date,$28,$30,$31,$35,$32,$36,$33,$34,$37,'SIN APROBAR','POSTGRES',NOW(),NOW()) RETURNING *`,
    [titularId, titular.numeroId, titular.primerNombre, titular.segundoNombre || null,
     titular.primerApellido, titular.segundoApellido || null,
     titular.email || null, titular.celular || null, titular.telefono || null,
     titular.fechaNacimiento || null, titular.domicilio || null, titular.ciudad || null,
     titular.plataforma || null, titular.ingresos || null, titular.empresa || null, titular.cargo || null, titular.genero || null,
     titular.referenciaUno || null, titular.parentezcoRefUno || null, titular.telRefUno || null,
     titular.referenciaDos || null, titular.parentezcoRefDos || null, titular.telRefDos || null,
     titular.asesor || null, contrato, financial?.vigencia || null, finalContrato, tipoPlan,
     titular.asesorCreadorContrato || null, senceVal, tipoPersona,
     titular.replegal || null, titular.replegalid || null, titular.replegalcel || null,
     titular.rubro || null, titular.replegalcargo || null, modulo]  // $29 asesorCreadorContrato, $30 sence, $31 tipoPersona, $32-34 rep. legal, $35 rubro, $36 cargo del representante, $37 modulo
  );
  // Escalera comercial del día de la matrícula (Libro de Producción), sólo si vino
  // firmada por el CRM (enlace v2) y es del asesor del contrato. Sin ella las
  // columnas quedan NULL y se completan a mano, como antes.
  const ladderFirmada = ladderFromEnvelope(crmBridge, String(titular.asesor || ''));
  // Niveles vacíos entre el ejecutivo y su gerente se llenan con el gerente (escala-comercial.ts).
  const ladder = ladderFirmada ? completarEscala(ladderFirmada) : null;
  if (crmBridge && !ladder) {
    const delOtro = String(crmBridge?.email || '').trim().toLowerCase() !== String(titular.asesor || '').trim().toLowerCase();
    console.warn(`[contracts] escalera del CRM descartada (${delOtro ? `enlace de ${crmBridge?.email}, asesor del contrato ${titular.asesor}` : 'firma inválida'}) — contrato ${contrato}`);
  }
  if (!ladder && !esPrueba) {
    // Sin escalera firmada (p. ej. contrato directo por WhatsApp): se usa la escala guardada del
    // ejecutivo en EQUIPO_COMERCIAL (la última que mandó el CRM). Solo los 5 niveles; filial/origen no.
    try {
      const eq = await client.query(
        `SELECT "fullExecutive","jefeGrupo","gerente","gerenteDivision","salesManager" FROM "EQUIPO_COMERCIAL"
          WHERE LOWER(TRIM("correo")) = $1 LIMIT 1`,
        [String(titular.asesor || '').trim().toLowerCase()]);
      const r = eq.rows[0];
      if (r) {
        const vals = [r.fullExecutive, r.jefeGrupo, r.gerente, r.gerenteDivision, r.salesManager].map((x: any) => String(x ?? '').trim() || null);
        if (vals.some(Boolean)) {
          const upd = await client.query(
            `UPDATE "PEOPLE" SET "fullExecutive"=$2,"jefeGrupo"=$3,"gerente"=$4,"gerenteDivision"=$5,"salesManager"=$6 WHERE "_id"=$1 RETURNING *`,
            [titularId, ...vals]);
          titularResult.rows[0] = upd.rows[0];
        }
      }
    } catch (err: any) {
      console.warn('[contracts] escala guardada del ejecutivo no se aplicó:', err?.message || err);
    }
  }
  if (ladder) {
    const keys = CRM_LADDER_KEYS;
    const sets = keys.map((k, i) => `"${CRM_LADDER_COLUMNS[k].col}" = $${i + 2}`).join(', ');
    const vals = keys.map(k => ladder[k].trim().slice(0, CRM_LADDER_COLUMNS[k].max) || null);
    const upd = await client.query(`UPDATE "PEOPLE" SET ${sets} WHERE "_id" = $1 RETURNING *`, [titularId, ...vals]);
    titularResult.rows[0] = upd.rows[0];
  }
  // Director de Zona / Director Internacional: el enlace del CRM no los trae; salen de la ficha
  // del ejecutivo en EQUIPO_COMERCIAL (los llena el cron sync-equipo-comercial-crm).
  if (!esPrueba) {
    try {
      const eq = await client.query(
        `SELECT "directorZona","directorInternacional" FROM "EQUIPO_COMERCIAL" WHERE LOWER(TRIM("correo")) = $1 LIMIT 1`,
        [String(titular.asesor || '').trim().toLowerCase()]);
      const r = eq.rows[0];
      const dz = String(r?.directorZona ?? '').trim() || null;
      const di = String(r?.directorInternacional ?? '').trim() || null;
      if (dz || di) {
        const upd = await client.query(
          `UPDATE "PEOPLE" SET "directorZona"=$2,"directorInternacional"=$3 WHERE "_id"=$1 RETURNING *`, [titularId, dz, di]);
        titularResult.rows[0] = upd.rows[0];
      }
    } catch (err: any) {
      console.warn('[contracts] directores de la escala no se aplicaron:', err?.message || err);
    }
  }
  // Filial elegida en el formulario (sin filial firmada por el CRM): solo una del
  // catálogo FILIALES del país del contrato; obligatoria si ese país tiene filiales.
  // Si la escalera se descartó, la filial que traía el enlace (la que el formulario
  // mostró como "del CRM") vale como si se hubiera elegido: igual se valida contra el
  // catálogo del país. Antes el contrato se bloqueaba con "Selecciona la filial" aunque
  // en pantalla se viera la filial del CRM.
  // Filial fija por rol de quien crea (CONTRATO_ONLY → "Internacional"): manda sobre
  // la elegida y la del CRM, sin validar contra el catálogo del país (lib/filial-fija).
  const filialFija = filialFijaDeRol((session?.user as any)?.role);
  if (filialFija) {
    const upd = await client.query(`UPDATE "PEOPLE" SET "filial" = $2 WHERE "_id" = $1 RETURNING *`, [titularId, filialFija]);
    titularResult.rows[0] = upd.rows[0];
  } else if (!ladder?.fil?.trim()) {
    const fil = String(titular.filial || '').trim() || String(crmBridge?.fil || '').trim();
    const cat = await client.query(
      `SELECT "nombre" FROM "FILIALES" WHERE "activo" = true AND LOWER(TRIM("plataforma")) = LOWER(TRIM($1))`,
      [titular.plataforma || '']);
    const elegida = cat.rows.find((r: any) => String(r.nombre).trim().toLowerCase() === fil.toLowerCase());
    if (fil && !elegida) throw new ValidationError(`La filial "${fil}" no pertenece a ${titular.plataforma}`);
    if (!fil && cat.rows.length && !esPrueba) throw new ValidationError('Selecciona la filial del comercial (paso 2)');
    if (elegida) {
      const upd = await client.query(`UPDATE "PEOPLE" SET "filial" = $2 WHERE "_id" = $1 RETURNING *`, [titularId, elegida.nombre]);
      titularResult.rows[0] = upd.rows[0];
    }
  }
  if (canje) {
    const upd = await client.query(
      `UPDATE "PEOPLE" SET "tipoContrato" = 'CANJE', "tipoCanje" = $3, "condicionesCanje" = $2::jsonb WHERE "_id" = $1 RETURNING *`,
      [titularId, JSON.stringify(condicionesCanje), tipoCanje]);
    titularResult.rows[0] = upd.rows[0];
  }
  return { contrato, titularResult };
  });

  const created: any = { contrato, titular: titularResult.rows[0], beneficiarios: [] };

  // 2. Build beneficiarios list (include titular if titularEsBeneficiario)
  const allBeneficiarios: any[] = [];

  if (titularBenef) {
    allBeneficiarios.push({
      primerNombre: titular.primerNombre,
      segundoNombre: titular.segundoNombre,
      primerApellido: titular.primerApellido,
      segundoApellido: titular.segundoApellido,
      numeroId: titular.numeroId,
      fechaNacimiento: titular.fechaNacimiento,
      email: titular.email,
      celular: titular.celular,
      sence: senceVal, // el titular-beneficiario hereda la marca SENCE (código se captura por beneficiario)
    });
  }

  if (beneficiarios?.length) {
    const sinDoc = beneficiarios.find((b: any) => !String(b?.numeroId ?? '').trim());
    if (sinDoc) {
      throw new ValidationError(`El beneficiario ${`${sinDoc.primerNombre || ''} ${sinDoc.primerApellido || ''}`.trim() || 'sin nombre'} no tiene número de documento`);
    }
    allBeneficiarios.push(...beneficiarios);
  }

  // 3. Create each BENEFICIARIO in PEOPLE (sin nivel/step — se asigna manualmente después)
  for (const b of allBeneficiarios) {
    const benefId = ids.person();
    const benefResult = await query(
      `INSERT INTO "PEOPLE" ("_id", "numeroId", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido",
        "email", "celular", "fechaNacimiento", "titularId",
        "tipoUsuario", "contrato", "plataforma", "estadoInactivo",
        "vigencia", "fechaContrato", "finalContrato", "sence", "senceCode", "kids", "modulo", "estado", "origen", "_createdDate", "_updatedDate")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'BENEFICIARIO',$11,$12,false,$13,NOW(),$14::date,$15,$16,$17,$18,'SIN APROBAR','POSTGRES',NOW(),NOW()) RETURNING *`,
      [benefId, b.numeroId, b.primerNombre, b.segundoNombre || null,
       b.primerApellido, b.segundoApellido || null,
       b.email || null, b.celular || null, b.fechaNacimiento || null, titularId,
       contrato, titular.plataforma || null, financial?.vigencia || null, finalContrato,
       b.sence === true && esChile && esEmpresa,
       (b.sence === true && esChile && esEmpresa) ? (String(b.senceCode || '').trim() || null) : null,
       b.kids === true, modulo]
    );
    created.beneficiarios.push(benefResult.rows[0]);

    // Inscripción Kids (si el beneficiario se marcó como kid en el wizard).
    if (b.kids === true) {
      const kd = b.kidsData || {};
      const kidsInscId = ids.kidsInscripcion();
      try {
        await query(
          `INSERT INTO "KIDS_INSCRIPCIONES"
             ("_id","contrato","beneficiarioId","numeroId","nombre","plataforma",
              "campaign","tipoCurso","horario","classroomId","salonNombre",
              "apoderado","apoderadoApellidos","apoderadoDoc","apoderadoTelefono","apoderadoMail","parentesco")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [kidsInscId, contrato, benefId, b.numeroId,
           `${b.primerNombre || ''} ${b.primerApellido || ''}`.trim() || null, titular.plataforma || null,
           kd.campaign || null, kd.tipoCurso || null, kd.horario || null, kd.classroomId || null, kd.salonNombre || null,
           kd.apoderado || null, kd.apoderadoApellidos || null, kd.apoderadoDoc || null,
           kd.apoderadoTelefono || null, kd.apoderadoMail || null, kd.parentesco || null]
        );
      } catch (e) {
        console.error('[contracts] Error guardando KIDS_INSCRIPCIONES (best-effort):', e);
      }

      // Enviar la reserva a KIDS2026 (best-effort — NO rompe la creación del contrato).
      // Requiere integración configurada (KIDS_API_URL/KIDS_INTAKE_API_KEY) y un salón elegido.
      if (kidsIntake.isConfigured() && kd.classroomId) {
        try {
          const input = buildKidsReservation({
            // externalRef único por niño (un contrato LGS puede tener varios kids).
            externalRef: `${contrato}#${b.numeroId}`,
            countryCode: plataformaToCountryCode(titular.plataforma),
            inicio: toISODate(clientToday) || new Date().toISOString().slice(0, 10),
            finalContrato: toISODate(finalContrato),
            titular,
            beneficiario: b,
            kidsData: kd,
          });
          const r = await kidsIntake.createReservation(input);
          await query(
            `UPDATE "KIDS_INSCRIPCIONES"
               SET "enviadoAKids"=true, "kidsExternalRef"=$2, "kidsContractId"=$3,
                   "kidsEnrollmentId"=$4, "fechaEnvioKids"=NOW(), "errorKids"=NULL, "_updatedDate"=NOW()
             WHERE "_id"=$1`,
            [kidsInscId, r.externalRef, r.contractId, r.enrollmentId]
          );
        } catch (e: any) {
          console.error('[contracts] Error enviando reserva a KIDS (best-effort):', e?.message);
          try {
            await query(`UPDATE "KIDS_INSCRIPCIONES" SET "errorKids"=$2, "_updatedDate"=NOW() WHERE "_id"=$1`,
              [kidsInscId, String(e?.message || 'error').slice(0, 500)]);
          } catch { /* noop */ }
        }
      }
    }
  }

  // 4. Create FINANCIERO if financial data present
  if (financial && (financial.totalPlan || canje)) {
    const finResult = await query(
      `INSERT INTO "FINANCIEROS" ("_id", "contrato", "totalPlan", "numeroCuotas", "valorCuota",
        "pagoInscripcion", "saldo", "fechaPago", "medioPago", "vigencia", "plan",
        "origen", "_createdDate", "_updatedDate")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'POSTGRES',NOW(),NOW()) RETURNING *`,
      [ids.financial(), contrato, financial.totalPlan || 0, financial.numeroCuotas || 0,
       financial.valorCuota || 0, financial.pagoInscripcion || 0, financial.saldo || 0,
       financial.fechaPago || null, financial.medioPago || null, financial.vigencia || null,
       tipoPlan]
    );
    created.financiero = finResult.rows[0];
  }

  // Un CANJE no tiene inscripción: no se crea la cuota #0 (quedaría pendiente en
  // Recaudos con valor 0). Sus beneficiarios llevan la misma marca que el titular.
  if (canje) {
    await query(`UPDATE "PEOPLE" SET "tipoContrato" = 'CANJE', "tipoCanje" = $2 WHERE "contrato" = $1 AND "tipoUsuario" = 'BENEFICIARIO'`, [contrato, tipoCanje]);
  } else if (financial && financial.totalPlan) {

    // 5. Crear registro inicial en PAGOS_TITULARES (cuota #0) — best effort.
    //    Cuota #0 representa el pago de inscripción realizado al firmar:
    //      - valorPagado = inscripción (la plata efectivamente recibida)
    //      - inscripcion = inscripción (etiqueta semántica, redundante con valorPagado)
    //      - validado    = false → nace PENDIENTE. Se valida en Recaudos →
    //                      "Inscripciones pendientes". Sólo al validarla cuenta
    //                      en el saldo (syncFinancieroSaldo suma validados).
    //      - validadoPor / fechaValidacion = null (se llenan al validar)
    //      - gestorRecaudo = USUARIOS_ROLES._id del comercial que crea el contrato
    //                       (titular.asesor email → _id; fallback session.user.email).
    //    Si falla NO rompe la creación del contrato (log y se continúa).
    try {
      const createdBy = (session.user as any)?.email || 'unknown';
      const totalPlanNum    = parseMoney(financial.totalPlan);
      const inscripcionNum  = parseMoney(financial.pagoInscripcion);
      const saldoNum        = parseMoney(financial.saldo);
      const valorCuotaNum   = parseMoney(financial.valorCuota);

      // Resolver _id del comercial (asesor) → fallback al email crudo si no se encuentra
      const comercialEmail = (titular.asesor || createdBy || '').trim().toLowerCase();
      let comercialId: string | null = null;
      if (comercialEmail) {
        const found = await query(
          `SELECT "_id" FROM "USUARIOS_ROLES" WHERE LOWER("email") = $1 LIMIT 1`,
          [comercialEmail]
        );
        comercialId = found.rows[0]?._id ?? comercialEmail; // _id si existe, sino email crudo
      }

      const cuotasTotalNum = parseInt(String(financial.numeroCuotas ?? 0), 10) || 0;

      // Fechas en TZ local del cliente (clientToday = YYYY-MM-DD enviado por
      // el navegador). Evita corrimiento UTC al guardar fechaPago/fechaValidacion.
      const fechaPagoCliente = (typeof clientToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(clientToday))
        ? clientToday
        : null;

      const pagoResult = await query(
        `INSERT INTO "PAGOS_TITULARES" (
           "_id", "idPeople", "numeroId", "gestorRecaudo", "plataforma",
           "fechaPago", "fechaVencimiento", "numCuota", "cuotasTotal", "vlrTotalProg",
           "valorCuota", "valorPagado", "inscripcion", "saldo", "descuento", "valorAplicado",
           "medioPago", "documentosAdjuntos",
           "validado", "fechaValidacion", "validadoPor",
           "createdBy", "tipoCartera", "plan", "_createdDate", "_updatedDate"
         ) VALUES (
           $1, $2, $3, $4, $5,
           COALESCE($15::date, CURRENT_DATE), $6::date, 0, $7, $8,
           $9, $10, $11, $12, 0, $10,
           $13, '[]'::jsonb,
           false, NULL, NULL,
           $14, 'normal', $16, NOW(), NOW()
         ) RETURNING "_id"`,
        [
          ids.payment(),
          titularId,
          titular.numeroId,
          comercialId,
          titular.plataforma || null,
          financial.fechaPago || null,
          cuotasTotalNum,
          totalPlanNum,
          valorCuotaNum,
          inscripcionNum, // valorPagado
          inscripcionNum, // inscripcion
          saldoNum,
          financial.medioPago || null,
          createdBy,
          fechaPagoCliente,
          tipoPlan, // $16
        ]
      );
      created.pagoInicial = pagoResult.rows[0];

      // 6. Sync FINANCIEROS.saldo desde los pagos VALIDADOS (Opción 2).
      //    Como cuota#0 acaba de nacer validada, esto recalcula saldo desde
      //    la fuente de verdad (PAGOS_TITULARES) en vez de confiar en el
      //    valor que escribió el form. Best-effort.
      await syncFinancieroSaldo(titularId);
    } catch (err: any) {
      console.warn(`[contracts] PAGOS_TITULARES cuota#0 falló para ${contrato}:`, err?.message || err);
    }
  }

  // 7. Propagar el comercial a EQUIPO_COMERCIAL (registro del equipo).
  //    correo = titular.asesor (EMAIL) · nombre = titular.asesorCreadorContrato
  //    · plataforma = titular.plataforma.
  //    Best-effort: si falla, el contrato ya está creado y no se rompe.
  //    Antes se comprueba si el asesor ya estaba en el CRM (equipo cargado): si no, el
  //    contrato queda "sujeto a revisión" en su Seguimiento (CONTRATO_EVENTOS).
  const correoAsesor = String(titular?.asesor ?? '').trim().toLowerCase();
  let asesorFueraDelCrm = false;
  if (!esPrueba && !crmBridge?.token && isEmail(correoAsesor)) {
    try {
      const pais = String(titular?.plataforma ?? '').trim().toLowerCase();
      const r = await query(
        `SELECT "plataforma" FROM "EQUIPO_COMERCIAL"
          WHERE LOWER(TRIM("correo")) = $1 AND "activo" IS NOT FALSE
            AND TRIM(COALESCE("nombre",'')) NOT IN ('', $2) LIMIT 1`,
        [correoAsesor, NOMBRE_COMERCIAL_PLACEHOLDER]);
      const fila = r.rows[0];
      const plat = String(fila?.plataforma ?? '').trim().toLowerCase();
      asesorFueraDelCrm = !fila || (!!plat && !!pais && plat !== pais);
    } catch { /* best-effort */ }
  }
  await upsertEquipoComercial(titular, contrato);
  await guardarEscalaEquipo(crmBridge, titular);
  if (asesorFueraDelCrm) {
    await registrarEventoContrato({
      personaId: titularId,
      categoria: 'MATRICULA',
      accion: 'SUJETO_A_REVISION',
      detalle: `El asesor ${correoAsesor} no existe en el CRM para ${titular?.plataforma || 'la plataforma elegida'}: el contrato queda sujeto a revisión.`,
      datos: { etiqueta: 'Para aprobación', asesor: correoAsesor, plataforma: titular?.plataforma ?? null },
      session,
    });
  }

  return successResponse({
    message: `Contrato ${contrato} creado exitosamente`,
    _id: titularId,
    contractNumber: contrato,
    data: { _id: titularId, contractNumber: contrato },
    summary: {
      contrato,
      titularCreated: true,
      beneficiariosCreated: created.beneficiarios.length,
    },
  });
});
