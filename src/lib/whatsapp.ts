/**
 * WhatsApp Messaging Utility
 *
 * Shared server-side utility for sending WhatsApp messages via Whapi.cloud.
 * Extracted from src/app/api/wix/sendWhatsApp/route.ts for reuse across services.
 */

import 'server-only';
import { whatsappConfigService, type MessageTipo } from '@/services/whatsapp-config.service';

const WHAPI_URL = 'https://gate.whapi.cloud/messages/text';

/**
 * Format a phone number for WhatsApp: strip non-digits and validate length.
 */
export function formatPhoneNumber(raw: string): string {
  const str = String(raw || '');
  const digits = str.replace(/\D/g, '');
  if (digits.length < 10) {
    throw new Error(`Número inválido (muy corto, ${digits.length} dígitos): ${str}`);
  }
  return digits;
}

/**
 * Send a text message via WhatsApp (Whapi.cloud gateway).
 * Throws on failure.
 */
export async function sendWhatsAppMessage(toNumber: string, messageBody: string, tipo?: MessageTipo): Promise<any> {
  const formattedNumber = formatPhoneNumber(toNumber);
  const token = await whatsappConfigService.getActiveToken(tipo);

  const response = await fetch(WHAPI_URL, {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'authorization': `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      typing_time: 0,
      to: formattedNumber,
      body: messageBody,
    }),
  });

  const responseText = await response.text();

  if (!response.ok) {
    let errorDetails = responseText;
    try {
      const errorJson = JSON.parse(responseText);
      const d = errorJson?.message || errorJson?.error || responseText;
      errorDetails = typeof d === 'string' ? d : (d?.message || JSON.stringify(d));
    } catch { /* keep raw text */ }

    throw new Error(`WhatsApp API error (${response.status}): ${errorDetails}`);
  }

  try {
    return JSON.parse(responseText);
  } catch {
    return { response: responseText };
  }
}
