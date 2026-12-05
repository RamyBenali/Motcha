// Un salon du jeu Globe : trouver un pays sur la carte, guidé par la distance de chaque proposition.
//
// Modes :
//   solo  free   un pays au hasard, essais illimités
//         daily  le pays du jour, le même pour tout le monde
//         chrono le plus de pays possible avant la fin du temps
//   multi duel   chacun son tour sur la même carte : le premier qui trouve gagne la manche
//         coop   chacun son tour, pour l'équipe ; on peut passer la main
//
// Le serveur fait autorité : le pays à trouver n'est envoyé qu'une fois la manche terminée.
import { Room, GameError, LIMITS, isInt, shuffle, send } from './room.js';
import { isCountry, country, distance, compass, randomCountry, dailyCountry, hasCapital, capital, capitalDistance, capitalCompass, CONTINENTS, LEVELS } from './globe.js';
import { dailyKey } from './words.js';

export const GLOBE_LIMITS = {
  turnGraceMs: 5_000, // un joueur déconnecté perd son tour après ce délai
  pingGapMs: 600,
  maxGuesses: 400, // garde-fou : jamais plus de propositions dans une manche
  maxEntries: 600, // propositions + passes + temps écoulés : au-delà, la manche s'arrête
  maxChain: 300, // contre la montre : pays enchaînés au plus
};

const realGuesses = (r) => r.guesses.filter((g) => g.c);

export const HINT_TYPES = ['continent', 'compass', 'letter'];
/** Capitales : chaque proposition donne déjà sa direction, la boussole est remplacée par le nombre de lettres. */
export const CAPITAL_HINT_TYPES = ['continent', 'length', 'letter'];

export const GLOBE_DEFAULTS = Object.freeze({
  mode: 'duel', // duel | coop
  level: 'normal', // easy | normal | hard
  continent: 'world', // world | europe | africa | asia | americas | oceania
  rounds: 5,
  turnTime: 30, // secondes par tour, 0 = sans limite
  limit: 0, // essais maximum par pays, 0 = sans limite
  hints: true,
  pings: true,
  chrono: 180, // solo contre la montre : durée en secondes
});

export function sanitizeGlobeSettings(input, base = GLOBE_DEFAULTS) {
  const s = { ...base };
  if (!input || typeof input !== 'object') return s;
  if (input.mode === 'duel' || input.mode === 'coop') s.mode = input.mode;
  if (LEVELS.includes(input.level)) s.level = input.level;
  if (input.continent === 'world' || CONTINENTS.includes(input.continent)) s.continent = input.continent;
  if (isInt(input.rounds, 1, 15)) s.rounds = input.rounds;
  if (input.turnTime === 0 || isInt(input.turnTime, 10, 120)) s.turnTime = input.turnTime;
  if (input.limit === 0 || isInt(input.limit, 5, 60)) s.limit = input.limit;
  if (isInt(input.chrono, 60, 600)) s.chrono = input.chrono;
  for (const key of ['hints', 'pings']) if (typeof input[key] === 'boolean') s[key] = input[key];
  return s;
}

/** Points, selon le mode. */
export const GLOBE_SCORING = {
  soloBase: 220, // trouvé du premier coup
  soloStep: 12, // par essai supplémentaire
  soloMin: 20,
  hintCost: 30,
  chronoBase: 100,
  chronoBonus: 60, // bonus si trouvé vite, dégressif
  chronoStep: 6,
  duelWin: 100,
  duelRecord: 10, // proposition plus proche que toutes les précédentes
  duelHintCost: 20, // indice en duel (visible par soi seul)
  coopBase: 200,
  coopStep: 10,
  coopMin: 30,
};

const freshGlobeRound = (status = 'idle') => ({
  status, // idle | playing | won | lost | spectating
  hints: [], // indices privés (solo et duel)
  points: null,
  parts: null,
});

const freshGlobeStats = () => ({ found: 0, records: 0, guesses: 0, distSum: 0, passes: 0, timeouts: 0, hints: 0, continents: [] });

