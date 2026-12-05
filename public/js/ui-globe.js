// Écran du jeu Globe : la carte, la saisie des pays, la liste des propositions, les tours de jeu.
import { h, clear, avatarEl, icon, fmtClock, plural, copyText } from './dom.js';
import { S, serverNow, me, isHost, playerById, render, renderLater, actions, dailyKeyNow, untilNextDaily } from './core.js';
import { send } from './net.js';
import { prefs, savePrefs, stats, saveStats, refreshStats, countOnce, liveDailyStreak, dayBefore } from './store.js';
import { EMOTES } from './consts.js';
import { play, buzz } from './sfx.js';
import { toast, confetti } from './fx.js';
import { openModal, confirmModal, modalOpen } from './modal.js';
import { soundButton } from './parts.js';
import { mountChat, chatUnread, pushEvent } from './chat.js';
import { loadGlobe, search, exactMatch, nameOf, heatColor, heatInk, heatWord, heatSquare, fmtKm, CONTINENT_NAMES, COMPASS_FR, COMPASS_ARROWS } from './globe/data.js';
import { GlobeMap } from './globe/map.js';
import { segmented, field, optionRow } from './controls.js';

export const GLOBE_MODES = {
  duel: { icon: '⚔️', name: 'Duel', desc: 'Chacun son tour sur la même carte. Le premier qui trouve le pays gagne la manche.' },
  coop: { icon: '🤝', name: 'Coopération', desc: 'Toute l’équipe cherche ensemble, un pays chacun son tour. Bloqué ? Passe la main.' },
};

export const GLOBE_LEVELS = {
  easy: { name: 'Facile', desc: 'Les grands pays' },
  normal: { name: 'Normal', desc: 'Les pays connus' },
  hard: { name: 'Expert', desc: 'Tous les pays, même les micro-États' },
};

const ERRORS = {
  unknownCountry: 'Ce pays n’existe pas (ou pas encore sur la carte)',
  dupCountry: 'Ce pays a déjà été proposé',
  notYourTurn: 'Ce n’est pas ton tour',
  needGuess: 'Propose d’abord un pays : la boussole part de ta meilleure proposition',
  hintUsed: 'Cet indice a déjà été utilisé',
};

const HINTS = {
  continent: { icon: '🌍', name: 'Continent', cost: 'Révèle le continent' },
  compass: { icon: '🧭', name: 'Boussole', cost: 'Indique la direction depuis ta meilleure proposition' },
  letter: { icon: '🔤', name: 'Initiale', cost: 'Donne la première lettre' },
};
// Capitales : la direction est déjà donnée à chaque proposition ; la boussole devient le nombre de lettres.
const CAP_HINTS = {
  continent: HINTS.continent,
  length: { icon: '🔢', name: 'Longueur', cost: 'Donne le nombre de lettres de la capitale' },
  letter: { icon: '🔤', name: 'Initiale', cost: 'Donne la première lettre de la capitale' },
};

const G = {
  key: '',
  data: null,
  error: null,
  map: null,
  seen: 0, // propositions déjà annoncées
  chainSeen: 0,
  resultFor: '',
  count: null,
  lastTick: -1,
  turnSeen: '',
  suggestions: [],
  sel: 0,
  pending: false,
  modal: null,
  chatModal: null,
  showFactFor: '',
};

let root = null;
let titleEl;
let subEl;
let timerEl;
let scoreEl;
let mapBox;
let overlayEl;
let countEl;
let inputEl;
let suggEl;
let formEl;
let turnEl;
let heatEl;
let hintsEl;
let actsEl;
let listEl;
let chainEl;
let sideSlot;
let viewBtn;

const lang = () => prefs.lang;
/** Jeu Capitales : même écran, mais ce qu'on cherche et propose, ce sont les capitales. */
const capMode = () => (S.room?.game ?? prefs.game) === 'capitals';
const country = (code) => G.data?.byCode.get(code);
const capitalOf = (code) => G.data?.capitals?.get(code);
const countryName = (code) => nameOf(country(code), lang());
/** Le nom de ce qu'on cherche : le pays, ou sa capitale. */
const cname = (code) => (capMode() ? nameOf(capitalOf(code), lang()) || countryName(code) : countryName(code));
const flagName = (code) => (capMode() ? `${cname(code)} ${country(code)?.f ?? ''}` : `${country(code)?.f ?? '🏳️'} ${cname(code)}`);
const DIR_DEG = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SO: 225, O: 270, NO: 315 };
const itemList = () => (capMode() ? G.data.capList : G.data.list);

// ───────────────────────── construction ─────────────────────────

function build() {
  titleEl = h('b');
  subEl = h('small');
  timerEl = h('div.g-timer', { role: 'timer' });
  scoreEl = h('div.g-score');
  countEl = h('div.g-count', { hidden: true, 'aria-hidden': 'true' });
  overlayEl = h('div.gl-overlay', h('div.gl-loading', h('span.gl-spin'), h('span', 'Chargement de la carte…')));
  viewBtn = h('button.btn.icon.small.gl-ctl', { type: 'button', onclick: toggleView, title: 'Globe / planisphère', 'aria-label': 'Changer de vue' }, prefs.globeView === 'flat' ? '🌐' : '🗺️');
  mapBox = h(
    'div.gl-map',
    overlayEl,
    countEl,
    h(
      'div.gl-ctls',
      h('button.btn.icon.small.gl-ctl', { type: 'button', onclick: () => G.map?.zoomBy(1.6), 'aria-label': 'Zoomer' }, '+'),
      h('button.btn.icon.small.gl-ctl', { type: 'button', onclick: () => G.map?.zoomBy(1 / 1.6), 'aria-label': 'Dézoomer' }, '−'),
      h('button.btn.icon.small.gl-ctl', { type: 'button', onclick: recenter, title: 'Recentrer', 'aria-label': 'Recentrer' }, '🎯'),
      viewBtn,
    ),
  );

  inputEl = h('input.input.gl-input', {
    type: 'text',
    autocomplete: 'off',
    autocapitalize: 'words',
    spellcheck: false,
    enterKeyHint: 'go',
    placeholder: 'Tape un pays (français ou anglais)…',
    'aria-label': 'Nom du pays',
    'aria-autocomplete': 'list',
    role: 'combobox',
    'aria-controls': 'gl-sugg',
    autocorrect: 'off',
    oninput: refreshSuggestions,
    onkeydown: onInputKey,
    onblur: () => setTimeout(() => clear(suggEl), 150),
    onfocus: refreshSuggestions,
  });
  suggEl = h('ul.gl-sugg', { role: 'listbox', id: 'gl-sugg', 'aria-label': 'Pays proposés' });
  formEl = h(
    'form.gl-form',
    {
      onsubmit: (e) => {
        e.preventDefault();
        submitGuess();
      },
    },
    h('div.gl-field', suggEl, inputEl),
    h('button.btn.primary.big', { type: 'submit' }, 'Valider'),
  );

  turnEl = h('div.gl-turn', { hidden: true });
  G.reopen = h('button.btn.violet.big.wide', { type: 'button', hidden: true, onclick: () => showResult() }, '📋 Voir le bilan');
  heatEl = h('div.gl-heat');
  hintsEl = h('div.gl-hints');
  actsEl = h('div.gl-acts');
  listEl = h('ol.gl-list');
  chainEl = h('div.gl-chain', { hidden: true });
  sideSlot = h('div.chat-slot');

  root = h(
    'section.screen.game.globe-screen',
    h(
      'header.g-top',
      h('button.btn.icon.ghost', { type: 'button', onclick: () => actions.confirmLeave(), 'aria-label': 'Quitter la partie', title: 'Quitter' }, icon('exit')),
      h('div.g-title', titleEl, subEl),
      timerEl,
      scoreEl,
      soundButton(),
      h('button.btn.icon.ghost.g-help', { type: 'button', onclick: openGlobeHowTo, 'aria-label': 'Comment jouer', title: 'Comment jouer' }, icon('help')),
    ),
    h(
      'div.gl-body',
      h('main.gl-main', turnEl, mapBox, formEl, G.reopen, hintsEl, actsEl),
      h('aside.gl-side', heatEl, chainEl, h('div.gl-list-head', h('h2', 'Propositions'), h('small.muted', 'du plus proche au plus loin')), listEl),
      h('aside.gl-chat', h('div.card-head', h('h2', 'Discussion')), sideSlot),
    ),
  );
}

