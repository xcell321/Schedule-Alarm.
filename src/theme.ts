// Shared design tokens for Schedule Alarm — Figma is the visual authority.
// Palette: cream bg, white cards, ink, muted, navy primary, warm amber accent.
// NO green anywhere. System font stack only (no font-loading deps).

export const colors = {
  bg: '#FCFBF9',
  card: '#FFFFFF',
  border: '#EDEBE6',
  line: '#E5E7EB',
  ink: '#0F172A',
  muted: '#6B7280',
  /** Darker muted for small text on light fills — muted is 4.21:1 on
   * chipBg (below the 4.5:1 text minimum); this is 6.58:1 (W34). */
  mutedDark: '#4B5563',
  navy: '#0E3A5D',
  navyDark: '#16406B',
  amber: '#E8A33D',
  /** Darker amber for the month-grid event dot — amber is 2.16:1 on
   * white (below the 3:1 non-text minimum); this is 5.02:1 (W34). */
  amberDark: '#B45309',
  amberSoft: '#FDF0D5',
  chipBg: '#EAF0F6',
  danger: '#B42318',
  white: '#FFFFFF',
  /** Mid-grey OFF track — the old light grey was 1.24:1 on white
   * (below the 3:1 non-text minimum); this is 4.83:1 (R6 W13). */
  toggleOff: '#6B7280',
} as const;

export const spacing = { xs: 8, sm: 12, md: 16, lg: 24, xl: 32 } as const;

export const radius = { sm: 14, md: 16, lg: 20, pill: 22 } as const;

export const shadow = {
  shadowColor: '#0F172A',
  shadowOffset: { width: 0, height: 4 },
  shadowOpacity: 0.08,
  shadowRadius: 14,
  elevation: 3,
} as const;

export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Full weekday names — the repeat day chips are labelled with these (R6 W12). */
export const WEEKDAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** "HH:MM" minus N minutes, wraps past midnight. Returns "HH:MM". */
export function subtractMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number);
  const total = ((h * 60 + m - minutes) % 1440 + 1440) % 1440;
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** "2h" / "1.5h" / "30 min" — short offset for chips. */
export function offsetShort(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  return `${minutes / 60}h`;
}

/** "2 hours before" / "30 minutes before" / "1.5 hours before". */
export function offsetLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes before`;
  const hours = minutes / 60;
  return `${hours} hour${hours === 1 ? '' : 's'} before`;
}

/** "HH:MM" (24h) from a Date. */
export function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** "Every Mon & Wed" / "Every day" / "Does not repeat". */
export function repeatLabel(days: number[]): string {
  if (!days || days.length === 0) return 'Does not repeat';
  if (days.length === 7) return 'Every day';
  const names = [...days].sort((a, b) => a - b).map((d) => WEEKDAYS_SHORT[d]);
  return `Every ${names.join(' & ')}`;
}