export class GlobeRoom extends Room {
  game = 'globe';

  /** `game` : « globe » (trouver un pays) ou « capitals » (trouver une capitale, mêmes règles). */
  constructor(code, { solo = false, kind = 'free', settings, game = 'globe' } = {}) {
    super(code, { solo, kind: solo ? kind : 'multi' });
    this.game = game === 'capitals' ? 'capitals' : 'globe';
    this.settings = sanitizeGlobeSettings(settings);
    if (solo) this.kind = ['free', 'daily', 'chrono'].includes(kind) ? kind : 'free';
    if (this.kind === 'daily') Object.assign(this.settings, { level: 'normal', continent: 'world', hints: false });
    this.usedCountries = new Set();
  }

  freshPlayerRound(status = 'idle') {
    return freshGlobeRound(status);
  }

  freshPlayerStats() {
    return freshGlobeStats();
  }

  get isCoop() {
    return !this.solo && this.settings.mode === 'coop';
  }

  get turnBased() {
    return !this.solo;
  }

  updateSettings(by, input) {
    this.requireHost(by);
    if (this.solo || (this.phase !== 'lobby' && this.phase !== 'gameEnd')) throw new GameError('badPhase');
    this.settings = sanitizeGlobeSettings(input, this.settings);
    this.sync();
  }

  // ───────────────────────── lancement ─────────────────────────

  start(by) {
    this.requireHost(by);
    if (this.phase !== 'lobby' && this.phase !== 'gameEnd' && !(this.solo && this.phase === 'roundEnd')) {
      throw new GameError('badPhase');
    }
    // Le pays du jour ne se joue qu'une fois : le relancer redonnerait le même pays, déjà révélé.
    if (this.kind === 'daily' && this.phase === 'roundEnd') throw new GameError('badPhase');
    const now = Date.now();
    for (const p of [...this.players.values()]) {
      if (!p.connected && p !== by && now - p.disconnectedAt > LIMITS.lobbyGoneMs) this.removePlayer(p);
    }
    for (const p of this.players.values()) {
      p.score = 0;
      p.stats = freshGlobeStats();
    }
    if (!this.solo) this.used = true;
    this.history = [];
    this.awards = [];
    this.roundIndex = -1;
    this.team = 0; // score de l'équipe (coopération)
    if (this.usedCountries.size > 150) this.usedCountries.clear();
    this.totalRounds = this.solo ? 1 : this.settings.rounds;
    this.order = shuffle(this.connected.map((p) => p.id));
    this.nextRound();
  }

  toLobby(by) {
    this.team = 0;
    this.order = [];
    super.toLobby(by);
  }

  nextRound() {
    this.roundIndex++;
    if (this.roundIndex >= this.totalRounds) return this.endGame();
    const now = Date.now();
    for (const p of this.players.values()) {
      p.r = freshGlobeRound(this.solo || this.order?.includes(p.id) ? 'playing' : 'spectating');
      if (!this.solo && !this.order.includes(p.id) && p.connected) {
        // Arrivé pendant la manche précédente : il joue à partir de celle-ci.
        this.order.push(p.id);
        p.r.status = 'playing';
      }
    }
    this.order = this.order.filter((id) => this.players.has(id));
    const startedAt = this.solo ? now : now + LIMITS.countdownMs;
    this.round = {
      secret: this.pickCountry(),
      startedAt,
      endsAt: this.kind === 'chrono' ? startedAt + this.settings.chrono * 1000 : null,
      guesses: [], // { c: code, d: km, by: joueur, hot: plus proche que toutes les précédentes }
      best: Infinity,
      hints: [], // indices partagés (coopération)
      turn: null, // { id, endsAt }
      turnIdx: this.roundIndex,
      foundBy: null,
      failed: false,
      chain: [], // contre la montre : { c, n: essais, skipped, points }
    };
    this.usedCountries.add(this.round.secret);
    this.phase = 'playing';
    this.nextAt = null;
    if (this.turnBased) this.giveTurn(this.round.turnIdx, startedAt);
    this.sync();
  }