function ensureData() {
  if (G.map || G.loadingStarted) return;
  G.loadingStarted = true;
  loadGlobe()
    .then((data) => {
      G.loadingStarted = false;
      G.data = data;
      G.map = new GlobeMap(data, { onClick: onMapClick, view: prefs.globeView });
      mapBox.prepend(G.map.el);
      overlayEl.hidden = true;
      G.key = '';
      G.quiet = true; // ce qui est déjà sur la carte n'est pas « nouveau » : pas de sons ni d'annonces
      render();
    })
    .catch(() => {
      G.loadingStarted = false;
      clear(overlayEl, h('div.gl-loading', h('span', '😕 La carte n’a pas pu être chargée.'), h('button.btn.small', { type: 'button', onclick: () => ensureData() }, 'Réessayer')));
    });
}

function toggleView() {
  prefs.globeView = prefs.globeView === 'flat' ? 'globe' : 'flat';
  savePrefs();
  viewBtn.textContent = prefs.globeView === 'flat' ? '🌐' : '🗺️';
  G.map?.setView(prefs.globeView);
  play('pop');
}

function recenter() {
  const r = S.room?.round;
  const best = r && [...r.guesses].filter((g) => g.c).sort((a, b) => a.d - b.d)[0];
  if (best) focusOn(best.c);
  else G.map?.reset();
}

// ───────────────────────── saisie ─────────────────────────

const guessedSet = () => new Set((S.room?.round?.guesses ?? []).map((g) => g.c).filter(Boolean));

function canGuess() {
  const room = S.room;
  const my = me();
  const r = room?.round;
  if (!r || !my || !G.data || room.phase !== 'playing' || my.status !== 'playing') return false;
  if (serverNow() < r.startedAt) return false;
  return room.solo || r.turn?.id === room.you;
}

function refreshSuggestions() {
  if (!G.data) return;
  const q = inputEl.value;
  G.suggestions = q.trim() ? search(G.data, q, lang(), guessedSet(), 6, itemList()) : [];
  G.sel = 0;
  G.picked = false;
  paintSuggestions();
}

function paintSuggestions() {
  inputEl.setAttribute('aria-expanded', String(G.suggestions.length > 0));
  if (G.suggestions.length) inputEl.setAttribute('aria-activedescendant', `gl-sugg-${G.sel}`);
  else inputEl.removeAttribute('aria-activedescendant');
  clear(
    suggEl,
    G.suggestions.map((c, i) =>
      h(
        'li.gl-sugg-i',
        {
          id: `gl-sugg-${i}`,
          role: 'option',
          'aria-selected': String(i === G.sel),
          class: i === G.sel ? 'on' : '',
          onpointerdown: (e) => e.preventDefault(), // garde le focus dans le champ
          onclick: () => {
            G.sel = i;
            G.picked = true;
            submitGuess();
          },
        },
        h('span.gl-flag', c.f),
        h('span', nameOf(c, lang())),
        c.country
          ? h('small', nameOf(c.country, lang())) // capitale : on rappelle son pays
          : [lang() === 'fr' && c.en !== c.fr && h('small', c.en), lang() === 'en' && c.en !== c.fr && h('small', c.fr)],
      ),
    ),
  );
}

function onInputKey(e) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!G.suggestions.length) return;
    e.preventDefault();
    G.sel = (G.sel + (e.key === 'ArrowDown' ? 1 : -1) + G.suggestions.length) % G.suggestions.length;
    G.picked = true;
    paintSuggestions();
  } else if (e.key === 'Escape') {
    G.suggestions = [];
    paintSuggestions();
  }
}

function submitGuess() {
  if (!G.data) return;
  const text = inputEl.value.trim();
  if (!text) return;
  // Une ligne choisie dans la liste (flèches, clic) l'emporte ; sinon le texte exact, sinon la première suggestion.
  const pick = (G.picked ? G.suggestions[G.sel] : null) ?? exactMatch(G.data, text, itemList()) ?? G.suggestions[G.sel] ?? null;
  G.picked = false;
  if (!pick) {
    reject(capMode() ? 'Capitale inconnue : choisis-la dans la liste' : 'Pays inconnu : choisis-le dans la liste');
    return;
  }
  if (guessedSet().has(pick.c)) {
    reject(`${cname(pick.c)} a déjà été proposé`);
    return;
  }
  if (!canGuess()) {
    reject(S.room?.round?.turn && S.room.round.turn.id !== S.room.you ? 'Attends ton tour' : 'Tu ne peux pas jouer pour le moment');
    return;
  }
  if (G.pending) return;
  if (send({ t: 'guess', code: pick.c })) {
    G.pending = { code: pick.c, text, at: Date.now() };
    G.suggestions = [];
    paintSuggestions();
  }
}

function reject(text) {
  toast(text, { kind: 'warn', icon: '✋' });
  play('bad');
  buzz(60);
  formEl.classList.remove('shake');
  void formEl.offsetWidth;
  formEl.classList.add('shake');
}

function onMapClick({ lon, lat, code }) {
  const room = S.room;
  if (!room) return;
  if (code && guessedSet().has(code)) {
    const g = room.round.guesses.find((x) => x.c === code);
    toast(`${flagName(code)} · ${g.found ? 'trouvé !' : fmtKm(g.d)}`, { icon: '📍', ms: 1800 });
  }
  if (!room.solo && room.settings.pings && room.phase === 'playing' && me()?.status === 'playing') send({ t: 'gping', lon, lat });
}

