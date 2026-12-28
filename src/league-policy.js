// GDR 2027 리그 정책: 2개월 시즌, 승률 순위, 참석 기준, 승강, 콜업, 성적 반영.
import leagueData from '../data/leagues.json' with { type: 'json' };
import { validDate, validResult, isOfficialMeeting } from './model.js';
import { initialStrengths } from './ratings.js';
import { rankingWithHistory } from './history-stats.js';
import { halfYear, withinPeriod } from './periods.js';

export const LEAGUE_START = '2027-01-01';
export const PROVISIONAL_MEETINGS = 3;
export const SEASON_ATTENDANCE = 0.3;
export const PROMOTION_ATTENDANCE = 0.4;
export const YEAR_ATTENDANCE = 0.4;
export const SWAP_COUNT = 2;
export const LOW_SEASONS = 2;
export const CHALLENGE_RATE = 0.6;
export const CHALLENGE_MEETINGS = 3;
export const MIN_LEAGUE_SIZE = 4;
export const BASELINE_WEIGHT = 0.3;
const GUEST_BALANCE = 0.6;
const EPS = 1e-9;

export const isLeagueDate = date => validDate(date) && date >= LEAGUE_START;
export const leagueName = league => league === 0 ? 'A' : league === 1 ? 'B' : '';
export const seasonOf = date => `${date.slice(0, 4)}-S${Math.ceil(Number(date.slice(5, 7)) / 2)}`;
export function seasonBounds(season) {
  const year = Number(season.slice(0, 4)), month = (Number(season.at(-1)) - 1) * 2;
  const iso = m => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
  return { start: iso(month), endBefore: iso(month + 2) };
}
const previousSeason = season => season.endsWith('S1') ? `${Number(season.slice(0, 4)) - 1}-S6` : `${season.slice(0, 5)}S${Number(season.at(-1)) - 1}`;
export const nextSeason = season => season.endsWith('S6') ? `${Number(season.slice(0, 4)) + 1}-S1` : `${season.slice(0, 5)}S${Number(season.at(-1)) + 1}`;
const sessionList = state => Object.values(state.sessions || {}).sort((a, b) => a.date.localeCompare(b.date));
const heldMeetings = (state, period, before) => sessionList(state).filter(session => isOfficialMeeting(session) && isLeagueDate(session.date) && withinPeriod(period, session.date) && session.date < before);
const afterDay = date => new Date(Date.parse(date) + 864e5).toISOString().slice(0, 10);

// League on a date as { id: 0 | 1 }. The first saved draw of a season freezes
// its line-up, so late score corrections cannot move people mid-season.
export function leaguesAt(state, date, data = leagueData, memo = new Map()) {
  if (!isLeagueDate(date)) return {};
  const season = seasonOf(date), { start } = seasonBounds(season);
  const toMap = value => Object.fromEntries([...value.a.map(id => [id, 0]), ...value.b.map(id => [id, 1])]);
  let map;
  if (data.seasons[season]) map = toMap(data.seasons[season]);
  else {
    const frozen = sessionList(state).find(session => session.leagues && seasonOf(session.date) === season);
    if (frozen) map = toMap(frozen.leagues);
    else if (start <= LEAGUE_START) map = {};
    else map = seasonResult(state, previousSeason(season), data, memo).next;
  }
  for (const change of data.changes || []) if (seasonOf(change.from) === season && change.from <= date) {
    if (change.league === null) delete map[change.id]; else map[change.id] = change.league;
  }
  return map;
}
// Only an arrival counts as joining; an organiser moving someone does not.
function joinedOn(id, data) {
  const first = (data.changes || []).filter(change => change.id === id).sort((a, b) => a.from.localeCompare(b.from))[0];
  const initial = Object.values(data.seasons)[0];
  return first && first.league !== null && ![...initial.a, ...initial.b].includes(id) ? first.from : LEAGUE_START;
}

