/**
 * Libro de Producción (Aprobación › Libro de Producción).
 *
 * Una fila por CONTRATO (titular), con sus beneficiarios como sub-filas. Fuente
 * única = la plataforma:
 *   - PEOPLE (titular): datos personales, referencias, Estado Actual (`aprobacion`),
 *     observaciones, escalera comercial del día de la matrícula y casillas
 *     suscripcionPago / prixus.
 *   - FINANCIEROS: plan (cuotas), valor cuota, saldo, total, 1ª cuota (fechaPago).
 *   - PAGOS_TITULARES cuota 0: fecha/forma de pago, inscripción pagada, conciliado
 *     (validado + quién/cuándo), factura/boleta.
 *   - ACADEMICA_BOOKINGS: asistencia a la WELCOME de cada beneficiario.
 * Un contrato cae en la vigencia y semana por PEOPLE.fechaCreacion convertida a la
 * hora LOCAL de su país (ver src/lib/vigencias-comerciales.ts). Entran todos los
 * estados; se excluyen los contratos de prueba (PRB-). Una consulta por tabla.
 */

import 'server-only';
import { LISTO_APROBACION, estadoVisible, requisitosFaltantes, type Requisito } from '@/lib/estado-aprobacion';
import { query, queryMany, queryOne, transaction } from '@/lib/postgres';
import { ValidationError, NotFoundError } from '@/lib/errors';
import { ids } from '@/lib/id-generator';
import { registrarEventoContrato, diffCampos } from '@/lib/contrato-eventos';
import { resumenNotasPorContrato, type ResumenNotas } from '@/services/notas-comercial.service';
import { enAlcance, type AlcanceComercial } from '@/lib/comercial-scope';
import { armarVigenciasAnio, semanaDe, semanasDeVigencia, etiquetaVigencia, etiquetaSemana, type Vigencia } from '@/lib/vigencias-comerciales';

/** Expresión SQL de la zona horaria del país del contrato (alias p). Igual a zonaHorariaPais(). */
const TZ_SQL = `CASE WHEN p."plataforma" ILIKE 'chile%' THEN 'America/Santiago'
                     WHEN p."plataforma" ILIKE 'ecuador%' THEN 'America/Guayaquil'
                     WHEN p."plataforma" ILIKE 'per%' THEN 'America/Lima'
                     ELSE 'America/Bogota' END`;

/**
 * Fecha-hora LOCAL con la que el contrato se ubica en vigencia y semana: la del traslado
 * (PEOPLE."vigenciaLocal", Mover de vigencia) o, si no fue trasladado, la de creación.
 */
const VIG_LOCAL_SQL = `to_char(COALESCE(p."vigenciaLocal", p."fechaCreacion" AT TIME ZONE (${TZ_SQL})), 'YYYY-MM-DD"T"HH24:MI')`;
/** Prefiltro por rango ($1..$2) que incluye a los trasladados a ese rango. */
const RANGO_SQL = `((p."fechaCreacion" >= ($1::timestamp AT TIME ZONE 'UTC') - INTERVAL '1 day'
       AND p."fechaCreacion" <  ($2::timestamp AT TIME ZONE 'UTC') + INTERVAL '1 day')
    OR (p."vigenciaLocal" >= $1::timestamp AND p."vigenciaLocal" < $2::timestamp))`;