// ───────────────────────── affichage ─────────────────────────

function resetRound(key) {
  const fresh = !G.quiet; // vrai changement de manche (et non rechargement ou retour sur l'écran)
  G.quiet = false;
  G.key = key;
  const r = S.room?.round;
  G.seen = fresh || !r ? 0 : r.guesses.length;
  G.chainSeen = fresh || !r ? 0 : (r.chain ?? []).length;
  G.endSeenAt = 0;
  G.count = null;
  G.lastTick = -1;
  G.turnSeen = '';
  G.pending = false;
  countEl.hidden = true;
  inputEl.value = '';
  G.suggestions = [];
  paintSuggestions();
  hideResult();
  G.map?.setArrow(null);
  G.map?.reset();
}

function paintTop(room, my) {
  const s = room.settings;
  if (room.solo) {
    titleEl.textContent = room.kind === 'daily' ? (capMode() ? 'Capitale du jour' : 'Pays du jour') : room.kind === 'chrono' ? 'Contre la montre' : 'Entraînement';
    subEl.textContent = `${capMode() ? '🏛️ Capitales' : '🌍 Globe'} · ${CONTINENT_NAMES[s.continent]?.fr ?? 'Monde'}`;
  } else {
    const mode = GLOBE_MODES[s.mode];
    titleEl.textContent = `${capMode() ? 'Capitale' : 'Pays'} ${room.roundIndex + 1}/${room.totalRounds}`;
    subEl.textContent = `${mode.icon} ${mode.name} · ${GLOBE_LEVELS[s.level].name}`;
  }
  const coop = !room.solo && s.mode === 'coop';
  scoreEl.hidden = room.solo && room.kind !== 'chrono';
  scoreEl.textContent = coop ? `🤝 ${room.team} pts` : `${my.score} pts`;
}

/** Couleurs, noms et repères sur la carte. */
function paintMap(room) {
  const r = room.round;
  if (!G.map || !r) return;
  const colors = new Map();
  for (const x of r.chain ?? []) if (!x.skipped) colors.set(x.c, '#7fb30d');
  for (const g of r.guesses) if (g.c && !g.found) colors.set(g.c, heatColor(g.d));
  const over = room.phase === 'roundEnd' || room.phase === 'gameEnd';
  const found = r.guesses.find((g) => g.found)?.c ?? (over ? r.secret : null);
  if (over && r.secret && !r.guesses.some((g) => g.found)) colors.set(r.secret, '#7fb30d');
  if (found) colors.set(found, '#7fb30d'); // aussi pour avoir un repère sur les tout petits pays
  if (capMode()) {
    // Capitales : les pays restent neutres (sauf la réponse), chaque capitale proposée est un point coloré.
    const caps = r.guesses.filter((g) => g.c && capitalOf(g.c));
    const answer = over && r.secret && capitalOf(r.secret) && !r.guesses.some((g) => g.found) ? [{ c: r.secret, found: true }] : [];
    const chainDots = (r.chain ?? []).filter((x) => !x.skipped && capitalOf(x.c)).map((x) => ({ c: x.c, found: true }));
    const all = [...chainDots, ...caps, ...answer];
    G.map.setColors(new Map(found ? [[found, '#7fb30d']] : []), found);
    G.map.setDots(all.map((g) => ({ lon: capitalOf(g.c).lon, lat: capitalOf(g.c).lat, color: g.found ? '#7fb30d' : heatColor(g.d), found: g.found })));
    G.map.setLabels(all.map((g) => ({ code: g.c, text: cname(g.c), at: [capitalOf(g.c).lon, capitalOf(g.c).lat] })));
    // La flèche de la dernière proposition montre où chercher.
    const last = [...caps].reverse().find((g) => !g.found && g.dir);
    G.map.setArrow(last && !over ? { from: [capitalOf(last.c).lon, capitalOf(last.c).lat], deg: DIR_DEG[last.dir] } : null);
    return;
  }
  G.map.setDots([]);
  G.map.setColors(colors, found);
  G.map.setLabels(r.guesses.filter((g) => g.c).map((g) => ({ code: g.c, text: cname(g.c) })));
  const compassHint = (r.hints ?? []).find((x) => x.type === 'compass');
  G.map.setArrow(compassHint && !over ? { code: compassHint.from, deg: compassHint.deg } : null);
}

/** Centre la carte sur une proposition : le pays, ou le point de la capitale. */
function focusOn(code) {
  const cap = capMode() && capitalOf(code);
  if (cap) G.map?.flyToPoint([cap.lon, cap.lat], 3);
  else G.map?.flyTo(code);
}

/** Annonce les nouvelles propositions : son, vibration, envol de la carte. */
function noticeGuesses(room) {
  const r = room.round;
  const fresh = r.guesses.slice(G.seen);
  G.seen = r.guesses.length;
  for (const g of fresh) {
    if (G.pending && g.c === G.pending.code) {
      inputEl.value = '';
      G.pending = false;
    }
    const who = playerById(g.by);
    const mine = g.by === room.you;
    if (g.pass) {
      if (!room.solo) pushEvent(`${who?.name ?? 'Quelqu’un'} ${g.timeout ? 'n’a pas joué à temps' : 'passe la main'}`, g.timeout ? '⏰' : '🤝');
      if (!mine && g.timeout) play('tick');
      continue;
    }
    if (g.found) {
      focusOn(g.c);
      play('win');
      buzz([40, 40, 90]);
      setTimeout(() => confetti({ from: mapBox, count: 140 }), 600);
      if (!room.solo) pushEvent(`${who?.name ?? 'Quelqu’un'} a trouvé : ${flagName(g.c)} !`, '🎉');
      continue;
    }
    focusOn(g.c);
    G.map?.pulseCountry(g.c);
    const w = heatWord(g.d);
    play(g.d < 800 ? 'r2' : g.d < 3000 ? 'r1' : 'r0');
    const arrow = g.dir ? ` · ${COMPASS_ARROWS[g.dir]}` : '';
    if (mine || room.solo) toast(`${flagName(g.c)} · ${fmtKm(g.d)}${arrow} · ${w.text}`, { icon: w.icon, ms: 2200 });
    else pushEvent(`${who?.name ?? '?'} propose ${flagName(g.c)} (${fmtKm(g.d)})`, w.icon);
    if (g.hot && r.guesses.filter((x) => x.c).length > 1 && !room.solo) pushEvent(`Nouveau record de chaleur pour ${who?.name ?? '?'} !`, '🔥');
  }
  // Contre la montre : un pays trouvé ou passé, on enchaîne.
  const chain = r.chain ?? [];
  for (const x of chain.slice(G.chainSeen)) {
    if (x.skipped) toast(`Passé : c’était ${flagName(x.c)}`, { icon: '⏭️' });
    else {
      toast(`${flagName(x.c)} ! +${x.points}`, { icon: '✅' });
      play('win');
      confetti({ from: mapBox, count: 60 });
    }
    G.map?.setArrow(null);
  }
  G.chainSeen = chain.length;
}