  get capitals() {
    return this.game === 'capitals';
  }

  pickCountry() {
    if (this.kind === 'daily') {
      this.dailyKey = dailyKey();
      return dailyCountry(this.dailyKey, this.capitals);
    }
    return randomCountry(this.settings.level, this.settings.continent, this.usedCountries, this.capitals);
  }

  // ───────────────────────── tours de jeu ─────────────────────────

  /** Donne la main au prochain joueur présent à partir de la position `index` de l'ordre de jeu. */
  giveTurn(index, from = Date.now()) {
    const r = this.round;
    const n = this.order.length;
    for (let k = 0; k < n; k++) {
      const id = this.order[(index + k) % n];
      const p = this.players.get(id);
      if (p?.connected && p.r.status === 'playing') {
        r.turnIdx = (index + k) % n;
        r.turn = { id, endsAt: this.settings.turnTime ? Math.max(from, Date.now()) + this.settings.turnTime * 1000 : null };
        return;
      }
    }
    // Personne de disponible : la main attend le retour de quelqu'un.
    r.turnIdx = index % Math.max(1, n);
    r.turn = null;
  }

  passTurn(now = Date.now()) {
    this.giveTurn(this.round.turnIdx + 1, now);
  }

  requireTurn(p) {
    if (this.phase !== 'playing' || p.r.status !== 'playing') throw new GameError('notPlaying');
    if (Date.now() < this.round.startedAt) throw new GameError('notStarted');
    if (this.turnBased && this.round.turn?.id !== p.id) throw new GameError('notYourTurn');
  }

  // ───────────────────────── actions des joueurs ─────────────────────────

  guess(p, code) {
    this.requireTurn(p);
    const r = this.round;
    const now = Date.now();
    if (r.endsAt && now >= r.endsAt) {
      this.endRound(now);
      return;
    }
    if (!isCountry(code) || (this.capitals && !hasCapital(code))) throw new GameError(this.capitals ? 'unknownCapital' : 'unknownCountry');
    if (r.guesses.some((g) => g.c === code)) throw new GameError('dupCountry');
    if (realGuesses(r).length >= GLOBE_LIMITS.maxGuesses) throw new GameError('badRequest');

    const d = code === r.secret ? 0 : this.capitals ? capitalDistance(code, r.secret) : distance(code, r.secret);
    const found = code === r.secret;
    // Record de chaleur : plus proche que toutes les propositions précédentes (la toute première n'en est pas un).
    const hot = !found && r.best !== Infinity && d < r.best;
    if (!found) r.best = Math.min(r.best, d);
    const guess = { c: code, d, by: p.id, hot, found };
    // Capitales : chaque proposition indique aussi dans quelle direction chercher.
    if (this.capitals && !found) guess.dir = capitalCompass(code, r.secret).dir;
    r.guesses.push(guess);
    this.used = true;

    const st = p.stats;
    st.guesses++;
    if (!found) st.distSum += d;
    if (hot) st.records++;
    const k = country(code).k;
    if (!st.continents.includes(k)) st.continents.push(k);

    if (found) {
      st.found++;
      if (this.kind === 'chrono') return this.nextChronoCountry(p, false);
      r.foundBy = p.id;
      return this.endRound(now);
    }
    if (this.settings.limit && !this.solo && realGuesses(r).length >= this.settings.limit) {
      r.failed = true;
      return this.endRound(now);
    }
    if (this.turnBased) this.passTurn(now);
    this.sync();
  }

  /** Coopération : passer la main au suivant. Contre la montre : passer ce pays. */
  pass(p) {
    if (this.kind === 'chrono') {
      this.requireTurn(p);
      if (this.round.endsAt && Date.now() >= this.round.endsAt) return this.endRound();
      return this.nextChronoCountry(p, true);
    }
    if (!this.isCoop) throw new GameError('disabled');
    this.requireTurn(p);
    p.stats.passes++;
    this.addEntry({ c: null, d: null, by: p.id, pass: true });
    if (this.phase !== 'playing') return;
    this.passTurn();
    this.sync();
  }

