import test from 'node:test';
import assert from 'node:assert/strict';
import players from '../data/players.json' with { type: 'json' };
import periods from '../data/periods.json' with { type: 'json' };
import baseline from '../data/strength-baseline.json' with { type: 'json' };
import leagueData from '../data/leagues.json' with { type: 'json' };
import { recordsFrom, validateSession, outcome } from '../src/model.js';
import { membersForPeriod } from '../src/roster.js';
import { encodeSession, encodeRounds, decodeSession } from '../src/session-codec.js';
import { attendanceStats, creditedPlayers, creditedRecords, leaguesAt, leagueStandings, matchKind, meetingPlan, missingScores, rankByRate, rateStandings, seasonBounds, seasonOf } from '../src/league-policy.js';
import { generateLeagueSchedule } from '../src/league-scheduler.js';
import { withinPeriod, periodLabel } from '../src/periods.js';

const { a: A, b: B } = leagueData.seasons['2027-S1'], known = players.map(player => player.id);
const leagues = { a: A, b: B }, guests = { guest001: { name: '손님' } };
const seeded = value => () => { value = (Math.imul(value, 1664525) + 1013904223) >>> 0; return value / 4294967296; };
const sunday = n => new Date(Date.UTC(2027, 0, 3 + 7 * n)).toISOString().slice(0, 10);
// One meeting per entry: [present ids, matches as [teamA, teamB, scoreA, scoreB]].
function build(meetings, extra = {}) {
  const state = { sessions: {}, results: {} };
  meetings.forEach(([present, matches, options = {}], index) => {
    const date = options.date || sunday(index);
    state.sessions[date] = { date, participantIds: present, fixedPlayerIds: present.filter(id => !id.startsWith('guest')), guests: {}, startTime: '19:00', endTime: '21:00', roundMinutes: 30, leagues, callups: {}, matchMap: {}, ...extra, ...options };
    matches.forEach(([teamA, teamB, scoreA, scoreB], i) => {
      const id = `r${i + 1}-c1`;
      state.sessions[date].matchMap[id] = { round: i + 1, court: 1, teamA, teamB };
      if (scoreA !== undefined) state.results[`${date}_${id}`] = { scoreA, scoreB, outcome: outcome(scoreA, scoreB), revision: 1 };
    });
  });
  return state;
}

