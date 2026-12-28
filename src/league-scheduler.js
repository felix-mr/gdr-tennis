// Draws for the A/B league season. Court types are fixed first (A, B, cross,
// challenge, mixed); a seeded search then assigns people to the slots.
import { MAX_ROUNDS } from './model.js';
import { pairKey, recentPairingHistory } from './pairing-policy.js';

const GAP_STEP = 0.08, GAP_COST = 110, EDGE_COST = 60, SAME_FOUR_COST = 500;
// Y and Z are uneven 3:1 courts. They count for nobody, so they appear only
// when no other layout keeps everyone within one game of each other.
const COURTS = { A: [4, 0], B: [0, 4], X: [2, 2], C: [3, 1], Y: [3, 1], Z: [1, 3] };
const KINDS = { A: [0, 0, 0, 0], B: [1, 1, 1, 1], X: [0, 1, 0, 1], C: [1, 0, 0, 0], Y: [1, 0, 0, 0], Z: [0, 1, 1, 1], M: [-1, -1, -1, -1] };
const FAIL_PAIRS = '고정 페어를 모두 유지하며 배정하지 못했습니다. 참석자·개인 경기 수를 조정하거나 일부 페어를 해제해 주세요.';
const FAIL_GAMES = '이 경기 수 조합으로 배정하지 못했습니다. 개인 경기 수를 고르게 조정해 주세요.';

export function generateLeagueSchedule(ids, rounds, { playing, challenger = null, strengths, perDay = {}, lockedPairs = [], quotas = null, timingPreferences = {}, previousSchedules = [], meetingDate = '', mode = 'league', random = Math.random, restarts = 4, steps = 8000 }) {
  if (ids.length < 4 || new Set(ids).size !== ids.length) throw new Error('참가자 4명 이상을 중복 없이 선택해 주세요.');
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_ROUNDS) throw new Error('모임 종료 시간을 시작 시간보다 뒤로 설정해 주세요.');
  const courts = ids.length >= 8 ? 2 : 1;
  if (quotas) {
    const total = ids.reduce((sum, id) => sum + quotas[id], 0);
    if (total % 4) throw new Error(`총 ${total}회 배정입니다. 복식은 총합이 4의 배수여야 합니다. 개인 경기 수를 조정해 주세요.`);
    if (total > 4 * courts * rounds || ids.some(id => quotas[id] > rounds)) throw new Error('조정한 경기 수를 모임 시간 안에 배정할 수 없습니다. 종료 시간을 늘리거나 경기 수를 줄여 주세요.');
  } else if (4 * courts * rounds < 2 * ids.length) throw new Error('모두 최소 2경기씩 하기에 시간이 부족합니다. 모임 시간을 늘려 주세요.');
  const crossed = lockedPairs.some(([a, b]) => playing[a] !== playing[b]);
  const split = mode !== 'mixed' && !crossed;
  const history = recentPairingHistory(previousSchedules, meetingDate, ids);
  let best = null, plan = null;
  // A stage is done once it gives a draw that keeps every fixed pair.
  const attempt = builds => { for (const build of builds) for (let run = 0; run < restarts || (lockedPairs.length && !best && run < 10 * restarts); run++) {
    const next = build(run), result = next && search(ids, next, { playing, strengths, lockedPairs, timingPreferences, history, random, steps });
    if (result && !result.splitPairs && (!best || result.cost < best.cost)) { best = result; plan = next; }
  } return !!best; };
  const league = candidate => chooseLayouts(ids, rounds, playing, quotas, candidate, lockedPairs.length > 0).map(layout => run => layoutPlan(ids, rounds, playing, layout, perDay, lockedPairs, quotas, random, run));
  const free = challenger && !lockedPairs.flat().includes(challenger) ? challenger : null;
  (split && free && attempt(league(free))) || (split && attempt(league(null))) || attempt([() => planMixed(ids, rounds, courts, perDay, lockedPairs, quotas, random)]);
  if (!best) throw new Error(lockedPairs.length ? FAIL_PAIRS : FAIL_GAMES);
  const matchMap = {}, partners = {}, fixed = new Set(lockedPairs.map(pair => pairKey(...pair)));
  for (const match of best.matches) {
    matchMap[`r${match.round}-c${match.court}`] = { round: match.round, court: match.court, teamA: match.slots.slice(0, 2), teamB: match.slots.slice(2) };
    for (const team of [match.slots.slice(0, 2), match.slots.slice(2)]) { const key = pairKey(...team); if (!fixed.has(key)) partners[key] = (partners[key] || 0) + 1; }
  }
  return { matchMap, partnerRepeats: Object.values(partners).reduce((sum, n) => sum + n - 1, 0), consecutiveRests: best.rests, challenger: plan.challenger || null, crossMatches: plan.types.flat().filter(type => type === 'X').length, uncounted: plan.types.flat().filter(type => type === 'Y' || type === 'Z').length, mixed: !!plan.mixed, cost: best.cost };
}

