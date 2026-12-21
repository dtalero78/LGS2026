import 'server-only';
import { query, queryOne } from '@/lib/postgres';
import { CONTRACT_EXPIRED_SQL } from '@/lib/contract-expiry';

/**
 * Regla única de FINALIZAR por vencimiento (panel del estudiante y cron).
 *
 * Cada beneficiario vence por SU propia fecha: nunca se arrastra a los demás del
 * contrato (un hermano con extensión sigue estudiando). El titular solo se
 * finaliza cuando no le queda ningún beneficiario vigente.
 */

/** Beneficiario cuyo contrato todavía no vence (y no está anulado). */
const VIGENTE = `"tipoUsuario" = 'BENEFICIARIO' AND "finalContrato" IS NOT NULL
  AND NOT (${CONTRACT_EXPIRED_SQL('"finalContrato"')})
  AND COALESCE("aprobacion",'') NOT IN ('Contrato nulo','Devuelto','Rechazado','Retractado')`;

async function hayVigente(columna: 'contrato' | 'email' | 'numeroId', valor: string, excluirId: string): Promise<boolean> {
  const cond = columna === 'email' ? `LOWER(TRIM("email")) = LOWER(TRIM($1))` : `"${columna}" = $1`;
  const r = await queryOne(`SELECT 1 FROM "PEOPLE" WHERE ${cond} AND "_id" <> $2 AND ${VIGENTE} LIMIT 1`, [valor, excluirId]);
  return !!r;
}

async function bloquearLogin(email: string, excluirId: string) {
  if (await hayVigente('email', email, excluirId)) return; // correo compartido con un beneficiario vigente
  await query(
    `UPDATE "USUARIOS_ROLES" SET "activo" = false, "_updatedDate" = NOW()
      WHERE LOWER("email") = LOWER($1) AND UPPER(COALESCE("rol",'')) = 'ESTUDIANTE'`,
    [email]);
}

const FINALIZAR = `UPDATE "PEOPLE" SET "estado" = 'FINALIZADA', "estadoInactivo" = true, "_updatedDate" = NOW()`;

/** Aplica el vencimiento a una persona cuyo contrato ya venció. */
export async function finalizarPorVencimiento(person: {
  _id: string; tipoUsuario?: string | null; contrato?: string | null; numeroId?: string | null; email?: string | null;
}): Promise<void> {
  const esTitular = person.tipoUsuario === 'TITULAR';
  // Un titular con beneficiarios vigentes no vence.
  if (esTitular && person.contrato && await hayVigente('contrato', person.contrato, person._id)) return;

  await query(`${FINALIZAR} WHERE "_id" = $1`, [person._id]);

  if (person.numeroId && !(await hayVigente('numeroId', person.numeroId, person._id))) {
    await query(`UPDATE "ACADEMICA" SET "estadoInactivo" = true, "_updatedDate" = NOW() WHERE "numeroId" = $1`, [person.numeroId]);
  }
  if (person.email) await bloquearLogin(person.email, person._id);

  if (!esTitular && person.contrato && !(await hayVigente('contrato', person.contrato, person._id))) {
    const r = await query(
      `${FINALIZAR} WHERE "contrato" = $1 AND "tipoUsuario" = 'TITULAR' AND "estadoInactivo" IS NOT TRUE
        RETURNING "_id", "email"`,
      [person.contrato]);
    for (const t of r.rows as { _id: string; email: string | null }[]) {
      if (t.email) await bloquearLogin(t.email, t._id);
    }
  }
}
