/**
 * Centralized Indian Standard Time (IST / Asia/Kolkata) utilities for SMART BATTLE.
 *
 * India Standard Time is a fixed UTC+05:30 offset with no Daylight Saving Time.
 * All match scheduling, storage normalization, display formatting, chronological
 * sorting, and start-time comparisons use these helpers so every device and
 * browser timezone renders the exact Admin-selected IST date and time.
 */

export const IST_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MINUTES = 330; // +05:30
export const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;
export const IST_OFFSET_SUFFIX = '+05:30';

export interface MatchTimeLike {
  scheduledTimestamp?: number | null;
  startTime?: unknown;
  time?: unknown;
  matchNumber?: number | string;
  createdAt?: unknown;
}

export interface ISTDateParts {
  year: string;
  month: string;
  monthShort: string;
  day: string;
  hour24: number;
  hour24Str: string;
  hour12Str: string;
  minute: string;
  second: string;
  ampm: 'AM' | 'PM';
}

const MONTH_SHORTS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const pad2 = (n: number): string => String(n).padStart(2, '0');

function isValidCalendarDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Converts an IST wall-clock date/time into the exact UTC Date instant.
 * Example: (2026, 12, 21, 17, 10) -> 2026-12-21T11:40:00.000Z (= 2026-12-21T17:10:00+05:30)
 */
function istWallClockToDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date | null {
  if (!isValidCalendarDate(year, month, day, hour, minute, second)) return null;
  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second) - IST_OFFSET_MS;
  return new Date(utcMs);
}

/**
 * Safely parses any stored match time value into a real UTC Date instant:
 * - Firestore Timestamp (`.toDate()`, `{ seconds }`, `{ _seconds }`)
 * - Date object or epoch milliseconds
 * - ISO-8601 string WITH explicit timezone (`Z` or `±HH:mm` / `±HHmm`)
 * - Timezone-naive `datetime-local` string (`YYYY-MM-DDTHH:mm[:ss]`) -> strictly IST (+05:30)
 * - Date-only string (`YYYY-MM-DD`) -> midnight IST
 * - Legacy `DD/MM/YYYY [at] HH:mm [AM|PM]` -> strictly IST (+05:30)
 */
export function parseMatchDateTime(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;

  // Date instance
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }

  // Epoch number (ms)
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }

  // Firestore Timestamp or serialized timestamp object
  if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        return d instanceof Date && !isNaN(d.getTime()) ? d : null;
      } catch {
        return null;
      }
    }
    const seconds = typeof obj.seconds === 'number' ? obj.seconds : typeof obj._seconds === 'number' ? obj._seconds : null;
    if (seconds !== null) {
      const nanos = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : typeof obj._nanoseconds === 'number' ? obj._nanoseconds : 0;
      const d = new Date(seconds * 1000 + Math.floor(nanos / 1_000_000));
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;

  // 1. Explicit timezone suffix (Z or ±HH:mm / ±HHmm) — unambiguous instant, NO double conversion
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const parsed = new Date(raw);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  // 2. Timezone-naive ISO / datetime-local string: YYYY-MM-DDTHH:mm[:ss][.sss] (or space separator)
  //    Always interpret strictly as IST (UTC+05:30), never browser local timezone.
  const isoLocalMatch = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
  if (isoLocalMatch) {
    const [, y, m, d, h, min, sec] = isoLocalMatch;
    return istWallClockToDate(Number(y), Number(m), Number(d), Number(h), Number(min), sec ? Number(sec) : 0);
  }

  // 3. Date-only ISO string: YYYY-MM-DD -> midnight IST
  const isoDateOnly = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoDateOnly) {
    const [, y, m, d] = isoDateOnly;
    return istWallClockToDate(Number(y), Number(m), Number(d), 0, 0, 0);
  }

  // 4. Legacy DD/MM/YYYY or DD-MM-YYYY with optional time (e.g., "21/12/2026 at 05:10 PM")
  const dmyMatch = raw.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s*(?:at|T|,)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
  );
  if (dmyMatch) {
    const [, dayStr, monthStr, yearStr, hourStr, minStr, secStr, meridiem] = dmyMatch;
    let hour = hourStr ? Number(hourStr) : 0;
    const minute = minStr ? Number(minStr) : 0;
    const second = secStr ? Number(secStr) : 0;
    if (meridiem) {
      const upper = meridiem.toUpperCase();
      if (upper === 'PM' && hour < 12) hour += 12;
      if (upper === 'AM' && hour === 12) hour = 0;
    }
    return istWallClockToDate(Number(yearStr), Number(monthStr), Number(dayStr), hour, minute, second);
  }

  return null;
}