const fmtLocal = (d: any): string | null => {
  if (!d) return null;
  if (d instanceof Date) {
    // pg devuelve TIMESTAMP (sin zona) como Date en hora local del proceso: se reconstruye tal cual.
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  return String(d).replace(' ', 'T').slice(0, 16);
};
const iso = (d: any): string | null => (d ? new Date(d).toISOString() : null);

/**
 * Estado del contrato en el libro = "Estado Actual" de la ficha (PEOPLE.aprobacion) cuando
 * tiene un valor real; sin estado (vacío o "Pendiente") se CALCULA (lib/estado-aprobacion):
 * «Listo para aprobación» (firmado, documentos, recibo y PDF en Drive) o «Requisitos incompletos».
 */
export const ESTADO_LISTO = LISTO_APROBACION;
function estadoLibro(aprobacion: string | null, faltantes: Requisito[]): string {
  return estadoVisible(aprobacion, faltantes);
}
const num = (v: any): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const nombre = (r: any) => [r.primerNombre, r.segundoNombre, r.primerApellido, r.segundoApellido]
  .map((s) => String(s || '').trim()).filter(Boolean).join(' ');

export interface TrasladoVigencia {
  desde: { anio: number; mes: number; semana: number | null; etiqueta: string };
  hacia: { anio: number; mes: number; semana: number; etiqueta: string };
  motivo: string; por: string; en: string;
}

export interface BeneficiarioLibro {
  id: string; nombre: string; documento: string; telefono: string; correo: string;
  programa: 'Kids' | 'LGS'; welcome: 'SI' | 'NO' | 'NA' | '—'; aprobacion: string | null;
}
export interface RegistroLibro {
  titularId: string; contrato: string; item: number; semana: number | null;
  creadoLocal: string | null; fechaIngreso: string | null; fechaPago: string | null;
  /** Fecha-hora local que ubica el contrato en vigencia/semana (= creadoLocal salvo traslado). */
  vigenciaLocal: string | null;
  /** Traslado de vigencia vigente (Mover de vigencia); null = está en la de su creación. */
  traslado: TrasladoVigencia | null;
  formaPago: string; conciliado: { si: boolean; por: string | null; fecha: string | null };
  plan: number | null; tipoPlan: string | null; tipoPlanId: string | null; inscripcionPagada: number | null; valorCuota: number | null;
  saldo: number | null; totalPlan: number | null; fechaPrimeraCuota: string | null;
  suscripcionPago: boolean; prixus: boolean; factura: string | null;
  /** Estado mostrado: el "Estado Actual" de la ficha, o «Listo para aprobación» / «Requisitos incompletos» si aún no tiene estado. */
  aprobacion: string; aprobacionFicha: string | null; firmado: boolean;
  /** Lo que le falta al contrato (columna Motivo de "Por resolver"): firma OTP, documentos anexos, recibo de inscripción, contrato en Drive. */
  faltantes: ('FIRMA' | 'DOCUMENTOS' | 'RECIBO' | 'DRIVE')[];
  /** Aviso "Revisar documentación" tras reemplazar a una persona desde el Resumen de Matrícula
   *  (CONTRATO_EVENTOS); se apaga al subir un documento después. null = sin aviso. */
  revisarDocumentacion: string | null;
  /** Último paso a «Rechazado» (APROBACION_AUDIT): fecha, motivo y quién. null = sin registro (rechazos antiguos). */
  rechazo: { fecha: string | null; motivo: string | null; por: string | null } | null;
  /** Fecha (hora Bogotá) en que entró a la Papelera del libro; null = no está en la Papelera. */
  papeleraEn: string | null;
  /** Contrato CANJE (PEOPLE.tipoContrato): va en su pestaña, nunca en el Libro ni en la Papelera. */
  canje: boolean;
  /** Subtipo del canje: SERVICIOS o EMPLEADO (null si no es canje). */
  tipoCanje: 'SERVICIOS' | 'EMPLEADO' | null;
  estado: string | null; observaciones: string | null; pais: string | null;
  /** Notas Comercial (última + total). La ruta las vacía si quien consulta no tiene PERSON.INFO.NOTA_COMERCIAL_VER. */
  notas: ResumenNotas;
  titular: { nombre: string; documento: string; telefono: string; correo: string; direccion: string; ciudad: string };
  referencias: { nombre: string; telefono: string; parentesco: string }[];
  comercial: {
    ejecutivo: string; fullExecutive: string; jefeGrupo: string; gerente: string;
    gerenteDivision: string; salesManager: string; directorZona: string; directorInternacional: string; filial: string; origenMatricula: string;
  };
  beneficiarios: BeneficiarioLibro[];
}

// ── Vigencias ────────────────────────────────────────────────────────────────

const mapVig = (r: any): Vigencia => ({ _id: r._id, anio: r.anio, mes: r.mes, inicio: fmtLocal(r.inicio)!, fin: fmtLocal(r.fin)! });

export async function listarVigencias(): Promise<Vigencia[]> {
  const rows = await queryMany<any>(
    `SELECT "_id","anio","mes",to_char("inicio",'YYYY-MM-DD"T"HH24:MI') inicio,to_char("fin",'YYYY-MM-DD"T"HH24:MI') fin
       FROM "VIGENCIAS_COMERCIALES" ORDER BY "anio" DESC, "mes" DESC`);
  return rows.map(mapVig);
}

/** Vigencia que contiene "ahora" (hora de Bogotá como referencia); si no hay, la más reciente. */
export async function vigenciaActual(vigencias?: Vigencia[]): Promise<Vigencia | null> {
  const lista = vigencias ?? await listarVigencias();
  if (!lista.length) return null;
  const ahora = await queryOne<{ t: string }>(`SELECT to_char(NOW() AT TIME ZONE 'America/Bogota','YYYY-MM-DD"T"HH24:MI') t`);
  const t = ahora?.t || '';
  return lista.find((v) => v.inicio <= t && t < v.fin) ?? lista[0];
}

/** Crea o reemplaza las 12 vigencias de un año (transacción). */
export async function generarVigenciasAnio(anio: number, inicioEnero: string, fines: string[], hora: string, actor: string) {
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) throw new ValidationError('Año inválido.');
  const r = armarVigenciasAnio(anio, inicioEnero, fines, hora);
  if (!r.ok) throw new ValidationError(r.error);
  // Continuidad con los años vecinos ya cargados (sin huecos ni solapes).
  const dic = await queryOne<{ fin: string }>(
    `SELECT to_char("fin",'YYYY-MM-DD"T"HH24:MI') fin FROM "VIGENCIAS_COMERCIALES" WHERE "anio"=$1 AND "mes"=12`, [anio - 1]);
  if (dic && dic.fin !== r.vigencias[0].inicio) {
    throw new ValidationError(`Diciembre ${anio - 1} termina el ${dic.fin.replace('T', ' ')}; enero ${anio} debe empezar ahí mismo.`);
  }
  const ene = await queryOne<{ inicio: string }>(
    `SELECT to_char("inicio",'YYYY-MM-DD"T"HH24:MI') inicio FROM "VIGENCIAS_COMERCIALES" WHERE "anio"=$1 AND "mes"=1`, [anio + 1]);
  if (ene && ene.inicio !== r.vigencias[11].fin) {
    throw new ValidationError(`Enero ${anio + 1} empieza el ${ene.inicio.replace('T', ' ')}; diciembre ${anio} debe terminar ahí mismo.`);
  }
  await transaction(async (client) => {
    for (const v of r.vigencias) {
      await client.query(
        `INSERT INTO "VIGENCIAS_COMERCIALES" ("_id","anio","mes","inicio","fin","creadoPor")
         VALUES ($1,$2,$3,$4::timestamp,$5::timestamp,$6)
         ON CONFLICT ("anio","mes") DO UPDATE SET "inicio"=EXCLUDED."inicio","fin"=EXCLUDED."fin",
           "creadoPor"=EXCLUDED."creadoPor","_updatedDate"=NOW()`,
        [ids.libro(), v.anio, v.mes, v.inicio, v.fin, actor]);
    }
  });
  return r.vigencias;
}

// ── Libro ────────────────────────────────────────────────────────────────────

