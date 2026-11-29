export const DEFAULT_USER_TIMEZONE = 'America/Los_Angeles';

export function sanitizeTimeZone(raw?: string | null): string {
  const clean = typeof raw === 'string' ? raw.trim().slice(0, 64) : '';
  if (!clean) return DEFAULT_USER_TIMEZONE;
  try {
    // Validates genuine IANA timezone identifiers (rejects garbage strings)
    new Intl.DateTimeFormat('en-US', { timeZone: clean }).format(new Date());
    return clean;
  } catch {
    return DEFAULT_USER_TIMEZONE;
  }
}

export interface ZonedDateParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  weekday: number; // 0=Sun..6=Sat
  hour: number; // 0-23
  minute: number;
  second: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getZonedParts(date: Date, timeZone: string): ZonedDateParts {
  const tz = sanitizeTimeZone(timeZone);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const getNum = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const wk = parts.find((p) => p.type === 'weekday')?.value || 'Sun';
  const rawHour = getNum('hour');
  return {
    year: getNum('year'),
    month: getNum('month'),
    day: getNum('day'),
    weekday: WEEKDAY_MAP[wk] ?? 0,
    hour: rawHour === 24 ? 0 : rawHour,
    minute: getNum('minute'),
    second: getNum('second'),
  };
}

/**
 * Converts a wall-clock date/time in an arbitrary IANA timezone into an exact UTC Date,
 * regardless of the server's local TZ (works identically on Cloud Run UTC and macOS).
 */
export function zonedWallClockToDate(
  wall: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timeZone: string
): Date {
  const tz = sanitizeTimeZone(timeZone);
  const desiredUtcMs = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second || 0
  );
  // Two-pass fixed-point iteration resolves DST boundaries cleanly
  let guessMs = desiredUtcMs;
  for (let i = 0; i < 2; i++) {
    const p = getZonedParts(new Date(guessMs), tz);
    const actualAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = desiredUtcMs - actualAsUtcMs;
    if (diff === 0) break;
    guessMs += diff;
  }
  return new Date(guessMs);
}

/**
 * Adds calendar days to a zoned (year, month, day) safely across month/year boundaries.
 */
export function addCalendarDays(
  base: { year: number; month: number; day: number },
  deltaDays: number
): { year: number; month: number; day: number } {
  const dt = new Date(Date.UTC(base.year, base.month - 1, base.day + deltaDays));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

export function formatShortTzName(date: Date, timeZone: string): string {
  const tz = sanitizeTimeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'short',
    }).formatToParts(date);
    return parts.find((p) => p.type === 'timeZoneName')?.value || tz;
  } catch {
    return tz;
  }
}

export function formatDayAndTimeInZone(date: Date, timeZone: string, includeTz = true): string {
  const tz = sanitizeTimeZone(timeZone);
  const dayStr = date.toLocaleDateString('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeStr = date.toLocaleTimeString('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    ...(includeTz ? { timeZoneName: 'short' } : {}),
  });
  return `${dayStr} at ${timeStr}`;
}

/**
 * Formats an event's start/end timestamps deterministically in the user's actual IANA timezone.
 * Crucial: converts RFC3339 offsets (e.g. "-10:00" Hawaii or "Z" UTC) into the user's real local time
 * so the LLM NEVER has to do timezone math and NEVER misreads "15:00-10:00" as "3 PM Pacific"!
 */
export function formatCalendarEventWindow(
  startRaw: string,
  endRaw: string | undefined,
  timeZone: string
): string {
  const tz = sanitizeTimeZone(timeZone);
  const cleanStart = (startRaw || '').trim();
  if (!cleanStart) return '';

  // All-day ISO date ("YYYY-MM-DD") — render without shifting a day due to UTC midnight!
  const allDayMatch = cleanStart.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (allDayMatch) {
    const noonUtc = new Date(Date.UTC(Number(allDayMatch[1]), Number(allDayMatch[2]) - 1, Number(allDayMatch[3]), 12));
    const dayLabel = noonUtc.toLocaleDateString('en-US', {
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    return `${dayLabel} (All day)`;
  }

  // Only reformat if it's an ISO timestamp with explicit date+time; preserve pre-formatted human strings (e.g. .ics)
  const hasIsoTime = /^\d{4}-\d{2}-\d{2}T/.test(cleanStart);
  const startDt = hasIsoTime ? new Date(cleanStart) : null;
  if (!startDt || Number.isNaN(startDt.getTime())) {
    return endRaw ? `${cleanStart} → ${endRaw}` : cleanStart;
  }

  const startLabel = startDt.toLocaleString('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const tzShort = formatShortTzName(startDt, tz);

  const cleanEnd = (endRaw || '').trim();
  const endDt = cleanEnd && /^\d{4}-\d{2}-\d{2}T/.test(cleanEnd) ? new Date(cleanEnd) : null;
  if (!endDt || Number.isNaN(endDt.getTime())) {
    return `${startLabel} ${tzShort}`;
  }

  const sp = getZonedParts(startDt, tz);
  const ep = getZonedParts(endDt, tz);
  const sameDay = sp.year === ep.year && sp.month === ep.month && sp.day === ep.day;
  const endLabel = sameDay
    ? endDt.toLocaleTimeString('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
      })
    : endDt.toLocaleString('en-US', {
        timeZone: tz,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
  return `${startLabel} – ${endLabel} ${tzShort}`;
}