  /** Ajoute une passe ou un temps écoulé ; une manche qui ne fait que tourner en rond finit par s'arrêter. */
  addEntry(entry) {
    const r = this.round;
    r.guesses.push(entry);
    if (r.guesses.length >= GLOBE_LIMITS.maxEntries) {
      r.failed = true;
      this.endRound();
    }
  }

  /** Contre la montre : pays trouvé (ou passé), on enchaîne aussitôt sur le suivant. */
  nextChronoCountry(p, skipped) {
    const r = this.round;
    const n = r.guesses.filter((g) => g.c).length;
    const hints = p.r.hints.length;
    const S = GLOBE_SCORING;
    const points = skipped ? 0 : Math.max(20, S.chronoBase + Math.max(0, S.chronoBonus - S.chronoStep * (n - 1)) - hints * S.hintCost);
    r.chain.push({ c: r.secret, n, skipped, points });
    p.score += points;
    if (r.chain.length >= GLOBE_LIMITS.maxChain) return this.endRound();
    r.secret = this.pickCountry();
    this.usedCountries.add(r.secret);
    r.guesses = [];
    r.best = Infinity;
    p.r.hints = [];
    this.sync();
  }

  /** Solo : abandonner et voir le pays. Coopération : l'hôte peut faire révéler le pays. */
  giveUp(p) {
    if (this.phase !== 'playing') throw new GameError('notPlaying');
    if (this.solo) {
      if (this.kind === 'chrono') return this.endRound(Date.now());
      if (p.r.status !== 'playing') throw new GameError('notPlaying');
    } else {
      if (!this.isCoop) throw new GameError('disabled');
      this.requireHost(p);
    }
    this.round.failed = true;
    this.endRound(Date.now());
  }

  hint(p, type) {
    if (this.phase !== 'playing' || p.r.status !== 'playing') throw new GameError('notPlaying');
    if (!this.settings.hints) throw new GameError('disabled');
    if (Date.now() < this.round.startedAt) throw new GameError('notStarted');
    if (typeof type !== 'string' || !(this.capitals ? CAPITAL_HINT_TYPES : HINT_TYPES).includes(type)) throw new GameError('badRequest');
    const r = this.round;
    const list = this.isCoop ? r.hints : p.r.hints;
    if (list.some((h) => h.type === type)) throw new GameError('hintUsed');
    const secret = country(r.secret);
    let hint;
    const named = this.capitals ? capital(r.secret) : secret; // ce qu'il faut trouver : la capitale ou le pays
    if (type === 'continent') hint = { type, k: secret.k, r: secret.r };
    else if (type === 'letter') hint = { type, fr: named.fr[0], en: named.en[0] };
    else if (type === 'length') hint = { type, fr: [...named.fr].filter((ch) => /\p{L}/u.test(ch)).length, en: [...named.en].filter((ch) => /\p{L}/u.test(ch)).length };
    else {
      // La boussole part de la proposition la plus proche (la sienne ou, en équipe, celle de n'importe qui).
      const mine = r.guesses.filter((g) => g.c && (!this.turnBased || this.isCoop || g.by === p.id));
      const from = (mine.length ? mine : r.guesses.filter((g) => g.c)).reduce((a, b) => (b.d < a.d ? b : a), { d: Infinity });
      if (!from.c) throw new GameError('needGuess');
      hint = { type, from: from.c, ...compass(from.c, r.secret) };
    }
    hint.by = p.id;
    list.push(hint);
    p.stats.hints++;
    this.sync();
  }