async function construir(
  filtro: { vigencia: Vigencia } | { titularId: string } | { papelera: true },
  alcance: AlcanceComercial | null = null,
): Promise<RegistroLibro[]> {
  const porVig = 'vigencia' in filtro;
  const params: any[] = porVig ? [filtro.vigencia.inicio, filtro.vigencia.fin] : 'titularId' in filtro ? [filtro.titularId] : [];
  const where = porVig
    ? RANGO_SQL
    : 'titularId' in filtro
      ? `p."contrato" = (SELECT "contrato" FROM "PEOPLE" WHERE "_id" = $1)`
      : `p."papeleraEn" IS NOT NULL`;

  const titulares = await queryMany<any>(
    `SELECT * FROM (
       SELECT DISTINCT ON (p."contrato")
              p."_id", p."contrato", p."numeroId", p."primerNombre", p."segundoNombre", p."primerApellido", p."segundoApellido",
              p."celular", p."telefono", p."email", p."domicilio", p."ciudad", p."plataforma", p."aprobacion", p."estado",
              p."observacionesContrato", p."referenciaUno", p."telefonoRefUno", p."parentezcoRefUno",
              p."referenciaDos", p."telefonoRefDos", p."parentezcoRefDos", p."asesor", p."asesorCreadorContrato",
              p."fullExecutive", p."jefeGrupo", p."gerente", p."gerenteDivision", p."salesManager", p."directorZona", p."directorInternacional", p."filial",
              p."origenMatricula", p."suscripcionPago", p."prixus", p."tipoPlanId", p."vigenciaTraslado",
              ${VIG_LOCAL_SQL} AS vig_local,
              to_char(p."papeleraEn" AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD"T"HH24:MI') AS papelera_en,
              (UPPER(COALESCE(p."tipoContrato",'')) = 'CANJE') AS es_canje,
              p."tipoCanje" AS tipo_canje,
              (COALESCE(p."hashConsentimiento",'') <> '') AS firmado,
              (CASE WHEN jsonb_typeof(p."documentacion") = 'array' THEN jsonb_array_length(p."documentacion") ELSE 0 END) > 0 AS con_docs,
              (p."reciboInscripcion" IS NOT NULL) AS con_recibo,
              (COALESCE(p."driveFileId",'') <> '') AS con_drive,
              to_char(p."fechaCreacion" AT TIME ZONE (${TZ_SQL}), 'YYYY-MM-DD"T"HH24:MI') AS creado_local
         FROM "PEOPLE" p
        WHERE p."tipoUsuario" = 'TITULAR' AND COALESCE(p."contrato",'') <> '' AND p."contrato" NOT LIKE 'PRB-%'
          AND ${where}
        ORDER BY p."contrato", (COALESCE(p."hashConsentimiento",'') <> '') DESC, (p."aprobacion" IS NOT NULL) DESC, p."_createdDate" ASC
     ) t ${porVig ? `WHERE t.vig_local >= to_char($1::timestamp,'YYYY-MM-DD"T"HH24:MI')
                     AND t.vig_local <  to_char($2::timestamp,'YYYY-MM-DD"T"HH24:MI')` : ''}
     ORDER BY t.vig_local, t."contrato"`, params)
    // COMERCIAL_LIDER: solo su filial y su escala (lib/comercial-scope).
    .then((rows) => (alcance ? rows.filter((t: any) => enAlcance(alcance, t)) : rows));
  if (!titulares.length) return [];

  const contratos = titulares.map((t) => t.contrato);
  const rechazadosIds = titulares.filter((t) => String(t.aprobacion || '').trim().toLowerCase() === 'rechazado').map((t) => t._id);
  const notasPor = await resumenNotasPorContrato(contratos);
  const [fins, pagos, benefs, revisar, rechazos] = await Promise.all([
    queryMany<any>(
      `SELECT DISTINCT ON ("contrato") "contrato","totalPlan","valorCuota","pagoInscripcion","numeroCuotas","saldo","fechaPago","plan"
         FROM "FINANCIEROS" WHERE "contrato" = ANY($1) ORDER BY "contrato", "_updatedDate" DESC NULLS LAST`, [contratos]),
    queryMany<any>(
      `SELECT DISTINCT ON (p."contrato") p."contrato", pt."fechaPago", pt."medioPago", pt."banco", pt."numeroReferencia",
              pt."valorPagado", pt."numeroFactura", pt."validado", pt."validadoPor", pt."fechaValidacion"
         FROM "PAGOS_TITULARES" pt JOIN "PEOPLE" p ON p."_id" = pt."idPeople"
        WHERE p."contrato" = ANY($1) AND pt."numCuota" = 0
        ORDER BY p."contrato", pt."validado" DESC NULLS LAST, pt."fechaPago" ASC NULLS LAST`, [contratos]),
    queryMany<any>(
      `SELECT "_id","contrato","numeroId","primerNombre","segundoNombre","primerApellido","segundoApellido",
              "celular","email","kids","aprobacion"
         FROM "PEOPLE" WHERE "contrato" = ANY($1) AND "tipoUsuario" = 'BENEFICIARIO'
        ORDER BY "contrato", "_createdDate"`, [contratos]),
    // Aviso del reemplazo (mismo criterio que el Resumen de Matrícula).
    queryMany<any>(
      `SELECT DISTINCT ON (e."contrato") e."contrato", e."detalle"
         FROM "CONTRATO_EVENTOS" e
        WHERE e."contrato" = ANY($1) AND e."accion" = 'Revisar documentación (reemplazo)'
          AND e."_createdDate" > COALESCE((SELECT MAX(d."_createdDate") FROM "CONTRATO_EVENTOS" d
                WHERE d."contrato" = e."contrato" AND d."accion" = 'Documento subido'), 'epoch'::timestamptz)
        ORDER BY e."contrato", e."_createdDate" DESC`, [contratos]).catch(() => [] as any[]),
    // Pestaña Rechazados: el último cambio del titular a «Rechazado» (APROBACION_AUDIT).
    rechazadosIds.length ? queryMany<any>(
      `SELECT DISTINCT ON ("personId") "personId", "motivo", "usuarioNombre", "usuarioEmail",
              to_char("_createdDate" AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD"T"HH24:MI') AS fecha
         FROM "APROBACION_AUDIT"
        WHERE "personId" = ANY($1) AND LOWER(TRIM("estadoNuevo")) = 'rechazado'
        ORDER BY "personId", "_createdDate" DESC`, [rechazadosIds]).catch(() => [] as any[]) : Promise.resolve([] as any[]),
  ]);
  const rechazoPor = new Map(rechazos.map((x: any) => [x.personId, {
    fecha: x.fecha || null, motivo: x.motivo || null, por: x.usuarioNombre || x.usuarioEmail || null,
  }]));
  const revisarPor = new Map(revisar.map((x: any) => [x.contrato, x.detalle as string]));

  const tipoIds = Array.from(new Set(titulares.map((t) => t.tipoPlanId).filter(Boolean)));
  const tipos = tipoIds.length
    ? await queryMany<any>(`SELECT "_id","nombre" FROM "PLANES_TIPOS" WHERE "_id" = ANY($1)`, [tipoIds]) : [];
  const tipoPor = new Map(tipos.map((x) => [x._id, x.nombre]));

  const benefIds = benefs.filter((b) => !b.kids).map((b) => b._id);
  const welcome = benefIds.length ? await queryMany<any>(
    `SELECT b."_id", bool_or(COALESCE(bk."asistio", false) OR COALESCE(bk."asistencia", false)) AS asistio
       FROM "PEOPLE" b
       JOIN "ACADEMICA" a ON a."numeroId" = b."numeroId"
       JOIN "ACADEMICA_BOOKINGS" bk ON (bk."studentId" = a."_id" OR bk."idEstudiante" = a."_id")
       LEFT JOIN "CALENDARIO" c ON c."_id" = COALESCE(bk."eventoId", bk."idEvento")
      WHERE b."_id" = ANY($1) AND bk."cancelo" IS NOT TRUE
        AND (UPPER(COALESCE(c."nivel", bk."nivel", '')) = 'WELCOME' OR UPPER(COALESCE(c."tituloONivel", '')) LIKE 'WELCOME%')
      GROUP BY b."_id"`, [benefIds]) : [];

  const finPor = new Map(fins.map((f) => [f.contrato, f]));
  const pagoPor = new Map(pagos.map((p) => [p.contrato, p]));
  const welPor = new Map(welcome.map((w) => [w._id, w.asistio === true]));
  const benefPor = new Map<string, any[]>();
  for (const b of benefs) { if (!benefPor.has(b.contrato)) benefPor.set(b.contrato, []); benefPor.get(b.contrato)!.push(b); }

  return titulares.map((t, i) => {
    const faltantes = requisitosFaltantes({
      firmado: t.firmado === true, conDocs: t.con_docs === true, conRecibo: t.con_recibo === true, conDrive: t.con_drive === true,
    });
    const f = finPor.get(t.contrato) || {};
    const pg = pagoPor.get(t.contrato) || {};
    const forma = [pg.medioPago, pg.banco, pg.numeroReferencia].map((s: any) => String(s || '').trim()).filter(Boolean).join(' · ');
    const contado = /contado/i.test(String(f.plan || ''));
    return {
      titularId: t._id,
      contrato: t.contrato,
      item: i + 1,
      semana: porVig ? semanaDe((filtro as any).vigencia, t.vig_local) : null,
      creadoLocal: t.creado_local,
      vigenciaLocal: t.vig_local || t.creado_local,
      traslado: t.vigenciaTraslado && typeof t.vigenciaTraslado === 'object' ? t.vigenciaTraslado : null,
      fechaIngreso: t.creado_local ? t.creado_local.slice(0, 10) : null,
      fechaPago: pg.fechaPago ? iso(pg.fechaPago)!.slice(0, 10) : null,
      formaPago: forma,
      conciliado: { si: pg.validado === true, por: pg.validadoPor || null, fecha: pg.fechaValidacion ? iso(pg.fechaValidacion)!.slice(0, 10) : null },
      plan: contado ? 1 : num(f.numeroCuotas),
      // Tipo del catálogo PLANES_TIPOS si el contrato lo tiene; si no, Crédito/Contado de FINANCIEROS.
      tipoPlan: (t.tipoPlanId && tipoPor.get(t.tipoPlanId)) || f.plan || null,
      tipoPlanId: t.tipoPlanId || null,
      inscripcionPagada: num(pg.valorPagado),
      valorCuota: num(f.valorCuota),
      saldo: num(f.saldo),
      totalPlan: num(f.totalPlan),
      fechaPrimeraCuota: f.fechaPago ? iso(f.fechaPago)!.slice(0, 10) : null,
      suscripcionPago: t.suscripcionPago === true,
      prixus: t.prixus === true,
      factura: pg.numeroFactura || null,
      aprobacion: estadoLibro(t.aprobacion, faltantes),
      aprobacionFicha: t.aprobacion || null,
      firmado: t.firmado === true,
      faltantes,
      revisarDocumentacion: revisarPor.get(t.contrato) || null,
      rechazo: rechazoPor.get(t._id) || null,
      papeleraEn: t.papelera_en || null,
      canje: t.es_canje === true,
      tipoCanje: t.es_canje === true ? (String(t.tipo_canje || '').toUpperCase() === 'EMPLEADO' ? 'EMPLEADO' : 'SERVICIOS') : null,
      estado: t.estado || null,
      observaciones: t.observacionesContrato || null,
      notas: notasPor.get(t.contrato) || { total: 0, ultima: null },
      pais: t.plataforma || null,
      titular: {
        nombre: nombre(t), documento: t.numeroId || '', telefono: t.celular || t.telefono || '',
        correo: t.email || '', direccion: t.domicilio || '', ciudad: t.ciudad || '',
      },
      referencias: [
        { nombre: t.referenciaUno || '', telefono: t.telefonoRefUno || '', parentesco: t.parentezcoRefUno || '' },
        { nombre: t.referenciaDos || '', telefono: t.telefonoRefDos || '', parentesco: t.parentezcoRefDos || '' },
      ],
      comercial: {
        ejecutivo: String(t.asesorCreadorContrato || t.asesor || '').replace(/\s+/g, ' ').trim(),
        fullExecutive: t.fullExecutive || '', jefeGrupo: t.jefeGrupo || '', gerente: t.gerente || '',
        gerenteDivision: t.gerenteDivision || '', salesManager: t.salesManager || '',
        directorZona: t.directorZona || '', directorInternacional: t.directorInternacional || '', filial: t.filial || '',
        origenMatricula: t.origenMatricula || '',
      },
      beneficiarios: (benefPor.get(t.contrato) || []).map((b) => ({
        id: b._id, nombre: nombre(b), documento: b.numeroId || '', telefono: b.celular || '', correo: b.email || '',
        programa: b.kids ? 'Kids' : 'LGS',
        welcome: b.kids ? 'NA' : welPor.has(b._id) ? (welPor.get(b._id) ? 'SI' : 'NO') : '—',
        aprobacion: b.aprobacion || null,
      })),
    } as RegistroLibro;
  });
}

