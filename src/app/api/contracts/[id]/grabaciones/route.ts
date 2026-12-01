import 'server-only';
import { handlerWithStaffAuth, successResponse } from '@/lib/api-helpers';
import { requirePermission } from '@/lib/api-permissions';
import { PersonPermission } from '@/types/permissions';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { queryOne } from '@/lib/postgres';
import { spacesClient, SPACES_BUCKET, getPresignedVideoUrl } from '@/lib/spaces';
import { PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { registrarEventoContrato } from '@/lib/contrato-eventos';
import { GRABACION_MAX_MB, GRABACION_TIPOS_OK } from '@/lib/grabaciones-llamada';

/**
 * Grabaciones de la llamada de verificación del contrato (las hace Aprobación).
 * Varias por contrato, NO obligatorias. Se guardan en PEOPLE."grabaciones" (JSONB array del
 * titular) y los archivos en Spaces `grabaciones-llamadas/<titular>/…` con ACL PRIVADA:
 * se escuchan solo con URL firmada (1 h) que entrega el GET.
 *
 *   GET    → lista con `url` firmada            (PERSON.INFO.VER_GRABACION)
 *   POST   → FormData `file` (audio ≤ 25 MB)    (PERSON.INFO.SUBIR_GRABACION)
 *   DELETE → { key }                            (PERSON.INFO.ELIMINAR_GRABACION)
 * El navegador comprime a Opus mono 24 kbps antes de subir (src/lib/comprimir-audio.ts).
 */

async function leerLista(titularId: string): Promise<any[]> {
  const row = await queryOne<{ grabaciones: any }>(`SELECT "grabaciones" FROM "PEOPLE" WHERE "_id" = $1`, [titularId]);
  if (!row) throw new NotFoundError('Titular', titularId);
  return Array.isArray(row.grabaciones) ? row.grabaciones : [];
}

export const GET = handlerWithStaffAuth(async (_req, { params }, session) => {
  await requirePermission(session, PersonPermission.VER_GRABACION);
  const lista = await leerLista(params.id);
  const out = await Promise.all(lista.map(async (g) => ({ ...g, url: await getPresignedVideoUrl(g.key, 3600) })));
  return successResponse({ grabaciones: out });
});

export const POST = handlerWithStaffAuth(async (req, { params }, session) => {
  await requirePermission(session, PersonPermission.SUBIR_GRABACION);
  const titularId = params.id;
  const form = await req.formData();
  const file = form.get('file') as File | null;
  const tamanoOriginal = Number(form.get('tamanoOriginal')) || null;
  if (!file) throw new ValidationError('file requerido');
  if (!GRABACION_TIPOS_OK.includes(file.type)) {
    throw new ValidationError(`Tipo no permitido: ${file.type || 'desconocido'}. Use un archivo de audio (mp4, m4a, mp3, ogg, wav o webm).`);
  }
  if (file.size > GRABACION_MAX_MB * 1024 * 1024) {
    throw new ValidationError(`Archivo demasiado grande: máximo ${GRABACION_MAX_MB} MB`);
  }
  const lista = await leerLista(titularId); // valida que el titular exista

  const nombre = file.name.slice(0, 150);
  const safeName = nombre.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `grabaciones-llamadas/${titularId}/${Date.now()}-${safeName}`;
  await spacesClient.send(new PutObjectCommand({
    Bucket: SPACES_BUCKET, Key: key, Body: Buffer.from(await file.arrayBuffer()),
    ContentType: file.type, ACL: 'private',
  }));

  const u = (session?.user as any) || {};
  const entrada = {
    key, nombre, tipo: file.type, tamano: file.size, tamanoOriginal,
    subidoPor: u.email || null, subidoEn: new Date().toISOString(),
  };
  await queryOne(
    `UPDATE "PEOPLE" SET "grabaciones" = COALESCE("grabaciones", '[]'::jsonb) || $1::jsonb WHERE "_id" = $2`,
    [JSON.stringify([entrada]), titularId],
  );
  await registrarEventoContrato({ personaId: titularId, categoria: 'DOCUMENTOS', accion: 'Grabación de llamada subida', detalle: nombre, datos: { key, tamano: file.size }, session });

  const out = await Promise.all([...lista, entrada].map(async (g) => ({ ...g, url: await getPresignedVideoUrl(g.key, 3600) })));
  return successResponse({ grabaciones: out });
});

export const DELETE = handlerWithStaffAuth(async (req, { params }, session) => {
  await requirePermission(session, PersonPermission.ELIMINAR_GRABACION);
  const titularId = params.id;
  const { key } = await req.json();
  if (!key) throw new ValidationError('key requerida');
  const lista = await leerLista(titularId);
  const borrada = lista.find((g) => g.key === key); // solo se borra lo que es de ESTE titular
  if (!borrada) throw new NotFoundError('Grabación', key);
  const restante = lista.filter((g) => g.key !== key);
  await queryOne(`UPDATE "PEOPLE" SET "grabaciones" = $1::jsonb WHERE "_id" = $2`, [JSON.stringify(restante), titularId]);
  await registrarEventoContrato({ personaId: titularId, categoria: 'DOCUMENTOS', accion: 'Grabación de llamada eliminada', detalle: borrada.nombre, session });
  try { await spacesClient.send(new DeleteObjectCommand({ Bucket: SPACES_BUCKET, Key: key })); } catch { /* la BD manda */ }
  const out = await Promise.all(restante.map(async (g) => ({ ...g, url: await getPresignedVideoUrl(g.key, 3600) })));
  return successResponse({ grabaciones: out });
});
