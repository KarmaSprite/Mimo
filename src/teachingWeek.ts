import { useSyncExternalStore } from 'react';

const key = 'mimo.teaching-term.v1';
const event = 'mimo-term-change';
function read() {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function saveTeachingTerm(startDate: string, endDate: string) {
  try {
    localStorage.setItem(key, JSON.stringify({ startDate, endDate }));
    window.dispatchEvent(new Event(event));
    return true;
  } catch { return false; }
}

export function teachingWeek(day: string, raw: string | null): number | null {
  if (!raw) return null;
  try {
    const { startDate, endDate } = JSON.parse(raw);
    if (typeof startDate !== 'string' || typeof endDate !== 'string' || day < startDate || day > endDate) return null;
    const days = (Date.parse(day) - Date.parse(startDate)) / 86400000;
    return Number.isInteger(days) && days >= 0 ? 1 + Math.floor(days / 7) : null;
  } catch { return null; }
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
