import { quarter } from './model.js';
import { withinPeriod, quarterBounds, periodBounds } from './periods.js';

export function membersForPeriod(value, players, periods, sessions = {}) {
  if (value === 'all') return [...players];
  const range = typeof value === 'object', period = range || /^\d{4}(-[QHS]\d)?$/.test(value);
  const configured = periods.filter(entry => {
    const bounds = quarterBounds(entry.id), start = entry.startsOn || bounds.start, end = entry.endsBefore || bounds.endBefore;
    return range ? start <= value.end && end > value.start : period ? start < periodBounds(value).endBefore && end > periodBounds(value).start : entry.id === quarter(value);
  }).flatMap(entry => entry.memberIds);
  // A forgotten quarter falls back to the latest earlier roster.
  if (!configured.length && !range && value !== 'all') { const last = periods.filter(entry => quarterBounds(entry.id).start <= (period ? periodBounds(value).start : value)).sort((a, b) => a.id.localeCompare(b.id)).at(-1); if (last) configured.push(...last.memberIds); }
  const relevant = Object.values(sessions).filter(session => withinPeriod(value, session.date));
  const ids = new Set(period ? configured : sessions[value]?.fixedPlayerIds || configured);
  for (const session of relevant) for (const memberId of session.fixedPlayerIds) ids.add(memberId);
  return players.filter(player => ids.has(player.id));
}
