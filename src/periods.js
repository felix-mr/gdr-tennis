import { quarter, validDate } from './model.js';

export function halfYear(date) {
  if (!validDate(date)) throw new Error('날짜를 확인해 주세요.');
  return `${date.slice(0, 4)}-H${Number(date.slice(5, 7)) <= 6 ? 1 : 2}`;
}
export function halfYearBounds(value) {
  if (!/^\d{4}-H[12]$/.test(value)) throw new Error('반기를 확인해 주세요.');
  const year = Number(value.slice(0, 4)), month = value.endsWith('H1') ? 0 : 6;
  return { start: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10), endBefore: new Date(Date.UTC(year, month + 6, 1)).toISOString().slice(0, 10) };
}

export function withinPeriod(value, date) {
  if (typeof value === 'object') return !!value && validDate(value.start) && validDate(value.end) && value.start <= value.end && date >= value.start && date <= value.end;
  if (value === 'all') return true;
  if (/^\d{4}-Q[1-4]$/.test(value)) return quarter(date) === value;
  if (/^\d{4}-H[12]$/.test(value)) return date.slice(0, 4) === value.slice(0, 4) && Math.ceil(Number(date.slice(5, 7)) / 6) === Number(value.at(-1));
  if (/^\d{4}-S[1-6]$/.test(value)) return date.slice(0, 4) === value.slice(0, 4) && Math.ceil(Number(date.slice(5, 7)) / 2) === Number(value.at(-1));
  if (/^\d{4}$/.test(value)) return date.slice(0, 4) === value;
  return date === value;
}

export function periodLabel(value) {
  if (typeof value === 'object') return `${value.start.replaceAll('-', '.')}–${value.end.replaceAll('-', '.')}`;
  if (value === 'all') return '전체 누적';
  if (/^\d{4}-Q[1-4]$/.test(value)) return `${value.slice(0, 4)}년 ${value.at(-1)}분기`;
  if (/^\d{4}-H[12]$/.test(value)) return `${value.slice(0, 4)}년 ${value.at(-1) === '1' ? '상반기' : '하반기'}`;
  if (/^\d{4}-S[1-6]$/.test(value)) { const last = 2 * Number(value.at(-1)); return `${value.slice(0, 4)}년 ${last - 1}~${last}월 시즌`; }
  if (/^\d{4}$/.test(value)) return `${value}년 전체`;
  return value;
}

// First day and first day after, for any named period except 'all'.
export function periodBounds(value) {
  const year = Number(value.slice(0, 4)), kind = value[5], n = Number(value.at(-1)), size = { Q: 3, H: 6, S: 2 }[kind] || 12;
  if (value.length === 10) return { start: value, endBefore: new Date(Date.parse(value) + 864e5).toISOString().slice(0, 10) };
  const month = value.length === 4 ? 0 : (n - 1) * size, iso = m => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
  return { start: iso(month), endBefore: iso(month + size) };
}

export function quarterBounds(value) {
  const year = Number(value.slice(0, 4)), month = (Number(value.at(-1)) - 1) * 3;
  return { start: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10), endBefore: new Date(Date.UTC(year, month + 3, 1)).toISOString().slice(0, 10) };
}