// Extra games go to units with the fewest games per attended day this season.
function pickQuotas(pool, pairs, total, perDay, random, first = null) {
  const base = Math.floor(total / pool.length), extra = total - base * pool.length;
  const known = pool.map(id => perDay[id]).filter(value => value !== null && value !== undefined), usual = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const inside = pairs.filter(pair => pool.includes(pair[0])), used = new Set(inside.flat());
  const units = [...inside, ...pool.filter(id => !used.has(id)).map(id => [id])].map(unit => ({ unit, value: unit.reduce((sum, id) => sum + (perDay[id] ?? usual), 0) / unit.length, tie: random() })).sort((a, b) => Number(b.unit[0] === first) - Number(a.unit[0] === first) || a.value - b.value || a.tie - b.tie).map(item => item.unit);
  const reach = Array.from({ length: units.length + 1 }, () => new Set()); reach[units.length].add(0);
  for (let i = units.length - 1; i >= 0; i--) for (const n of reach[i + 1]) { reach[i].add(n); reach[i].add(n + units[i].length); }
  if (!reach[0].has(extra)) return null;
  const more = new Set(); let left = extra;
  units.forEach((unit, i) => { if (left >= unit.length && reach[i + 1].has(left - unit.length)) { unit.forEach(id => more.add(id)); left -= unit.length; } });
  return Object.fromEntries(pool.map(id => [id, base + Number(more.has(id))]));
}