export async function libroDeVigencia(vigenciaId?: string | null, alcance: AlcanceComercial | null = null) {
  const vigencias = await listarVigencias();
  const vigencia = vigenciaId ? vigencias.find((v) => v._id === vigenciaId) : await vigenciaActual(vigencias);
  if (vigenciaId && !vigencia) throw new NotFoundError('Vigencia', vigenciaId);
  const registros = vigencia ? await construir({ vigencia }, alcance) : [];
  return { vigencias, vigencia: vigencia || null, registros };
}

/** Pestaña Papelera: todos los contratos en la Papelera, sin importar la vigencia. */
export async function libroPapelera(alcance: AlcanceComercial | null = null) {
  return { vigencias: await listarVigencias(), vigencia: null, registros: await construir({ papelera: true }, alcance) };
}

// ── Gestión Comercial (pestaña "Gestión" del libro) ───────────────────────────

/**
 * Grupo de estado para los conteos de Gestión Comercial (estados de lib/estado-aprobacion):
 *   aprobada          = Aprobado / FINALIZADA
 *   firmadaSinAprobar = sin estado y firmado (OTP o «Sí acepto»): Listo para aprobación o Requisitos incompletos
 *   rechazada         = Rechazado
 *   devuelta          = Pendiente Comercial (devuelto a Comercial para corregir) + Devuelto antiguo
 *   retractada        = Retractado (cláusula de retracto)
 *   pendiente         = sin firmar, Contrato nulo u otro estado
 */
export type GrupoGestion = 'aprobada' | 'rechazada' | 'devuelta' | 'retractada' | 'firmadaSinAprobar' | 'pendiente';
function grupoGestion(aprobacion: string | null, firmado: boolean): GrupoGestion {
  const a = String(aprobacion || '').trim().toLowerCase();
  if (a.startsWith('aprobad') || a.startsWith('finaliz')) return 'aprobada';
  if (a.startsWith('rechaz')) return 'rechazada';
  if (a.startsWith('devuel') || a === 'pendiente comercial') return 'devuelta';
  if (a.startsWith('retract')) return 'retractada';
  if ((!a || a === 'pendiente') && firmado) return 'firmadaSinAprobar';
  return 'pendiente';
}

