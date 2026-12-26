import { z } from '@mongodb-js/compass-user-data';

export const DATE_SHORTCUT_LIMIT = 20;
export const DATE_SHORTCUT_OFFSET_LIMITS = {
  day: 3660,
  month: 120,
  hour: 87840,
};
const dateShortcutUnit = z.enum(['day', 'month', 'hour']);
export type DateShortcutUnit = z.infer<typeof dateShortcutUnit>;

const dateShortcutSchema = z
  .object({
    name: z.string().trim().min(1).max(32),
    unit: dateShortcutUnit,
    start: z.number().int(),
    end: z.number().int(),
  })
  .strict()
  .refine(
    ({ unit, start, end }) =>
      start < end &&
      Math.abs(start) <= DATE_SHORTCUT_OFFSET_LIMITS[unit] &&
      Math.abs(end) <= DATE_SHORTCUT_OFFSET_LIMITS[unit]
  );

export type DateShortcut = z.infer<typeof dateShortcutSchema>;
export const BUILTIN_DATE_SHORTCUTS: readonly DateShortcut[] = [
  { name: 'Today', unit: 'day', start: 0, end: 1 },
  { name: 'Last 7 days', unit: 'day', start: -6, end: 1 },
  { name: 'This month', unit: 'month', start: 0, end: 1 },
  { name: 'Last 168 hours', unit: 'hour', start: -168, end: 0 },
];

export const dateShortcutsSchema = z
  .object({
    version: z.literal(1),
    items: z.array(dateShortcutSchema).max(DATE_SHORTCUT_LIMIT),
  })
  .strict()
  .refine(({ items }) => {
    const names = [...BUILTIN_DATE_SHORTCUTS, ...items].map(({ name }) =>
      name.toLowerCase()
    );
    return new Set(names).size === names.length;
  })
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 4096
  );

export type DateShortcuts = z.infer<typeof dateShortcutsSchema>;
export const DEFAULT_DATE_SHORTCUTS: DateShortcuts = { version: 1, items: [] };

export function validateDateShortcuts(
  value: unknown
): DateShortcuts | undefined {
  const result = dateShortcutsSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

const hour = 3600000;

function localDate(formatter: Intl.DateTimeFormat, instant: number) {
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of formatter.formatToParts(instant)) {
    if (part.type === 'year') year = Number(part.value);
    if (part.type === 'month') month = Number(part.value);
    if (part.type === 'day') day = Number(part.value);
  }
  return { year, month, day };
}

function dateBoundary(formatter: Intl.DateTimeFormat, target: number) {
  const label = (instant: number) => {
    const { year, month, day } = localDate(formatter, instant);
    return Date.UTC(year, month - 1, day);
  };
  let low = target - 36 * hour;
  let high = target + 36 * hour;
  if (label(low) >= target || label(high) <= target) return;
  while (high - low > 1) {
    const midpoint = low + Math.floor((high - low) / 2);
    if (label(midpoint) >= target) high = midpoint;
    else low = midpoint;
  }
  if (label(high) === target && label(high - 1) < target) return high;
}

export function resolveDateRange(
  shortcut: DateShortcut,
  zone: string,
  now: Date
) {
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    });
    const { unit, start, end } = shortcut;
    const { year, month, day } = localDate(formatter, now.getTime());
    const boundary = (offset: number) => {
      if (unit === 'hour') return now.getTime() + offset * hour;
      const target =
        unit === 'month'
          ? Date.UTC(year, month - 1 + offset, 1)
          : Date.UTC(year, month - 1, day + offset);
      return dateBoundary(formatter, target);
    };
    const from = boundary(start);
    const to = boundary(end);
    if (from !== undefined && to !== undefined && from < to) {
      return { from: new Date(from), to: new Date(to) };
    }
  } catch {
    return;
  }
}

export function formatDateRange(range: { from: Date; to: Date }, zone: string) {
  const format = new Intl.DateTimeFormat(undefined, {
    timeZone: zone,
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  return `${format.format(range.from)} – ${format.format(range.to)} (${zone}). Start included · End excluded`;
}