function paintTurn(room) {
  const r = room.round;
  const turnBased = !room.solo;
  turnEl.hidden = !turnBased || room.phase !== 'playing';
  if (turnEl.hidden) return;
  const holder = r.turn && playerById(r.turn.id);
  const mine = r.turn?.id === room.you;
  const order = (room.order ?? []).map((id) => playerById(id)).filter(Boolean);
  clear(
    turnEl,
    h(
      'div.gl-turn-who',
      { class: mine ? 'mine' : '' },
      holder ? avatarEl(holder.avatar, 'sm') : h('span', '⏳'),
      h('b', !holder ? 'En attente d’un joueur…' : mine ? 'À toi de jouer !' : `${holder.name} réfléchit…`),
    ),
    h(
      'div.gl-order',
      order.map((p) => h('span.gl-order-i', { class: `${p.id === r.turn?.id ? 'on' : ''} ${p.connected ? '' : 'off'}`, title: p.name }, avatarEl(p.avatar, 'xs'))),
    ),
  );
  const turnKey = `${G.key}|${r.turn?.id}|${r.guesses.length}`;
  if (mine && G.turnSeen !== turnKey && serverNow() >= r.startedAt) {
    G.turnSeen = turnKey;
    play('ping');
    buzz(40);
    const touch = window.matchMedia('(pointer: coarse)').matches; // sur mobile, le clavier surgirait en plein geste
    if (!touch && !modalOpen() && !(document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName))) inputEl.focus({ preventScroll: true });
  }
}

function paintForm(room) {
  const ok = canGuess();
  // Pas son tour : on peut déjà taper sa prochaine proposition, mais pas l'envoyer.
  inputEl.disabled = room.phase !== 'playing';
  formEl.classList.toggle('off', !ok);
  formEl.hidden = room.phase !== 'playing' || me()?.status === 'spectating';
  inputEl.placeholder = ok ? 'Tape un pays (français ou anglais)…' : room.round?.turn && room.round.turn.id !== room.you ? 'Pas ton tour : prépare ta proposition…' : 'Patiente…';
}

function paintHeat(room) {
  const r = room.round;
  const guesses = r.guesses.filter((g) => g.c && !g.found);
  const sig = JSON.stringify([lang(), guesses.map((g) => g.c)]);
  if (heatEl.dataset.sig === sig) return;
  heatEl.dataset.sig = sig;
  if (!guesses.length) {
    clear(heatEl, h('div.gl-heat-empty', h('span', '🌡️'), h('p', 'Propose un premier pays : sa couleur te dira si tu chauffes.')));
    return;
  }
  const best = guesses.reduce((a, b) => (b.d < a.d ? b : a));
  const w = heatWord(best.d);
  const pct = Math.max(2, Math.min(100, 100 - (Math.log10(1 + best.d) / Math.log10(13000)) * 100));
  clear(
    heatEl,
    h('div.gl-heat-head', h('span.eyebrow', 'Le plus proche'), h('span.gl-heat-word', `${w.icon} ${w.text}`)),
    h('div.gl-heat-main', h('span.gl-flag', country(best.c)?.f), h('b', cname(best.c)), h('span.gl-km', { vars: { '--c': heatColor(best.d), '--ink': heatInk(best.d) } }, fmtKm(best.d))),
    h('div.gl-thermo', h('i', { vars: { '--p': `${pct}%` } })),
  );
}

function paintHints(room) {
  const r = room.round;
  const list = r.hints ?? [];
  const sig = JSON.stringify([lang(), list.map((x) => x.type)]);
  if (hintsEl.dataset.sig === sig) return;
  hintsEl.dataset.sig = sig;
  clear(
    hintsEl,
    list.map((hint) => {
      const by = playerById(hint.by);
      let text = '';
      if (hint.type === 'continent') text = `${CONTINENT_NAMES[hint.k]?.icon ?? '🌍'} ${lang() === 'en' ? CONTINENT_NAMES[hint.k]?.en : hint.r}`;
      else if (hint.type === 'letter') text = `🔤 Commence par « ${lang() === 'en' ? hint.en : hint.fr} »`;
      else if (hint.type === 'length') text = `🔢 ${lang() === 'en' ? hint.en : hint.fr} lettres`;
      else text = `${COMPASS_ARROWS[hint.dir]} Direction ${COMPASS_FR[hint.dir]}, depuis ${flagName(hint.from)}`;
      return h('span.gl-hint', text, !room.solo && by && h('small', ` · ${by.name}`));
    }),
  );
  hintsEl.hidden = !list.length;
}

function paintActions(room, my) {
  const r = room.round;
  const s = room.settings;
  const playing = room.phase === 'playing' && my.status === 'playing' && serverNow() >= r.startedAt;
  const items = [];
  if (s.hints && playing) {
    const used = new Set((r.hints ?? []).map((x) => x.type));
    const hasGuess = r.guesses.some((g) => g.c);
    for (const [type, info] of Object.entries(capMode() ? CAP_HINTS : HINTS)) {
      items.push(
        h(
          'button.btn.act',
          {
            type: 'button',
            disabled: used.has(type) || (type === 'compass' && !hasGuess),
            'aria-label': `Indice : ${info.name}`,
            title: `${info.cost}${room.solo ? ' (−30 points)' : s.mode === 'coop' ? ' (−30 points pour l’équipe)' : ' (−20 points, visible par toi seul)'}`,
            onclick: () => send({ t: 'hint', type }),
          },
          h('span', info.icon),
          h('span.act-label', info.name),
        ),
      );
    }
  }
  const mine = r.turn?.id === room.you;
  if (playing && room.kind === 'chrono') items.push(h('button.btn.act.pink', { type: 'button', 'aria-label': 'Passer ce pays', onclick: () => send({ t: 'pass' }) }, h('span', '⏭️'), h('span.act-label', 'Passer ce pays')));
  if (playing && !room.solo && s.mode === 'coop') {
    items.push(h('button.btn.act.violet', { type: 'button', 'aria-label': 'Passer la main', disabled: !mine, onclick: () => send({ t: 'pass' }), title: 'Laisser la main au joueur suivant' }, h('span', '🤝'), h('span.act-label', 'Passer la main')));
  }
  const canReveal = room.phase === 'playing' && ((room.solo && room.kind !== 'chrono' && my.status === 'playing') || (!room.solo && s.mode === 'coop' && isHost()));
  if (canReveal) {
    items.push(
      h(
        'button.btn.act',
        {
          type: 'button',
          'aria-label': 'Révéler le pays',
          onclick: () =>
            confirmModal({
              title: room.solo ? 'Jeter l’éponge ?' : 'Révéler le pays ?',
              text: room.solo ? 'Le pays sera révélé et la partie comptée comme perdue.' : 'Le pays sera révélé et l’équipe ne marquera rien pour celui-ci.',
              yes: 'Révéler',
              no: 'On continue',
              danger: true,
              onYes: () => send({ t: 'giveup' }),
            }),
        },
        h('span', '🏳️'),
        h('span.act-label', 'Révéler'),
      ),
    );
  }
  if (!room.solo) {
    items.push(
      h(
        'div.emote-wrap',
        h('button.btn.act', { type: 'button', 'aria-label': 'Réactions', onclick: (e) => e.currentTarget.nextElementSibling.toggleAttribute('hidden') }, h('span', '😀')),
        h('div.emote-pop', { hidden: true }, EMOTES.map((emoji) => h('button.emote-b', { type: 'button', 'aria-label': `Réaction ${emoji}`, onclick: () => send({ t: 'emote', e: emoji }) }, emoji))),
      ),
    );
    const unread = chatUnread();
    items.push(h('button.btn.act.chat-btn', { type: 'button', onclick: openChat, 'aria-label': 'Discussion' }, icon('chat'), unread > 0 && h('em.alert', unread > 9 ? '9+' : unread)));
  }
  const signature = JSON.stringify([playing, mine, room.kind, s.hints, s.mode, (r.hints ?? []).length, r.guesses.some((g) => g.c), isHost(), chatUnread(), room.phase]);
  if (actsEl.dataset.sig === signature) return;
  actsEl.dataset.sig = signature;
  clear(actsEl, items);
  actsEl.hidden = !items.length;
}