/**
 * Extracts guaranteed Asia/Kolkata (IST) calendar & clock parts from a Date.
 * Uses pure UTC+05:30 offset arithmetic (India has no DST) so output is
 * 100% consistent across all Android WebViews and browsers regardless of locale bugs.
 */
export function getISTParts(date: Date): ISTDateParts {
  const istShifted = new Date(date.getTime() + IST_OFFSET_MS);
  const year = String(istShifted.getUTCFullYear());
  const monthIdx = istShifted.getUTCMonth();
  const month = pad2(monthIdx + 1);
  const monthShort = MONTH_SHORTS[monthIdx] || 'JAN';
  const day = pad2(istShifted.getUTCDate());
  const hour24 = istShifted.getUTCHours();
  const minute = pad2(istShifted.getUTCMinutes());
  const second = pad2(istShifted.getUTCSeconds());
  const ampm: 'AM' | 'PM' = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;

  return {
    year,
    month,
    monthShort,
    day,
    hour24,
    hour24Str: pad2(hour24),
    hour12Str: pad2(hour12),
    minute,
    second,
    ampm,
  };
}

/**
 * Resolves the canonical Date object for a match document or raw time value.
 * Priority: `scheduledTimestamp` -> `startTime` (Firestore Timestamp) -> `time`.
 */
export function resolveMatchDate(input: MatchTimeLike | unknown): Date | null {
  if (input && typeof input === 'object' && !(input instanceof Date)) {
    const obj = input as MatchTimeLike;
    if ('scheduledTimestamp' in obj || 'startTime' in obj || 'time' in obj) {
      if (typeof obj.scheduledTimestamp === 'number' && Number.isFinite(obj.scheduledTimestamp) && obj.scheduledTimestamp > 0) {
        return new Date(obj.scheduledTimestamp);
      }
      const fromStart = parseMatchDateTime(obj.startTime);
      if (fromStart) return fromStart;
      return parseMatchDateTime(obj.time);
    }
  }
  return parseMatchDateTime(input);
}

/**
 * Returns the UTC epoch millisecond timestamp for sorting & countdowns.
 * Missing/invalid schedules return `Infinity` so they sort last.
 */
export function getMatchTimestamp(input: MatchTimeLike | unknown): number {
  const date = resolveMatchDate(input);
  return date ? date.getTime() : Number.POSITIVE_INFINITY;
}

/**
 * Formats any stored match time as "YYYY-MM-DDTHH:mm" in IST for `<input type="datetime-local">`.
 */
