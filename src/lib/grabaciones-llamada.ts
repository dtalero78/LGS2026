/** Reglas únicas de las grabaciones de la llamada del contrato (client-safe). */
export const GRABACION_MAX_MB = 25;

/** Tipos de audio aceptados. `video/mp4` = el .mp4 de solo audio que exporta WhatsApp. */
export const GRABACION_TIPOS_OK = [
  'audio/webm', 'audio/ogg', 'audio/opus', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac',
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'video/mp4', 'video/webm',
];

export const GRABACION_ACCEPT = 'audio/*,.mp4,.m4a,.mp3,.ogg,.opus,.wav,.webm,.aac';