function paintList(room) {
  const r = room.round;
  const guesses = r.guesses.filter((g) => g.c).sort((a, b) => (a.found ? -1 : b.found ? 1 : a.d - b.d));
  const signature = JSON.stringify([lang(), guesses.map((g) => g.c)]);
  if (listEl.dataset.sig === signature) return;
  listEl.dataset.sig = signature;
  clear(
    listEl,
    guesses.length
      ? guesses.map((g) => {
          const who = playerById(g.by);
          return h(
            'li.gl-item',
            { class: g.found ? 'found' : '' },
            h('span.gl-flag', country(g.c)?.f),
            h(
              'span.gl-name',
              cname(g.c),
              capMode() && h('small.gl-sub', ` · ${countryName(g.c)}`),
              !room.solo && g.hot && !g.found && g !== r.guesses.find((x) => x.c) && h('small', { title: 'Record de chaleur' }, ' 🔥'),
            ),
            g.dir && h('span.gl-dir', { title: `Direction : ${COMPASS_FR[g.dir]}` }, COMPASS_ARROWS[g.dir]),
            !room.solo && who && avatarEl(who.avatar, 'xs'),
            h('span.gl-km', { vars: { '--c': g.found ? 'var(--ok)' : heatColor(g.d), '--ink': g.found ? 'var(--ok-ink)' : heatInk(g.d) } }, g.found ? '🎯 Trouvé' : fmtKm(g.d)),
          );
        })
      : h('li.gl-empty', 'Aucune proposition pour l’instant.'),
  );
}

function paintChain(room) {
  const chain = room.round.chain ?? [];
  chainEl.hidden = room.kind !== 'chrono';
  if (chainEl.hidden) return;
  const found = chain.filter((x) => !x.skipped).length;
  clear(
    chainEl,
    h('div.gl-chain-head', h('span.eyebrow', 'Pays trouvés'), h('b', found)),
    h(
      'div.gl-chain-list',
      chain.map((x) => h('span.gl-chain-i', { class: x.skipped ? 'skip' : '', title: cname(x.c) }, country(x.c)?.f)),
    ),
  );
}

function openChat() {
  const slot = h('div.chat-slot');
  G.chatModal = openModal({
    title: 'Discussion',
    className: 'chat-modal',
    body: slot,
    onClose: () => {
      G.chatModal = null;
      mountChat(sideSlot);
      render();
    },
  });
  mountChat(slot);
  render();
}

// ───────────────────────── fin de manche ─────────────────────────

function hideResult() {
  if (G.modal) {
    const m = G.modal;
    G.modal = null;
    m.close();
  }
}

function factChips(code) {
  const c = country(code);
  if (!c) return null;
  const chips = [h('span.chip', `${CONTINENT_NAMES[c.k]?.icon ?? '🌍'} ${lang() === 'en' ? CONTINENT_NAMES[c.k]?.en ?? c.r : c.r}`)];
  if (c.cap && !capMode()) chips.push(h('span.chip', `🏛️ ${c.cap}`));
  if (c.km2) chips.push(h('span.chip', `📐 ${c.km2.toLocaleString('fr-FR')} km²${c.rk ? ` · ${c.rk}ᵉ plus grand` : ''}`));
  chips.push(h('span.chip', c.land ? '⛰️ Pays enclavé' : c.nb === 0 ? '🏝️ Aucun voisin terrestre' : `🤝 ${plural(c.nb, 'voisin', 'voisins')}`));
  return h('div.chips', chips);
}

function countryReveal(code, label = answerLabel()) {
  const c = country(code);
  const cap = capMode() && capitalOf(code);
  const other = cap ? (lang() === 'fr' ? cap.en : cap.fr) : lang() === 'fr' ? c?.en : c?.fr;
  return h(
    'div.gl-reveal',
    h('span.eyebrow', label),
    h('div.gl-reveal-flag', c?.f ?? '🏳️'),
    h('h2.gl-reveal-name', cname(code)),
    other && other !== cname(code) && h('small.muted', other),
    cap && h('p.gl-reveal-of', `Pays : ${c?.f ?? ''} ${countryName(code)}`),
    factChips(code),
  );
}

const answerLabel = () => (capMode() ? 'La capitale était' : 'Le pays était');
/** Les statistiques du jeu en cours (Globe et Capitales sont comptés à part). */
const gstats = (game = capMode() ? 'capitals' : 'globe') => stats[game];

function partsChips(parts) {
  const LABELS = { found: 'Trouvé', hints: 'Indices', win: 'Victoire', records: 'Records de chaleur', team: 'Équipe', chrono: 'Contre la montre' };
  return h('div.chips', (parts || []).map(([key, value]) => h('span.chip', { class: value < 0 ? 'neg' : '' }, `${LABELS[key] ?? key} `, h('b', `${value > 0 ? '+' : ''}${value}`))));
}

