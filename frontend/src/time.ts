import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";

dayjs.extend(utc);
dayjs.extend(timezone);

export const operatorTimeZone = "Asia/Ho_Chi_Minh";
export const dayFormat = "YYYY-MM-DD";
export const localDay = (value: string) => dayjs(value).tz(operatorTimeZone).format(dayFormat);
export const localToday = () => dayjs().tz(operatorTimeZone).format(dayFormat);
export const parseOperatorTime = (value: string) => dayjs.tz(value, operatorTimeZone).toDate();
export const operatorInputTime = (value: string) => dayjs(value).tz(operatorTimeZone).format("YYYY-MM-DDTHH:mm");
export const localMidnight = (day: string) => dayjs.tz(day, operatorTimeZone).toISOString();
export const operatorTime = (value: string) => dayjs(value).tz(operatorTimeZone).format("YYYY-MM-DD HH:mm:ss");

export function operatorRange([start, end]: [string, string]) {
  return { from: localMidnight(start), to: localMidnight(dayjs.utc(end).add(1, "day").format(dayFormat)) };
}

export function rangeDates(from: string | null, to: string | null): [string, string] | undefined {
  if (!from || !to || !dayjs(from).isValid() || !dayjs(to).isValid()) return;
  const start = localDay(from);
  const exclusiveEnd = localDay(to);
  const days = dayjs.utc(exclusiveEnd).diff(dayjs.utc(start), "day");
  if (days > 0 && days <= 366 && localMidnight(start) === dayjs(from).toISOString() &&
    localMidnight(exclusiveEnd) === dayjs(to).toISOString())
    return [start, dayjs.utc(exclusiveEnd).subtract(1, "day").format(dayFormat)];
}
