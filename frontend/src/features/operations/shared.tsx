import { Alert, Button, DatePicker, Descriptions, Tag } from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import dayjs from "dayjs";
import utcPlugin from "dayjs/plugin/utc";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { QueryContent, utc } from "../catalog/shared";
import type { Runtime, UsageBucket } from "./data";

dayjs.extend(utcPlugin);
const format = "YYYY-MM-DD";
const numberFormat = new Intl.NumberFormat("en");

export function formatNumber(value: number | string | null | undefined) {
  if (value == null) return "Unavailable";
  return numberFormat.format(typeof value === "string" ? BigInt(value) : value);
}
export const time = (value: string | null | undefined) => value ? utc(value) : "Not recorded";
export const human = (value: string | null | undefined) =>
  value ? value.replaceAll("_", " ").toLowerCase().replace(/^./, letter => letter.toUpperCase()) : "Not recorded";

export function rate(successes: number, denominator: number) {
  return denominator ? `${(100 * successes / denominator).toLocaleString("en", { maximumFractionDigits: 1 })}%` : "Unavailable";
}

export function useDateRange(initial?: URLSearchParams) {
  const [dates, setDates] = useState<[string, string]>(() => {
    const from = initial?.get("from");
    const to = initial?.get("to");
    const midnight = /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/;
    if (from && to && midnight.test(from) && midnight.test(to)) {
      const start = dayjs.utc(from);
      const end = dayjs.utc(to);
      const days = end.diff(start, "day");
      if (days > 0 && days <= 366) return [start.format(format), end.subtract(1, "day").format(format)];
    }
    return [dayjs.utc().subtract(29, "day").format(format), dayjs.utc().format(format)];
  });
  const range = {
    from: dayjs.utc(dates[0]).toISOString(),
    to: dayjs.utc(dates[1]).add(1, "day").toISOString(),
  };
  return { dates, setDates, range };
}

export function DateRange({ dates, change }: { dates: [string, string]; change: (value: [string, string]) => void }) {
  const [invalid, setInvalid] = useState(false);
  return <div className="operations-date">
    <span id="operations-range-label">Date range (UTC)</span>
    <DatePicker.RangePicker aria-labelledby="operations-range-label" format={format}
      allowClear={false} value={[dayjs(dates[0]), dayjs(dates[1])]}
      disabledDate={date => date.format(format) > dayjs.utc().format(format)}
      onChange={(_, next) => {
        if (!next[0] || !next[1]) return;
        const tooLong = dayjs.utc(next[1]).diff(dayjs.utc(next[0]), "day") >= 366;
        setInvalid(tooLong);
        if (!tooLong) change(next);
      }} />
    {invalid && <Alert type="warning" showIcon title="Select a range of up to 366 days." />}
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
      <Button loading={query.isFetching} onClick={() => void query.refetch()}>Refresh</Button>
    </div>
    <QueryContent query={query}>{children}</QueryContent>
  </section>;
}

export function RuntimeSummary({ runtime }: { runtime: Runtime }) {
  return <div className="operations-runtime">
    <span>Gateway mode <Tag>{human(runtime.mode)}</Tag></span>
    <span>Backend <Tag color={runtime.backend === "ok" ? "green" : "default"}>{human(runtime.backend)}</Tag></span>
    <span>Database <Tag color={runtime.database === "ok" ? "green" : "orange"}>{human(runtime.database)}</Tag></span>
    <span>Readiness <Tag color={runtime.readiness === "ready" ? "green" : "orange"}>{human(runtime.readiness)}</Tag></span>
  </div>;
}

export function DetailSection({ title, items }: { title: string; items: { key: string; label: string; children: ReactNode }[] }) {
  return <section className="surface operations-panel">
    <h2>{title}</h2>
    <Descriptions column={1} size="small" items={items} />
  </section>;
}

export function Trend({ series, range, metric }: {
  series: UsageBucket[]; range: { from: string; to: string }; metric: "attempts" | "tokens";
}) {
  const tokens = metric === "tokens";
  const heading = tokens ? "Finalized tokens by day" : "Execution attempts by day";
  const existing = new Map(series.map(item => [item.bucket, item[metric]]));
  const days = dayjs.utc(range.to).diff(dayjs.utc(range.from), "day");
  const step = days > 62 ? Math.ceil(days / 52) : 1;
  const bars = Array.from({ length: Math.ceil(days / step) }, (_, index) => {
    const start = dayjs.utc(range.from).add(index * step, "day");
    const count = Math.min(step, days - index * step);
    const values = Array.from({ length: count }, (_, offset) => {
      const value = existing.get(start.add(offset, "day").format(format));
      return value == null ? null : BigInt(value);
    });
    return {
      label: count === 1 ? start.format(format) : `${start.format(format)} to ${start.add(count - 1, "day").format(format)}`,
      value: tokens && values.every(value => value === null) ? null : values.reduce<bigint>((sum, value) => sum + (value ?? 0n), 0n),
    };
  });
  const max = bars.reduce((peak, { value }) => value !== null && value > peak ? value : peak, 0n);
  return <section className="surface operations-panel">
    <h2>{heading}</h2>
    {!series.length || (tokens && bars.every(bar => bar.value === null))
      ? <p className="metadata">{tokens ? "No finalized token evidence in this range." : "No executions in this range."}</p>
      : <>
        <div className="operations-chart" role="list" aria-label={heading + " (UTC)"}>
          {bars.map(({ label, value }) => {
            const description = `${label} UTC · ${value === null ? "No token evidence" : numberFormat.format(value)}`;
            return <div key={label} role="listitem" className="operations-chart-slot" title={description} aria-label={description}>
              {value !== null && <i style={{ height: value > 0n ? `max(4px, ${Number(value) / Number(max) * 100}%)` : "2px" }} />}
            </div>;
          })}
        </div>
        <div className="operations-chart-axis"><span>{bars[0]?.label.slice(0, 10)}</span>
          <span>Peak {numberFormat.format(max)} · UTC</span><span>{dayjs.utc(range.to).subtract(1, "day").format(format)}</span></div>
      </>}
  </section>;
}