function shareDaily(record, key) {
  const [, month, day] = key.split('-');
  const squares = record.rows.map((d) => heatSquare(d)).join('') + (record.found ? '🟩' : '');
  const text = `Motcha · ${capMode() ? 'Capitale' : 'Globe'} du jour ${day}/${month}\n${record.found ? `Trouvé en ${record.n} ${record.n > 1 ? 'essais' : 'essai'} 🌍` : 'Pas trouvé 😵'}\n${squares}\n${location.origin}`;
  copyText(text).then((ok) => toast(ok ? 'Résultat copié, colle-le où tu veux !' : 'Impossible de copier', { icon: ok ? '📋' : '⚠️' }));
}

/** Statistiques du solo (une seule fois par manche). */
function recordGlobeSolo(room, my) {
  refreshStats();
  if (!countOnce(`globe|${room.code}|${room.roundIndex}|${room.round.startedAt}`)) return;
  const st = gstats();
  const r = room.round;
  if (room.kind === 'chrono') {
    st.chronoBest = Math.max(st.chronoBest, (r.chain ?? []).filter((x) => !x.skipped).length);
  } else {
    const n = r.guesses.filter((g) => g.c).length;
    const won = my.status === 'won';
    st.played++;
    if (won) {
      st.wins++;
      st.guesses += n;
      st.best = st.best ? Math.min(st.best, n) : n;
      const bucket = n <= 3 ? '1-3' : n <= 6 ? '4-6' : n <= 10 ? '7-10' : n <= 15 ? '11-15' : '16+';
      st.dist[bucket] = (st.dist[bucket] || 0) + 1;
    }
    if (room.kind === 'daily' && room.dailyKey && !st.daily.days[room.dailyKey]) {
      const rows = r.guesses.filter((g) => g.c && !g.found).map((g) => g.d);
      st.daily.days[room.dailyKey] = { found: won, n, rows, c: r.secret };
      if (!won) st.daily.streak = 0; // un seul pays par jour : le rater casse la série
      if (won && st.daily.last !== room.dailyKey) {
        st.daily.streak = st.daily.last === dayBefore(room.dailyKey) ? st.daily.streak + 1 : 1;
        st.daily.maxStreak = Math.max(st.daily.maxStreak, st.daily.streak);
        st.daily.last = room.dailyKey;
      }
      const keys = Object.keys(st.daily.days).sort();
      for (const old of keys.slice(0, Math.max(0, keys.length - 90))) delete st.daily.days[old];
    }
  }
  saveStats();
}

/** Enregistre la manche solo qui vient de se terminer (sortie anticipée comprise). */
export function recordGlobeResult() {
  const room = S.room;
  const my = me();
  if (room && room.game !== 'words' && room.solo && room.phase === 'roundEnd' && my) recordGlobeSolo(room, my);
}

export function todaysGlobe(game) {
  const record = gstats(game).daily.days[dailyKeyNow()];
  return record && typeof record.c === 'string' && Array.isArray(record.rows) ? record : null;
}

/** Depuis l'accueil : le pays du jour a déjà été joué. */
export async function showGlobeDailyRecap() {
  const record = todaysGlobe();
  if (!record) return;
  const data = await loadGlobe().catch(() => null);
  if (!data) return;
  G.data = G.data ?? data;
  const key = dailyKeyNow();
  const clock = h('b', untilNextDaily());
  const timer = setInterval(() => (clock.textContent = untilNextDaily()), 1000);
  const m = openModal({
    title: capMode() ? 'Capitale du jour' : 'Pays du jour',
    className: 'results',
    body: [
      h('div.res-emoji', record.found ? '🎉' : '😵'),
      h('h2.res-title', record.found ? `Trouvé en ${plural(record.n, 'essai', 'essais')} !` : 'Raté pour aujourd’hui'),
      countryReveal(record.c),
      dailyStats(clock),
      h('button.btn.violet.big.wide', { type: 'button', onclick: () => shareDaily(record, key) }, '📤 Partager mon résultat'),
    ],
    footer: h('button.btn.ghost.wide', { type: 'button', onclick: () => m.close() }, 'Fermer'),
    onClose: () => clearInterval(timer),
  });
}

function dailyStats(clock) {
  const streak = liveDailyStreak(dailyKeyNow(), gstats().daily);
  return h(
    'div.stat-row',
    h('div.stat', h('b', streak), h('small', streak > 1 ? 'jours d’affilée' : 'jour d’affilée')),
    h('div.stat', h('b', gstats().daily.maxStreak), h('small', 'record')),
    h('div.stat', clock, h('small', 'avant le prochain pays')),
  );
}