export interface FilaGestion {
  anio: number; mes: number; semana: number | null; pais: string; filial: string; grupo: GrupoGestion;
  estado: string;
  escala: { ejTraining: string; fullExecutive: string; jefeGrupo: string; gerente: string; gerenteDivision: string; salesManager: string };
  /** N° de contrato y _id del titular (lista de matrículas al pulsar un número). */
  contrato: string; titularId: string;
  /** Nombre del titular: solo si quien consulta tiene APROBACION.LIBRO_PRODUCCION.VER. */
  titular?: string;
}

/**
 * Contratos de un año comercial (o de un mes) con lo mínimo para Gestión Comercial:
 * mes y semana de su vigencia, país, filial, grupo de estado y escala. Una sola consulta
 * (solo titulares; sin finanzas ni beneficiarios). Mismas reglas de vigencia que el libro.
 */
export async function gestionComercial(anio: number, mes: number | null, opts: { conTitular?: boolean; alcance?: AlcanceComercial | null } = {}) {
  const todas = await listarVigencias();
  const anios = Array.from(new Set(todas.map((v) => v.anio))).sort((a, b) => b - a);
  const vigs = todas.filter((v) => v.anio === anio && (!mes || v.mes === mes)).sort((a, b) => a.mes - b.mes);
  if (!vigs.length) return { anios, vigencias: [] as Vigencia[], filas: [] as FilaGestion[] };
  const desde = vigs[0].inicio, hasta = vigs[vigs.length - 1].fin;

  const rows = await queryMany<any>(
    `SELECT * FROM (
       SELECT DISTINCT ON (p."contrato") p."_id" AS titular_id, p."contrato", p."plataforma", p."aprobacion", p."filial",
              CONCAT_WS(' ', NULLIF(TRIM(p."primerNombre"),''), NULLIF(TRIM(p."segundoNombre"),''), NULLIF(TRIM(p."primerApellido"),''), NULLIF(TRIM(p."segundoApellido"),'')) AS titular_nombre,
              p."asesor", p."asesorCreadorContrato", p."fullExecutive", p."jefeGrupo", p."gerente", p."gerenteDivision", p."salesManager",
              p."directorZona", p."directorInternacional",
              (COALESCE(p."hashConsentimiento",'') <> '') AS firmado, p."tipoContrato",
              (CASE WHEN jsonb_typeof(p."documentacion") = 'array' THEN jsonb_array_length(p."documentacion") ELSE 0 END) > 0 AS con_docs,
              (p."reciboInscripcion" IS NOT NULL) AS con_recibo,
              (COALESCE(p."driveFileId",'') <> '') AS con_drive,
              ${VIG_LOCAL_SQL} AS creado_local
         FROM "PEOPLE" p
        WHERE p."tipoUsuario" = 'TITULAR' AND COALESCE(p."contrato",'') <> '' AND p."contrato" NOT LIKE 'PRB-%'
          AND ${RANGO_SQL}
        ORDER BY p."contrato", (COALESCE(p."hashConsentimiento",'') <> '') DESC, (p."aprobacion" IS NOT NULL) DESC, p."_createdDate" ASC
     ) t
     WHERE t.creado_local >= to_char($1::timestamp,'YYYY-MM-DD"T"HH24:MI') AND t.creado_local < to_char($2::timestamp,'YYYY-MM-DD"T"HH24:MI')
       -- Los contratos CANJE no cuentan en Gestión Comercial (tienen su pestaña propia).
       AND UPPER(COALESCE(t."tipoContrato",'')) <> 'CANJE'`,
    [desde, hasta]);

  const limpio = (s: any) => String(s || '').replace(/\s+/g, ' ').trim();
  const filas: FilaGestion[] = [];
  for (const t of rows) {
    if (opts.alcance && !enAlcance(opts.alcance, t)) continue;
    const v = vigs.find((x) => x.inicio <= t.creado_local && t.creado_local < x.fin);
    if (!v) continue;
    filas.push({
      anio: v.anio, mes: v.mes, semana: semanaDe(v, t.creado_local),
      pais: limpio(t.plataforma) || 'Sin país', filial: limpio(t.filial) || 'Sin filial',
      grupo: grupoGestion(t.aprobacion, t.firmado === true),
      estado: estadoLibro(t.aprobacion, requisitosFaltantes({
        firmado: t.firmado === true, conDocs: t.con_docs === true, conRecibo: t.con_recibo === true, conDrive: t.con_drive === true,
      })),
      escala: {
        ejTraining: limpio(t.asesorCreadorContrato || t.asesor), fullExecutive: limpio(t.fullExecutive),
        jefeGrupo: limpio(t.jefeGrupo), gerente: limpio(t.gerente), gerenteDivision: limpio(t.gerenteDivision),
        salesManager: limpio(t.salesManager),
      },
      contrato: t.contrato, titularId: t.titular_id,
      ...(opts.conTitular ? { titular: limpio(t.titular_nombre) } : {}),
    });
  }
  return { anios, vigencias: vigs, filas };
}

/** Un contrato del libro (vista detallada), ubicado en su vigencia/semana si existe. */
export async function registroLibro(titularId: string, alcance: AlcanceComercial | null = null) {
  const [r] = await construir({ titularId }, alcance);
  if (!r) throw new NotFoundError('Contrato', titularId);
  const vigencias = await listarVigencias();
  const ubic = r.vigenciaLocal || r.creadoLocal;
  const vigencia = ubic ? vigencias.find((v) => v.inicio <= ubic && ubic < v.fin) || null : null;
  if (vigencia) r.semana = semanaDe(vigencia, ubic!);
  return { registro: r, vigencia };
}

/** Casillas manuales del titular (Suscripción de pago / Prixus). */
export async function actualizarCasillas(titularId: string, cambios: { suscripcionPago?: boolean; prixus?: boolean }, actor: string) {
  const sets: string[] = []; const vals: any[] = [];
  if (typeof cambios.suscripcionPago === 'boolean') { vals.push(cambios.suscripcionPago); sets.push(`"suscripcionPago" = $${vals.length}`); }
  if (typeof cambios.prixus === 'boolean') { vals.push(cambios.prixus); sets.push(`"prixus" = $${vals.length}`); }
  if (!sets.length) throw new ValidationError('Nada que actualizar (suscripcionPago / prixus).');
  vals.push(titularId);
  const res = await query(
    `UPDATE "PEOPLE" SET ${sets.join(', ')}, "_updatedDate" = NOW()
      WHERE "_id" = $${vals.length} AND "tipoUsuario" = 'TITULAR' RETURNING "suscripcionPago","prixus"`, vals);
  if (!res.rowCount) throw new NotFoundError('Titular', titularId);
  console.log(`[libro-produccion] casillas ${titularId} ${JSON.stringify(cambios)} por ${actor}`);
  return res.rows[0];
}

