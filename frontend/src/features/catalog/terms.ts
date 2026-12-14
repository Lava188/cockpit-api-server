export const units = { days: 86400, hours: 3600, minutes: 60, seconds: 1 };
export type DurationUnit = keyof typeof units;
export const durationUnits: Record<DurationUnit, string> = { days: "ngày", hours: "giờ", minutes: "phút", seconds: "giây" };
export const maxDuration = 315360000;

export function durationSeconds(value: string, unit: DurationUnit) {
  if (!/^\d{1,9}$/.test(value)) return null;
  const seconds = Number(value) * units[unit];
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= maxDuration ? seconds : null;
}

export function durationLabel(seconds: number | null) {
  if (seconds === null) return "—";
  let remaining = seconds;
  const parts = (Object.keys(units) as DurationUnit[]).flatMap(unit => {
    const divisor = units[unit];
    const count = Math.floor(remaining / divisor);
    remaining %= divisor;
    return count ? [`${count} ${durationUnits[unit]}`] : [];
  });
  return parts.join(" ");
}

export function validPrice(value: string) {
  return /^\d{1,19}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}