export function toISTDateTimeInputValue(value: unknown): string {
  const date = resolveMatchDate(value);
  if (!date) return typeof value === 'string' ? value.slice(0, 16) : '';
  const p = getISTParts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour24Str}:${p.minute}`;
}

/**
 * Builds the canonical Firestore scheduling payload from an Admin `datetime-local` input.
 * The Admin input is strictly interpreted as IST (Asia/Kolkata).
 * - `time`: explicit ISO-8601 string with `+05:30` offset (e.g. "2026-12-21T17:10:00+05:30")
 * - `scheduledTimestamp`: canonical UTC epoch ms for sorting and countdowns
 * - `timezone`: "Asia/Kolkata"
 */
export function buildISTMatchTimePayload(inputValue: string): {
  time: string;
  scheduledTimestamp: number;
  timezone: string;
} | null {
  const date = parseMatchDateTime(inputValue);
  if (!date) return null;
  const p = getISTParts(date);
  return {
    time: `${p.year}-${p.month}-${p.day}T${p.hour24Str}:${p.minute}:00${IST_OFFSET_SUFFIX}`,
    scheduledTimestamp: date.getTime(),
    timezone: IST_TIMEZONE,
  };
}

/**
 * Admin / Host compact badge format: "05:10 PM | 21 DEC" (strictly IST)
 */
export const formatMatchTime = (input: MatchTimeLike | unknown): string => {
  if (!input) return '';
  const date = resolveMatchDate(input);
  if (!date) {
    if (typeof input === 'string') return input;
    if (typeof input === 'object' && input !== null && typeof (input as MatchTimeLike).time === 'string') {
      return String((input as MatchTimeLike).time);
    }
    return '';
  }
  const p = getISTParts(date);
  return `${p.hour12Str}:${p.minute} ${p.ampm} | ${p.day} ${p.monthShort}`;
};

/**
 * Match Details & Host schedule format: "21/12/2026 at 05:10 PM" (strictly IST)
 */
export const formatMatchScheduleIST = (input: MatchTimeLike | unknown): string => {
  const date = resolveMatchDate(input);
  if (!date) {
    if (typeof input === 'string' && input.trim()) return input;
    if (typeof input === 'object' && input !== null && typeof (input as MatchTimeLike).time === 'string' && String((input as MatchTimeLike).time).trim()) {
      return String((input as MatchTimeLike).time);
    }
    return 'Schedule TBD';
  }
  const p = getISTParts(date);
  return `${p.day}/${p.month}/${p.year} at ${p.hour12Str}:${p.minute} ${p.ampm}`;
};

/**
 * Tournaments list card format: "Time : 21/12/2026 at 05:10 PM" (strictly IST)
 */
export const formatTournamentScheduleIST = (input: MatchTimeLike | unknown): string => {
  return `Time : ${formatMatchScheduleIST(input)}`;
};

/**
 * Computes exact countdown parts using the canonical scheduled UTC timestamp.
 */
export function getMatchCountdown(input: MatchTimeLike | unknown, nowMs: number = Date.now()): {
  diffMs: number;
  isPast: boolean;
  label: string;
} {
  const targetMs = getMatchTimestamp(input);
  if (!Number.isFinite(targetMs)) {
    return { diffMs: 0, isPast: false, label: 'TBD' };
  }
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) {
    return { diffMs: 0, isPast: true, label: 'Started' };
  }
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return { diffMs, isPast: false, label: `${days}d ${hours}h ${minutes}m` };
  if (hours > 0) return { diffMs, isPast: false, label: `${hours}h ${minutes}m ${seconds}s` };
  return { diffMs, isPast: false, label: `${minutes}m ${pad2(seconds)}s` };
}

function getNumericTieBreaker(match: MatchTimeLike): number {
  if (match.matchNumber !== undefined && match.matchNumber !== null) {
    const num = Number(match.matchNumber);
    if (Number.isFinite(num)) return num;
  }
  const createdDate = parseMatchDateTime(match.createdAt);
  return createdDate ? createdDate.getTime() : 0;
}

/**
 * Sorts matches strictly by their actual scheduled UTC timestamp.
 * - `'asc'` (default for upcoming/ongoing): nearest upcoming match first (05:10 PM before 05:35 PM)
 * - `'desc'` (for completed): most recently scheduled match first
 */
export function sortMatchesByScheduledTime<T extends MatchTimeLike>(
  list: T[],
  direction: 'asc' | 'desc' = 'asc'
): T[] {
  return [...list].sort((a, b) => {
    const ta = getMatchTimestamp(a);
    const tb = getMatchTimestamp(b);
    const aFinite = Number.isFinite(ta);
    const bFinite = Number.isFinite(tb);

    if (aFinite !== bFinite) {
      return aFinite ? -1 : 1; // Always push unscheduled matches to the bottom
    }

    if (aFinite && bFinite && ta !== tb) {
      return direction === 'asc' ? ta - tb : tb - ta;
    }

    // Deterministic tie-breaker: numeric matchNumber / createdAt (never formatted strings or match IDs)
    return getNumericTieBreaker(a) - getNumericTieBreaker(b);
  });
}