// Fewest uncounted games, then no forced partner repeats, then fewest cross
// games. Four people make only three different doubles games, so a small league
// needs AB-AB games (which count for everyone) to avoid repeating partners.
// Fixed pairs repeat on purpose and cannot be split by a cross game.
function chooseLayouts(ids, rounds, playing, manual, challenger, hasPairs) {
  const pools = [0, 1].map(league => ids.filter(id => playing[id] === league)), sizes = pools.map(pool => pool.length);
  if (Math.min(...sizes) < 4) return [];
  const total = manual ? ids.reduce((sum, id) => sum + manual[id], 0) : 8 * rounds, games = total / 4, base = Math.floor(total / ids.length);
  if (games < rounds || games > 2 * rounds) return [];
  const wanted = manual && pools.map(pool => pool.reduce((sum, id) => sum + manual[id], 0));
  const combinations = n => n * (n - 1) / 2;
  const forcedRepeats = layout => hasPairs ? 0 : Math.max(0, 2 * layout.A + layout.C + layout.Y - combinations(sizes[0])) + Math.max(0, 2 * layout.B + layout.Z - combinations(sizes[1]));
  const list = c => {
    const found = [];
    for (let odd = 0; odd <= Math.min(2, games - c); odd++) {
      for (let y = 0; y <= odd; y++) for (let x = 0; x + odd + c <= games; x++) for (let a = 0; a + x + odd + c <= games; a++) {
        const layout = { A: a, B: games - a - x - odd - c, X: x, C: c, Y: y, Z: odd - y };
        const slots = [0, 1].map(i => Object.entries(layout).reduce((sum, [type, n]) => sum + n * COURTS[type][i], 0));
        const fits = manual ? slots.every((n, i) => n === wanted[i]) : slots.every((n, i) => n >= base * sizes[i] && n <= Math.min(base + 1, rounds) * sizes[i]);
        if (fits) found.push({ ...layout, slots, odd, repeats: forcedRepeats(layout), challenger: c ? challenger : null });
      }
      const usable = found.sort((p, q) => p.repeats - q.repeats || p.X - q.X).filter(layout => arrange(layout, rounds, games, sizes, () => 0.5));
      if (usable.length) return usable.filter(layout => layout.X === usable[0].X && layout.repeats === usable[0].repeats).sort((p, q) => Math.abs(p.A - p.B) - Math.abs(q.A - q.B)).slice(0, 4);
      found.length = 0;
    }
    return [];
  };
  const plain = list(0);
  // A challenge must never be the reason for an additional mixed game.
  const challenge = challenger ? list(1) : [];
  if (!challenger) return plain;
  return challenge.length && plain.length && challenge[0].odd <= plain[0].odd && challenge[0].repeats <= plain[0].repeats && challenge[0].X <= plain[0].X ? challenge : [];
}
function layoutPlan(ids, rounds, playing, layout, perDay, pairs, manual, random, run) {
  const pools = [0, 1].map(league => ids.filter(id => playing[id] === league));
  const parts = manual ? [manual] : pools.map((pool, i) => pickQuotas(pool, pairs, layout.slots[i], perDay, random, run % 2 ? layout.challenger : null));
  if (!parts.every(Boolean)) return null;
  const games = layout.A + layout.B + layout.X + layout.C + layout.Y + layout.Z;
  return { types: arrange(layout, rounds, games, pools.map(pool => pool.length), random), quotas: Object.assign({}, ...parts), challenger: layout.challenger };
}
// Place court types into rounds so each round has enough of each league.
function arrange(layout, rounds, games, sizes, random) {
  const types = Object.keys(COURTS), left = Object.fromEntries(types.map(type => [type, layout[type]])), doubles = games - rounds;
  const combos = types.flatMap((first, i) => types.slice(i).map(second => [first, second])).sort((p, q) => Number(q.join('') === 'AB') - Number(p.join('') === 'AB')).filter(pair => [0, 1].every(i => COURTS[pair[0]][i] + COURTS[pair[1]][i] <= sizes[i]));
  const singles = types.map(type => [type]), dead = new Set();
  const fill = (two, one) => {
    if (!two && !one) return Object.values(left).every(n => !n) ? [] : null;
    const key = `${two}:${one}:${Object.values(left).join()}`; if (dead.has(key)) return null;
    for (const combo of two ? combos : singles) {
      for (const type of combo) left[type]--;
      const rest = Object.values(left).every(n => n >= 0) ? fill(two ? two - 1 : 0, two ? one : one - 1) : null;
      for (const type of combo) left[type]++;
      if (rest) return [combo, ...rest];
    }
    dead.add(key); return null;
  };
  const found = fill(doubles, rounds - doubles);
  if (!found) return null;
  const full = shuffle(found.filter(combo => combo.length === 2), random);
  return [...full, ...found.filter(combo => combo.length === 1)];
}
function planMixed(ids, rounds, courts, perDay, pairs, manual, random) {
  const total = manual ? ids.reduce((sum, id) => sum + manual[id], 0) : 4 * courts * rounds, games = total / 4;
  if (games < rounds && !manual) return null;
  const used = Math.max(Math.ceil(games / courts), manual ? Math.max(...Object.values(manual)) : 0), count = manual ? Math.max(used, Math.min(rounds, games)) : rounds;
  if (count > games) return null;
  const quotas = manual || pickQuotas(ids, pairs, total, perDay, random);
  if (!quotas || Object.values(quotas).some(n => n > count)) return null;
  const doubles = games - count;
  return { types: Array.from({ length: count }, (_, i) => i < doubles ? ['M', 'M'] : ['M']), quotas, mixed: true };
}
function shuffle(list, random) { return list.map(value => ({ value, tie: random() })).sort((a, b) => a.tie - b.tie).map(item => item.value); }