// ── Ajuste de la escalera comercial (botón "Ajuste Escalera" del detalle) ─────────

/** Campos editables: los de la escalera del CRM + el nombre del Ej. Training (asesorCreadorContrato). */
export const CAMPOS_ESCALERA = {
  asesorCreadorContrato: { l: 'Ej. Training', max: 150 },
  fullExecutive: { l: 'Full Executive', max: 150 },
  jefeGrupo: { l: 'Jefe de grupo', max: 150 },
  gerente: { l: 'Gerente', max: 150 },
  gerenteDivision: { l: 'Gerente división', max: 150 },
  salesManager: { l: 'Sales Manager', max: 150 },
  directorZona: { l: 'Director de Zona', max: 150 },
  directorInternacional: { l: 'Director Internacional', max: 150 },
  filial: { l: 'Filial', max: 150 },
  origenMatricula: { l: 'Origen matrícula', max: 200 },
} as const;
type CampoEscalera = keyof typeof CAMPOS_ESCALERA;

/** Valores actuales + sugerencias (los ya usados en titulares del mismo país) + filiales del catálogo. */
export async function opcionesEscalera(titularId: string) {
  const t = await queryOne<any>(
    `SELECT "plataforma", ${Object.keys(CAMPOS_ESCALERA).map(c => `"${c}"`).join(',')} FROM "PEOPLE" WHERE "_id" = $1 AND "tipoUsuario" = 'TITULAR'`, [titularId]);
  if (!t) throw new NotFoundError('Titular', titularId);
  const campos = Object.keys(CAMPOS_ESCALERA).filter(c => c !== 'filial');
  const usados = await queryMany<{ campo: string; valor: string }>(
    `SELECT DISTINCT x.campo, x.valor FROM "PEOPLE" p,
            LATERAL (VALUES ${campos.map(c => `('${c}', TRIM(p."${c}"))`).join(',')}) AS x(campo, valor)
      WHERE p."tipoUsuario" = 'TITULAR' AND p."plataforma" = $1 AND COALESCE(x.valor, '') <> ''
        AND p."_createdDate" > NOW() - INTERVAL '12 months'
      ORDER BY 1, 2`, [t.plataforma]);
  const filiales = (await queryMany<{ nombre: string }>(
    `SELECT "nombre" FROM "FILIALES" WHERE "activo" = true AND LOWER(TRIM("plataforma")) = LOWER(TRIM($1)) ORDER BY 1`,
    [t.plataforma || ''])).map(f => f.nombre);
  const sugerencias: Record<string, string[]> = {};
  for (const u of usados) (sugerencias[u.campo] ||= []).push(u.valor);
  const actual = Object.fromEntries(Object.keys(CAMPOS_ESCALERA).map(c => [c, t[c] ?? '']));
  return { pais: t.plataforma, actual, sugerencias, filiales };
}

/** Guarda la escalera del titular; motivo obligatorio; queda en el Seguimiento con antes/después. */
export async function actualizarEscalera(titularId: string, datos: Record<string, any>, motivo: string, session: any) {
  // Motivo opcional por ahora (2026-12-02): si viene, queda en el Seguimiento.
  const m = String(motivo || '').trim() || 'Sin motivo indicado';
  const antes = await queryOne<any>(
    `SELECT "plataforma", ${Object.keys(CAMPOS_ESCALERA).map(c => `"${c}"`).join(',')} FROM "PEOPLE" WHERE "_id" = $1 AND "tipoUsuario" = 'TITULAR'`, [titularId]);
  if (!antes) throw new NotFoundError('Titular', titularId);

  const nuevos: Partial<Record<CampoEscalera, string | null>> = {};
  for (const [c, def] of Object.entries(CAMPOS_ESCALERA) as [CampoEscalera, { l: string; max: number }][]) {
    if (datos?.[c] === undefined) continue;
    nuevos[c] = String(datos[c] ?? '').replace(/\s+/g, ' ').trim().slice(0, def.max) || null;
  }
  if (nuevos.filial) {
    const f = await queryOne<{ nombre: string }>(
      `SELECT "nombre" FROM "FILIALES" WHERE "activo" = true AND LOWER(TRIM("plataforma")) = LOWER(TRIM($1)) AND LOWER(TRIM("nombre")) = LOWER($2)`,
      [antes.plataforma || '', nuevos.filial]);
    if (!f) throw new ValidationError(`La filial "${nuevos.filial}" no pertenece a ${antes.plataforma}.`);
    nuevos.filial = f.nombre;
  }
  const cambios = diffCampos(antes, nuevos);
  if (!Object.keys(cambios).length) throw new ValidationError('No hay cambios en la escala.');

  const cols = Object.keys(cambios);
  await query(
    `UPDATE "PEOPLE" SET ${cols.map((c, i) => `"${c}" = $${i + 2}`).join(', ')}, "_updatedDate" = NOW() WHERE "_id" = $1`,
    [titularId, ...cols.map(c => (nuevos as any)[c])]);
  await registrarEventoContrato({
    personaId: titularId, categoria: 'MATRICULA', accion: 'Ajuste de escala comercial',
    detalle: `${cols.map(c => CAMPOS_ESCALERA[c as CampoEscalera].l).join(', ')} · ${m}`, datos: { cambios }, session,
  });
  return { comercial: Object.fromEntries(Object.keys(CAMPOS_ESCALERA).map(c => [c, c in nuevos ? (nuevos as any)[c] : antes[c]])) };
}

/**
 * "Leer correo" del Ajuste Escalera: la IA saca la "Escala de matrícula" del correo de la
 * matrícula (texto pegado o captura). Solo PROPONE: el formulario se llena, la persona revisa
 * y guarda con actualizarEscalera. El Sales Manager ya registrado no se propone cambiar
 * (manda el del CRM).
 */
