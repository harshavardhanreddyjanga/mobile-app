/** Indian number formatting: ₹ with lakh (L) and crore (Cr). */
export function formatInr(value: number): string {
  const sign = value < 0 ? '−' : '';
  const v = Math.abs(value);
  if (v >= 1e7) return `${sign}₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `${sign}₹${(v / 1e5).toFixed(1)} L`;
  return `${sign}₹${Math.round(v).toLocaleString('en-IN')}`;
}

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString('en-IN');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const IST_OFFSET_MS = 330 * 60 * 1000;

/** The given instant shifted to IST, read with getUTC* methods. */
function ist(now: Date): Date {
  return new Date(now.getTime() + IST_OFFSET_MS);
}

/** Hospital business date in IST as YYYY-MM-DD. */
export function istDateKey(now: Date): string {
  return ist(now).toISOString().slice(0, 10);
}

/** e.g. "Thu 10 Dec" in IST. */
export function istDayLabel(now: Date): string {
  const d = ist(now);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** e.g. "17:45" in IST. */
export function istTimeLabel(now: Date): string {
  return ist(now).toISOString().slice(11, 16);
}

export function greetingFor(now: Date): string {
  const h = ist(now).getUTCHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function initials(name: string): string {
  const parts = name.replace(/^Dr\.?\s+/i, '').trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? '?').concat(parts.length > 1 ? parts[parts.length - 1][0] : '').toUpperCase();
}

/** Device-session timestamps, e.g. "10 Dec, 17:45" in the phone's zone. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hh}:${mm}`;
}