  ping(p, lon, lat) {
    if (this.solo || !this.settings.pings || this.phase !== 'playing') throw new GameError('disabled');
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) throw new GameError('badRequest');
    const now = Date.now();
    if (now - (p.lastPing ?? 0) < GLOBE_LIMITS.pingGapMs) return;
    p.lastPing = now;
    this.broadcast({ t: 'gping', id: p.id, lon: Math.round(lon * 100) / 100, lat: Math.round(lat * 100) / 100 });
  }

  attack() {
    throw new GameError('disabled');
  }

  // ───────────────────────── fin de manche, fin de partie ─────────────────────────

  endRound(now = Date.now()) {
    const r = this.round;
    if (this.phase !== 'playing') return;
    const S = GLOBE_SCORING;
    const count = realGuesses(r).length;
    r.turn = null;

    if (this.kind === 'chrono') {
      // Le pays en cours au moment du gong ne compte pas.
      for (const p of this.players.values()) {
        p.r.status = r.chain.some((x) => !x.skipped) ? 'won' : 'lost';
        p.r.points = p.score;
        p.r.parts = [['chrono', p.score]];
      }
    } else if (this.solo) {
      for (const p of this.players.values()) {
        const won = r.foundBy === p.id;
        p.r.status = won ? 'won' : 'lost';
        const parts = [];
        if (won) {
          parts.push(['found', Math.max(S.soloMin, S.soloBase - S.soloStep * (count - 1))]);
          if (p.r.hints.length) parts.push(['hints', -p.r.hints.length * S.hintCost]);
        }
        this.finishParts(p, parts);
      }
    } else if (this.isCoop) {
      const found = !!r.foundBy && !r.failed;
      let team = 0;
      if (found) team = Math.max(S.coopMin, S.coopBase - S.coopStep * (count - 1) - r.hints.length * S.hintCost);
      this.team += team;
      for (const p of this.players.values()) {
        if (p.r.status === 'spectating') continue;
        p.r.status = found ? 'won' : 'lost';
        this.finishParts(p, found ? [['team', team]] : []);
      }
    } else {
      for (const p of this.players.values()) {
        if (p.r.status === 'spectating') continue;
        const records = r.guesses.filter((g) => g.by === p.id && g.hot).length;
        const parts = [];
        if (r.foundBy === p.id) parts.push(['win', S.duelWin]);
        if (records > 0) parts.push(['records', records * S.duelRecord]);
        if (p.r.hints.length) parts.push(['hints', -p.r.hints.length * S.duelHintCost]);
        p.r.status = r.foundBy === p.id ? 'won' : 'lost';
        this.finishParts(p, parts);
      }
    }

    if (this.kind === 'chrono') {
      this.history.push({ chain: r.chain });
    } else {
      this.history.push({ country: r.secret, foundBy: r.foundBy, guesses: count, failed: r.failed || !r.foundBy });
    }
    if (this.history.length > 60) this.history.shift();
    this.phase = 'roundEnd';
    this.nextAt = this.solo ? null : now + LIMITS.nextMs;
    this.sync();
  }

  finishParts(p, parts) {
    const total = Math.max(0, parts.reduce((sum, [, v]) => sum + v, 0));
    p.r.parts = parts;
    p.r.points = total;
    if (this.isCoop) p.score = this.team;
    else p.score += total;
  }

  advance(by) {
    if (by) this.requireHost(by);
    if (this.phase !== 'roundEnd' || this.solo) throw new GameError('badPhase');
    this.nextRound();
  }

  computeAwards() {
    const players = [...this.players.values()];
    if (players.length < 2) return [];
    const best = (value, wantMax = true) => {
      let winner = null;
      let top = null;
      for (const p of players) {
        const v = value(p);
        if (v === null || v === undefined) continue;
        if (top === null || (wantMax ? v > top : v < top)) {
          top = v;
          winner = p;
        }
      }
      return winner ? { id: winner.id, value: top } : null;
    };
    const awards = [];
    const add = (key, res, ok = (v) => v > 0) => {
      if (res && ok(res.value)) awards.push({ key, id: res.id, value: res.value });
    };
    add('explorer', best((p) => p.stats.found));
    add('compass', best((p) => p.stats.records));
    add('eagle', best((p) => (p.stats.guesses - p.stats.found >= 3 ? Math.round(p.stats.distSum / (p.stats.guesses - p.stats.found)) : null), false), () => true);
    add('traveler', best((p) => p.stats.continents.length), (v) => v >= 3);
    if (this.isCoop) add('passer', best((p) => p.stats.passes));
    add('sleepy', best((p) => p.stats.timeouts));
    return awards;
  }

  // ───────────────────────── départs, horloge ─────────────────────────

  onPlayerRemoved(p) {
    if (this.phase !== 'playing' || !this.turnBased) return;
    const idx = this.order.indexOf(p.id);
    if (idx === -1) return;
    const wasTurn = this.round.turn?.id === p.id;
    this.order.splice(idx, 1);
    if (idx < this.round.turnIdx) this.round.turnIdx--;
    if (wasTurn || !this.round.turn) this.giveTurn(this.round.turnIdx);
  }

  join(secret, profile, ws, options) {
    const p = super.join(secret, profile, ws, options);
    // Le joueur dont c'était le tour revient, ou la main attendait quelqu'un : on relance.
    if (this.phase === 'playing' && this.turnBased && !this.round.turn) {
      this.giveTurn(this.round.turnIdx);
      this.sync();
    }
    return p;
  }

  revealsSecret() {
    return false; // personne ne connaît le pays avant la fin de la manche
  }

  tickGame(now) {
    const r = this.round;
    if (this.phase === 'playing') {
      if (r.endsAt && now >= r.endsAt) return this.endRound(now);
      if (!this.turnBased || now < r.startedAt) return;
      // Plus aucun joueur de la manche dans le salon (il ne reste que des spectateurs) : on la clôt.
      if (!this.order.some((id) => this.players.get(id)?.r.status === 'playing')) {
        r.failed = true;
        return this.endRound(now);
      }
      const holder = r.turn && this.players.get(r.turn.id);
      if (!r.turn) {
        this.giveTurn(r.turnIdx);
        if (r.turn) this.sync();
      } else if (!holder || (!holder.connected && now - holder.disconnectedAt > GLOBE_LIMITS.turnGraceMs)) {
        this.passTurn(now);
        this.sync();
      } else if (r.turn.endsAt && now >= r.turn.endsAt) {
        // Temps écoulé : la main passe, sans proposition.
        holder.stats.timeouts++;
        this.addEntry({ c: null, d: null, by: holder.id, pass: true, timeout: true });
        if (this.phase !== 'playing') return;
        this.passTurn(now);
        this.sync();
      }
    } else if (this.phase === 'roundEnd') {
      if (this.nextAt && now >= this.nextAt) this.nextRound();
    }
  }

  // ───────────────────────── diffusion ─────────────────────────

  view(me, now = Date.now()) {
    const r = this.round;
    const over = this.phase === 'roundEnd' || this.phase === 'gameEnd';
    return {
      t: 'state',
      now,
      game: this.game,
      code: this.code,
      solo: this.solo,
      kind: this.kind,
      phase: this.phase,
      hostId: this.hostId,
      you: me.id,
      settings: this.settings,
      roundIndex: this.roundIndex,
      totalRounds: this.totalRounds,
      nextAt: this.nextAt,
      dailyKey: this.dailyKey,
      team: this.team ?? 0,
      order: this.order ?? [],
      round: r && {
        startedAt: r.startedAt,
        endsAt: r.endsAt,
        turn: r.turn,
        guesses: r.guesses,
        // Le pays à trouver n'est donné qu'à la fin de la manche.
        secret: over ? r.secret : null,
        foundBy: r.foundBy,
        failed: r.failed,
        hints: this.isCoop ? r.hints : me.r.hints,
        chain: r.chain,
      },
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        connected: p.connected,
        score: p.score,
        status: p.r.status,
        hintsUsed: p.r.hints.length,
        points: over ? p.r.points : null,
        parts: over ? p.r.parts : null,
      })),
      history: this.phase === 'gameEnd' ? this.history : undefined,
      awards: this.phase === 'gameEnd' ? this.awards : undefined,
    };
  }
}

export { send };