const PROMPT_ESCALERA = `Eres un extractor de datos de correos de matrícula de una academia de inglés.
Del correo adjunto (texto o imagen) extrae la "escala de matrícula" y el número de contrato.
Devuelve SOLO este JSON:
{
  "contrato": string|null,              // número de matrícula/contrato, p. ej. "01-16546-26"
  "asesorCreadorContrato": string|null, // "Asesor training" / "Ej. Training" / "Asesor"
  "fullExecutive": string|null,         // "Ejecutivo Full" / "Full Executive"
  "jefeGrupo": string|null,             // "Jefe de Grupo" / "Team Manager"
  "gerente": string|null,               // "Gerente"
  "gerenteDivision": string|null,       // "Gerente Div" / "Gerente División"
  "salesManager": string|null,          // "Sales" / "Sales Manager"
  "directorZona": string|null,           // "Director de Zona"
  "directorInternacional": string|null,  // "Director Internacional" / "Internacional"
  "filial": string|null,                // "Filial"
  "origenMatricula": string|null        // "Origen" / "Origen matrícula" / campaña
}
Reglas: copia los nombres tal como aparecen (sin títulos como "Don"), null si un campo no aparece,
NUNCA inventes. "Internacional" es el Director Internacional. Ignora la firma de quien envía el correo.`;

const normContrato = (s: any) => String(s ?? '').replace(/\s+/g, '').toUpperCase();

export async function leerEscaleraCorreo(titularId: string, entrada: { texto?: string; imagen?: string }) {
  const t = await queryOne<any>(`SELECT "contrato", "salesManager" FROM "PEOPLE" WHERE "_id" = $1 AND "tipoUsuario" = 'TITULAR'`, [titularId]);
  if (!t) throw new NotFoundError('Titular', titularId);
  const texto = String(entrada?.texto || '').trim().slice(0, 20000);
  const imagen = String(entrada?.imagen || '');
  if (!texto && !imagen) throw new ValidationError('Pega el texto del correo o una captura.');
  if (imagen && (!/^data:image\/(png|jpe?g|webp);base64,/i.test(imagen) || imagen.length > 7_000_000)) {
    throw new ValidationError('La captura debe ser PNG, JPG o WEBP de hasta 5 MB.');
  }
  const contenido = imagen ? { type: 'image_url', image_url: { url: imagen } } : { type: 'text', text: `CORREO:\n${texto}` };
  const { llamarOpenAIJson } = await import('@/services/recibo-extract.service');
  const r = await llamarOpenAIJson(PROMPT_ESCALERA, contenido, 'correos');

  const campos: Record<string, string> = {};
  for (const c of Object.keys(CAMPOS_ESCALERA)) {
    const v = String(r?.[c] ?? '').replace(/\s+/g, ' ').trim();
    if (v) campos[c] = v;
  }
  const omitidos: string[] = [];
  if (campos.salesManager && String(t.salesManager || '').trim()) { omitidos.push(`Sales Manager del correo: ${campos.salesManager}`); delete campos.salesManager; }
  const contratoCorreo = r?.contrato ? normContrato(r.contrato) : null;
  return {
    contratoCorreo,
    coincideContrato: contratoCorreo ? contratoCorreo === normContrato(t.contrato) : null,
    campos, omitidos,
  };
}

// ── Catálogo de planes y tipos (por país) ─────────────────────────────────────

export const PAISES_PLAN = ['Chile', 'Colombia', 'Ecuador', 'Perú'] as const;

export interface TipoPlan {
  _id: string; pais: string; cuotas: number; nombre: string;
  inscripcion: number | null; valorCuota: number | null; total: number | null;
  descripcion: string | null; activo: boolean; contratos: number;
}

export async function listarPlanes(pais?: string | null): Promise<TipoPlan[]> {
  const rows = await queryMany<any>(
    `SELECT t.*, (SELECT COUNT(*)::int FROM "PEOPLE" p WHERE p."tipoPlanId" = t."_id" AND p."tipoUsuario" = 'TITULAR') AS contratos
       FROM "PLANES_TIPOS" t ${pais ? `WHERE t."pais" = $1` : ''}
      ORDER BY t."pais", t."cuotas", t."nombre"`, pais ? [pais] : []);
  return rows.map((r) => ({
    _id: r._id, pais: r.pais, cuotas: r.cuotas, nombre: r.nombre,
    inscripcion: num(r.inscripcion), valorCuota: num(r.valorCuota), total: num(r.total),
    descripcion: r.descripcion || null, activo: r.activo !== false, contratos: r.contratos || 0,
  }));
}