// A plays on the inner court (1) and B on the outer court (2) whenever only
// one game of that league is on. Cross games take whichever court is left.
function assignCourts(types, random) {
  const side = type => ['A', 'C', 'Y'].includes(type) ? 1 : ['B', 'Z'].includes(type) ? 2 : 0;
  if (types.length === 1) return [[types[0], side(types[0]) || 1]];
  const [first, second] = shuffle(types, random), swap = side(first) === 2 ? side(second) !== 2 : side(second) === 1 && side(first) !== 1;
  return swap ? [[second, 1], [first, 2]] : [[first, 1], [second, 2]];
}

function search(ids, plan, { playing, strengths, lockedPairs, timingPreferences, history, random, steps }) {
  const rounds = plan.types.length, left = { ...plan.quotas }, matches = [];
  // Full rounds need two courts; keep single-court rounds at the end.
  plan.types.forEach((types, index) => assignCourts(types, random).forEach(([type, court]) => {
    matches.push({ round: index + 1, court, type, kinds: KINDS[type], slots: [null, null, null, null] });
  }));
  const partnerOf = Object.fromEntries(lockedPairs.flatMap(([a, b]) => [[a, b], [b, a]]));
  // Filling each round from the largest remaining quotas always succeeds when
  // any assignment exists; locked pairs are then brought together by the search.
  for (let round = 1; round <= rounds; round++) {
    const own = matches.filter(match => match.round === round), taken = new Set();
    for (const match of own) if (match.type === 'C') { match.slots[0] = plan.challenger; taken.add(plan.challenger); left[plan.challenger]--; }
    for (const [kind, odd] of [[0, 0], [1, 1], [1, 0], [-1, 0]]) {
      const open = own.filter(match => !odd || match.type === 'Y').flatMap(match => match.slots.map((id, slot) => ({ match, slot })).filter(({ slot }) => !match.slots[slot] && match.kinds[slot] === kind));
      if (!open.length) continue;
      const reserve = id => id === plan.challenger && own.every(match => match.type !== 'C') && matches.some(match => match.type === 'C' && match.round > round) ? 1 : 0;
      const ties = {}, weight = id => left[id] - reserve(id);
      for (const id of ids) ties[id] = partnerOf[id] !== undefined && ties[partnerOf[id]] !== undefined ? ties[partnerOf[id]] : random();
      const ranked = ids.filter(id => (kind === -1 || playing[id] === kind) && !taken.has(id) && !(odd && id === plan.challenger) && weight(id) > 0).sort((a, b) => weight(b) - weight(a) || ties[a] - ties[b]);
      let pool = ranked.slice(0, open.length);
      // Do not start with a pair cut in half when an equal single is available.
      const alone = pool.find(id => partnerOf[id] !== undefined && !pool.includes(partnerOf[id]) && ranked.includes(partnerOf[id])), single = alone && ranked.slice(open.length).find(id => partnerOf[id] === undefined);
      if (single && weight(alone) < rounds - round + 1) pool = pool.map(id => id === alone ? single : id);
      const together = id => partnerOf[id] !== undefined && pool.includes(partnerOf[id]);
      pool.sort((a, b) => Number(together(b)) - Number(together(a)) || ties[a] - ties[b]);
      if (pool.length < open.length) return null;
      open.forEach(({ match, slot }, i) => { match.slots[slot] = pool[i]; taken.add(pool[i]); left[pool[i]]--; });
    }
  }
  if (Object.values(left).some(n => n)) return null;
  const index = Object.fromEntries(ids.map((id, i) => [id, i])), n = ids.length, value = ids.map(id => strengths[id] ?? 0.5);
  const fixed = new Int8Array(n * n), oldPartner = new Float64Array(n * n), oldOpponent = new Float64Array(n * n);
  for (const [a, b] of lockedPairs) fixed[index[a] * n + index[b]] = fixed[index[b] * n + index[a]] = 1;
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { const key = pairKey(ids[a], ids[b]); oldPartner[a * n + b] = history.partners[key] || 0; oldOpponent[a * n + b] = history.opponents[key] || 0; }
  const slots = matches.map(match => match.slots.map(id => index[id])), kindOf = ids.map(id => playing[id]), locked = ids.map(id => partnerOf[id] !== undefined ? index[partnerOf[id]] : -1);
  const partners = new Int16Array(n * n), opponents = new Int16Array(n * n), on = new Uint8Array(n * (rounds + 1));
  const masks = new Int32Array(slots.length);
  const early = ids.map(id => timingPreferences[id] === 'early'), late = ids.map(id => timingPreferences[id] === 'late');
  let rests = 0, splitPairs = 0;
  const evaluate = () => {
    partners.fill(0); opponents.fill(0); on.fill(0); let cost = 0; rests = 0; splitPairs = 0;
    for (let m = 0; m < slots.length; m++) {
      const [a, b, c, d] = slots[m], round = matches[m].round;
      for (const id of slots[m]) on[id * (rounds + 1) + round] = 1;
      // Meeting the same four again is worse than one break between games.
      masks[m] = 1 << a | 1 << b | 1 << c | 1 << d;
      for (let earlier = 0; earlier < m; earlier++) if (masks[earlier] === masks[m]) cost += SAME_FOUR_COST;
      const gap = Math.abs(value[a] + value[b] - value[c] - value[d]) / GAP_STEP; cost += 14 * gap * gap;
      for (const [x, y] of [[a, b], [c, d]]) {
        const key = x < y ? x * n + y : y * n + x;
        if (!fixed[key]) { cost += 1200 * partners[key] + 14 * oldPartner[key]; partners[key]++; }
        if (locked[x] !== -1 && locked[x] !== y) splitPairs++;
        if (locked[y] !== -1 && locked[y] !== x) splitPairs++;
      }
      for (const x of [a, b]) for (const y of [c, d]) { const key = x < y ? x * n + y : y * n + x; cost += 14 * opponents[key] + 4 * oldOpponent[key]; opponents[key]++; }
      if (matches[m].type === 'M') {
        const p = kindOf[a] + kindOf[b], q = kindOf[c] + kindOf[d];
        if (Math.abs(p - q) === 2) cost += 2500; else if (p !== q) cost += 160; else if (p === 1) cost += 15;
      }
    }
    cost += 4000 * splitPairs;
    for (let id = 0; id < n; id++) {
      let first = 0, last = 0;
      for (let r = 1; r <= rounds; r++) if (on[id * (rounds + 1) + r]) { first ||= r; last = r; }
      // Keep each person's games together: every break between games costs,
      // more so the second one, and a wait of two rounds is a last resort.
      // Resting before the first or after the last game is not a wait.
      let gaps = 0, streak = 0;
      for (let r = first; r <= last; r++) {
        if (on[id * (rounds + 1) + r]) { if (streak) { gaps++; cost += GAP_COST * (2 * gaps - 1); } streak = 0; }
        else if (++streak > 1) rests++;
      }

      if (!late[id]) cost += EDGE_COST * Math.max(0, first - 2) ** 2;
      if (!early[id]) cost += EDGE_COST * Math.max(0, rounds - last - 1) ** 2;
      if (early[id]) cost += (last - 1) * 25; if (late[id]) cost += (rounds - first) * 25;
    }
    return cost + 700 * rests;
  };
  const kinds = matches.map(match => match.kinds), pinned = matches.map(match => match.type === 'C');
  // The challenger's single A game is the pinned one, never an uneven court.
  const allowed = (id, m, slot) => (kinds[m][slot] === -1 || kinds[m][slot] === kindOf[id]) && !(matches[m].type === 'Y' && ids[id] === plan.challenger);
  const plays = (id, round) => on[id * (rounds + 1) + round] === 1;
  const place = (id, round) => { for (let m = 0; m < slots.length; m++) if (matches[m].round === round) { const slot = slots[m].indexOf(id); if (slot !== -1) return [m, slot]; } return null; };
  const pick = size => Math.floor(random() * size);
  let cost = evaluate(), bestCost = cost, bestRests = rests, bestSplit = splitPairs, bestSlots = slots.map(row => [...row]);
  for (let step = 0; step < steps; step++) {
    const temperature = 160 * (1 - step / steps) ** 2 + 0.5, changes = [];
    const swap = (m1, s1, m2, s2) => { if ((pinned[m1] && !s1) || (pinned[m2] && !s2)) return false; const a = slots[m1][s1], b = slots[m2][s2]; if (!allowed(a, m2, s2) || !allowed(b, m1, s1)) return false; slots[m1][s1] = b; slots[m2][s2] = a; changes.push([m1, s1, m2, s2]); return true; };
    const m = pick(slots.length), s = pick(4);
    // Read occupancy from the last accepted state before touching slots.
    evaluateOccupancy();
    if (random() < 0.45) {
      const same = matches.map((match, i) => i).filter(i => matches[i].round === matches[m].round), m2 = same[pick(same.length)], s2 = pick(4);
      if (m === m2 && s === s2) continue;
      if (!swap(m, s, m2, s2)) continue;
    } else {
      // x leaves round r for y, and y hands x a slot in a round x sits out.
      const x = slots[m][s], r = matches[m].round, resting = [];
      for (let id = 0; id < n; id++) if (id !== x && !plays(id, r) && allowed(id, m, s)) resting.push(id);
      if (!resting.length || (pinned[m] && !s)) continue;
      const y = resting[pick(resting.length)], choices = [];
      for (let q = 1; q <= rounds; q++) if (q !== r && plays(y, q) && !plays(x, q)) { const spot = place(y, q); if (!(pinned[spot[0]] && !spot[1]) && allowed(x, ...spot)) choices.push(spot); }
      if (!choices.length) continue;
      const [m2, s2] = choices[pick(choices.length)];
      if (!swap(m, s, m2, s2)) continue;
      // Move a locked partner along, so pairs change rounds together.
      const px = locked[x], py = locked[y], mate = s ^ 1, mate2 = s2 ^ 1;
      if ((px !== -1 && slots[m][mate] === px) || (py !== -1 && slots[m2][mate2] === py)) {
        const u = slots[m][mate], v = slots[m2][mate2];
        if (u !== v && !plays(v, r) && !plays(u, matches[m2].round)) swap(m, mate, m2, mate2);
      }
    }
    const next = evaluate();
    if (next <= cost || random() < Math.exp((cost - next) / temperature)) {
      cost = next;
      if (cost < bestCost - 1e-9) { bestCost = cost; bestRests = rests; bestSplit = splitPairs; bestSlots = slots.map(row => [...row]); }
    } else while (changes.length) { const [m1, s1, m2, s2] = changes.pop(), a = slots[m1][s1]; slots[m1][s1] = slots[m2][s2]; slots[m2][s2] = a; }
  }
  function evaluateOccupancy() { on.fill(0); for (let m = 0; m < slots.length; m++) for (const id of slots[m]) on[id * (rounds + 1) + matches[m].round] = 1; }
  return { cost: bestCost, rests: bestRests, splitPairs: bestSplit, matches: matches.map((match, m) => ({ ...match, slots: shuffleSides(bestSlots[m].map(i => ids[i]), random) })) };
}
function shuffleSides(slots, random) { const teams = [slots.slice(0, 2), slots.slice(2)]; if (random() < 0.5) teams.reverse(); return teams.flatMap(team => random() < 0.5 ? [team[1], team[0]] : team); }
