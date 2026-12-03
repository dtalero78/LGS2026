/**
 * Consent Service
 *
 * Business logic for the Declarative Consent system.
 * Handles OTP generation/verification, consent saving with SHA-256 hash,
 * and admin auto-approval.
 */

import 'server-only';
import { createHash } from 'crypto';
import { PeopleRepository } from '@/repositories/people.repository';
import { ValidationError, NotFoundError } from '@/lib/errors';
import { generateOtp, saveOtp, verifyOtp } from '@/lib/otp-store';
import { sendWhatsAppMessage } from '@/lib/whatsapp';
import { normalizeNumeroId } from '@/lib/numeroid-normalize';

// ── Types ──

interface ConsentData {
  declaracionAceptada: boolean;
  numeroDocumento: string;
  timestampAcceptacion: string;
  ipAddress: string;
  userAgent: string;
  codigoOTPUtilizado: string;
  celularValidado: string;
  tipoAprobacion?: string;
  /** Ratificación por correo: archivo del correo "SÍ, ACEPTO" adjunto a la documentación. */
  evidenciaCorreo?: string;
}

// ── Helpers ──

function computeHash(consent: ConsentData): string {
  const json = JSON.stringify(consent);
  return createHash('sha256').update(json).digest('hex');
}

// ── Public API ──

/**
 * Step 1: Validate document number, generate OTP, and send via WhatsApp.
 */
export async function sendConsentOtp(
  titularId: string,
  numeroDocumento: string
) {
  const person = await PeopleRepository.getConsentData(titularId);
  if (!person) throw new NotFoundError('Titular', titularId);
  // PRB-: se permite ensayar la firma completa. El PDF sale con marca de agua
  // y no se archiva en Drive; la APROBACIÓN sigue bloqueada (no crea ACADEMICA).

  if (person.hashConsentimiento) {
    throw new ValidationError('Este contrato ya tiene consentimiento declarativo');
  }

  // Se compara NORMALIZADO en ambos lados: el cliente debe poder escribirlo
  // como figura en su cédula ('18.201.897-K') y coincidir con el guardado
  // ('18201897K'). Sin esto, un documento correcto se rechazaba y el cliente
  // no podía firmar. Solo relaja el formato: nunca acepta un documento distinto.
  if (normalizeNumeroId(person.numeroId) !== normalizeNumeroId(numeroDocumento)) {
    throw new ValidationError('El numero de documento no coincide');
  }

  const celular = person.celular;
  if (!celular) {
    throw new ValidationError('El titular no tiene celular registrado');
  }

  // Generate and store OTP
  const code = generateOtp();
  saveOtp(titularId, code, celular);

  // Send via WhatsApp
  const mensaje =
    `Tu código de verificación de Let's Go Speak es: *${code}*\n\n` +
    `Este código expira en 10 minutos. No lo compartas con nadie.`;

  try {
    await sendWhatsAppMessage(celular, mensaje, 'firma');
  } catch (err: any) {
    // Antes caía al handler genérico y el cliente veía "Database error".
    console.error('[consent] No se pudo enviar el OTP por WhatsApp:', err?.message || err);
    throw new ValidationError(
      'No pudimos enviar el código por WhatsApp en este momento. Intente de nuevo en unos minutos o comuníquese con su asesor.'
    );
  }

  // Return masked phone for UI
  const masked = celular.length > 6
    ? celular.slice(0, 3) + '****' + celular.slice(-4)
    : '****' + celular.slice(-4);

  return { celularMasked: masked };
}

/**
 * Step 2: Verify OTP, build consent object, compute SHA-256 hash, save to DB.
 */