test('first season roster: A 7 and B 8, and exactly the first-quarter members', () => {
  assert.equal(A.length, 7); assert.equal(B.length, 8);
  assert.deepEqual(membersForPeriod('2027-Q1', players, periods).map(player => player.id).sort(), [...A, ...B].sort());
  assert.equal(membersForPeriod('2027-S1', players, periods).length, 15);
  assert.equal(players.find(player => player.id === 'gdr025').gender, 'female');
});
test('two-month seasons and the year are selectable periods', () => {
  assert.equal(seasonOf('2027-02-28'), '2027-S1'); assert.equal(seasonOf('2027-03-07'), '2027-S2'); assert.equal(seasonOf('2027-12-26'), '2027-S6');
  assert.deepEqual(seasonBounds('2027-S6'), { start: '2027-11-01', endBefore: '2028-01-01' });
  assert.equal(withinPeriod('2027-S1', '2027-02-28'), true); assert.equal(withinPeriod('2027-S1', '2027-03-01'), false); assert.equal(withinPeriod('2027', '2026-12-31'), false);
  assert.equal(periodLabel('2027-S2'), '2027년 3~4월 시즌'); assert.equal(periodLabel('2027'), '2027년 전체');
});
test('results count for same-league and AB-AB games, and never for guests or 3:1 games', () => {
  const credit = (teamA, teamB, callups = {}) => creditedPlayers({ teamA, teamB }, { leagues, guests, callups }).sort();
  assert.deepEqual(credit(A.slice(0, 2), A.slice(2, 4)), A.slice(0, 4).sort());
  assert.deepEqual(credit([A[0], 'guest001'], A.slice(2, 4)), [A[0], A[2], A[3]].sort());
  assert.deepEqual(credit([A[0], B[0]], [B[1], A[1]]), [A[0], A[1], B[0], B[1]].sort());
  assert.deepEqual(credit([A[0], B[0]], [B[1], 'guest001']), [A[0], B[0], B[1]].sort());
  assert.deepEqual(credit([A[0], B[0]], A.slice(1, 3)), []);
  assert.deepEqual(credit(A.slice(0, 2), B.slice(0, 2)), []);
  assert.deepEqual(credit([A[0], B[0]], A.slice(1, 3), { [B[0]]: 'fill' }), A.slice(0, 3).sort());
  assert.deepEqual(credit([A[0], B[0]], A.slice(1, 3), { [B[0]]: 'challenge' }), A.slice(0, 3).sort());
  // The challenger's ordinary B games still count for everyone.
  assert.deepEqual(credit(B.slice(0, 2), B.slice(2, 4), { [B[0]]: 'challenge' }), B.slice(0, 4).sort());
  // Called up: only a win counts. Called down: every result counts.
  const scored = (teamA, teamB, outcome, callups) => creditedPlayers({ teamA, teamB, outcome }, { leagues, guests, callups }).sort();
  for (const kind of ['fill', 'challenge']) for (const [outcome, counts] of [['teamA', true], ['teamB', false], ['draw', false]]) assert.deepEqual(scored([A[0], B[0]], A.slice(1, 3), outcome, { [B[0]]: kind }), [...A.slice(0, 3), ...(counts ? [B[0]] : [])].sort());
  for (const outcome of ['teamA', 'teamB', 'draw', undefined]) assert.deepEqual(scored([A[0], B[0]], B.slice(1, 3), outcome, { [A[0]]: 'fill' }), [A[0], ...B.slice(0, 3)].sort());
  assert.equal(matchKind({ teamA: [A[0], B[0]], teamB: A.slice(1, 3) }, { leagues, guests: {}, callups: { [B[0]]: 'challenge' } }).label, 'A · 도전 콜업');
});
test('rank uses half wins, then score difference per game, then shares the place', () => {
  const row = (id, wins, draws, losses, scored, conceded) => ({ id, name: id, games: wins + draws + losses, wins, draws, losses, scored, conceded });
  const rows = rankByRate([row('a', 1, 0, 1, 10, 10), row('b', 0, 2, 0, 10, 10), row('c', 2, 0, 2, 24, 20), row('d', 3, 0, 1, 24, 10), row('e', 0, 0, 0, 0, 0), { ...row('f', 4, 0, 0, 24, 0), short: true }]);
  assert.deepEqual(rows.map(item => [item.id, item.rank]), [['d', 1], ['c', 2], ['a', 3], ['b', 3], ['e', null], ['f', null]].sort((x, y) => rows.findIndex(r => r.id === x[0]) - rows.findIndex(r => r.id === y[0])));
  assert.equal(rows.at(-1).id, 'f'); assert.equal(rows[2].winRate, 50);
});
test('no attendance bar for three meetings, 30 percent of held meetings from the fourth', () => {
  const game = [A.slice(0, 2), A.slice(2, 4), 6, 3], full = A.slice(0, 4), others = B.slice(0, 4), other = [others.slice(0, 2), others.slice(2), 6, 3];
  const make = n => build([[full, [game]], ...Array.from({ length: n - 1 }, () => [others, [other]])]);
  const at = n => { const state = make(n); return leagueStandings(state, recordsFrom(state), players, '2027-S1', { today: sunday(n - 1) }); };
  assert.equal(at(3).provisional, true); assert.ok(at(3).tables[0].find(row => row.id === A[0]).rank);
  assert.equal(at(4).provisional, false); assert.equal(at(4).tables[0].find(row => row.id === A[0]).rank, null);
  const nine = build(Array.from({ length: 9 }, (_, i) => i < 3 ? [full, [game]] : [others, [other]]));
  assert.ok(leagueStandings(nine, recordsFrom(nine), players, '2027-S1', { today: '2027-02-28' }).tables[0].find(row => row.id === A[0]).rank);
  const two = build(Array.from({ length: 9 }, (_, i) => i < 2 ? [full, [game]] : [others, [other]]));
  assert.equal(leagueStandings(two, recordsFrom(two), players, '2027-S1', { today: '2027-02-28' }).tables[0].find(row => row.id === A[0]).rank, null);
});
function fullSeason() {
  return build(Array.from({ length: 9 }, () => [[...A, ...B], [[[A[0], A[1]], [A[5], A[6]], 6, 1], [[A[2], A[3]], [A[4], A[5]], 6, 5], [[B[0], B[1]], [B[5], B[6]], 6, 1], [[B[2], B[3]], [B[4], B[5]], 6, 5]]]));
}
test('season end swaps the bottom two of A with the top two of B from March', () => {
  const state = fullSeason();
  const before = leaguesAt(state, '2027-02-28'), after = leaguesAt(state, '2027-03-07');
  assert.equal(before[A[6]], 0);
  assert.deepEqual([after[A[5]], after[A[6]], after[B[0]], after[B[1]]], [1, 1, 0, 0]);
  assert.equal(Object.values(after).filter(value => value === 0).length, 7);
  assert.equal(leagueStandings(state, recordsFrom(state), players, '2027-S1', { today: '2027-03-01' }).over, true);
  assert.equal(leagueStandings(state, recordsFrom(state), players, '2027-S2', { today: '2027-03-01' }).meetings, 0);
});
test('the first saved draw of a season freezes its leagues against late score changes', () => {
  const state = fullSeason(), before = leaguesAt(state, '2027-03-07');
  const frozen = { a: Object.keys(before).filter(id => before[id] === 0), b: Object.keys(before).filter(id => before[id] === 1) };
  state.sessions['2027-03-07'] = { ...state.sessions['2027-02-28'], date: '2027-03-07', leagues: frozen };
  for (const key of Object.keys(state.results)) if (key.endsWith('r1-c1')) state.results[key] = { ...state.results[key], scoreA: 0, scoreB: 6, outcome: 'teamB' };
  assert.deepEqual(leaguesAt(state, '2027-03-14'), before);
  delete state.sessions['2027-03-07'];
  assert.notDeepEqual(leaguesAt(state, '2027-03-14'), before);
});
test('absentees and mid-season arrivals are not swapped; joiners count from their first day', () => {
  const state = fullSeason();
  for (const [index, session] of Object.values(state.sessions).entries()) if (index > 1) { session.fixedPlayerIds = session.fixedPlayerIds.filter(id => id !== B[0]); session.participantIds = session.fixedPlayerIds; session.matchMap['r3-c1'].teamA = [B[2], B[1]]; }
  assert.equal(leaguesAt(state, '2027-03-07')[B[0]], 1);
  const data = { seasons: leagueData.seasons, changes: [{ id: 'gdr015', league: 1, from: '2027-02-07' }, { id: 'gdr010', league: null, from: '2027-02-14' }] };
  assert.equal(leaguesAt(state, '2027-01-31', data).gdr015, undefined); assert.equal(leaguesAt(state, '2027-02-07', data).gdr015, 1); assert.equal(leaguesAt(state, '2027-02-14', data).gdr010, undefined);
  assert.equal(attendanceStats(state, '2027-S1', ['gdr015'], '2027-03-01', data).rows.gdr015.meetings, 4);
  assert.equal(leaguesAt(state, '2027-03-07', data).gdr015, 1);
});
test('moving up needs 40 percent of the meetings: 3 of 9 keeps a rank only, 4 of 9 moves', () => {
  const run = count => {
    const state = fullSeason();
    for (const [index, session] of Object.values(state.sessions).entries()) if (index >= count) { session.fixedPlayerIds = session.fixedPlayerIds.filter(id => id !== B[0]); session.participantIds = session.fixedPlayerIds; session.matchMap['r3-c1'].teamA = [B[2], B[1]]; }
    return { table: leagueStandings(state, recordsFrom(state), players, '2027-S1', { today: '2027-03-01' }), after: leaguesAt(state, '2027-03-07') };
  };
  const three = run(3), four = run(4), row = three.table.tables[1].find(item => item.id === B[0]);
  assert.equal(row.winRate, 100); assert.equal(row.rank, 1);
  assert.equal(three.after[B[0]], 1); assert.equal(three.table.moves.up.length, 2); assert.ok(!three.table.moves.up.includes(B[0]));
  assert.equal(four.after[B[0]], 0);
});
test('a win on a call-up raises the rate, a loss leaves it alone', () => {
  const base = [[...A, ...B], [[[B[0], B[1]], [B[2], B[3]], 6, 2], [[B[0], B[2]], [B[1], B[3]], 2, 6]]];
  const rate = (a, b) => { const state = build([base, [[...A, ...B], [[[A[0], B[0]], [A[1], A[2]], a, b]], { callups: { [B[0]]: 'challenge' } }]]); const row = leagueStandings(state, recordsFrom(state), players, '2027-S1', { today: '2027-01-11' }).tables[1].find(item => item.id === B[0]); return [row.wins, row.losses, row.games, row.attended]; };
  assert.deepEqual(rate(6, 3), [2, 1, 3, 2]); assert.deepEqual(rate(3, 6), [1, 1, 2, 2]); assert.deepEqual(rate(5, 5), [1, 1, 2, 2]);
});
// Two or more seasons; `skip` maps a season number to the A members who stay away from it.
function seasons(count, skip, data = leagueData, year = 2027) {
  const state = { sessions: {}, results: {} }, maps = [];
  for (let n = 1; n <= count; n++) {
    const season = `${year}-S${n}`, { start, endBefore } = seasonBounds(season), map = leaguesAt(state, start, data);
    const side = league => Object.keys(map).filter(id => map[id] === league).sort(), away = skip[n] || [];
    maps.push(map);
    let date = new Date(Date.parse(start)); while (date.getUTCDay()) date = new Date(+date + 864e5);
    for (; date.toISOString().slice(0, 10) < endBefore; date = new Date(+date + 7 * 864e5)) {
      const day = date.toISOString().slice(0, 10), a = side(0).filter(id => !away.includes(id)), b = side(1), present = [...a, ...b];
      const matches = [[[a[0], a[1]], [a.at(-1), a.at(-2)], 6, 1], [[b[0], b[1]], [b.at(-1), b.at(-2)], 6, 1]];
      const part = build([[present, matches, { date: day, leagues: { a: side(0), b: side(1) } }]]);
      Object.assign(state.sessions, part.sessions); Object.assign(state.results, part.results);
    }
  }
  return { state, maps };
}
test('two low seasons in a year move an A member to B inside the usual two places', () => {
  const lazy = A.slice().sort()[2], after = (count, skip, data) => { const { state, maps } = seasons(count, skip, data); return { maps, state, next: leaguesAt(state, seasonBounds(`2027-S${count + 1}`).start, data) }; };
  const size = map => Object.values(map).filter(value => value === 0).length;
  const once = after(1, { 1: [lazy] }); assert.equal(once.next[lazy], 0);
  // Not in a row still adds up.
  const twice = after(3, { 1: [lazy], 3: [lazy] });
  assert.equal(twice.maps[2][lazy], 0); assert.equal(twice.next[lazy], 1); assert.equal(size(twice.next), 7);
  const table = leagueStandings(twice.state, recordsFrom(twice.state), players, '2027-S3', { today: '2027-07-01' });
  assert.equal(table.moves.down.length, 2); assert.ok(table.moves.down.includes(lazy)); assert.equal(table.missed[lazy], 2);
  // An excused season is not counted, and a new year starts from zero.
  const excused = { ...leagueData, excused: [{ id: lazy, season: '2027-S1' }] };
  assert.equal(after(3, { 1: [lazy], 3: [lazy] }, excused).next[lazy], 0);
  const { state } = seasons(6, { 6: [lazy] }), map = leaguesAt(state, '2028-01-02');
  if (map[lazy] === 0) assert.equal(leagueStandings(state, [], players, '2028-S1', { today: '2028-01-02' }).missed[lazy], 0);
});
test('three members due at once: the two who came least move first, the third a season later', () => {
  const trio = A.slice().sort().slice(2, 5), { state } = seasons(2, { 1: trio, 2: trio }), next = leaguesAt(state, '2027-05-02');
  assert.equal(trio.filter(id => next[id] === 1).length, 2);
  const left = trio.find(id => next[id] === 0), more = seasons(3, { 1: trio, 2: trio }), later = leaguesAt(more.state, '2027-07-04');
  assert.equal(later[left], 1); assert.equal(Object.values(later).filter(value => value === 0).length, 7);
});
test('far future seasons without records resolve quickly', () => {
  const started = Date.now(); leaguesAt({ sessions: {}, results: {} }, '2031-12-07'); assert.ok(Date.now() - started < 2000);
});
test('unplayed or unscored games never count, and blanks are reported', () => {
  const state = build([[A, [[A.slice(0, 2), A.slice(2, 4), 6, 2], [A.slice(4, 6), A.slice(6, 8)]]]]);
  assert.equal(missingScores(state, '2027-S1'), 1);
  assert.equal(leagueStandings(state, recordsFrom(state), players, '2027-S1', { today: '2027-01-04' }).tables[0].filter(row => row.games).length, 4);
});
test('the yearly table needs 40 percent attendance', () => {
  const state = build(Array.from({ length: 9 }, (_, i) => i < 3 ? [A.slice(0, 4), [[A.slice(0, 2), A.slice(2, 4), 6, 2]]] : [B.slice(0, 4), [[B.slice(0, 2), B.slice(2, 4), 6, 2]]]));
  const { rows } = rateStandings(state, recordsFrom(state), players, '2027', { today: '2027-02-28' });
  assert.equal(rows.find(row => row.id === A[0]).rank, null); assert.equal(rows.find(row => row.id === B[0]).rank, 1);
});

