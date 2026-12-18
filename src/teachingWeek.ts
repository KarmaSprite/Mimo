import { useSyncExternalStore } from 'react';

const key = 'mimo.teaching-term.v1';
const event = 'mimo-term-change';
function read() {
  try { return localStorage.getItem(key); } catch { return null; }
}

interface Term { startDate: string; endDate: string }

function parseDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
}

function validTerm(value: unknown): value is Term {
  if (!value || typeof value !== 'object') return false;
  const { startDate, endDate } = value as Partial<Term>;
  const start = parseDate(startDate);
  const length = (parseDate(endDate) - start) / 86_400_000;
  return new Date(start).getUTCDay() === 1 && length >= 0 && length < 53 * 7;
}

function terms(raw: string | null): Term[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    // Older profiles stored just one term.
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(validTerm);
  } catch { return []; }
}

export function saveTeachingTerm(startDate: string, endDate: string) {
  const current = { startDate, endDate };
  if (!validTerm(current)) return false;
  try {
    const previous = terms(localStorage.getItem(key)).filter(term => term.startDate !== startDate);
    localStorage.setItem(key, JSON.stringify([current, ...previous]));
    window.dispatchEvent(new Event(event));
    return true;
  } catch { return false; }
}

export function teachingWeek(day: string, raw: string | null): number | null {
  const date = parseDate(day);
  if (!Number.isFinite(date)) return null;
  const term = terms(raw).find(({ startDate, endDate }) => startDate <= day && day <= endDate);
  return term ? 1 + Math.floor((date - Date.parse(term.startDate)) / (7 * 86_400_000)) : null;
}

function subscribe(update: () => void) {
  window.addEventListener(event, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(event, update);
    window.removeEventListener('storage', update);
  };
}
export function useTeachingWeek(day: string) {
  return teachingWeek(day, useSyncExternalStore(subscribe, read));
}