// Which club members a result counts for. Guests and call-ups play as the
// league they fill in for. A member called down to B always gets the result;
// one called up to A gets it only for a win, so an unscored game leaves them out.
export function creditedPlayers(match, { leagues, callups = {}, guests = {} }) {
  const home = Object.fromEntries([...(leagues?.a || []).map(id => [id, 0]), ...(leagues?.b || []).map(id => [id, 1])]);
  const ids = [...match.teamA, ...match.teamB], isGuest = id => Object.hasOwn(guests, id);
  const called = id => callups[id] === 'fill' || (callups[id] === 'challenge' && ids.every(other => other === id || isGuest(other) || home[other] === 0));
  const side = id => isGuest(id) ? 0 : called(id) ? 1 - home[id] : home[id];
  const won = id => ['teamA', 'teamB'].includes(match.outcome) && match[match.outcome].includes(id);
  const eligible = ids.filter(id => !isGuest(id) && home[id] !== undefined && (!called(id) || home[id] === 0 || won(id)));
  const sides = ids.map(side);
  if (sides.some(value => value === undefined)) return [];
  if (new Set(sides).size === 1) return eligible;
  const crossed = [match.teamA, match.teamB].every(team => side(team[0]) !== side(team[1]));
  return crossed ? eligible : [];
}
export function matchKind(match, session) {
  if (!session.leagues) return null;
  const callups = session.callups || {}, guests = session.guests || {}, ids = [...match.teamA, ...match.teamB];
  const credited = creditedPlayers(match, session), home = id => Object.hasOwn(guests, id) || session.leagues.a.includes(id) ? 0 : 1;
  const challenger = ids.find(id => callups[id] === 'challenge' && ids.every(other => other === id || home(other) === 0));
  if (challenger) return { label: 'A · 도전 콜업', counted: true, league: 0 };
  const sides = ids.map(id => callups[id] === 'fill' ? 1 - home(id) : home(id));
  if (new Set(sides).size === 1) return { label: `${leagueName(sides[0])} 리그`, counted: credited.length > 0, league: sides[0] };
  return credited.length ? { label: '교차', counted: true } : { label: '혼합', counted: false };
}
// Keep meeting eligibility on clubMemberIds and narrow who receives the result.
export function creditedRecords(records) {
  return records.map(record => record.leagues && isLeagueDate(record.date) ? { ...record, clubMemberIds: record.clubMemberIds || record.fixedPlayerIds, fixedPlayerIds: creditedPlayers(record, record).filter(id => record.fixedPlayerIds.includes(id)) } : record);
}

export const exactRate = row => row.games ? (row.wins + row.draws / 2) / row.games : null;
export function rankByRate(rows) {
  const compare = (a, b) => Number(!!a.short) - Number(!!b.short) || Number(b.games > 0) - Number(a.games > 0) || (b.games && a.games ? sign(b.rate - a.rate) || sign(b.perGame - a.perGame) : 0);
  const prepared = rows.map(row => ({ ...row, rate: exactRate(row), difference: row.scored - row.conceded, perGame: row.games ? (row.scored - row.conceded) / row.games : 0, winRate: row.games ? Math.round(100 * exactRate(row)) : null }));
  const sorted = prepared.sort((a, b) => compare(a, b) || a.name.localeCompare(b.name, 'ko'));
  let rank = null;
  return sorted.map((row, index) => {
    if (!row.games || row.short) return { ...row, rank: null };
    if (!index || compare(sorted[index - 1], row)) rank = index + 1;
    return { ...row, rank };
  });
}
const sign = value => Math.abs(value) < EPS ? 0 : Math.sign(value);

