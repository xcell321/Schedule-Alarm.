/**
 * Pure local-date helpers. Every function works in the device's local
 * timezone: ISO dates are built from local components, never from
 * `toISOString()` (UTC), so a date never shifts to yesterday near midnight.
 */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIso(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function toLocalIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function addDaysIso(iso: string, n: number): string {
  const d = parseIso(iso);
  d.setDate(d.getDate() + n);
  return toLocalIsoDate(d);
}

export function nextWeekdayIso(fromIso: string, weekday: number): string {
  const d = parseIso(fromIso);
  // Strictly after fromIso: a delta of 0 means "same weekday", so roll to +7.
  const delta = ((weekday - d.getDay()) % 7 + 7) % 7 || 7;
  d.setDate(d.getDate() + delta);
  return toLocalIsoDate(d);
}

export function weekDates(anchorIso: string): string[] {
  const anchor = parseIso(anchorIso);
  // Monday-first: Sunday (getDay 0) is 6 days after Monday.
  const daysSinceMonday = (anchor.getDay() + 6) % 7;
  const monday = new Date(anchor);
  monday.setDate(anchor.getDate() - daysSinceMonday);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return toLocalIsoDate(d);
  });
}

export function monthGridFor(year: number, month: number): (number | null)[][] {
  const firstWeekday = new Date(year, month, 1).getDay(); // Sunday-first
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [
    ...Array<null>(firstWeekday).fill(null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const rows: (number | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}
