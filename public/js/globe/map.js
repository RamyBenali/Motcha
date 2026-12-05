// Le globe (ou le planisphère) dessiné sur un canvas : rotation au doigt, zoom, couleurs, repères.
import { heatColor } from './data.js';

const d3 = () => window.d3;
const MIN_K = 1;
const MAX_K = 14;
const SMALL_KM2 = 4000; // en dessous, un pays coloré est aussi marqué d'un point (sinon on ne le voit pas)

// Les couleurs du thème sont lues une fois, puis seulement quand le thème change (lire le style à chaque image coûte cher).
let palette = null;
new MutationObserver(() => {
  palette = null;
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-cb'] });

function cssVar(name, fallback) {
  if (!palette) palette = new Map();
  if (!palette.has(name)) palette.set(name, getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback);
  return palette.get(name);
}

const GRATICULE = { type: 'MultiLineString', coordinates: [] };
const SPHERE = { type: 'Sphere' };

/** Point d'arrivée en partant de [lon, lat] dans la direction `deg` (0 = nord) sur `km` kilomètres. */
function destination([lon, lat], deg, km) {
  const R = 6371;
  const toRad = Math.PI / 180;
  const b = deg * toRad;
  const d = km / R;
  const p1 = lat * toRad;
  const l1 = lon * toRad;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [((l2 / toRad + 540) % 360) - 180, p2 / toRad];
}

export class GlobeMap {
  /**
   * data : { features, byCode } (voir data.js)
   * options.onClick({ lon, lat, code }) : clic (sans glisser) sur la carte
   */
  constructor(data, { onClick = null, view = 'globe' } = {}) {
    this.data = data;
    this.onClick = onClick;
    this.view = view;
    this.rotate = [-10, -25]; // [λ, φ] : centre affiché = (−λ, −φ)
    this.k = 1;
    this.flatY = 0;
    this.colors = new Map(); // code → couleur
    this.found = null; // code trouvé (en vert)
    this.pulse = null; // { code, until } : dernière proposition
    this.labels = []; // [{ code, text }]
    this.arrow = null; // { code, deg } ou { from: [lon, lat], deg }
    this.dots = []; // capitales : { lon, lat, color, text, found }
    this.pings = []; // { lon, lat, color, text, until }
    this.anim = null;
    this.frame = 0;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'globe-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Carte du monde');
    this.g = this.canvas.getContext('2d');
    this.el = this.canvas;
    this.canvas.__map = this; // pour mesurer les performances depuis la console

    this.pointers = new Map();
    this.bindPointer();
    new ResizeObserver(() => this.resize()).observe(this.canvas);
  }

  // ───────────── taille et projection ─────────────

  resize() {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.g.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.draw();
  }

  projection() {
    const geo = d3();
    const { w, h, k } = this;
    if (this.view === 'flat') {
      const base = Math.min(w / 5.6, h / 3);
      return geo
        .geoNaturalEarth1()
        .rotate([this.rotate[0], 0])
        .scale(base * k)
        .translate([w / 2, h / 2 + this.flatY * k]);
    }
    const base = (Math.min(w, h) / 2) * 0.92;
    // Pendant un mouvement, pas de rééchantillonnage des traits : c'est invisible et bien plus rapide.
    return geo
      .geoOrthographic()
      .rotate(this.rotate)
      .scale(base * k)
      .translate([w / 2, h / 2])
      .clipAngle(90)
      .precision(this.moving ? 0 : 0.7);
  }

  setView(view) {
    this.view = view;
    this.flatY = 0;
    this.k = 1;
    this.draw();
  }

  // ───────────── dessin ─────────────

  /** Le globe bouge (doigt, molette, animation) : on dessine en version allégée, puis en détail à l'arrêt. */
  touchMotion() {
    this.moving = true;
    clearTimeout(this.motionTimer);
    this.motionTimer = setTimeout(() => {
      this.moving = false;
      this.draw();
    }, 140);
  }

  /** Niveau de détail adapté au zoom (un cran plus léger pendant un mouvement). */
  level() {
    const levels = this.data.levels;
    // À plat, tout le monde est visible d'un coup : on reste plus léger.
    let i = this.view === 'flat' ? (this.k < 3 ? 0 : this.k < 7 ? 1 : 2) : this.k < 2.2 ? 0 : this.k < 5 ? 1 : 2;
    if (this.moving && i > 0) i--;
    return levels[i];
  }

  /**
   * Fonction qui dit si un objet (avec son cercle englobant) peut apparaître à l'écran :
   * sur le globe, ni de l'autre côté de la Terre, ni hors du cadre quand on zoome.
   */
  visibility(proj) {
    if (this.view === 'flat') return () => true;
    const center = proj.invert([this.w / 2, this.h / 2]);
    if (!center || !Number.isFinite(center[0])) return () => true;
    const reach = Math.min(Math.PI / 2, Math.asin(Math.min(1, Math.hypot(this.w, this.h) / 2 / proj.scale())));
    const distance = d3().geoDistance;
    return (o) => distance(center, o.bc) - o.br < reach + 0.02;
  }

  draw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  paint() {
    if (!this.w || !window.d3) return;
    const geo = d3();
    const g = this.g;
    const now = performance.now();
    const proj = this.projection();
    const path = geo.geoPath(proj, g);
    const ocean = cssVar('--globe-ocean', '#16133a');
    const oceanEdge = cssVar('--globe-ocean-edge', '#0b0a22');
    const land = cssVar('--globe-land', '#3b3672');
    const border = cssVar('--globe-border', 'rgba(255,255,255,.18)');
    const grid = cssVar('--globe-grid', 'rgba(255,255,255,.06)');
    const okColor = cssVar('--ok', '#b8f32b');

    g.clearRect(0, 0, this.w, this.h);

    // Océan
    g.beginPath();
    path(SPHERE);
    if (this.view === 'globe') {
      const [cx, cy] = proj.translate();
      const r = proj.scale();
      const grad = g.createRadialGradient(cx - r * 0.35, cy - r * 0.35, r * 0.1, cx, cy, r);
      grad.addColorStop(0, ocean);
      grad.addColorStop(1, oceanEdge);
      g.fillStyle = grad;
    } else {
      g.fillStyle = ocean;
    }
    g.fill();

    // Quadrillage
    if (!GRATICULE.coordinates.length) GRATICULE.coordinates = geo.geoGraticule10().coordinates;
    g.beginPath();
    path(GRATICULE);
    g.strokeStyle = grid;
    g.lineWidth = 1;
    g.stroke();

    // Pays : seulement ceux qui peuvent être visibles, regroupés par couleur (un remplissage par couleur).
    const pulseOn = this.pulse && now < this.pulse.until;
    const lvl = this.level();
    const seen = this.visibility(proj);
    const groups = new Map();
    for (const f of lvl.features) {
      if (!seen(f)) continue;
      const color = (f.id === this.found ? okColor : this.colors.get(f.id)) ?? land;
      if (!groups.has(color)) groups.set(color, []);
      groups.get(color).push(f);
    }
    for (const [color, list] of groups) {
      g.beginPath();
      for (const f of list) path(f);
      g.fillStyle = color;
      g.fill();
    }
    // Frontières : chaque trait une seule fois (et pas deux, une par pays voisin).
    g.beginPath();
    for (const line of lvl.lines) if (seen(line)) path(line);
    g.strokeStyle = border;
    g.lineWidth = 0.6;
    g.stroke();

    // Contour épais du pays trouvé et de la dernière proposition
    const outline = (code, color, width) => {
      const list = lvl.byCode.get(code);
      if (!list) return;
      g.beginPath();
      for (const f of list) path(f);
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
    };
    if (this.found) outline(this.found, '#fff', 2);
    if (pulseOn && this.pulse.code !== this.found) {
      const t = (this.pulse.until - now) / 1600;
      outline(this.pulse.code, `rgba(255,255,255,${0.35 + 0.65 * Math.abs(Math.sin(t * Math.PI * 3))})`, 2.2);
    }

    // Petits pays (ou sans forme) : un point bien visible
    const center = proj.invert ? proj.invert([this.w / 2, this.h / 2]) : null;
    const visible = (lonlat) => this.view === 'flat' || (center && geo.geoDistance(lonlat, center) < Math.PI / 2 - 0.02);
    for (const [code, color] of this.colors) {
      const c = this.data.byCode.get(code);
      if (!c || (c.s && c.km2 > SMALL_KM2)) continue;
      const pt = [c.ll[1], c.ll[0]];
      if (!visible(pt)) continue;
      const [x, y] = proj(pt);
      g.beginPath();
      g.arc(x, y, 4.5, 0, Math.PI * 2);
      g.fillStyle = code === this.found ? okColor : color;
      g.fill();
      g.lineWidth = 1.5;
      g.strokeStyle = '#fff';
      g.stroke();
    }

    // Capitales proposées : des points colorés, et leur nom
    for (const dot of this.dots) {
      if (!visible([dot.lon, dot.lat])) continue;
      const [x, y] = proj([dot.lon, dot.lat]);
      g.beginPath();
      g.arc(x, y, dot.found ? 9 : 7, 0, Math.PI * 2);
      g.fillStyle = dot.found ? okColor : dot.color;
      g.fill();
      g.lineWidth = 2.5;
      g.strokeStyle = '#fff';
      g.stroke();
    }

    // Flèche de la boussole
    if (this.arrow) {
      const c = this.arrow.from ? { center: this.arrow.from } : this.data.byCode.get(this.arrow.code);
      if (c) {
        const start = c.center;
        const line = { type: 'LineString', coordinates: [start, destination(start, this.arrow.deg, 1200), destination(start, this.arrow.deg, 2400)] };
        g.beginPath();
        path(line);
        g.setLineDash([7, 6]);
        g.strokeStyle = cssVar('--gold', '#ffd33d');
        g.lineWidth = 3;
        g.stroke();
        g.setLineDash([]);
        const tip = destination(start, this.arrow.deg, 2400);
        const before = destination(start, this.arrow.deg, 2200);
        if (visible(tip) && visible(before)) {
          const [x1, y1] = proj(before);
          const [x2, y2] = proj(tip);
          const a = Math.atan2(y2 - y1, x2 - x1);
          g.beginPath();
          g.moveTo(x2, y2);
          g.lineTo(x2 - 14 * Math.cos(a - 0.45), y2 - 14 * Math.sin(a - 0.45));
          g.lineTo(x2 - 14 * Math.cos(a + 0.45), y2 - 14 * Math.sin(a + 0.45));
          g.closePath();
          g.fillStyle = cssVar('--gold', '#ffd33d');
          g.fill();
        }
      }
    }

    // Noms des pays déjà proposés
    g.font = '700 12px Bricolage, system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const { code, text, at } of this.labels) {
      const pos = at ?? this.data.byCode.get(code)?.center;
      if (!pos || !visible(pos)) continue;
      const [x, y0] = proj(pos);
      const y = at ? y0 - 16 : y0; // au-dessus du point d'une capitale
      g.lineWidth = 3.5;
      g.strokeStyle = 'rgba(10,8,30,.85)';
      g.strokeText(text, x, y);
      g.fillStyle = '#fff';
      g.fillText(text, x, y);
    }

    // Repères posés par les joueurs
    this.pings = this.pings.filter((p) => p.until > now);
    for (const p of this.pings) {
      if (!visible([p.lon, p.lat])) continue;
      const [x, y] = proj([p.lon, p.lat]);
      const t = 1 - (p.until - now) / 3500;
      for (const off of [0, 0.5]) {
        const tt = (t * 2 + off) % 1;
        g.beginPath();
        g.arc(x, y, 6 + tt * 26, 0, Math.PI * 2);
        g.strokeStyle = p.color;
        g.globalAlpha = 1 - tt;
        g.lineWidth = 3;
        g.stroke();
      }
      g.globalAlpha = 1;
      g.font = '20px system-ui, sans-serif';
      g.fillText(p.text, x, y - 22);
      g.font = '700 12px Bricolage, system-ui, sans-serif';
    }

    // Halo autour du globe
    if (this.view === 'globe') {
      g.beginPath();
      path(SPHERE);
      g.strokeStyle = cssVar('--globe-rim', 'rgba(123,92,255,.55)');
      g.lineWidth = 2;
      g.stroke();
    }

    // Animations en cours (repères, pulsation) : on continue ; une animation de déplacement a sa propre boucle.
    if ((pulseOn || this.pings.length) && !this.anim) this.draw();
  }

  // ───────────── contenu ─────────────

  setColors(colors, found = null) {
    this.colors = colors;
    this.found = found;
    this.draw();
  }

  setLabels(labels) {
    this.labels = labels;
    this.draw();
  }

  setArrow(arrow) {
    this.arrow = arrow;
    this.draw();
  }

  setDots(dots) {
    this.dots = dots;
    this.draw();
  }

  /** Amène un point au centre avec le zoom donné (capitales). */
  flyToPoint([lon, lat], k = 3) {
    this.animateTo([-lon, -lat], this.view === 'flat' ? Math.max(1, k * 0.8) : k);
  }

  pulseCountry(code) {
    this.pulse = { code, until: performance.now() + 1600 };
    this.draw();
  }

  addPing(lon, lat, color, text) {
    this.pings.push({ lon, lat, color, text, until: performance.now() + 3500 });
    if (this.pings.length > 12) this.pings.shift();
    this.draw();
  }

  /** Amène un pays au centre, en zoomant à sa mesure. */
  flyTo(code, { zoom = true } = {}) {
    const c = this.data.byCode.get(code);
    if (!c) return;
    const geo = d3();
    let k = this.k;
    if (zoom) {
      const area = c.features.length ? Math.max(1e-6, c.features.reduce((s, f) => s + Math.min(geo.geoArea(f), 1), 0)) : 1e-5;
      // Un grand pays (Russie, Canada) : vue large ; un petit : zoom fort.
      k = Math.max(MIN_K, Math.min(6, 0.3 / Math.sqrt(area)));
      if (this.view === 'flat') k = Math.max(1, k * 0.8);
    }
    this.animateTo([-c.center[0], -c.center[1]], k);
  }

  animateTo(rotate, k) {
    const geo = d3();
    const from = [-this.rotate[0], -this.rotate[1]];
    const to = [-rotate[0], -rotate[1]];
    const interp = geo.geoInterpolate(from, to);
    const k0 = this.k;
    const start = performance.now();
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 900;
    const flatY0 = this.flatY;
    // À plat : le décalage vertical qui amène le point au centre, calculé pour la taille réelle de la carte.
    let flatTarget = 0;
    if (this.view === 'flat' && this.w) {
      const saved = [this.rotate, this.k, this.flatY];
      this.rotate = [rotate[0], 0];
      this.k = k;
      this.flatY = 0;
      const pt = this.projection()(to);
      [this.rotate, this.k, this.flatY] = saved;
      if (pt) flatTarget = (this.h / 2 - pt[1]) / k;
    }
    const token = (this.animToken = (this.animToken ?? 0) + 1);
    this.anim = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const [lon, lat] = interp(e);
      this.rotate = [-lon, this.view === 'flat' ? 0 : Math.max(-85, Math.min(85, -lat))];
      this.k = k0 + (k - k0) * e;
      if (this.view === 'flat') this.flatY = flatY0 + (flatTarget - flatY0) * e;
      if (t >= 1) this.anim = null;
    };
    const step = (now) => {
      if (!this.anim || token !== this.animToken) return;
      this.anim(now);
      this.touchMotion();
      this.paint();
      if (this.anim) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  zoomBy(factor) {
    this.k = Math.max(MIN_K, Math.min(MAX_K, this.k * factor));
    this.touchMotion();
    this.draw();
  }

  reset() {
    this.anim = null;
    this.pointers.clear();
    this.animateTo([-10, -25], 1);
    this.flatY = 0;
  }

  // ───────────── gestes ─────────────

  bindPointer() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    let start = null;
    let pinch = null;

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.anim = null;
      if (this.pointers.size === 1) start = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
      if (this.pointers.size > 2) {
        // Une touche dont on n'a jamais vu la fin : on repart de ce seul doigt.
        this.pointers = new Map([[e.pointerId, { x: e.clientX, y: e.clientY }]]);
        pinch = null;
      }
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        pinch = d >= 1 ? { d, k: this.k } : null;
        start = null;
      }
    });

    c.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        if (!pinch) return;
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        this.k = Math.max(MIN_K, Math.min(MAX_K, (pinch.k * d) / pinch.d));
        this.touchMotion();
        this.draw();
        return;
      }
      if (start) start.moved += Math.abs(dx) + Math.abs(dy);
      this.touchMotion();
      const speed = this.view === 'flat' ? 0.4 / this.k : 0.32 / this.k;
      this.rotate = [this.rotate[0] + dx * speed, this.view === 'flat' ? 0 : Math.max(-85, Math.min(85, this.rotate[1] - dy * speed))];
      if (this.view === 'flat') this.flatY += dy / this.k;
      this.draw();
    });

    const end = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) pinch = null;
      if (start && e.type === 'pointerup' && start.moved < 6 && performance.now() - start.t < 500) this.click(e);
      if (this.pointers.size === 0) start = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('lostpointercapture', (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) pinch = null;
    });

    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.anim = null;
        this.zoomBy(Math.exp(-e.deltaY * 0.0015));
      },
      { passive: false },
    );
  }

  click(e) {
    if (!this.onClick) return;
    const rect = this.canvas.getBoundingClientRect();
    const proj = this.projection();
    const lonlat = proj.invert([e.clientX - rect.left, e.clientY - rect.top]);
    if (!lonlat || lonlat.some((v) => !Number.isFinite(v))) return;
    if (this.view === 'globe' && d3().geoDistance(lonlat, proj.invert([this.w / 2, this.h / 2])) > Math.PI / 2) return;
    let code = null;
    for (const f of this.data.features) {
      if (f.id && d3().geoContains(f, lonlat)) {
        code = f.id;
        break;
      }
    }
    this.onClick({ lon: lonlat[0], lat: lonlat[1], code });
  }
}

export { heatColor };
