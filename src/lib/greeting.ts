// Time-aware greeting (R5-D9/S52): the Home header says the greeting
// for the actual time of day instead of a hardcoded "Good morning".

export function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Greeting for the current local time. */
export function greetingForNow(now: Date = new Date()): string {
  return greetingForHour(now.getHours());
}
