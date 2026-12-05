// Jeu Globe : distances, puis parties complètes avec de faux joueurs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, pause } from './helpers.js';
import { LIMITS } from '../server/room.js';
import { distance, compass, pool, dailyCountry, isCountry, country, randomCountry } from '../server/globe.js';
import { sanitizeGlobeSettings, GLOBE_DEFAULTS, GLOBE_LIMITS } from '../server/globe-room.js';

LIMITS.countdownMs = 0;

let app;
before(async () => {
  app = await boot();
});
after(async () => {
  await app.stop();
});

const by = (state, name) => state.players.find((p) => p.name === name);

/** Un pays de la liste qui n'est pas le bon (et pas déjà proposé). */
function wrong(room, n = 1) {
  const used = new Set(room.round.guesses.map((g) => g.c));
  return ['FRA', 'BRA', 'JPN', 'AUS', 'CAN', 'EGY', 'IND', 'MEX', 'ARG', 'NOR', 'KEN', 'CHN'].filter((c) => c !== room.round.secret && !used.has(c)).slice(0, n);
}

async function party(names, settings) {
  const players = [];
  for (const name of names) players.push(await app.player(name));
  const [host, ...guests] = players;
  host.send({ t: 'create', game: 'globe', secret: host.secret, profile: host.profile, settings });
  const { code } = await host.until((s) => s.phase === 'lobby');
  for (const g of guests) g.send({ t: 'join', secret: g.secret, code, profile: g.profile });
  await Promise.all(players.map((p) => p.until((s) => s.players.length === names.length)));
  return { players, code, room: app.room(code) };
}

test('distances : voisins à 0, mers étroites courtes, continents lointains', () => {
  assert.equal(distance('FRA', 'ESP'), 0);
  assert.equal(distance('ESP', 'FRA'), 0);
  assert.ok(distance('FRA', 'GBR') < 100);
  assert.ok(distance('JPN', 'KOR') < 150);
  assert.ok(distance('NOR', 'NZL') > 10_000);
  assert.ok(distance('DEU', 'POL') === 0 && distance('DEU', 'ITA') > 0 && distance('DEU', 'ITA') < 400);
  assert.equal(compass('FRA', 'NOR').dir, 'N');
  assert.equal(compass('ESP', 'ITA').dir, 'E');
  assert.ok(isCountry('TUV') && !isCountry('XXX') && !isCountry('__proto__'));
});

test('niveaux et pays du jour', () => {
  const easy = pool('easy');
  const normal = pool('normal');
  const hard = pool('hard');
  assert.ok(easy.length > 50 && normal.length > easy.length && hard.length > normal.length);
  assert.ok(easy.includes('BRA') && !easy.includes('LUX') && normal.includes('LUX') && hard.includes('VAT'));
  assert.ok(!hard.includes('ATA') && !hard.includes('GRL'), 'ni l’Antarctique ni les territoires à trouver');
  assert.ok(pool('normal', 'europe').every((c) => country(c).k === 'europe'));
  assert.ok(pool('easy', 'oceania').length >= 6, 'un continent trop petit est élargi');
  assert.equal(dailyCountry('2026-12-01'), dailyCountry('2026-12-01'));
  const days = new Set(Array.from({ length: 20 }, (_, i) => dailyCountry(`2026-03-${String(i + 1).padStart(2, '0')}`)));
  assert.ok(days.size > 14);
});

test('réglages : les valeurs invalides sont ignorées', () => {
  assert.deepEqual(sanitizeGlobeSettings({ mode: 'x', level: 'god', continent: 'mars', rounds: 99, turnTime: 3, limit: 2, hints: 'oui' }), { ...GLOBE_DEFAULTS });
  const s = sanitizeGlobeSettings({ mode: 'coop', level: 'hard', continent: 'africa', rounds: 3, turnTime: 0, limit: 20, pings: false });
  assert.deepEqual(s, { ...GLOBE_DEFAULTS, mode: 'coop', level: 'hard', continent: 'africa', rounds: 3, turnTime: 0, limit: 20, pings: false });
});

