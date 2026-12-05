// Données du jeu Globe côté navigateur : carte, noms des pays, recherche, couleurs de chaleur.
// Tout est chargé à la demande, la première fois qu'on ouvre le jeu.

let loading = null;
let loaded = null;

/** Les données si elles sont déjà chargées (sinon null). */
export const globeData = () => loaded;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[data-src="${src}"]`)) return resolve();
    const el = document.createElement('script');
    el.src = src;
    el.dataset.src = src;
    el.onload = () => resolve();
    el.onerror = () => {
      el.remove(); // pour pouvoir réessayer plus tard
      reject(new Error(`Impossible de charger ${src}`));
    };
    document.head.append(el);
  });
}

/** minuscules, sans accent ni ponctuation (même règle que le serveur et le script de construction). */
export function normalizeName(text) {
  return String(text)
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(the|le|la|les|l) /, '');
}

/**
 * Charge la carte et les pays. Renvoie { features, byCode, list } où
 *   features : formes GeoJSON (feature.id = code du pays, ou null),
 *   byCode   : code → { c, fr, en, a, f, k, r, ll, cap, km2, rk, nb, land, t, s, features },
 *   list     : tous les pays.
 */
export function loadGlobe() {
  if (!loading) {
    loading = (async () => {
      // d3-geo s'appuie sur d3-array : l'ordre compte.
      await loadScript('/vendor/d3-array.min.js');
      await loadScript('/vendor/d3-geo.min.js');
      await loadScript('/vendor/topojson-client.min.js');
      await loadScript('/vendor/topojson-simplify.min.js');
      const [topo, list, caps] = await Promise.all([
        fetch('/data/globe-topo.json').then((r) => r.json()),
        fetch('/data/globe-countries.json').then((r) => r.json()),
        fetch('/data/capitals.json')
          .then((r) => (r.ok ? r.json() : []))
          .catch(() => []),
      ]);
      const features = window.topojson.feature(topo, topo.objects.countries).features;
      const levels = buildLevels(topo);
      const byCode = new Map(list.map((c) => [c.c, { ...c, features: [] }]));
      for (const f of features) if (f.id && byCode.has(f.id)) byCode.get(f.id).features.push(f);
      for (const c of byCode.values()) {
        c.n = { fr: normalizeName(c.fr), en: normalizeName(c.en) };
        // Point d'ancrage pour les étiquettes et les déplacements : le centre de la plus grande forme.
        c.center = c.features.length ? largestCenter(c.features) : [c.ll[1], c.ll[0]];
      }
      // Capitales : mêmes champs que les pays pour la recherche (n, a, t, f), plus leur position.
      const capitals = new Map();
      for (const cap of caps) {
        const c = byCode.get(cap.c);
        if (!c) continue;
        capitals.set(cap.c, { ...cap, f: c.f, t: c.t, country: c, n: { fr: normalizeName(cap.fr), en: normalizeName(cap.en) } });
      }
      loaded = { features, levels, byCode, list: [...byCode.values()], capitals, capList: [...capitals.values()] };
      return loaded;
    })().catch((error) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}

/**
 * Trois niveaux de détail de la carte : très simplifié (vue d'ensemble, globe qui tourne),
 * moyen, et complet (zoom fort). On ne dessine jamais plus de points que l'écran n'en montre.
 * Chaque forme et chaque trait de frontière porte un cercle englobant (centre + rayon en radians),
 * pour sauter d'un coup tout ce qui est de l'autre côté du globe ou hors de l'écran.
 */
function buildLevels(topo) {
  const tj = window.topojson;
  const d3 = window.d3;
  const pre = tj.presimplify(topo, tj.sphericalTriangleArea);
  const keep = [0.08, 0.28, 1]; // part des points conservés à chaque niveau
  return keep.map((share) => {
    const t = share >= 1 ? pre : tj.simplify(pre, tj.quantile(pre, share)); // quantile(p) : poids qui garde la part p des points
    const object = t.objects.countries;
    const features = tj.feature(t, object).features.map((f) => bound(f, d3));
    const lines = tj.mesh(t, object).coordinates.map((coordinates) => bound({ type: 'LineString', coordinates }, d3));
    const byCode = new Map();
    for (const f of features) {
      if (!f.id) continue;
      if (!byCode.has(f.id)) byCode.set(f.id, []);
      byCode.get(f.id).push(f);
    }
    return { features, lines, byCode };
  });
}

/** Ajoute à un objet GeoJSON son cercle englobant : `c` (centre [lon, lat]) et `r` (rayon, en radians). */
function bound(obj, d3) {
  const c = d3.geoCentroid(obj);
  let r = 0;
  const visit = (coords) => {
    if (typeof coords[0] === 'number') {
      const d = d3.geoDistance(c, coords);
      if (d > r) r = d;
    } else for (const x of coords) visit(x);
  };
  visit(obj.geometry ? obj.geometry.coordinates : obj.coordinates);
  obj.bc = Number.isFinite(c[0]) ? c : [0, 0];
  obj.br = Number.isFinite(c[0]) ? r : Math.PI;
  return obj;
}

function largestCenter(features) {
  const d3 = window.d3;
  let best = null;
  let bestArea = -1;
  for (const f of features) {
    const polys = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const coords of polys) {
      const poly = { type: 'Polygon', coordinates: coords };
      const area = d3.geoArea(poly);
      if (area > bestArea && area < 2 * Math.PI) {
        bestArea = area;
        best = poly;
      }
    }
  }
  return best ? d3.geoCentroid(best) : d3.geoCentroid(features[0]);
}

export const nameOf = (c, lang) => (c ? (lang === 'en' ? c.en : c.fr) : '');

/**
 * Pays correspondant à ce qu'on tape, du plus probable au moins probable.
 * On cherche dans les noms français, anglais et dans tous les alias.
 */
export function search(data, query, lang, exclude = new Set(), max = 6, list = data.list) {
  const q = normalizeName(query);
  if (!q) return [];
  const results = [];
  for (const c of list) {
    if (exclude.has(c.c)) continue;
    let score = 0;
    const own = c.n[lang] ?? c.n.fr;
    if (own === q) score = 100;
    else if (c.a.includes(q)) score = 90;
    else if (own.startsWith(q)) score = 80;
    else if (c.n.fr.startsWith(q) || c.n.en.startsWith(q)) score = 70;
    else if (c.a.some((a) => a.startsWith(q))) score = 60;
    else if (own.split(' ').some((w) => w.startsWith(q))) score = 50;
    else if (q.length >= 3 && c.a.some((a) => a.includes(q))) score = 30;
    if (score) results.push({ c, score: score - (c.t === 0 ? 5 : 0) });
  }
  results.sort((a, b) => b.score - a.score || nameOf(a.c, lang).localeCompare(nameOf(b.c, lang), lang));
  return results.slice(0, max).map((r) => r.c);
}

/** Le pays désigné sans ambiguïté par ce texte, s'il y en a un. */
export function exactMatch(data, query, list = data.list) {
  const q = normalizeName(query);
  if (!q) return null;
  return list.find((c) => c.n.fr === q || c.n.en === q || c.a.includes(q)) ?? null;
}

// ───────────── chaleur ─────────────

// Plus on est près, plus c'est rouge foncé ; loin, c'est presque blanc.
const STOPS = [
  [0, [122, 9, 34]],
  [150, [168, 18, 46]],
  [500, [214, 40, 57]],
  [1000, [238, 90, 47]],
  [2000, [246, 143, 60]],
  [3500, [249, 194, 92]],
  [5500, [251, 227, 154]],
  [8000, [253, 243, 214]],
  [12000, [255, 251, 240]],
];

export function heatRgb(km) {
  if (km <= 0) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    const [d1, c1] = STOPS[i];
    if (km <= d1) {
      const [d0, c0] = STOPS[i - 1];
      const t = (km - d0) / (d1 - d0);
      return c0.map((v, j) => Math.round(v + (c1[j] - v) * t));
    }
  }
  return STOPS[STOPS.length - 1][1];
}

export const heatColor = (km) => `rgb(${heatRgb(km).join(',')})`;

/** Couleur du texte lisible sur cette couleur de chaleur. */
export const heatInk = (km) => (km < 1200 ? '#fff' : '#2b1406');

export function heatWord(km) {
  if (km === 0) return { icon: '🔥', text: 'Voisin direct !' };
  if (km < 300) return { icon: '🔥', text: 'Brûlant' };
  if (km < 800) return { icon: '🥵', text: 'Très chaud' };
  if (km < 1600) return { icon: '☀️', text: 'Chaud' };
  if (km < 3000) return { icon: '🌤️', text: 'Tiède' };
  if (km < 6000) return { icon: '🌥️', text: 'Frais' };
  return { icon: '🥶', text: 'Glacial' };
}

/** Carré coloré pour partager une partie sans rien dévoiler. */
export function heatSquare(km) {
  if (km < 500) return '🟥';
  if (km < 1500) return '🟧';
  if (km < 3500) return '🟨';
  return '⬜';
}

export function fmtKm(km) {
  return `${Math.round(km).toLocaleString('fr-FR')} km`;
}

export const CONTINENT_NAMES = {
  world: { fr: 'Monde entier', en: 'Whole world', icon: '🌍' },
  europe: { fr: 'Europe', en: 'Europe', icon: '🏰' },
  africa: { fr: 'Afrique', en: 'Africa', icon: '🦁' },
  asia: { fr: 'Asie', en: 'Asia', icon: '🏯' },
  americas: { fr: 'Amériques', en: 'Americas', icon: '🌎' },
  oceania: { fr: 'Océanie', en: 'Oceania', icon: '🏝️' },
  antarctic: { fr: 'Antarctique', en: 'Antarctica', icon: '🧊' },
};

export const COMPASS_FR = { N: 'nord', NE: 'nord-est', E: 'est', SE: 'sud-est', S: 'sud', SO: 'sud-ouest', O: 'ouest', NO: 'nord-ouest' };
export const COMPASS_ARROWS = { N: '⬆️', NE: '↗️', E: '➡️', SE: '↘️', S: '⬇️', SO: '↙️', O: '⬅️', NO: '↖️' };