export async function verifyAndSaveConsent(
  titularId: string,
  otpCode: string,
  ipAddress: string,
  userAgent: string
) {
  const person = await PeopleRepository.getConsentData(titularId);
  if (!person) throw new NotFoundError('Titular', titularId);

  if (person.hashConsentimiento) {
    throw new ValidationError('Este contrato ya tiene consentimiento declarativo');
  }

  // Verify OTP
  const result = verifyOtp(titularId, otpCode);
  if (!result.valid) {
    throw new ValidationError('Codigo de verificacion invalido o expirado');
  }

  // Build consent object (mirrors Wix structure)
  const consent: ConsentData = {
    declaracionAceptada: true,
    numeroDocumento: person.numeroId,
    timestampAcceptacion: new Date().toISOString(),
    ipAddress,
    userAgent,
    codigoOTPUtilizado: otpCode,
    celularValidado: result.celular!,
  };

  const hash = computeHash(consent);

  // Persist to PEOPLE table
  await PeopleRepository.saveConsent(
    titularId,
    JSON.stringify(consent),
    hash,
    person.numeroId
  );

  return { hash, consent };
}

/**
 * Admin auto-approval: creates consent without OTP verification.
 */
export async function autoApproveConsent(
  titularId: string,
  adminEmail: string,
  adminName: string,
  ipAddress: string,
  userAgent: string
) {
  const person = await PeopleRepository.getConsentData(titularId);
  if (!person) throw new NotFoundError('Titular', titularId);

  if (person.hashConsentimiento) {
    throw new ValidationError('Este contrato ya tiene consentimiento declarativo');
  }

  const consent: ConsentData = {
    declaracionAceptada: true,
    numeroDocumento: person.numeroId,
    timestampAcceptacion: new Date().toISOString(),
    ipAddress,
    userAgent: `${userAgent} [Admin: ${adminName} <${adminEmail}>]`,
    codigoOTPUtilizado: 'AUTOMATICO',
    celularValidado: person.celular || '',
    tipoAprobacion: 'AUTOMATICA',
  };

  const hash = computeHash(consent);

  await PeopleRepository.saveConsent(
    titularId,
    JSON.stringify(consent),
    hash,
    person.numeroId
  );

  return { hash, consent };
}

/**
 * Ratificación por correo electrónico: el titular respondió "SÍ, ACEPTO" por correo
 * (contrato que quedó sin firmar). Cuenta como firma: tipoAprobacion 'CORREO' y el
 * contrato impreso lo indica junto al "SÍ, ACEPTO".
 */
export async function ratificarConsentPorCorreo(
  titularId: string,
  adminEmail: string,
  adminName: string,
  ipAddress: string,
  userAgent: string,
  evidenciaUrl: string
) {
  const person = await PeopleRepository.getConsentData(titularId);
  if (!person) throw new NotFoundError('Titular', titularId);

  if (person.hashConsentimiento) {
    throw new ValidationError('Este contrato ya tiene consentimiento declarativo');
  }

  const consent: ConsentData = {
    declaracionAceptada: true,
    numeroDocumento: person.numeroId,
    timestampAcceptacion: new Date().toISOString(),
    ipAddress,
    userAgent: `${userAgent} [Ratificado por: ${adminName} <${adminEmail}>]`,
    codigoOTPUtilizado: 'CORREO',
    celularValidado: person.celular || '',
    tipoAprobacion: 'CORREO',
    evidenciaCorreo: evidenciaUrl,
  };

  const hash = computeHash(consent);

  await PeopleRepository.saveConsent(
    titularId,
    JSON.stringify(consent),
    hash,
    person.numeroId
  );

  return { hash, consent };
}

/**
 * Get consent status for a titular.
 */
export async function getConsentStatus(titularId: string) {
  const person = await PeopleRepository.getConsentData(titularId);
  if (!person) throw new NotFoundError('Titular', titularId);

  if (person.hashConsentimiento && person.consentimientoDeclarativo) {
    try {
      const consent = JSON.parse(person.consentimientoDeclarativo) as ConsentData;
      return { hasConsent: true, consent, hash: person.hashConsentimiento };
    } catch {
      return { hasConsent: true, consent: null, hash: person.hashConsentimiento };
    }
  }

  return { hasConsent: false, consent: null, hash: null };
}
