// Date and time of the commits, and relative times (SPEC F2.2, F19.4), in the language of the page
// unless another one was chosen (SPEC F21.5).
import { relativeTimeFormatter } from './displayModel';

let locale: string | undefined;
let formatRelative: ReturnType<typeof relativeTimeFormatter> | undefined;

/** Sets the locale of all dates from now on; `undefined`: that of the page. */
export function setDateLocale(next: string | undefined): void {
  locale = next;
  formatRelative = undefined;
}

/** Formats a Unix timestamp in seconds for the date column. */
export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString(locale, {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

/** Formats a Unix timestamp in seconds relative to `now` (milliseconds): "3 hours ago". */
export function relativeTime(unixSeconds: number, now: number): string {
  formatRelative ??= relativeTimeFormatter(locale);
  return formatRelative(unixSeconds, now);
}