const plan = (state, participantIds, date, options = {}) => meetingPlan(state, recordsFrom(state), players, baseline, date, { participantIds, ...options });
const draw = (state, ids, date, rounds, options = {}, seed = 7) => {
  const meeting = plan(state, ids, date, options), result = generateLeagueSchedule(ids, rounds, { ...meeting, quotas: options.quotas, lockedPairs: options.lockedPairs || [], meetingDate: date, previousSchedules: Object.values(state.sessions), random: seeded(seed) });
  const session = { schemaVersion: 1, date, participantIds: ids, fixedPlayerIds: ids.filter(id => !id.startsWith('guest')), ...(options.guests ? { guests: options.guests } : {}), startTime: '19:00', endTime: ['21:00', '21:30', '22:00', '22:30'][rounds - 4], roundMinutes: 30, matchMap: result.matchMap, partnerRepeats: result.partnerRepeats, lockedPairs: options.lockedPairs || [], leagues: meeting.leagues, callups: { ...meeting.callups, ...(result.challenger ? { [result.challenger]: 'challenge' } : {}) } };
  validateSession(session, known);
  const counts = Object.fromEntries(ids.map(id => [id, Object.values(session.matchMap).filter(match => [...match.teamA, ...match.teamB].includes(id)).length]));
  return { meeting, result, session, counts, kinds: Object.values(session.matchMap).map(match => matchKind(match, session)) };
};
const spread = counts => Math.max(...Object.values(counts)) - Math.min(...Object.values(counts));
const empty = { sessions: {}, results: {} };

