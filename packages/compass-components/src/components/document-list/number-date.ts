import { Double, Int32, Long } from 'bson';
import { formatDateWithTimezone } from './date-with-timezone-hint';

const endMilliseconds = Date.UTC(2100, 0, 1);

function epochMilliseconds(type: string, value: unknown): number | undefined {
  if (type !== 'Int32' && type !== 'Int64' && type !== 'Double') return;
  const number =
    typeof value === 'number'
      ? value
      : value instanceof Long
        ? value.toNumber()
        : value instanceof Int32 || value instanceof Double
          ? value.valueOf()
          : typeof value === 'bigint'
            ? Number(value)
            : NaN;
  if (!Number.isSafeInteger(number)) return;
  if (number >= 1e9 && number < endMilliseconds / 1000) return number * 1000;
  if (number >= 1e12 && number < endMilliseconds) return number;
}

export function numberDateTitle(
  type: string,
  value: unknown,
  timezone: string
): string | undefined {
  const epoch = epochMilliseconds(type, value);
  if (epoch === undefined) return;
  return `${String(value)}\nIf this is a time: ${formatDateWithTimezone(epoch, timezone)}`;
}

const numericElementSelector =
  '.element-value-is-int32, .element-value-is-int64, .element-value-is-double';

export function showNumberDateTitle(
  target: EventTarget | null,
  timezone: string
) {
  if (!(target instanceof HTMLElement)) return;
  const element = target.closest<HTMLElement>(numericElementSelector);
  if (!element) return;
  const text = element.textContent;
  if (!text) return;
  const raw = /^Long\('([0-9]+)'\)$/.exec(text)?.[1] ?? text;
  if (!/^(?:[0-9]{10}|[0-9]{13})$/.test(raw)) return;
  const title = numberDateTitle('Double', Number(raw), timezone);
  if (title) element.title = title;
}
