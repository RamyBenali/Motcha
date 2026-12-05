// Génère les données du jeu Globe à partir de deux sources libres :
//   - world-atlas (Natural Earth, échelle 1:50 000 000) pour les frontières ;
//   - world-countries (noms, traductions, voisins, superficie, drapeau).
//
// Sorties :
//   public/data/globe-topo.json       la carte (TopoJSON), chaque forme repérée par son code pays
//   public/data/globe-countries.json  ce dont l'interface a besoin : noms, alias, drapeau…
//   data/globe.json                   ce dont le serveur a besoin : points des frontières, voisins, niveaux
//
// Usage : npm run build:globe
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { feature } = require('topojson-client');
const topo = structuredClone(require('world-atlas/countries-50m.json'));
const countries = require('world-countries');

const byNum = new Map(countries.map((c) => [c.ccn3, c]));
const byCode = new Map(countries.map((c) => [c.cca3, c]));

// Formes de la carte sans code ISO : rattachées au pays dont elles dépendent.
const SHAPE_CODES = { Kosovo: 'UNK', 'N. Cyprus': 'CYP', Somaliland: 'SOM' };

// ───────────── noms affichés ─────────────

const FR_NAMES = {
  COD: 'République démocratique du Congo',
  COG: 'Congo',
  PLW: 'Palaos',
  VAT: 'Vatican',
  CZE: 'Tchéquie',
  USA: 'États-Unis',
  GBR: 'Royaume-Uni',
  KOR: 'Corée du Sud',
  PRK: 'Corée du Nord',
  MKD: 'Macédoine du Nord',
  SWZ: 'Eswatini',
  TLS: 'Timor oriental',
  UNK: 'Kosovo',
  PSE: 'Palestine',
  FSM: 'Micronésie',
  MMR: 'Birmanie',
  CPV: 'Cap-Vert',
  SGS: 'Géorgie du Sud',
  ATF: 'Terres australes françaises',
  SHN: 'Sainte-Hélène',
  IOT: 'Territoire britannique de l’océan Indien',
  UMI: 'Îles mineures des États-Unis',
  ALA: 'Îles Åland',
  VNM: 'Vietnam',
  ESH: 'Sahara occidental',
  SAU: 'Arabie saoudite',
  NGA: 'Nigeria',
  SUR: 'Suriname',
  SXM: 'Sint Maarten',
};
const EN_NAMES = {
  COD: 'DR Congo',
  COG: 'Republic of the Congo',
  CZE: 'Czechia',
  UNK: 'Kosovo',
  SHN: 'Saint Helena',
  UMI: 'US Minor Outlying Islands',
  ATF: 'French Southern Lands',
  TUR: 'Turkey',
};