test('solo : propositions, distances, indices, victoire, le pays reste secret', async () => {
  const a = await app.player('Ana');
  a.send({ t: 'create', game: 'globe', secret: a.secret, profile: a.profile, solo: true, kind: 'free', settings: { level: 'easy' } });
  let s = await a.until((x) => x.phase === 'playing');
  assert.equal(s.game, 'globe');
  assert.equal(s.round.secret, null);
  const room = app.room(s.code);
  const secret = room.round.secret;

  a.send({ t: 'guess', code: 'ZZZ' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'unknownCountry');
  a.send({ t: 'hint', type: 'compass' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'needGuess');

  const [w1, w2] = wrong(room, 2);
  a.send({ t: 'guess', code: w1 });
  s = await a.until((x) => x.round.guesses.length === 1);
  assert.equal(s.round.guesses[0].d, distance(w1, secret));
  assert.equal(s.round.guesses[0].hot, false, 'la toute première proposition n’est pas un record');
  a.send({ t: 'guess', code: w1 });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'dupCountry');
  a.send({ t: 'pass' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'disabled', 'pas de « passer » en solo libre');

  a.send({ t: 'hint', type: 'continent' });
  a.send({ t: 'hint', type: 'compass' });
  a.send({ t: 'hint', type: 'letter' });
  s = await a.until((x) => x.round.hints.length === 3);
  const hints = Object.fromEntries(s.round.hints.map((h) => [h.type, h]));
  assert.equal(hints.continent.k, country(secret).k);
  assert.equal(hints.letter.fr, country(secret).fr[0]);
  assert.equal(hints.compass.from, w1);
  a.send({ t: 'hint', type: 'letter' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'hintUsed');

  a.send({ t: 'guess', code: w2 });
  await a.until((x) => x.round.guesses.length === 2);
  for (const text of a.raw) {
    const m = JSON.parse(text);
    if (m.t === 'state' && m.phase === 'playing') assert.ok(!text.includes(`"secret":"${secret}"`), 'le pays ne fuit pas pendant la manche');
  }
  a.send({ t: 'guess', code: secret });
  s = await a.until((x) => x.phase === 'roundEnd');
  assert.equal(s.round.secret, secret);
  assert.equal(by(s, 'Ana').status, 'won');
  // 3 essais : 220 − 2×12, moins 3 indices à 30.
  assert.equal(by(s, 'Ana').points, 220 - 24 - 90);

  a.send({ t: 'start' });
  s = await a.until((x) => x.phase === 'playing' && x.round.guesses.length === 0);
  assert.notEqual(app.room(s.code).round.secret, secret);
  a.send({ t: 'giveup' });
  s = await a.until((x) => x.phase === 'roundEnd');
  assert.equal(by(s, 'Ana').status, 'lost');
  assert.ok(s.round.secret);
});

test('solo : pays du jour identique pour tous ; contre la montre enchaîne les pays', async () => {
  const a = await app.player('Ana');
  const b = await app.player('Bob');
  for (const c of [a, b]) c.send({ t: 'create', game: 'globe', secret: c.secret, profile: c.profile, solo: true, kind: 'daily' });
  const sa = await a.until((x) => x.phase === 'playing');
  const sb = await b.until((x) => x.phase === 'playing');
  assert.equal(app.room(sa.code).round.secret, app.room(sb.code).round.secret);
  assert.equal(app.room(sa.code).round.secret, dailyCountry(sa.dailyKey));
  assert.equal(sa.settings.hints, false);

  const c = await app.player('Cleo');
  c.send({ t: 'create', game: 'globe', secret: c.secret, profile: c.profile, solo: true, kind: 'chrono', settings: { chrono: 120 } });
  let s = await c.until((x) => x.phase === 'playing');
  assert.equal(s.round.endsAt - s.round.startedAt, 120_000);
  const room = app.room(s.code);
  const first = room.round.secret;
  c.send({ t: 'guess', code: wrong(room)[0] });
  await c.until((x) => x.round.guesses.length === 1);
  c.send({ t: 'guess', code: first });
  s = await c.until((x) => x.round.chain.length === 1);
  assert.equal(s.phase, 'playing');
  assert.deepEqual(s.round.chain[0], { c: first, n: 2, skipped: false, points: 100 + 54 });
  assert.equal(s.round.guesses.length, 0);
  assert.notEqual(room.round.secret, first);
  c.send({ t: 'pass' });
  s = await c.until((x) => x.round.chain.length === 2);
  assert.equal(s.round.chain[1].skipped, true);
  room.round.endsAt = Date.now() - 1;
  s = await c.until((x) => x.phase === 'roundEnd');
  assert.equal(by(s, 'Cleo').score, 154);
});

test('duel : chacun son tour, records de chaleur, le premier qui trouve gagne', async () => {
  const { players, room } = await party(['Ana', 'Bob'], { mode: 'duel', rounds: 2, turnTime: 30, level: 'easy' });
  const [a, b] = players;
  a.send({ t: 'start' });
  let s = await a.until((x) => x.phase === 'playing');
  const first = players.find((p) => p.state.you === s.round.turn.id);
  const second = first === a ? b : a;
  assert.ok(s.round.turn.endsAt > s.now);

  second.send({ t: 'guess', code: 'FRA' });
  assert.equal((await second.next((m) => m.t === 'err')).code, 'notYourTurn');
  second.send({ t: 'pass' });
  assert.equal((await second.next((m) => m.t === 'err')).code, 'disabled', 'pas de « passer » en duel');

  const [w1, w2] = wrong(room, 2);
  first.send({ t: 'guess', code: w1 });
  s = await second.until((x) => x.round.guesses.length === 1);
  assert.equal(s.round.turn.id, second.state.you, 'la main passe');
  assert.equal(s.round.guesses[0].c, w1, 'tout le monde voit la carte commune');
  second.send({ t: 'gping', lon: 2.35, lat: 48.85 });
  const ping = await first.next((m) => m.t === 'gping');
  assert.equal(ping.id, second.state.you);
  second.send({ t: 'guess', code: w2 });
  await first.until((x) => x.round.guesses.length === 2);
  first.send({ t: 'guess', code: room.round.secret });
  s = await second.until((x) => x.phase === 'roundEnd');
  const winner = s.players.find((p) => p.id === first.state.you);
  assert.equal(winner.status, 'won');
  assert.ok(winner.points >= 100);

  // Temps de tour écoulé : la main passe sans proposition.
  room.nextAt = Date.now();
  s = await a.until((x) => x.phase === 'playing' && x.roundIndex === 1);
  const holder = s.round.turn.id;
  room.round.turn.endsAt = Date.now() - 1;
  s = await a.until((x) => x.round.turn && x.round.turn.id !== holder);
  assert.equal(s.round.guesses[0].timeout, true);
});

test('coopération : passer la main, indices partagés, score d’équipe, déconnexion', async () => {
  const { players, room } = await party(['Ana', 'Bob', 'Cleo'], { mode: 'coop', rounds: 2, turnTime: 0, level: 'easy' });
  const [a, , c] = players;
  a.send({ t: 'start' });
  let s = await a.until((x) => x.phase === 'playing');
  const holder = () => players.find((p) => p.state.you === app.room(s.code).round.turn.id);

  let p1 = holder();
  p1.send({ t: 'pass' });
  s = await a.until((x) => x.round.guesses.length === 1);
  assert.equal(s.round.guesses[0].pass, true);
  const p2 = holder();
  assert.notEqual(p2, p1);
  p2.send({ t: 'hint', type: 'continent' });
  s = await c.until((x) => x.round.hints.length === 1);
  assert.equal(s.round.hints[0].k, country(room.round.secret).k, 'l’indice est partagé avec toute l’équipe');
  const other = players.find((p) => p !== p2);
  other.send({ t: 'hint', type: 'continent' });
  assert.equal((await other.next((m) => m.t === 'err')).code, 'hintUsed');

  // Le joueur qui a la main se déconnecte : elle passe au suivant. (Pas l'hôte : il sert plus loin.)
  if (holder() === a) {
    const before = room.round.guesses.length;
    a.send({ t: 'pass' });
    s = await a.until((x) => x.round.guesses.length === before + 1);
  }
  const leaving = holder();
  const leaveGrace = 5_000;
  await leaving.close();
  const rest = players.filter((p) => p !== leaving);
  await rest[0].until((x) => x.players.find((p) => p.id === leaving.state.you).connected === false);
  room.players.get(leaving.state.you).disconnectedAt = Date.now() - leaveGrace - 1;
  s = await rest[0].until((x) => x.round.turn && x.round.turn.id !== leaving.state.you);
  p1 = holder();
  p1.send({ t: 'guess', code: wrong(room)[0] });
  await rest[0].until((x) => x.round.guesses.filter((g) => g.c).length === 1);
  holder().send({ t: 'guess', code: room.round.secret });
  s = await rest[0].until((x) => x.phase === 'roundEnd');
  // 2 propositions, 1 indice : 200 − 10 − 30.
  assert.equal(s.team, 160);
  assert.ok(s.players.filter((p) => p.status !== 'spectating').every((p) => p.score === 160));

  // L'hôte peut faire révéler un pays introuvable.
  room.nextAt = Date.now();
  await a.until((x) => x.phase === 'playing' && x.roundIndex === 1);
  const guest = rest.find((p) => p !== a);
  guest.send({ t: 'giveup' });
  assert.equal((await guest.next((m) => m.t === 'err')).code, 'notHost');
  a.send({ t: 'giveup' });
  s = await a.until((x) => x.phase === 'roundEnd');
  assert.equal(s.round.failed, true);
  assert.equal(s.team, 160);
  room.nextAt = Date.now();
  s = await a.until((x) => x.phase === 'gameEnd');
  assert.equal(s.history.length, 2);
  await pause(10);
});

test('mélange des jeux : un salon de mots refuse les messages du globe', async () => {
  const a = await app.player('Ana');
  a.send({ t: 'create', secret: a.secret, profile: a.profile, settings: {} });
  await a.until((x) => x.phase === 'lobby' && x.game === 'words');
  a.send({ t: 'pass' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'disabled');
  a.send({ t: 'gping', lon: 1, lat: 1 });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'disabled');
});

test('outre-mer et tirages : la France n’est pas voisine du Brésil ; un réservoir épuisé repart à zéro', () => {
  assert.ok(distance('FRA', 'BRA') > 5000, 'la Guyane ne compte pas dans les distances');
  assert.equal(distance('FRA', 'BEL'), 0);
  const used = new Set();
  const list = pool('easy', 'oceania');
  const seen = [];
  for (let i = 0; i < list.length * 2; i++) {
    const c = randomCountry('easy', 'oceania', used);
    if (seen.length) assert.notEqual(c, seen[seen.length - 1], 'jamais deux fois de suite');
    used.add(c);
    seen.push(c);
  }
  assert.equal(new Set(seen.slice(0, list.length)).size, list.length, 'chaque pays une fois avant de repartir');
});

test('cas limites : passes et temps écoulés ne comptent pas comme essais, pas de faux record, rien ne tourne à l’infini', async () => {
  const { players, room } = await party(['Ana', 'Bob'], { mode: 'coop', limit: 5, turnTime: 0, level: 'easy' });
  const [a, b] = players;
  a.send({ t: 'start' });
  await a.until((x) => x.phase === 'playing');
  const holder = () => players.find((p) => p.state.you === room.round.turn.id);
  for (let i = 0; i < 4; i++) {
    const h = holder();
    h.send({ t: 'pass' });
    await a.until((x) => x.round.guesses.length === i + 1);
  }
  holder().send({ t: 'guess', code: wrong(room)[0] });
  let s = await a.until((x) => x.round.guesses.length === 5);
  assert.equal(s.phase, 'playing', '4 passes + 1 essai : la limite de 5 essais n’est pas atteinte');
  assert.equal(s.round.guesses[4].hot, false, 'la première vraie proposition n’est pas un record');

  // Des passes à l'infini finissent par arrêter la manche.
  room.round.guesses.length = 0;
  for (let i = 0; i < GLOBE_LIMITS.maxEntries - 1; i++) room.round.guesses.push({ c: null, pass: true, by: a.state.you });
  holder().send({ t: 'pass' });
  s = await b.until((x) => x.phase === 'roundEnd');
  assert.equal(s.round.failed, true);
});

test('duel : si tous les joueurs partent, le spectateur n’est pas coincé ; pays du jour non rejouable', async () => {
  const { players, code, room } = await party(['Ana', 'Bob'], { mode: 'duel', turnTime: 0 });
  const [a, b] = players;
  a.send({ t: 'start' });
  await a.until((x) => x.phase === 'playing');
  const c = await app.player('Cleo');
  c.send({ t: 'join', code, secret: c.secret, profile: c.profile });
  let s = await c.until((x) => x.phase === 'playing');
  assert.equal(by(s, 'Cleo').status, 'spectating');
  a.send({ t: 'leave' });
  b.send({ t: 'leave' });
  s = await c.until((x) => x.phase === 'roundEnd');
  assert.equal(s.hostId, s.you);
  assert.equal(room.round.failed, true);

  const d = await app.player('Dan');
  d.send({ t: 'create', game: 'globe', secret: d.secret, profile: d.profile, solo: true, kind: 'daily' });
  await d.until((x) => x.phase === 'playing');
  d.send({ t: 'giveup' });
  await d.until((x) => x.phase === 'roundEnd');
  d.send({ t: 'start' });
  assert.equal((await d.next((m) => m.t === 'err')).code, 'badPhase');
});

test('capitales : distance entre capitales, direction, indices propres, le pays reste secret', async () => {
  const { capital, hasCapital, capitalDistance, capitalCompass, pool: poolOf } = await import('../server/globe.js');
  assert.equal(capital('FRA').fr, 'Paris');
  assert.ok(Math.abs(capitalDistance('FRA', 'GBR') - 344) < 25, 'Paris–Londres ≈ 344 km');
  assert.equal(capitalCompass('FRA', 'ESP').dir, 'SO');
  assert.ok(poolOf('normal', 'world', true).every(hasCapital));

  const a = await app.player('Ana');
  a.send({ t: 'create', game: 'capitals', secret: a.secret, profile: a.profile, solo: true, kind: 'free', settings: { level: 'easy' } });
  let s = await a.until((x) => x.phase === 'playing');
  assert.equal(s.game, 'capitals');
  const room = app.room(s.code);
  const secret = room.round.secret;
  assert.ok(hasCapital(secret));
  const [w] = wrong(room, 1);
  a.send({ t: 'guess', code: w });
  s = await a.until((x) => x.round.guesses.length === 1);
  assert.equal(s.round.guesses[0].d, capitalDistance(w, secret));
  assert.equal(s.round.guesses[0].dir, capitalCompass(w, secret).dir);
  a.send({ t: 'hint', type: 'compass' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'badRequest', 'pas de boussole : chaque proposition donne déjà la direction');
  a.send({ t: 'hint', type: 'length' });
  a.send({ t: 'hint', type: 'letter' });
  s = await a.until((x) => x.round.hints.length === 2);
  const hints = Object.fromEntries(s.round.hints.map((x) => [x.type, x]));
  assert.equal(hints.letter.fr, capital(secret).fr[0]);
  assert.ok(hints.length.fr > 0);
  a.send({ t: 'guess', code: 'ATA' });
  assert.equal((await a.next((m) => m.t === 'err')).code, 'unknownCapital');
  for (const text of a.raw) if (JSON.parse(text).phase === 'playing') assert.ok(!text.includes(`"secret":"${secret}"`));
  a.send({ t: 'guess', code: secret });
  s = await a.until((x) => x.phase === 'roundEnd');
  assert.equal(s.round.secret, secret);
  assert.equal(s.players[0].status, 'won');

  // Duel de capitales : même mécanique de tours que le Globe.
  const b = await app.player('Bob');
  b.send({ t: 'create', game: 'capitals', secret: b.secret, profile: b.profile, settings: { mode: 'duel' } });
  s = await b.until((x) => x.phase === 'lobby');
  assert.equal(s.game, 'capitals');
});