function showResult() {
  const room = S.room;
  const my = me();
  const r = room.round;
  if (room.solo) recordGlobeSolo(room, my);
  const body = [];
  const footer = [];
  const home = h('button.btn.ghost', { type: 'button', onclick: () => actions.leaveRoom() }, 'Accueil');
  const again = (label) => h('button.btn.primary.big', { type: 'button', onclick: () => send({ t: 'start' }) }, label);
  const n = r.guesses.filter((g) => g.c).length;

  if (room.kind === 'chrono') {
    const chain = r.chain ?? [];
    const found = chain.filter((x) => !x.skipped);
    body.push(
      h('div.res-emoji', found.length >= 5 ? '🏆' : found.length ? '⏱️' : '😵'),
      h('h2.res-title', found.length ? `${capMode() ? plural(found.length, 'capitale trouvée', 'capitales trouvées') : plural(found.length, 'pays trouvé', 'pays trouvés')} !` : 'Aucune réponse trouvée'),
      h('div.gl-chain-res', chain.map((x) => h('span.gl-chip-country', { class: x.skipped ? 'skip' : '' }, `${country(x.c)?.f} ${cname(x.c)}`, !x.skipped && h('b', ` +${x.points}`)))),
      r.secret && h('p.muted', `${capMode() ? 'La dernière capitale était' : 'Le dernier pays était'} ${flagName(r.secret)}.`),
      h('div.stat-row', h('div.stat', h('b', my.score), h('small', 'points')), h('div.stat', h('b', gstats().chronoBest), h('small', 'record'))),
    );
    footer.push(home, again('Rejouer ⏱️'));
  } else if (room.solo) {
    const won = my.status === 'won';
    body.push(h('div.res-emoji', won ? '🎉' : '😵'), h('h2.res-title', won ? `Trouvé en ${plural(n, 'essai', 'essais')} !` : 'Pas cette fois…'), countryReveal(r.secret));
    if (won && room.kind !== 'daily') body.push(h('div.res-me', h('b.res-pts', `+${my.points}`), partsChips(my.parts)));
    if (room.kind === 'daily') {
      const record = gstats().daily.days[room.dailyKey];
      const clock = h('b', untilNextDaily());
      G.resultClock = clock;
      body.push(dailyStats(clock));
      if (record) body.push(h('button.btn.violet.big.wide', { type: 'button', onclick: () => shareDaily(record, room.dailyKey) }, '📤 Partager mon résultat'));
      footer.push(h('button.btn.ghost.wide', { type: 'button', onclick: () => actions.leaveRoom() }, 'Retour à l’accueil'));
    } else {
      const st = gstats();
      body.push(
        h(
          'div.stat-row',
          h('div.stat', h('b', st.played), h('small', st.played > 1 ? 'parties' : 'partie')),
          h('div.stat', h('b', st.wins ? (st.guesses / st.wins).toFixed(1).replace('.', ',') : '–'), h('small', 'essais en moyenne')),
          h('div.stat', h('b', st.best || '–'), h('small', 'record d’essais')),
        ),
      );
      footer.push(home, again(capMode() ? 'Rejouer 🏛️' : 'Rejouer 🌍'));
    }
  } else {
    const coop = room.settings.mode === 'coop';
    const finder = playerById(r.foundBy);
    if (coop) {
      const pts = my.points ?? 0;
      const stars = !r.foundBy || r.failed ? 0 : n <= 3 ? 3 : n <= 7 ? 2 : 1;
      body.push(
        h('div.res-emoji', r.foundBy && !r.failed ? '🤝' : '🧭'),
        h('h2.res-title', r.foundBy && !r.failed ? `Bravo l’équipe ! ${'⭐'.repeat(stars)}` : 'Pays non trouvé'),
        finder && !r.failed && h('p.muted', `${finder.name} a mis dans le mille, en ${plural(n, 'essai', 'essais')} pour l’équipe.`),
        countryReveal(r.secret),
        h('div.res-me', h('b.res-pts', `+${pts}`), h('small.muted', `Score de l’équipe : ${room.team} pts`)),
      );
    } else {
      body.push(
        h('div.res-emoji', finder ? (r.foundBy === room.you ? '🏆' : '⚔️') : '🧭'),
        h('h2.res-title', finder ? (r.foundBy === room.you ? 'Tu as trouvé !' : `${finder.name} a trouvé !`) : 'Personne n’a trouvé'),
        countryReveal(r.secret),
        my.points !== null && h('div.res-me', h('b.res-pts', `+${my.points}`), partsChips(my.parts)),
        h(
          'ol.res-list',
          [...room.players]
            .filter((p) => p.status !== 'spectating' || p.score)
            .sort((a, b) => b.score - a.score)
            .map((p) =>
              h(
                'li.res-row',
                { class: `${p.id === room.you ? 'me' : ''} ${p.connected ? '' : 'off'}`, data: { pid: p.id, rank: room.players.filter((q) => q.score > p.score).length + 1 } },
                h('span.res-rank', room.players.filter((q) => q.score > p.score).length + 1),
                avatarEl(p.avatar, 'sm'),
                h('span.res-name', h('b', p.name), h('small', p.status === 'won' ? '🎯 a trouvé' : `${r.guesses.filter((g) => g.by === p.id && g.c).length} proposition(s)`)),
                h('b.res-plus', p.points !== null ? `+${p.points}` : ''),
                h('span.res-total', p.score),
              ),
            ),
        ),
      );
    }
    const last = room.roundIndex + 1 >= room.totalRounds;
    const countdown = h('small.muted.gl-next');
    G.resultCountdown = countdown;
    footer.push(countdown);
    if (isHost()) {
      if (!last) {
        footer.push(
          h(
            'button.btn.ghost',
            {
              type: 'button',
              onclick: () => confirmModal({ title: 'Arrêter la partie ?', text: 'Tout le monde retourne au salon.', yes: 'Arrêter', no: 'Continuer', danger: true, onYes: () => send({ t: 'lobby' }) }),
            },
            'Arrêter',
          ),
        );
      }
      footer.push(h('button.btn.primary.big', { type: 'button', onclick: () => send({ t: 'next' }) }, last ? 'Voir le podium 🏆' : 'Suivant →'));
    } else footer.push(h('span.waiting', `${playerById(room.hostId)?.name ?? 'L’hôte'} lance la suite`));
  }

  G.modal = openModal({
    title: room.solo ? '' : `Fin de la manche ${room.roundIndex + 1}`,
    className: 'results',
    body: h('div.res', body),
    footer,
    dismissible: !room.solo,
    onClose: () => {
      G.modal = null;
      G.resultClock = null;
      render();
    },
  });
  G.modal.foot.querySelector('.btn.primary')?.focus({ preventScroll: true });
}

function handleRoundEnd(room) {
  if (room.phase !== 'roundEnd') {
    hideResult();
    return;
  }
  if (room.solo) recordGlobeSolo(room, me());
  if (G.resultFor === G.key) {
    if (room.solo && !G.modal && !S.replaced && !modalOpen()) showResult();
    return;
  }
  // On laisse le temps de voir le pays sur la carte avant d'afficher le bilan.
  if (!G.endSeenAt || G.endKey !== G.key) {
    G.endKey = G.key;
    G.endSeenAt = Date.now();
    const r = room.round;
    if (r.secret && !r.guesses.some((g) => g.found)) {
      focusOn(r.secret);
      play('lose');
    }
    if (room.kind === 'chrono') play('fanfare');
  }
  const wait = G.endSeenAt + 1500 - Date.now();
  if (wait > 0) {
    renderLater(wait + 20);
    return;
  }
  G.resultFor = G.key;
  showResult();
}

// ───────────────────────── aide ─────────────────────────

export function openGlobeHowTo() {
  const swatch = (km, label) => h('div.legend-row', h('span.gl-swatch', { vars: { '--c': heatColor(km) } }), h('span', label));
  openModal({
    title: capMode() ? 'Capitales : comment jouer' : 'Globe : comment jouer',
    className: 'howto',
    body: [
      capMode()
        ? h('p.lead', 'Une capitale mystère se cache sur la carte. Tape le nom d’une capitale (en français ou en anglais) : un point apparaît, coloré selon sa distance à la capitale mystère, avec une flèche qui indique où chercher.')
        : h('p.lead', 'Un pays mystère se cache sur la carte. Tape le nom d’un pays (en français ou en anglais) : il se colore selon sa distance au pays mystère.'),
      h('div.legend', swatch(12000, 'Blanc : très loin'), swatch(4000, 'Jaune : tu te rapproches'), swatch(1200, 'Orange : chaud'), swatch(300, 'Rouge : brûlant'), swatch(0, capMode() ? 'Rouge foncé : tout près' : 'Rouge foncé : voisin direct')),
      capMode()
        ? h('p.note', 'La distance est mesurée à vol d’oiseau entre les deux capitales. La flèche ↗️ de chaque proposition indique la direction de la capitale mystère.')
        : h('p.note', 'La distance est mesurée entre les frontières les plus proches : un pays voisin est à 0 km.'),
      h('h3', 'Les modes'),
      h(
        'ul.modes',
        h('li', h('span', '📅'), h('div', h('b', 'Pays du jour'), h('small', 'Le même pays pour tout le monde, chaque jour. Partage ta grille de couleurs.'))),
        h('li', h('span', '⏱️'), h('div', h('b', 'Contre la montre'), h('small', 'Trouve un maximum de pays avant la fin du temps. Bloqué ? Passe au suivant.'))),
        h('li', h('span', '⚔️'), h('div', h('b', 'Duel'), h('small', 'Chacun son tour sur la même carte : chaque proposition aide aussi l’adversaire. Le premier qui trouve gagne.'))),
        h('li', h('span', '🤝'), h('div', h('b', 'Coopération'), h('small', 'Un pays chacun son tour pour l’équipe. Tu sèches ? Passe la main. Moins d’essais = plus de points.'))),
      ),
      h('h3', 'Les petits plus'),
      h(
        'ul.modes',
        h('li', h('span', '🧭'), h('div', h('b', 'Indices'), h('small', 'Continent, boussole (direction depuis ta meilleure proposition) et initiale. Ils coûtent des points.'))),
        h('li', h('span', '📍'), h('div', h('b', 'Repères'), h('small', 'En multijoueur, touche la carte pour montrer une zone aux autres.'))),
        h('li', h('span', '🔥'), h('div', h('b', 'Records de chaleur'), h('small', 'En duel, chaque proposition plus proche que toutes les autres rapporte des points.'))),
        h('li', h('span', '🗺️'), h('div', h('b', 'Globe ou planisphère'), h('small', 'Fais tourner le globe du doigt, zoome, ou passe en carte à plat.'))),
      ),
    ],
  });
}