// Autres façons courantes d'écrire un pays (en plus des noms officiels et variantes de la source).
const ALIASES = {
  USA: ['etats unis', 'etats unis d amerique', 'usa', 'us', 'amerique', 'america', 'united states of america', 'etats-unis', 'etat unis', 'u s a', 'u s'],
  GBR: ['angleterre', 'england', 'grande bretagne', 'great britain', 'uk', 'royaume uni', 'ecosse', 'scotland', 'pays de galles', 'wales', 'britain', 'u k', 'royaume uni de grande bretagne', 'irlande du nord', 'northern ireland'],
  NLD: ['hollande', 'holland', 'netherlands', 'pays bas'],
  COD: ['rdc', 'drc', 'congo kinshasa', 'zaire', 'republique democratique du congo', 'democratic republic of the congo', 'congo rdc', 'congo democratique', 'republic democratique du congo', 'rd congo'],
  COG: ['congo brazzaville', 'republique du congo', 'republic of congo'],
  MMR: ['birmanie', 'burma', 'myanmar'],
  CIV: ['cote d ivoire', 'ivory coast', 'cote divoire'],
  CZE: ['tchequie', 'republique tcheque', 'czech republic', 'czechia', 'tcheque'],
  SVK: ['slovaquie', 'slovakia'],
  KOR: ['coree du sud', 'south korea', 'coree', 'korea'],
  PRK: ['coree du nord', 'north korea'],
  ARE: ['emirats arabes unis', 'emirats', 'eau', 'uae', 'united arab emirates', 'dubai', 'emirats arabes', 'emirat', 'emirats arabe unis'],
  MKD: ['macedoine', 'macedoine du nord', 'macedonia', 'north macedonia'],
  SWZ: ['swaziland', 'eswatini', 'swazilande'],
  TLS: ['timor oriental', 'timor leste', 'east timor'],
  CPV: ['cap vert', 'cabo verde', 'cape verde', 'iles du cap vert'],
  VAT: ['vatican', 'saint siege', 'holy see', 'cite du vatican', 'vatican city'],
  PSE: ['palestine', 'gaza', 'cisjordanie'],
  TWN: ['taiwan', 'formose', 'taipei', 'republique de chine', 'chinese taipei'],
  UNK: ['kosovo'],
  BLR: ['bielorussie', 'belarus', 'belorussie', 'bylorussie', 'byelorussia'],
  MDA: ['moldavie', 'moldova', 'moldovie'],
  KGZ: ['kirghizistan', 'kirghizstan', 'kyrgyzstan'],
  TUR: ['turquie', 'turkey', 'turkiye', 'turkije'],
  RUS: ['russie', 'russia', 'federation de russie'],
  BIH: ['bosnie', 'bosnie herzegovine', 'bosnia'],
  DOM: ['republique dominicaine', 'dominican republic'],
  CAF: ['centrafrique', 'republique centrafricaine', 'rca', 'car'],
  GNQ: ['guinee equatoriale', 'equatorial guinea'],
  PNG: ['papouasie', 'papouasie nouvelle guinee', 'papua new guinea', 'png'],
  NZL: ['nouvelle zelande', 'new zealand', 'nz', 'nouvelle zeland'],
  ZAF: ['afrique du sud', 'south africa', 'rsa', 'afrique sud'],
  SSD: ['soudan du sud', 'south sudan', 'sud soudan'],
  DEU: ['allemagne', 'germany', 'rfa', 'deutschland', 'allemagne federale'],
  CHE: ['suisse', 'switzerland', 'confederation helvetique', 'helvetie'],
  AUT: ['autriche', 'austria'],
  GRC: ['grece', 'greece'],
  IRN: ['iran', 'perse', 'persia', 'republique islamique d iran'],
  LAO: ['laos'],
  VNM: ['vietnam', 'viet nam'],
  SYR: ['syrie', 'syria'],
  BOL: ['bolivie', 'bolivia'],
  VEN: ['venezuela'],
  TZA: ['tanzanie', 'tanzania'],
  LBY: ['libye', 'libya'],
  GMB: ['gambie', 'gambia'],
  BHS: ['bahamas', 'iles bahamas'],
  FRO: ['feroe', 'iles feroe', 'faroe islands', 'faroe'],
  GRL: ['groenland', 'greenland'],
  ESH: ['sahara occidental', 'western sahara'],
  KNA: ['saint kitts', 'saint christophe et nieves', 'saint kitts and nevis'],
  VCT: ['saint vincent', 'saint vincent et les grenadines'],
  STP: ['sao tome', 'sao tome et principe'],
  ATG: ['antigua', 'antigua et barbuda'],
  TTO: ['trinite', 'trinite et tobago', 'trinidad', 'trinidad et tobago', 'trinidad and tobago'],
  IRL: ['irlande', 'ireland', 'eire'],
  SAU: ['arabie saoudite', 'saudi arabia', 'arabie', 'arabie seoudite', 'arabie saudite', 'ksa'],
  FSM: ['micronesie', 'micronesia'],
  MHL: ['iles marshall', 'marshall islands', 'marshall'],
  SLB: ['iles salomon', 'solomon islands', 'salomon'],
  KAZ: ['kazakstan', 'kazakhstan'],
  BHR: ['bahrein', 'bahrain'],
  QAT: ['katar', 'qatar'],
  UZB: ['uzbekistan', 'ouzbekistan'],
  TJK: ['tadjikistan', 'tajikistan', 'tadzhikistan'],
  TKM: ['turkmenistan', 'turkmenie'],
  AZE: ['azerbaidjan', 'azerbaijan', 'azerbaidzhan'],
  LKA: ['ceylan', 'ceylon', 'sri lanka', 'srilanka'],
  THA: ['siam', 'thailande', 'thailand'],
  PHL: ['philippines', 'phillipines', 'filipinas'],
  IDN: ['indonesie', 'indonesia'],
  BFA: ['haute volta', 'upper volta'],
  BEN: ['dahomey'],
  ZWE: ['rhodesie', 'rhodesia'],
  CHN: ['prc', 'republique populaire de chine', 'china'],
  KHM: ['kampuchea', 'cambodia'],
  BRN: ['brunei darussalam'],
  MYS: ['malaysie', 'malaisie'],
  WSM: ['samoa occidentale', 'western samoa'],
  VUT: ['nouvelles hebrides', 'new hebrides'],
  BWA: ['bechuanaland'],
  LSO: ['basutoland'],
  MWI: ['nyassaland', 'nyasaland'],
  GUY: ['guyane britannique', 'british guiana'],
  SUR: ['suriname', 'surinam', 'guyane hollandaise'],
  BLZ: ['honduras britannique', 'british honduras'],
  ETH: ['abyssinie', 'abyssinia'],
  MUS: ['ile maurice', 'mauritius', 'maurice'],
  ROU: ['rumania', 'roumanie'],
  HRV: ['croatia'],
  BTN: ['bhutan', 'butan'],
  MNG: ['mongolie exterieure'],
  NGA: ['nigeria', 'nigéria'],
  MAR: ['morocco'],
  DNK: ['denmark'],
  NPL: ['nepal'],
  ALA: ['iles aland', 'aland', 'aland islands'],
  SXM: ['sint maarten', 'saint martin neerlandais'],
  MAF: ['saint martin francais'],
  GEO: ['georgie', 'georgia'],
  SYC: ['seychelle'],
  COM: ['comore'],
  MDV: ['maldive', 'iles maldives'],
  FJI: ['fiji', 'fidji'],
  HKG: ['hongkong'],
  MAC: ['macau', 'macao'],
  GNB: ['guinee bissau', 'guinea bissau', 'guinee portugaise'],
  SLV: ['salvador', 'el salvador'],
  DMA: ['dominique', 'commonwealth de la dominique'],
  LCA: ['sainte lucie', 'saint lucia', 'st lucia', 'sainte lucie', 'saint lucie', 'ste lucie'],
  GRD: ['grenade', 'grenada'],
  PLW: ['palau', 'palaos'],
  NRU: ['nauru'],
  KIR: ['kiribati'],
  MRT: ['mauritanie'],
  SDN: ['soudan'],
};

