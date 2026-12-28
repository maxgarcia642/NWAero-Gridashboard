/**
 * Spanish names for National Weather Service alerts.
 *
 * The weather service writes its alerts in English, and phones, sirens and TV
 * use the English names, so Spanish readers get both: the translation here as
 * the title, and the official name underneath it.
 */

import { getLanguage } from '../i18n/index.js';

const SPANISH = {
  'Tornado Emergency': 'Emergencia de Tornado',
  'Tornado Warning': 'Aviso de Tornado',
  'Tornado Watch': 'Vigilancia de Tornado',
  'Severe Thunderstorm Warning': 'Aviso de Tormenta Severa',
  'Severe Thunderstorm Watch': 'Vigilancia de Tormenta Severa',
  'Severe Weather Statement': 'Informe de Tiempo Severo',
  'Special Weather Statement': 'Informe Especial del Tiempo',
  'Hazardous Weather Outlook': 'Perspectiva de Tiempo Peligroso',
  'Extreme Wind Warning': 'Aviso de Viento Extremo',
  'High Wind Warning': 'Aviso de Vientos Fuertes',
  'High Wind Watch': 'Vigilancia de Vientos Fuertes',
  'Wind Advisory': 'Advertencia de Viento',
  'Flash Flood Warning': 'Aviso de Inundaciones Repentinas',
  'Flash Flood Watch': 'Vigilancia de Inundaciones Repentinas',
  'Flash Flood Statement': 'Informe de Inundaciones Repentinas',
  'Flood Warning': 'Aviso de Inundación',
  'Flood Watch': 'Vigilancia de Inundación',
  'Flood Advisory': 'Advertencia de Inundación',
  'Flood Statement': 'Informe de Inundación',
  'Winter Storm Warning': 'Aviso de Tormenta Invernal',
  'Winter Storm Watch': 'Vigilancia de Tormenta Invernal',
  'Winter Weather Advisory': 'Advertencia de Tiempo Invernal',
  'Ice Storm Warning': 'Aviso de Tormenta de Hielo',
  'Blizzard Warning': 'Aviso de Ventisca',
  'Snow Squall Warning': 'Aviso de Ráfagas de Nieve',
  'Extreme Cold Warning': 'Aviso de Frío Extremo',
  'Extreme Cold Watch': 'Vigilancia de Frío Extremo',
  'Cold Weather Advisory': 'Advertencia de Frío',
  'Freeze Warning': 'Aviso de Congelación',
  'Freeze Watch': 'Vigilancia de Congelación',
  'Frost Advisory': 'Advertencia de Escarcha',
  'Extreme Heat Warning': 'Aviso de Calor Extremo',
  'Extreme Heat Watch': 'Vigilancia de Calor Extremo',
  'Heat Advisory': 'Advertencia de Calor',
  'Dense Fog Advisory': 'Advertencia de Niebla Densa',
  'Freezing Fog Advisory': 'Advertencia de Niebla Helada',
  'Dust Storm Warning': 'Aviso de Tormenta de Polvo',
  'Red Flag Warning': 'Aviso de Bandera Roja',
  'Fire Weather Watch': 'Vigilancia de Incendios',
  'Air Quality Alert': 'Alerta de Calidad del Aire',
  'Lake Wind Advisory': 'Advertencia de Viento en Lagos',
  'Civil Emergency Message': 'Mensaje de Emergencia Civil',
  'Evacuation - Immediate': 'Evacuación Inmediata',
  'Shelter In Place Warning': 'Aviso de Refugiarse en el Lugar',
  '911 Telephone Outage': 'Falla del Servicio 911',
};

export function eventName(event) {
  // Only names on the list. A plain lookup would also find what every object has, such as "constructor".
  return getLanguage() === 'es' && Object.hasOwn(SPANISH, event) ? SPANISH[event] : event;
}

/** Whether the title on screen differs from the official English name. */
export function isTranslated(event) {
  return eventName(event) !== event;
}