// Attendance and games per attended day come from draws, not from scores.
export function attendanceStats(state, period, ids, before, data = leagueData) {
  const meetings = heldMeetings(state, period, before);
  return { meetings: meetings.length, rows: Object.fromEntries(ids.map(id => {
    const open = meetings.filter(session => session.date >= joinedOn(id, data)), attended = open.filter(session => session.fixedPlayerIds.includes(id));
    const played = attended.reduce((sum, session) => sum + Object.values(session.matchMap).filter(match => [...match.teamA, ...match.teamB].includes(id)).length, 0);
    return [id, { attended: attended.length, meetings: open.length, played, perDay: attended.length ? played / attended.length : null }];
  })) };
}
const meets = (row, share) => row.attended >= share * row.meetings - EPS;

function resultRows(records, players, period, before, sets = []) {
  return rankingWithHistory(creditedRecords(records).filter(record => record.date < before), players, period, sets);
}
export function leagueStandings(state, records, players, season, { today, data = leagueData, memo = new Map() } = {}) {
  const { start, endBefore } = seasonBounds(season), over = today >= endBefore, before = over ? endBefore : afterDay(today);
  const map = leaguesAt(state, over ? new Date(Date.parse(endBefore) - 864e5).toISOString().slice(0, 10) : today < start ? start : today, data, memo);
  const members = players.filter(player => map[player.id] !== undefined), stats = attendanceStats(state, season, members.map(player => player.id), before, data);
  const provisional = !over && stats.meetings <= PROVISIONAL_MEETINGS;
  const rows = resultRows(records, members, season, before).map(row => ({ ...row, ...stats.rows[row.id], league: map[row.id], short: !provisional && !meets(stats.rows[row.id], SEASON_ATTENDANCE), joined: joinedOn(row.id, data) }));
  // Seasons below the attendance bar while in A, counted within one calendar year.
  const earlier = season.endsWith('S1') || start <= LEAGUE_START ? {} : seasonResult(state, previousSeason(season), data, memo).missed;
  const excused = id => (data.excused || []).some(item => item.id === id && item.season === season);
  for (const row of rows) row.missed = row.league === 0 ? (earlier[row.id] || 0) + Number(row.short && !(row.joined > start) && !excused(row.id)) : 0;
  const tables = [0, 1].map(league => rankByRate(rows.filter(row => row.league === league)));
  // Once the next season has started, show who really moved.
  const started = over && sessionList(state).find(session => session.leagues && seasonOf(session.date) === nextSeason(season));
  const moves = started ? { up: members.filter(({ id }) => map[id] === 1 && started.leagues.a.includes(id)).map(({ id }) => id), down: members.filter(({ id }) => map[id] === 0 && started.leagues.b.includes(id)).map(({ id }) => id) } : swaps(tables, season);
  return { season, over, provisional, meetings: stats.meetings, map, tables, moves, missed: Object.fromEntries(rows.map(row => [row.id, row.missed])) };
}
// Ties on the line favour whoever attended more; new arrivals wait a season.
// Moving up asks for more meetings than a rank does, so a few early wins are not enough.
function swaps(tables, season) {
  const { start } = seasonBounds(season);
  // Two low seasons in a year move an A member first, within the same two places.
  const due = tables[0].filter(row => row.missed >= LOW_SEASONS).sort((a, b) => b.missed - a.missed || a.attended - b.attended || a.id.localeCompare(b.id));
  const pool = tables.map(rows => rows.filter(row => row.rank && !(row.joined > start) && !due.includes(row)));
  const safer = (a, b) => a.rank - b.rank || b.attended - a.attended || b.games - a.games || a.id.localeCompare(b.id);
  const up = pool[1].filter(row => meets(row, PROMOTION_ATTENDANCE)).sort(safer), safest = pool[0].slice().sort(safer);
  const count = Math.min(SWAP_COUNT, up.length, due.length + safest.length), forced = due.slice(0, count);
  return { up: up.slice(0, count).map(row => row.id), down: [...safest.slice(safest.length - (count - forced.length)), ...forced].map(row => row.id) };
}
function seasonResult(state, season, data, memo) {
  if (memo.has(season)) return memo.get(season);
  const { start, endBefore } = seasonBounds(season), map = leaguesAt(state, new Date(Date.parse(endBefore) - 864e5).toISOString().slice(0, 10), data, memo);
  const players = Object.keys(map).map(id => ({ id, name: id }));
  const { moves, missed } = leagueStandings(state, stateRecords(state, start, endBefore), players, season, { today: endBefore, data, memo });
  const next = { ...map };
  for (const id of moves.up) next[id] = 0;
  for (const id of moves.down) next[id] = 1;
  const result = { next, moves, missed };
  memo.set(season, result);
  return result;
}
function stateRecords(state, start, endBefore) {
  return sessionList(state).filter(session => isOfficialMeeting(session) && session.date >= start && session.date < endBefore).flatMap(session => Object.entries(session.matchMap).flatMap(([id, match]) => {
    const result = state.results[`${session.date}_${id}`];
    return validResult(result) && (result.generation || 'legacy') === (session.generation || 'legacy') ? [sessionRecord(session, match, result)] : [];
  }));
}
export const sessionRecord = (session, match, result) => ({ ...match, ...result, date: session.date, fixedPlayerIds: session.fixedPlayerIds, guests: session.guests || {}, ...(session.leagues ? { leagues: session.leagues, callups: session.callups || {} } : {}) });
export function missingScores(state, period) {
  return sessionList(state).filter(session => isOfficialMeeting(session) && withinPeriod(period, session.date)).reduce((sum, session) => sum + Object.keys(session.matchMap).filter(id => { const result = state.results[`${session.date}_${id}`]; return !validResult(result) || (result.generation || 'legacy') !== (session.generation || 'legacy'); }).length, 0);
}