/** Crea (sin id) o actualiza (con id) un tipo de plan. Montos opcionales; nombre único por país+plan. */
export async function guardarTipoPlan(datos: any, actor: string, id?: string) {
  const pais = String(datos?.pais || '').trim();
  const cuotas = Number(datos?.cuotas);
  const nombreTipo = String(datos?.nombre || '').trim();
  if (!PAISES_PLAN.includes(pais as any)) throw new ValidationError(`País inválido (${PAISES_PLAN.join(', ')}).`);
  if (!Number.isInteger(cuotas) || cuotas < 1 || cuotas > 60) throw new ValidationError('El plan (número de cuotas) debe ser un entero entre 1 y 60.');
  if (!nombreTipo) throw new ValidationError('El nombre del tipo de plan es obligatorio.');
  const monto = (v: any) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new ValidationError('Los montos deben ser números positivos.');
    return n;
  };
  const vals = [pais, cuotas, nombreTipo, monto(datos?.inscripcion), monto(datos?.valorCuota), monto(datos?.total),
    String(datos?.descripcion || '').trim() || null, datos?.activo !== false];
  const dup = await queryOne<{ _id: string }>(
    `SELECT "_id" FROM "PLANES_TIPOS" WHERE "pais" = $1 AND "cuotas" = $2 AND LOWER("nombre") = LOWER($3) AND "_id" <> $4`,
    [pais, cuotas, nombreTipo, id || '']);
  if (dup) throw new ValidationError(`Ya existe el tipo "${nombreTipo}" para el plan ${cuotas} en ${pais}.`);
  if (id) {
    const r = await query(
      `UPDATE "PLANES_TIPOS" SET "pais"=$1,"cuotas"=$2,"nombre"=$3,"inscripcion"=$4,"valorCuota"=$5,"total"=$6,
              "descripcion"=$7,"activo"=$8,"_updatedDate"=NOW() WHERE "_id"=$9 RETURNING "_id"`, [...vals, id]);
    if (!r.rowCount) throw new NotFoundError('Tipo de plan', id);
    return id;
  }
  const nuevo = ids.libro();
  await query(
    `INSERT INTO "PLANES_TIPOS" ("_id","pais","cuotas","nombre","inscripcion","valorCuota","total","descripcion","activo","creadoPor")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [nuevo, ...vals, actor]);
  return nuevo;
}

// ── Traslado de vigencia (botón «Mover de vigencia» del Libro) ─────────────────────
//
// Un contrato se ubica por su fecha de creación (hora local del país). Con el traslado
// se puede pasar a la vigencia CONTIGUA a la de su creación: al mes anterior (p. ej. se
// amplió el plazo de entrega del cierre) cae en su ÚLTIMA semana; al mes siguiente (p. ej.
// devolución) cae en la MISMA semana en que se creó (si ese mes tiene menos semanas, en la
// última). «Original» quita el traslado. Se guarda en el titular: "vigenciaLocal" (fecha-hora
// local que lo ubica, = inicio de la semana destino) y "vigenciaTraslado" (de dónde a dónde,
// motivo, quién, cuándo). Motivo obligatorio; todo queda en el Seguimiento.

export type DestinoTraslado = 'anterior' | 'siguiente' | 'original';

export interface PlanTraslado {
  titularId: string; contrato: string;
  /** Vigencia en que está hoy (con o sin traslado). */
  actual: string | null;
  /** A dónde iría; null si no se puede (ver error). */
  hacia: string | null;
  error: string | null;
}

const MAX_TRASLADO = 200;

async function planear(titularIds: string[], destino: DestinoTraslado) {
  if (!['anterior', 'siguiente', 'original'].includes(destino)) throw new ValidationError('Destino inválido.');
  const ids = Array.from(new Set((titularIds || []).map(String).filter(Boolean)));
  if (!ids.length) throw new ValidationError('Selecciona al menos un contrato.');
  if (ids.length > MAX_TRASLADO) throw new ValidationError(`Máximo ${MAX_TRASLADO} contratos por traslado.`);

  const vigencias = (await listarVigencias()).slice().sort((a, b) => a.inicio.localeCompare(b.inicio));
  const rows = await queryMany<any>(
    `SELECT p."_id", p."contrato", p."vigenciaTraslado",
            to_char(p."fechaCreacion" AT TIME ZONE (${TZ_SQL}), 'YYYY-MM-DD"T"HH24:MI') AS creado_local,
            ${VIG_LOCAL_SQL} AS vig_local
       FROM "PEOPLE" p WHERE p."_id" = ANY($1) AND p."tipoUsuario" = 'TITULAR'`, [ids]);
  const porId = new Map(rows.map((r) => [r._id, r]));
  const enVig = (t: string | null) => (t ? vigencias.findIndex((v) => v.inicio <= t && t < v.fin) : -1);

  return ids.map((id) => {
    const r = porId.get(id);
    if (!r) return { plan: { titularId: id, contrato: '—', actual: null, hacia: null, error: 'No es un titular.' } as PlanTraslado };
    const iNat = enVig(r.creado_local), iAct = enVig(r.vig_local);
    const base: PlanTraslado = { titularId: id, contrato: r.contrato, actual: iAct >= 0 ? etiquetaVigencia(vigencias[iAct]) : null, hacia: null, error: null };
    if (iNat < 0) return { plan: { ...base, error: 'Su fecha de creación está fuera de las vigencias configuradas.' } };
    const nat = vigencias[iNat];
    const semNat = semanaDe(nat, r.creado_local);
    if (destino === 'original') {
      if (!r.vigenciaTraslado && iAct === iNat) return { plan: { ...base, error: 'No está trasladado.' } };
      return { plan: { ...base, hacia: etiquetaVigencia(nat) }, accion: { r, local: null as string | null, dato: null as TrasladoVigencia | null, nat, semNat } };
    }
    const iDest = destino === 'anterior' ? iNat - 1 : iNat + 1;
    const dest = vigencias[iDest];
    // Solo la contigua y sin huecos entre ellas.
    if (!dest || (destino === 'anterior' ? dest.fin !== nat.inicio : dest.inicio !== nat.fin)) {
      return { plan: { ...base, error: `No hay vigencia ${destino === 'anterior' ? 'anterior' : 'siguiente'} configurada.` } };
    }
    if (iAct === iDest) return { plan: { ...base, error: `Ya está en ${etiquetaVigencia(dest)}.` } };
    const semanas = semanasDeVigencia(dest);
    const semana = destino === 'anterior' ? semanas.length : Math.min(semNat || 1, semanas.length);
    return {
      plan: { ...base, hacia: `${etiquetaVigencia(dest)} · semana ${etiquetaSemana(semana)}` },
      accion: {
        r, nat, semNat, local: semanas[semana - 1].inicio,
        dato: {
          desde: { anio: nat.anio, mes: nat.mes, semana: semNat, etiqueta: etiquetaVigencia(nat) },
          hacia: { anio: dest.anio, mes: dest.mes, semana, etiqueta: etiquetaVigencia(dest) },
          motivo: '', por: '', en: '',
        } as TrasladoVigencia,
      },
    };
  });
}

/** Vista previa: qué pasaría con cada contrato (sin escribir). */
export async function previsualizarTraslado(titularIds: string[], destino: DestinoTraslado) {
  return { planes: (await planear(titularIds, destino)).map((x) => x.plan) };
}

export async function trasladarVigencia(titularIds: string[], destino: DestinoTraslado, motivo: string, session: any) {
  const m = String(motivo || '').trim();
  if (m.length < 10) throw new ValidationError('Indica el motivo del traslado (mínimo 10 caracteres).');
  const planes = await planear(titularIds, destino);
  const por = String(session?.user?.name || session?.user?.email || 'Sistema');
  const en = new Date().toISOString();
  const hechos: PlanTraslado[] = [];
  const omitidos: PlanTraslado[] = [];

  await transaction(async (client) => {
    for (const { plan, accion } of planes as any[]) {
      if (!accion || plan.error) { omitidos.push(plan); continue; }
      const dato = accion.dato ? { ...accion.dato, motivo: m, por, en } : null;
      // Todos los registros TITULAR del contrato (el libro toma uno por contrato).
      await client.query(
        `UPDATE "PEOPLE" SET "vigenciaLocal" = $2::timestamp, "vigenciaTraslado" = $3::jsonb, "_updatedDate" = NOW()
          WHERE "tipoUsuario" = 'TITULAR' AND "contrato" = $1`,
        [accion.r.contrato, accion.local, dato ? JSON.stringify(dato) : null]);
      hechos.push(plan);
    }
  });

  for (const { plan, accion } of planes as any[]) {
    if (!accion || plan.error) continue;
    await registrarEventoContrato({
      personaId: plan.titularId, categoria: 'MATRICULA',
      accion: destino === 'original' ? 'Traslado de vigencia revertido' : 'Traslado de vigencia',
      detalle: `${plan.actual || '—'} → ${plan.hacia} · ${m}`,
      datos: { destino, desde: plan.actual, hacia: plan.hacia, motivo: m }, session,
    });
  }
  return { trasladados: hechos, omitidos };
}