// Pays connus malgré leur petite taille : ils restent dans le niveau « normal ».
const FAMOUS_SMALL = new Set(['LUX', 'CYP', 'SGP', 'MLT', 'QAT', 'KWT', 'LBN', 'BHR', 'TTO', 'JAM', 'MUS', 'BRN', 'PSE', 'UNK', 'MNE']);

const CONTINENTS = {
  Europe: ['europe', 'Europe'],
  Africa: ['africa', 'Afrique'],
  Asia: ['asia', 'Asie'],
  Oceania: ['oceania', 'Océanie'],
  Americas: ['americas', 'Amériques'],
  Antarctic: ['antarctic', 'Antarctique'],
};
const SUBREGIONS_FR = {
  'North America': 'Amérique du Nord',
  'South America': 'Amérique du Sud',
  'Central America': 'Amérique centrale',
  Caribbean: 'Caraïbes',
};

/** minuscules, sans accent ni ponctuation, espaces simples. */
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

// ───────────── formes de la carte ─────────────

const geometries = topo.objects.countries.geometries;
const shapes = new Map(); // code → [features]
for (const g of geometries) {
  const c = g.id ? byNum.get(g.id) : byCode.get(SHAPE_CODES[g.properties?.name]);
  g.id = c ? c.cca3 : null;
  delete g.properties;
  if (!g.id) continue;
  if (!shapes.has(g.id)) shapes.set(g.id, []);
}
const geo = feature(topo, topo.objects.countries);
for (const f of geo.features) if (f.id) shapes.get(f.id).push(f);

// Ces pays ont, dans la carte, des départements ou provinces d'outre-mer (Guyane, Antilles, Réunion…).
// Pour les distances, on ne garde que la partie européenne : sinon le Brésil serait « voisin » de la France.
const MAINLAND_ONLY = new Set(['FRA', 'NLD']);
const MAINLAND_KM = 2500;