// Any other span from 2027: one win-rate table. Only a full year sets a bar.
export function rateStandings(state, records, players, period, { today, sets = [], data = leagueData } = {}) {
  const before = afterDay(today), yearly = /^\d{4}$/.test(period), stats = attendanceStats(state, period, players.map(player => player.id), before, data);
  const provisional = yearly && stats.meetings <= PROVISIONAL_MEETINGS;
  const map = leaguesAt(state, today, data);
  return { provisional, meetings: stats.meetings, rows: rankByRate(resultRows(records, players, period, before, sets).map(row => ({ ...row, ...stats.rows[row.id], league: map[row.id], short: yearly && !provisional && !meets(stats.rows[row.id], YEAR_ATTENDANCE) }))) };
}

// Team balance: organiser's baseline 30%, recent win rate 70%. A league win is
// worth more in A than in B, so rates earned after the split are offset.
export function balanceStrengths(records, players, baseline, date, sets = []) {
  const priors = initialStrengths(players.map(player => player.id), baseline), current = halfYear(date);
  const previous = current.endsWith('H1') ? `${Number(date.slice(0, 4)) - 1}-H2` : `${date.slice(0, 4)}-H1`;
  const earlier = records.filter(record => record.date < date), totals = Object.fromEntries(players.map(player => [player.id, { games: 0, score: 0 }]));
  const old = earlier.filter(record => record.date < LEAGUE_START);
  for (const period of [previous, current]) if (period < '2027') for (const row of rankingWithHistory(old, players, period, sets)) {
    totals[row.id].games += row.games; totals[row.id].score += row.wins + row.draws / 2 - row.games / 2;
  }
  for (const record of earlier) if (record.date >= LEAGUE_START && [previous, current].some(period => withinPeriod(period, record.date)) && validResult(record)) {
    const ids = [...record.teamA, ...record.teamB], leagues = new Set(ids.map(id => record.leagues?.b.includes(id) ? 1 : 0));
    const offset = !record.leagues || leagues.size > 1 ? 0 : leagues.has(0) ? 0.1 : -0.1;
    for (const id of ids) if (totals[id]) { const won = record.outcome === 'draw' ? 0.5 : Number(record[record.outcome].includes(id)); totals[id].games++; totals[id].score += won - 0.5 + offset; }
  }
  return Object.fromEntries(players.map(({ id }) => {
    const { games, score } = totals[id], performance = 0.5 + score / (games + 12);
    return [id, Math.max(0, Math.min(1, BASELINE_WEIGHT * priors[id] + (1 - BASELINE_WEIGHT) * performance))];
  }));
}

