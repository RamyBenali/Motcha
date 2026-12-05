// Données et règles pures du jeu Globe : pays, distances, pays du jour.
import { readFileSync, existsSync } from 'node:fs';
import { randomInt } from 'node:crypto';

/** code ISO alpha-3 → { fr, en, k: continent, r: région, t: niveau, ll: [lat, lon], b: voisins, p: points des frontières } */
const COUNTRIES = JSON.parse(readFileSync(new URL('../data/globe.json', import.meta.url), 'utf8'));

/** code du pays → { fr, en, lat, lon } de sa capitale (jeu Capitales). */
const CAPITALS_FILE = new URL('../data/capitals.json', import.meta.url);
const CAPITALS = existsSync(CAPITALS_FILE) ? JSON.parse(readFileSync(CAPITALS_FILE, 'utf8')) : {};

export const hasCapital = (code) => typeof code === 'string' && Object.hasOwn(CAPITALS, code);
export const capital = (code) => CAPITALS[code];

export const CONTINENTS = ['europe', 'africa', 'asia', 'americas', 'oceania'];
export const LEVELS = ['easy', 'normal', 'hard'];

export const isCountry = (code) => typeof code === 'string' && Object.hasOwn(COUNTRIES, code);
export const country = (code) => COUNTRIES[code];
export const countryCount = () => Object.keys(COUNTRIES).length;

const TIER_MAX = { easy: 1, normal: 2, hard: 3 };

/**
 * Les pays qui peuvent être à trouver, selon la difficulté et le continent.
 * `capitals` : seulement ceux dont on connaît la capitale (jeu Capitales).
 */
export function pool(level = 'normal', continent = 'world', capitals = false) {
  const max = TIER_MAX[level] ?? 2;
  const list = Object.keys(COUNTRIES).filter((code) => {
    const c = COUNTRIES[code];
    return c.t > 0 && c.t <= max && (continent === 'world' || c.k === continent) && (!capitals || hasCapital(code));
  });
  // Un continent peu fourni en grands pays (Océanie en « facile ») : on élargit plutôt que de bloquer.
  if (list.length >= 6 || level === 'hard') return list;
  return pool(level === 'easy' ? 'normal' : 'hard', continent, capitals);
}

/**
 * Un pays au hasard, en évitant ceux déjà joués (`exclude`).
 * Quand tous les pays de la liste ont été joués, on repart à zéro (sauf le dernier, pour ne pas le répéter).
 */
export function randomCountry(level, continent, exclude, capitals = false) {
  const list = pool(level, continent, capitals);
  let left = exclude ? list.filter((c) => !exclude.has(c)) : list;
  if (!left.length) {
    const last = exclude ? [...exclude].pop() : null;
    for (const c of list) if (c !== last) exclude?.delete(c);
    left = list.filter((c) => c !== last);
    if (!left.length) left = list;
  }
  return left[randomInt(left.length)];
}

// ───────────── distances ─────────────

const R = 6371; // rayon moyen de la Terre, en km
const rad = (deg) => (deg * Math.PI) / 180;

/** Distance à vol d'oiseau entre deux points [lon, lat], en km. */
export function haversine([lon1, lat1], [lon2, lat2]) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const cache = new Map();

/**
 * Distance entre deux pays : la plus courte entre leurs frontières (0 s'ils se touchent).
 * C'est elle qui colore la carte : un voisin direct est « brûlant », même si son centre est loin.
 */
export function distance(a, b) {
  if (a === b) return 0;
  const key = a < b ? `${a}|${b}` : `${b}|${a}`;
  if (cache.has(key)) return cache.get(key);
  const A = COUNTRIES[a];
  const B = COUNTRIES[b];
  let best = Infinity;
  if (A.b.includes(b) || B.b.includes(a)) best = 0;
  else {
    for (const p of A.p) {
      for (const q of B.p) {
        const d = haversine(p, q);
        if (d < best) best = d;
      }
    }
  }
  const km = Math.round(best);
  if (cache.size > 50_000) cache.clear();
  cache.set(key, km);
  return km;
}

/** Distance entre les capitales de deux pays, en km. */
export function capitalDistance(a, b) {
  const A = CAPITALS[a];
  const B = CAPITALS[b];
  return Math.round(haversine([A.lon, A.lat], [B.lon, B.lat]));
}

/** Direction (sur 8) pour aller de la capitale de a à celle de b. */
export function capitalCompass(a, b) {
  return bearing([CAPITALS[a].lat, CAPITALS[a].lon], [CAPITALS[b].lat, CAPITALS[b].lon]);
}

/** Direction (sur 8) pour aller du pays a au pays b, d'après leurs centres. */
export function compass(a, b) {
  return bearing(COUNTRIES[a].ll, COUNTRIES[b].ll);
}

function bearing(from, to) {
  const [lat1, lon1] = from.map(rad);
  const [lat2, lon2] = to.map(rad);
  const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  const bearing = (Math.atan2(y, x) * 180) / Math.PI;
  const deg = (bearing + 360) % 360;
  return { deg: Math.round(deg), dir: ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(deg / 45) % 8] };
}

// ───────────── pays du jour ─────────────

function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Même pays pour tout le monde un jour donné. */
export function dailyCountry(key, capitals = false) {
  const list = pool('normal', 'world', capitals).sort();
  return list[fnv1a(`${key}|${capitals ? 'capitale' : 'globe'}`) % list.length];
}