function km([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Points répartis le long des frontières d'un pays, pour mesurer les distances.
 * Les grands pays en reçoivent davantage (jusqu'à 1 000) pour que leurs côtes restent précises.
 */
function samplePoints(features, code, latlng) {
  const all = [];
  const center = [latlng[1], latlng[0]];
  for (const f of features) {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const poly of polys) {
      if (MAINLAND_ONLY.has(code) && km(poly[0][0], center) > MAINLAND_KM) continue;
      for (const ring of poly) for (const pt of ring) all.push(pt);
    }
  }
  const max = Math.max(360, Math.min(1000, Math.round(all.length / 3)));
  if (all.length <= max) return all.map(([x, y]) => [round(x), round(y)]);
  const step = all.length / max;
  const out = [];
  for (let i = 0; i < max; i++) {
    const [x, y] = all[Math.floor(i * step)];
    out.push([round(x), round(y)]);
  }
  return out;
}
const round = (v) => Math.round(v * 100) / 100;

// ───────────── tableaux de sortie ─────────────

const client = [];
const server = {};
const aliasOwner = new Map(); // alias → code
const conflicts = [];

const ranked = [...countries].filter((c) => c.independent).sort((a, b) => b.area - a.area);
const areaRank = new Map(ranked.map((c, i) => [c.cca3, i + 1]));

for (const c of countries) {
  const hasShape = shapes.has(c.cca3);
  if (!hasShape && !c.latlng?.length) continue;
  const code = c.cca3;
  const fr = FR_NAMES[code] ?? c.translations.fra.common;
  const en = EN_NAMES[code] ?? c.name.common;
  const [continent, continentFr] = CONTINENTS[c.region] ?? ['other', c.region];
  const region = SUBREGIONS_FR[c.subregion] ?? continentFr;
  // Niveau : 1 facile (grands pays), 2 normal, 3 difficile (tous les États), 0 = jamais à trouver.
  let tier = 0;
  if ((c.independent || code === 'UNK' || code === 'PSE' || code === 'TWN') && continent !== 'antarctic') {
    tier = c.area >= 300_000 ? 1 : c.area >= 10_000 || FAMOUS_SMALL.has(code) ? 2 : 3;
  }

  const names = new Set([fr, en, c.name.official, c.translations.fra.official, ...(ALIASES[code] ?? [])]);
  for (const alt of c.altSpellings ?? []) if (alt.length >= 4) names.add(alt);
  const aliases = new Set();
  for (const n of names) {
    const a = normalizeName(n);
    if (!a) continue;
    const owner = aliasOwner.get(a);
    if (owner && owner !== code) {
      conflicts.push(`${a} : ${owner} / ${code}`);
      continue;
    }
    aliasOwner.set(a, code);
    aliases.add(a);
  }

  client.push({
    c: code,
    fr,
    en,
    a: [...aliases],
    f: c.flag,
    k: continent,
    r: region,
    ll: [round(c.latlng[0]), round(c.latlng[1])],
    cap: c.capital?.[0] ?? '',
    km2: Math.round(c.area),
    rk: areaRank.get(code) ?? null,
    nb: (c.borders ?? []).length,
    land: !!c.landlocked,
    t: tier,
    s: hasShape ? 1 : 0, // 0 = pas de forme sur la carte : affiché comme un point
  });
  server[code] = {
    fr,
    en,
    k: continent,
    r: region,
    t: tier,
    ll: c.latlng,
    b: (c.borders ?? []).filter((b) => byCode.has(b)),
    p: hasShape ? samplePoints(shapes.get(code), code, c.latlng) : [[round(c.latlng[1]), round(c.latlng[0])]],
  };
}
client.sort((a, b) => a.fr.localeCompare(b.fr, 'fr'));

mkdirSync(path.join(root, 'public', 'data'), { recursive: true });
writeFileSync(path.join(root, 'public', 'data', 'globe-topo.json'), JSON.stringify(topo));
writeFileSync(path.join(root, 'public', 'data', 'globe-countries.json'), JSON.stringify(client));
writeFileSync(path.join(root, 'data', 'globe.json'), JSON.stringify(server));

const tiers = [0, 1, 2, 3].map((t) => client.filter((c) => c.t === t).length);
console.log(`[globe] ${client.length} pays · ${shapes.size} formes · niveaux facile ${tiers[1]}, normal ${tiers[2]}, difficile ${tiers[3]}, jamais ${tiers[0]}`);
if (conflicts.length) console.log(`[globe] ${conflicts.length} alias ambigus ignorés : ${conflicts.join(' · ')}`);

// ───────────── capitales (jeu Capitales) ─────────────
// Source relue à la main : data/src/capitals.json, un objet par pays { c, fr, en, a, lat, lon }.

const capitalsSrc = path.join(root, 'data', 'src', 'capitals.json');
if (existsSync(capitalsSrc)) {
  const list = JSON.parse(readFileSync(capitalsSrc, 'utf8'));
  const known = new Set(client.map((c) => c.c));
  const serverCaps = {};
  const clientCaps = [];
  const owner = new Map();
  const skipped = [];
  for (const cap of list) {
    if (!known.has(cap.c) || !Number.isFinite(cap.lat) || !Number.isFinite(cap.lon)) {
      skipped.push(cap.c);
      continue;
    }
    const aliases = new Set();
    for (const n of [cap.fr, cap.en, ...(cap.a ?? [])]) {
      const a = normalizeName(n);
      if (!a || (owner.has(a) && owner.get(a) !== cap.c)) continue;
      owner.set(a, cap.c);
      aliases.add(a);
    }
    serverCaps[cap.c] = { fr: cap.fr, en: cap.en, lat: cap.lat, lon: cap.lon };
    clientCaps.push({ c: cap.c, fr: cap.fr, en: cap.en, a: [...aliases], lat: round(cap.lat), lon: round(cap.lon) });
  }
  clientCaps.sort((a, b) => a.fr.localeCompare(b.fr, 'fr'));
  writeFileSync(path.join(root, 'data', 'capitals.json'), JSON.stringify(serverCaps));
  writeFileSync(path.join(root, 'public', 'data', 'capitals.json'), JSON.stringify(clientCaps));
  console.log(`[globe] ${clientCaps.length} capitales${skipped.length ? ` · ignorées : ${skipped.join(', ')}` : ''}`);
}