// Everything the draw needs for one meeting: who plays in which group and why.
export function meetingPlan(state, records, players, baseline, date, { participantIds, guests = {}, sets = [], data = leagueData }) {
  const map = leaguesAt(state, date, data), isGuest = id => Object.hasOwn(guests, id);
  const unknown = participantIds.filter(id => !isGuest(id) && map[id] === undefined);
  if (unknown.length) throw new Error(`${unknown.map(id => players.find(player => player.id === id)?.name || id).join(' · ')} 님의 리그가 정해지지 않았습니다.`);
  const strengths = { ...balanceStrengths(records, players, baseline, date, sets), ...Object.fromEntries(Object.keys(guests).map(id => [id, GUEST_BALANCE])) };
  const season = seasonOf(date), before = date, stats = attendanceStats(state, season, Object.keys(map), before, data);
  const members = players.filter(player => map[player.id] !== undefined);
  const provisional = stats.meetings <= PROVISIONAL_MEETINGS;
  const rows = rankByRate(resultRows(records, members, season, before).map(row => ({ ...row, ...stats.rows[row.id], short: !provisional && !meets(stats.rows[row.id], SEASON_ATTENDANCE) })));
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  // Call-ups follow the season rank; people without a rank are asked last.
  // The first season opens on the organisers' baseline until ranks settle.
  const opening = provisional && seasonBounds(season).start <= LEAGUE_START, priors = initialStrengths(players.map(player => player.id), baseline);
  const byStrength = (a, b) => (opening ? priors[b] - priors[a] : 0) || strengths[b] - strengths[a] || a.localeCompare(b);
  const callOrder = (ids, direction) => {
    const ranked = opening ? [] : ids.filter(id => byId[id].rank), rest = ids.filter(id => !ranked.includes(id));
    return [...ranked.sort((a, b) => direction * (byId[a].rank - byId[b].rank || byStrength(a, b))), ...rest.sort((a, b) => direction * byStrength(a, b))];
  };
  const sides = [participantIds.filter(id => isGuest(id) || map[id] === 0), participantIds.filter(id => !isGuest(id) && map[id] === 1)];
  const sizes = sides.map(list => list.length), playing = Object.fromEntries(participantIds.map(id => [id, isGuest(id) ? 0 : map[id]])), callups = {};
  let mode = 'mixed';
  if (participantIds.length >= 2 * MIN_LEAGUE_SIZE && Math.min(...sizes) >= 2) {
    const small = sizes[0] < sizes[1] ? 0 : 1, need = Math.max(0, MIN_LEAGUE_SIZE - sizes[small]);
    const from = callOrder(sides[1 - small].filter(id => !isGuest(id)), small === 0 ? 1 : -1);
    if (!need) mode = 'league';
    else if (from.length >= need) {
      mode = 'callup';
      for (const id of from.slice(0, need)) { callups[id] = 'fill'; playing[id] = small; }
    }
  }
  const last = sessionList(state).filter(session => session.date < date && isOfficialMeeting(session)).at(-1);
  const challenger = mode === 'league' ? sides[1].filter(id => byId[id].attended >= CHALLENGE_MEETINGS && byId[id].games && byId[id].rate >= CHALLENGE_RATE - EPS && last?.callups?.[id] !== 'challenge').sort((a, b) => byId[b].rate - byId[a].rate || byId[b].perGame - byId[a].perGame || a.localeCompare(b))[0] || null : null;
  const leagues = { a: Object.keys(map).filter(id => map[id] === 0).sort(), b: Object.keys(map).filter(id => map[id] === 1).sort() };
  return { mode, sizes, playing, callups, challenger, strengths, leagues, perDay: Object.fromEntries(participantIds.map(id => [id, stats.rows[id]?.perDay ?? null])) };
}