// ───────────────────────── interface publique ─────────────────────────

export const globeScreen = {
  get el() {
    if (!root) build();
    return root;
  },

  enter() {
    if (!root) build();
    G.key = '';
    G.resultFor = '';
    mountChat(sideSlot);
    ensureData();
  },

  leave() {
    G.chatModal?.close();
    hideResult();
  },

  update() {
    const room = S.room;
    const my = me();
    const r = room?.round;
    if (!r || !my) return;
    root.dataset.solo = room.solo ? '1' : '0';
    G.reopen.hidden = !(room.phase === 'roundEnd' && G.resultFor && !G.modal);
    const key = `${room.code}|${room.roundIndex}|${r.startedAt}`;
    if (key !== G.key) resetRound(key);
    paintTop(room, my);
    paintTurn(room);
    paintForm(room);
    paintHints(room);
    paintActions(room, my);
    paintChain(room);
    if (G.data) {
      noticeGuesses(room);
      paintMap(room);
      paintHeat(room);
      paintList(room);
      handleRoundEnd(room);
    }
    this.tick();
  },

  tick() {
    const room = S.room;
    const r = room?.round;
    if (!root || !r) return;
    const now = serverNow();
    let text = '';
    let warn = false;
    if (room.phase === 'playing') {
      const before = r.startedAt - now;
      if (before > 0) {
        const n = Math.min(3, Math.ceil(before / 1000));
        if (G.count !== n) {
          G.count = n;
          countEl.hidden = false;
          countEl.textContent = n;
          countEl.classList.remove('beat');
          void countEl.offsetWidth;
          countEl.classList.add('beat');
          play('count');
        }
      } else if (G.count !== null) {
        G.count = null;
        countEl.hidden = true;
        play('start');
        render();
      }
      const ends = r.endsAt ?? r.turn?.endsAt;
      if (ends && before <= 0) {
        const left = ends - now;
        text = fmtClock(left);
        warn = left <= (r.endsAt ? 15_000 : 5_000);
        const second = Math.ceil(left / 1000);
        if (warn && second > 0 && second !== G.lastTick && (room.solo || r.turn?.id === room.you)) {
          G.lastTick = second;
          play('tick');
        }
      } else if (before <= 0 && room.solo) {
        text = fmtClock(Math.floor((now - r.startedAt) / 1000) * 1000);
      }
    }
    timerEl.hidden = !text;
    timerEl.textContent = text;
    timerEl.dataset.warn = warn ? '1' : '0';
    if (G.pending && Date.now() - G.pending.at > 5000) G.pending = false; // pas de réponse : on débloque
    if (G.resultClock?.isConnected) G.resultClock.textContent = untilNextDaily();
    if (G.resultCountdown?.isConnected) {
      G.resultCountdown.textContent = room.nextAt ? `Suite automatique dans ${Math.max(0, Math.ceil((room.nextAt - now) / 1000))} s` : '';
    }
  },

  error(code, context) {
    G.pending = false; // le texte tapé reste dans le champ
    const text = ERRORS[code];
    if (text || context === 'guess') reject(text ?? 'Proposition refusée');
    else return false;
    return true;
  },

  ping(m) {
    const p = playerById(m.id);
    if (!G.map || !p) return;
    G.map.addPing(m.lon, m.lat, p.id === S.room?.you ? '#48d2ff' : '#ff5aa5', p.id === S.room?.you ? '📍' : '👀');
    if (p.id !== S.room?.you) play('pop');
  },
};

// ───────────────────────── réglages d'une partie solo ─────────────────────────

export const continentOptions = () => Object.entries(CONTINENT_NAMES).filter(([k]) => k !== 'antarctic').map(([k, v]) => [k, `${v.icon} ${v.fr}`]);
export const levelOptions = () => Object.entries(GLOBE_LEVELS).map(([k, v]) => [k, v.name, v.desc]);

/** Entraînement ou contre la montre : choix de la difficulté, du continent, des indices. */
export function openGlobeSoloConfig(kind, onStart) {
  const body = h('div.stack');
  const cfg = prefs.globe;
  const set = (key, value) => {
    cfg[key] = value;
    savePrefs();
    paint();
  };
  function paint() {
    clear(
      body,
      field('Difficulté', segmented(levelOptions(), cfg.level, (v) => set('level', v), { label: 'Difficulté' }), GLOBE_LEVELS[cfg.level].desc),
      field('Région', segmented(continentOptions(), cfg.continent, (v) => set('continent', v), { cls: 'wrap', label: 'Région' })),
      kind === 'chrono' &&
        field(
          'Durée',
          segmented(
            [
              [60, '1 min'],
              [120, '2 min'],
              [180, '3 min'],
              [300, '5 min'],
            ],
            cfg.chrono,
            (v) => set('chrono', v),
            { label: 'Durée' },
          ),
        ),
      optionRow('🧭', 'Indices', 'Continent, boussole, initiale (contre des points)', cfg.hints, (v) => set('hints', v)),
    );
  }
  paint();
  const modal = openModal({
    title: kind === 'chrono' ? '⏱️ Contre la montre' : '🌍 Entraînement',
    className: 'small',
    body,
    footer: h(
      'button.btn.primary.big.wide',
      {
        type: 'button',
        onclick: () => {
          modal.close();
          onStart();
        },
      },
      'C’est parti !',
    ),
  });
}