test('call-ups: short A borrows the best B, short B borrows the lowest A, guests sit in A', () => {
  const up = plan(empty, [...A.slice(0, 3), ...B.slice(0, 6)], sunday(0));
  assert.equal(up.mode, 'callup'); assert.equal(Object.keys(up.callups).length, 1); assert.ok(B.includes(Object.keys(up.callups)[0]));
  const down = plan(empty, [...A.slice(0, 6), ...B.slice(0, 3)], sunday(0));
  assert.ok(A.includes(Object.keys(down.callups)[0]));
  assert.equal(plan(empty, [...A.slice(0, 3), 'guest001', ...B.slice(0, 5)], sunday(0), { guests }).mode, 'league');
  assert.equal(plan(empty, [A[0], ...B.slice(0, 7)], sunday(0)).mode, 'mixed'); assert.equal(plan(empty, [...A.slice(0, 3), ...B.slice(0, 4)], sunday(0)).mode, 'mixed');
  const guestsOnly = { guest001: { name: '일' }, guest002: { name: '이' }, guest003: { name: '삼' }, guest004: { name: '사' }, guest005: { name: '오' } };
  const lowest = plan(empty, [...A.slice(0, 2), ...Object.keys(guestsOnly), ...B.slice(0, 3)], sunday(0), { guests: guestsOnly });
  assert.ok(A.includes(Object.keys(lowest.callups)[0]));
  assert.throws(() => plan(empty, [...A, 'gdr015'], sunday(0)), /리그/);
});
test('after standings settle, call-ups follow the season rank', () => {
  const state = build(Array.from({ length: 4 }, () => [[...A, ...B], [[[B[6], B[5]], [B[0], B[1]], 6, 0], [[B[6], B[4]], [B[2], B[3]], 6, 0], [[B[0], B[1]], [B[4], B[5]], 6, 0], [[A[0], A[4]], [A[2], A[3]], 0, 6], [[A[1], A[5]], [A[6], A[2]], 3, 6]]]));
  assert.deepEqual(Object.keys(plan(state, [...A.slice(1, 4), ...B], '2027-01-31').callups), [B[6]]);
  assert.ok([A[0], A[4]].includes(Object.keys(plan(state, [...A, ...B.slice(0, 3)], '2027-01-31').callups)[0]));
});
test('challenge: three meetings, 60 percent, one A game, not two weeks running, not on a call-up day', () => {
  const day = [[...A, ...B], [[[B[0], B[1]], [B[2], B[3]], 6, 2], [[A[0], A[1]], [A[2], A[3]], 6, 2]]];
  assert.equal(plan(build([day, day]), [...A, ...B], '2027-01-17').challenger, null);
  const state = build([day, day, day]), eligible = plan(state, [...A, ...B], '2027-01-24').challenger;
  assert.ok([B[0], B[1]].includes(eligible));
  assert.equal(plan(state, [...A.slice(0, 3), ...B], '2027-01-24').challenger, null);
  let used = 0;
  for (const [a, b] of [[8, 8], [6, 6], [5, 5], [7, 6], [4, 6]]) for (const rounds of [4, 6]) {
    const { result, session, counts, kinds } = draw(state, [...A.slice(0, a), ...B.slice(0, b)], '2027-01-24', rounds);
    assert.ok(spread(counts) <= 1);
    if (!result.challenger) continue;
    used++; assert.equal(kinds.filter(kind => kind.label === 'A · 도전 콜업').length, 1);
    const own = Object.values(session.matchMap).filter(match => [...match.teamA, ...match.teamB].includes(result.challenger) && creditedPlayers(match, session).includes(result.challenger));
    assert.equal(own.length, counts[result.challenger] - 1);
  }
  assert.ok(used >= 3);
  const last = Object.keys(state.sessions).at(-1); state.sessions[last].callups = { [eligible]: 'challenge' };
  assert.notEqual(plan(state, [...A, ...B], '2027-01-24').challenger, eligible);
});
test('every size keeps games within one, never A pair against B pair, and wastes no countable game', () => {
  for (const rounds of [4, 6]) for (let a = 0; a <= 8; a++) for (let b = 0; b <= 8; b++) {
    if (a + b < 4) continue;
    const { meeting, counts, session, kinds, result } = draw(empty, [...A.slice(0, a), ...B.slice(0, b)], sunday(0), rounds, {}, a * 17 + b);
    assert.ok(spread(counts) <= 1, `${a}:${b}:${rounds}`);
    for (const match of Object.values(session.matchMap)) if (meeting.mode !== 'mixed') assert.ok(!(match.teamA.every(id => meeting.playing[id] === 0) && match.teamB.every(id => meeting.playing[id] === 1)) && !(match.teamA.every(id => meeting.playing[id] === 1) && match.teamB.every(id => meeting.playing[id] === 0)));
    if (meeting.mode !== 'mixed') assert.equal(kinds.filter(kind => !kind.counted).length, result.uncounted);
    if (meeting.mode !== 'mixed' && rounds === 4) assert.equal(result.uncounted, 0);
  }
});
test('fixed pairs stay together in every game, also across leagues', () => {
  for (const [pairs, ids] of [[[[A[0], A[1]], [B[0], B[1]]], [...A.slice(0, 6), ...B.slice(0, 6)]], [[[A[0], B[0]]], [...A.slice(0, 5), ...B.slice(0, 5)]], [[[A[0], A[1]], [A[2], A[3]], [B[0], B[1]]], [...A, ...B]]]) for (const rounds of [4, 6]) {
    const { session, counts } = draw(empty, ids, sunday(0), rounds, { lockedPairs: pairs });
    assert.ok(spread(counts) <= 1);
    for (const [x, y] of pairs) for (const match of Object.values(session.matchMap)) for (const team of [match.teamA, match.teamB]) assert.equal(team.includes(x), team.includes(y));
  }
});
test('manual game counts are honoured and extra games go to people who have played less per day', () => {
  const ids = [...A.slice(0, 5), ...B.slice(0, 5)], quotas = Object.fromEntries(ids.map((id, i) => [id, i % 5 < 1 ? 4 : 3]));
  assert.deepEqual(draw(empty, ids, sunday(0), 4, { quotas }).counts, quotas);
  const busy = build([[ids, [[A.slice(0, 2), A.slice(2, 4), 6, 2], [A.slice(0, 2), A.slice(2, 4), 6, 2], [B.slice(0, 2), B.slice(2, 4), 6, 2], [B.slice(0, 2), B.slice(2, 4), 6, 2]]]]);
  const { counts } = draw(busy, ids, sunday(1), 4);
  assert.equal(counts[A[4]], 4); assert.equal(counts[B[4]], 4);
});
test('league fields survive storage and reach records', () => {
  const { session } = draw(empty, [...A.slice(0, 3), ...B.slice(0, 6)], sunday(0), 4);
  const { callups, ...header } = encodeSession(session); assert.ok(callups);
  assert.deepEqual(decodeSession(encodeSession(session), Object.values(encodeRounds(session))), { ...session });
  assert.ok(header.leagues);
  const id = Object.keys(session.matchMap)[0], state = { sessions: { [session.date]: session }, results: { [`${session.date}_${id}`]: { scoreA: 6, scoreB: 1, outcome: 'teamA' } } };
  const [record] = creditedRecords(recordsFrom(state)); assert.deepEqual(record.fixedPlayerIds.sort(), creditedPlayers(session.matchMap[id], session).sort());
  assert.throws(() => validateSession({ ...session, callups: { gdr001: 'boss' } }, known), /콜업/);
});
test('challenge days stay league days, with the challenger in A exactly once', () => {
  const day = [[...A, ...B], [[[B[0], B[1]], [B[2], B[3]], 6, 2], [[A[0], A[1]], [A[2], A[3]], 6, 2]]], state = build([day, day, day]);
  let used = 0;
  for (const [a, b] of [[8, 4], [7, 4], [4, 5], [6, 5], [8, 6], [5, 7]]) for (const rounds of [4, 5, 6, 7]) for (let seed = 1; seed <= 3; seed++) {
    const { result, session, counts } = draw(state, [...A.slice(0, a), ...B.slice(0, b)], '2027-01-24', rounds, {}, seed * 31);
    assert.equal(result.mixed, false, `${a}:${b}:${rounds}`); assert.ok(spread(counts) <= 1);
    if (!result.challenger) continue;
    used++;
    assert.equal(Object.values(session.matchMap).filter(match => { const ids = [...match.teamA, ...match.teamB]; return ids.includes(result.challenger) && ids.every(id => id === result.challenger || A.includes(id)); }).length, 1);
  }
  assert.ok(used > 20);
});
test('no repeated partners from 4:4 to 8:8 without fixed pairs', () => {
  for (const rounds of [4, 5, 6]) for (let a = 4; a <= 8; a++) for (let b = 4; b <= 8; b++) assert.equal(draw(empty, [...A.slice(0, a), ...B.slice(0, b)], sunday(0), rounds, {}, a * 13 + b).result.partnerRepeats, 0, `${a}:${b}:${rounds}`);
});
test('one fixed pair in a small league still gets a draw; a mixed fallback drops call-ups', () => {
  for (const [a, b] of [[5, 4], [5, 5], [4, 5]]) for (let seed = 1; seed <= 5; seed++) assert.ok(draw(empty, [...A.slice(0, a), ...B.slice(0, b)], sunday(0), 4, { lockedPairs: [[A[0], A[1]]] }, seed * 7).session);
  const crossed = draw(empty, [...A.slice(0, 3), ...B.slice(0, 6)], sunday(0), 4, { lockedPairs: [[A[0], B[5]]] });
  assert.equal(crossed.result.mixed, true);
});
test('first-season call-ups open on the organisers baseline', () => {
  assert.deepEqual(Object.keys(plan(empty, [...A.slice(0, 7), ...B.slice(0, 3)], sunday(0)).callups).map(id => players.find(player => player.id === id).shortName).length, 1);
  const [low] = Object.keys(plan(empty, ['gdr001', 'gdr002', 'gdr003', 'gdr014', ...B.slice(0, 3), 'gdr004'], sunday(0)).callups); assert.equal(low, 'gdr014');
});
test('manual edits work while some league members are absent', async () => {
  const { validateManualSchedule } = await import('../src/schedule-edit.js');
  const { session } = draw(empty, [...A.slice(0, 5), ...B.slice(0, 5)], sunday(0), 4);
  assert.doesNotThrow(() => validateManualSchedule(session, {}));
});
test('A keeps the inner court and B the outer court unless a round holds two games of one league', () => {
  for (const rounds of [4, 5, 6]) for (let a = 4; a <= 8; a++) for (let b = 4; b <= 8; b++) {
    const { session } = draw(empty, [...A.slice(0, a), ...B.slice(0, b)], sunday(0), rounds, {}, a * 11 + b), byRound = {};
    for (const match of Object.values(session.matchMap)) (byRound[match.round] ??= {})[match.court] = matchKind(match, session).league;
    for (const courts of Object.values(byRound)) if (courts[1] !== courts[2]) { assert.notEqual(courts[1], 1); assert.notEqual(courts[2], 0); }
  }
});
test('games stay together: no two-round waits, and few people have more than one break', () => {
  let people = 0, split = 0;
  for (const [a, b] of [[5, 5], [6, 6], [7, 6], [7, 7], [6, 4]]) for (const rounds of [4, 5]) {
    const ids = [...A.slice(0, a), ...B.slice(0, b)], { session } = draw(empty, ids, sunday(0), rounds, {}, a * 5 + b);
    for (const id of ids) {
      const line = Array.from({ length: rounds }, (_, i) => Object.values(session.matchMap).some(match => match.round === i + 1 && [...match.teamA, ...match.teamB].includes(id)) ? 'O' : '-').join('').replace(/^-+|-+$/g, '');
      const breaks = line.match(/-+/g) || []; people++; split += Number(breaks.length > 1);
      assert.ok(breaks.every(gap => gap.length === 1), line);
    }
  }
  assert.ok(split / people < 0.12, `${split}/${people}`);
});
test('the same four never play each other twice when both leagues have five or more', () => {
  for (const rounds of [4, 5, 6]) for (let a = 5; a <= 8; a++) for (let b = 5; b <= 8; b++) {
    const fours = Object.values(draw(empty, [...A.slice(0, a), ...B.slice(0, b)], sunday(0), rounds, {}, a * 7 + b).session.matchMap).map(match => [...match.teamA, ...match.teamB].sort().join());
    assert.equal(new Set(fours).size, fours.length, `${a}:${b}:${rounds}`);
  }
});
