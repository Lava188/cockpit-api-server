import { Alert, Button, DatePicker, Descriptions, Tag } from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import dayjs from "dayjs";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { QueryContent } from "../catalog/shared";
export { codeLabel as human } from "../../text";
import { codeLabel as human } from "../../text";
import type { Runtime, UsageBucket } from "./data";

import { dayFormat as format, localDay, localToday, operatorRange, operatorTime, rangeDates } from "../../time";
const numberFormat = new Intl.NumberFormat("vi-VN");

export function formatNumber(value: number | string | null | undefined) {
  if (value == null) return "Không khả dụng";
  return numberFormat.format(typeof value === "string" ? BigInt(value) : value);
}
export const time = (value: string | null | undefined) => value ? operatorTime(value) : "Chưa ghi nhận";

export function rate(successes: number, denominator: number) {
  return denominator ? `${(100 * successes / denominator).toLocaleString("vi-VN", { maximumFractionDigits: 1 })}%` : "Không khả dụng";
}

export function defaultDates(): [string, string] {
  const today = localToday();
  return [dayjs.utc(today).subtract(29, "day").format(format), today];
}

export function useDateRange(initial?: URLSearchParams) {
  const [dates, setDates] = useState<[string, string]>(() =>
    rangeDates(initial?.get("from") ?? null, initial?.get("to") ?? null) ?? defaultDates());
  return { dates, setDates, range: operatorRange(dates) };
}

export function duration(value: number | null) {
  if (value == null) return "Chưa ghi nhận";
  if (value < 1000) return formatNumber(value) + " ms";
  const seconds = value / 1000;
  if (seconds < 60) return seconds.toLocaleString("vi-VN", { maximumFractionDigits: 1 }) + " giây";
  return Math.floor(seconds / 60) + " phút " + Math.floor(seconds % 60) + " giây";
}

export function DateRange({ dates, change }: { dates: [string, string]; change: (value: [string, string]) => void }) {
  const [invalid, setInvalid] = useState(false);
  return <div className="operations-date">
    <span id="operations-range-label">Khoảng ngày</span>
    <DatePicker.RangePicker aria-labelledby="operations-range-label" format="DD/MM/YYYY"
      allowClear={false} value={[dayjs(dates[0]), dayjs(dates[1])]}
      disabledDate={date => date.format(format) > localToday()}
      onChange={(values) => {
        if (!values?.[0] || !values[1]) return;
        const next: [string, string] = [values[0].format(format), values[1].format(format)];
        const tooLong = dayjs.utc(next[1]).diff(dayjs.utc(next[0]), "day") >= 366;
        setInvalid(tooLong);
        if (!tooLong) change(next);
      }} />
    {invalid && <Alert type="warning" showIcon title="Chọn khoảng thời gian tối đa 366 ngày." />}
  </div>;
}

export function MetricStrip({ items }: { items: { label: string; value: ReactNode; note?: ReactNode; href?: string }[] }) {
  return <div className="metric-strip operations-metrics">{items.map(({ label, value, note, href }) => <section key={label}>
    <span>{href ? <Link to={href}>{label}</Link> : label}</span>
    <strong>{value}</strong>
    {note && <small>{note}</small>}
  </section>)}</div>;
}

export function DataPanel<T>({ title, query, children }: { title: string; query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  return <section className="surface operations-panel">
    <div className="operations-panel-header"><h2>{title}</h2>
      <Button loading={query.isFetching} onClick={() => void query.refetch()}>Làm mới</Button>
    </div>
    <QueryContent query={query}>{children}</QueryContent>
  </section>;
}

export function RuntimeSummary({ runtime }: { runtime: Runtime }) {
  return <div className="operations-runtime">
    <span>Chế độ Gateway <Tag>{human(runtime.mode)}</Tag></span>
    <span>Máy chủ <Tag color={runtime.backend === "ok" ? "green" : "default"}>{human(runtime.backend)}</Tag></span>
    <span>Cơ sở dữ liệu <Tag color={runtime.database === "ok" ? "green" : "orange"}>{human(runtime.database)}</Tag></span>
    <span>Mức sẵn sàng <Tag color={runtime.readiness === "ready" ? "green" : "orange"}>{human(runtime.readiness)}</Tag></span>
  </div>;
}

export function DetailSection({ title, items }: { title: string; items: { key: string; label: string; children: ReactNode }[] }) {
  return <section className="surface operations-panel operations-detail">
    <h2>{title}</h2>
    <Descriptions column={1} size="small" items={items} />
  </section>;
}

export function Trend({ series, range, metric }: {
  series: UsageBucket[]; range: { from: string; to: string }; metric: "attempts" | "tokens";
}) {
  const tokens = metric === "tokens";
  const heading = tokens ? "Token đã chốt theo ngày" : "Lượt thực thi theo ngày";
  const existing = new Map(series.map(item => [item.bucket, item[metric]]));
  const from = dayjs.utc(localDay(range.from));
  const until = dayjs.utc(localDay(range.to));
  const days = until.diff(from, "day");
  const step = days > 62 ? Math.ceil(days / 52) : 1;
  const bars = Array.from({ length: Math.ceil(days / step) }, (_, index) => {
    const start = from.add(index * step, "day");
    const count = Math.min(step, days - index * step);
    const values = Array.from({ length: count }, (_, offset) => {
      const value = existing.get(start.add(offset, "day").format(format));
      return value == null ? null : BigInt(value);
    });
    return {
      label: count === 1 ? start.format(format) : `${start.format(format)} đến ${start.add(count - 1, "day").format(format)}`,
      value: tokens && values.every(value => value === null) ? null : values.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n),
    };
  });
  const max = bars.reduce((peak, { value }) => value !== null && value > peak ? value : peak, 0n);
  return <section className="surface operations-panel">
    <h2>{heading}</h2>
    {!series.length || (tokens && bars.every(bar => bar.value === null))
      ? <p className="metadata">{tokens ? "Chưa có số liệu token đã chốt trong khoảng này." : "Chưa có lượt thực thi trong khoảng này."}</p>
      : <>
        <div className="operations-chart" role="list" aria-label={heading}>
          {bars.map(({ label, value }) => {
            const description = `${label} · ${value === null ? "Chưa có số liệu token" : numberFormat.format(value)}`;
            return <div key={label} role="listitem" className="operations-chart-slot" data-zero={value === 0n || undefined} title={description} aria-label={description}>
              {value !== null && <i style={{ height: value > 0n ? `max(4px, ${Number(value) / Number(max) * 100}%)` : "2px" }} />}
            </div>;
          })}
        </div>
        <div className="operations-chart-axis"><span>{bars[0]?.label.slice(0, 10)}</span>
          <span>Cao nhất {numberFormat.format(max)}</span><span>{until.subtract(1, "day").format(format)}</span></div>
        {tokens && <p className="metadata">Khoảng trống là ngày hoặc kỳ chưa có số liệu token đã chốt.</p>}
      </>}
  </section>;
}
