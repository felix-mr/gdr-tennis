import { leagueName, matchKind, LEAGUE_START, seasonOf, SEASON_ATTENDANCE, PROMOTION_ATTENDANCE, YEAR_ATTENDANCE, PROVISIONAL_MEETINGS } from './league-policy.js';
import { halfYear } from './periods.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const signed = value => `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
export const defaultPeriod = today => today >= LEAGUE_START ? seasonOf(today) : halfYear(today);
// 2026 records keep the points table they were played under.
export function rankingMode(value, records = []) {
  if (typeof value === 'object') return value.end >= LEAGUE_START ? 'rate' : 'points';
  if (value === 'all') return records.some(record => record.date >= LEAGUE_START) ? 'rate' : 'points';
  if (/^\d{4}-S[1-6]$/.test(value)) return 'season';
  return value >= '2027' ? 'rate' : 'points';
}
export function periodGroups(years) {
  const ordered = [...years].sort().reverse(), option = (value, label) => ({ value, label });
  return ordered.map(year => ({ label: `${year}년`, options: year >= '2027'
    ? [option(year, `${year}년 전체`), ...[1, 2, 3, 4, 5, 6].map(n => option(`${year}-S${n}`, `${year}년 ${2 * n - 1}~${2 * n}월 시즌`))]
    : [option(`${year}-H2`, `${year}년 하반기`), option(`${year}-H1`, `${year}년 상반기`), ...[4, 3, 2, 1].map(n => option(`${year}-Q${n}`, `${year}년 ${n}분기`))] }));
}
export const periodOptions = years => periodGroups(years).map(group => `<optgroup label="${group.label}">${group.options.map(({ value, label }) => `<option value="${value}">${label}</option>`).join('')}</optgroup>`).join('');

export function rateTable(rows, { caption, moves = null, league = null, showLeague = false }) {
  const mark = row => moves?.up.includes(row.id) ? '<span class="rank-move up">▲ 승격권</span>' : moves?.down.includes(row.id) ? '<span class="rank-move down">▼ 강등권</span>' : row.short ? '<span class="rank-move">참석 미달</span>' : '';
  const low = row => row.missed ? `<span class="rank-move">올해 미달 ${row.missed}시즌</span>` : '';
  return `<div class="table-scroll" role="region" aria-label="${caption}" tabindex="0"><table class="rate-table"><caption class="sr-only">${caption}</caption><thead><tr><th scope="col">순위</th><th scope="col">이름</th><th scope="col">승률</th><th scope="col">승-무-패</th><th scope="col">득실<small>경기당</small></th><th scope="col">참석</th><th scope="col">경기 수<small>1일당</small></th></tr></thead><tbody>${rows.map(row => `<tr class="${row.rank === 1 ? 'first' : ''} ${row.short ? 'short' : ''}"><td>${row.rank ?? '–'}</td><td><button class="name-button" data-player="${row.id}">${esc(row.name)}</button>${showLeague && row.league !== undefined ? `<span class="league-badge l${row.league}">${leagueName(row.league)}</span>` : ''}${mark(row)}${low(row)}</td><td class="points">${row.winRate === null ? '–' : `${row.winRate}%`}</td><td>${row.wins}-${row.draws}-${row.losses}</td><td>${row.games ? signed(row.perGame) : '–'}</td><td>${row.attended}/${row.meetings}</td><td>${row.perDay === null || row.perDay === undefined ? '–' : row.perDay.toFixed(1)}</td></tr>`).join('') || '<tr><td colspan="7">기록이 없습니다.</td></tr>'}</tbody></table></div>`;
}
export function seasonStatus({ meetings, provisional, over }) {
  if (over) return `시즌 종료 · 모임 ${meetings}회`;
  if (!meetings) return '첫 모임 전입니다. 점수를 저장하면 순위가 표시됩니다.';
  return provisional ? `임시 순위 · 모임 ${meetings}회. ${PROVISIONAL_MEETINGS + 1}번째 모임부터 참석 ${SEASON_ATTENDANCE * 100}%를 적용합니다.` : `모임 ${meetings}회 · 참석 ${SEASON_ATTENDANCE * 100}% 이상만 순위에 포함됩니다. B에서 A로 옮기려면 ${PROMOTION_ATTENDANCE * 100}% 이상 나와야 합니다.`;
}
export const RATE_RULE = '승률 = (승 + 무 × 0.5) ÷ 순위 반영 경기. 같으면 경기당 득실차로 정합니다. B에서 A로 콜업된 사람은 이긴 경기만 들어가고, 콜업이 아닌 3:1 혼합 경기는 빠집니다.';
export const YEAR_RULE = `연간 순위는 참석 ${YEAR_ATTENDANCE * 100}% 이상만 포함됩니다.`;

export function callupText(session, names) {
  const callups = Object.entries(session.callups || {}), label = id => names[id] || id, texts = [];
  const fill = callups.filter(([, kind]) => kind === 'fill').map(([id]) => id), challenge = callups.filter(([, kind]) => kind === 'challenge').map(([id]) => id);
  if (fill.length) texts.push(`인원 콜업 ${fill.map(label).join(' · ')} (${session.leagues.a.includes(fill[0]) ? 'A→B' : 'B→A'})`);
  if (challenge.length) texts.push(`도전 콜업 ${challenge.map(label).join(' · ')} (A 경기 1번)`);
  return texts.join(' / ');
}
export function leagueSummary(session) {
  if (!session.leagues) return '';
  const a = session.participantIds.filter(id => !session.leagues.b.includes(id)).length;
  const uncounted = Object.values(session.matchMap).filter(match => !matchKind(match, session).counted).length;
  return `A ${a}명 · B ${session.participantIds.length - a}명${uncounted ? ` · 순위 미반영 ${uncounted}경기` : ''}`;
}
export function planText(plan, names) {
  const [a, b] = plan.sizes, fill = Object.keys(plan.callups);
  const head = `A ${a}명 · B ${b}명`;
  if (plan.mode === 'mixed') return `${head} → 리그 구분 없이 섞어서 진행`;
  if (fill.length) return `${head} → ${fill.map(id => names[id]).join(' · ')} 님을 ${plan.playing[fill[0]] === 0 ? 'A' : 'B'}로 인원 콜업`;
  return `${head} → 리그끼리 진행${plan.challenger ? ` · 도전 콜업 후보 ${names[plan.challenger]}` : ''}`;
}
