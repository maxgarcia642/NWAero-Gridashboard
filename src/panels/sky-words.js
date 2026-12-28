/**
 * The weather service describes the sky in English, joining parts with "and":
 * "Light Rain and Fog/Mist". Each part is translated on its own. If even one
 * part is unknown the whole text stays in English, because half a translation
 * is worse than none.
 */

const PARTS = {
  clear: 'Despejado',
  sunny: 'Soleado',
  fair: 'Despejado',
  'mostly clear': 'Mayormente despejado',
  'mostly sunny': 'Mayormente soleado',
  'partly cloudy': 'Parcialmente nublado',
  'partly sunny': 'Parcialmente soleado',
  'mostly cloudy': 'Mayormente nublado',
  cloudy: 'Nublado',
  overcast: 'Cubierto',
  windy: 'Ventoso',
  breezy: 'Con brisa',
  fog: 'Niebla',
  'fog/mist': 'Niebla o neblina',
  mist: 'Neblina',
  'patches of fog': 'Bancos de niebla',
  'shallow fog': 'Niebla baja',
  'partial fog': 'Niebla parcial',
  'freezing fog': 'Niebla helada',
  'light freezing fog': 'Niebla helada',
  haze: 'Bruma',
  smoke: 'Humo',
  dust: 'Polvo',
  'widespread dust': 'Polvo generalizado',
  drizzle: 'Llovizna',
  'light drizzle': 'Llovizna ligera',
  'heavy drizzle': 'Llovizna fuerte',
  'freezing drizzle': 'Llovizna helada',
  'light freezing drizzle': 'Llovizna helada ligera',
  rain: 'Lluvia',
  'light rain': 'Lluvia ligera',
  'heavy rain': 'Lluvia fuerte',
  'rain showers': 'Chubascos',
  'light rain showers': 'Chubascos ligeros',
  'heavy rain showers': 'Chubascos fuertes',
  'freezing rain': 'Lluvia helada',
  'light freezing rain': 'Lluvia helada ligera',
  'heavy freezing rain': 'Lluvia helada fuerte',
  thunderstorms: 'Tormentas eléctricas',
  'light thunderstorms': 'Tormentas eléctricas ligeras',
  'heavy thunderstorms': 'Tormentas eléctricas fuertes',
  'thunderstorms in vicinity': 'Tormentas eléctricas cercanas',
  hail: 'Granizo',
  'small hail': 'Granizo pequeño',
  snow: 'Nieve',
  'light snow': 'Nieve ligera',
  'heavy snow': 'Nieve fuerte',
  'snow showers': 'Chubascos de nieve',
  'light snow showers': 'Chubascos de nieve ligeros',
  'heavy snow showers': 'Chubascos de nieve fuertes',
  'blowing snow': 'Nieve arrastrada por el viento',
  'snow grains': 'Cinarra',
  'ice pellets': 'Aguanieve',
  'light ice pellets': 'Aguanieve ligera',
  sleet: 'Aguanieve',
  squalls: 'Turbonadas',
  'funnel cloud': 'Nube embudo',
  tornado: 'Tornado',
};

export function skyInSpanish(text) {
  const parts = String(text)
    .toLowerCase()
    .split(/\s+and\s+/)
    .map((part) => PARTS[part.trim()]);
  if (parts.includes(undefined)) return null;
  return parts.map((part, i) => (i ? part[0].toLowerCase() + part.slice(1) : part)).join(' y ');
}
