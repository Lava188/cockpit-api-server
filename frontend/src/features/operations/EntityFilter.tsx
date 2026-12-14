import { Select } from "antd";
import { useState } from "react";
import type { Page } from "../../api/contracts";
import { ErrorState } from "../../components/shared";
import { useDebouncedSearch } from "../catalog/shared";
import { operationParams, useOperationsRead } from "./data";

export const exactId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function EntityFilter<T extends { id: string }>({ id, label, path, searchField = "search",
  filters, value, change, name, detailPath }: {
  id?: string;
  label: string;
  path: string;
  searchField?: string;
  filters?: Record<string, string | undefined>;
  value?: string;
  change: (value?: string) => void;
  name: (row: T) => string;
  detailPath?: string;
}) {
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<{ value: string; label: string }>();
  const term = useDebouncedSearch(search.slice(0, 120));
  const query = useOperationsRead<Page<T>>(path + "?" + operationParams({ ...filters, limit: "20", [searchField]: term }));
  const options = query.data?.data.map(row => ({ value: row.id, label: name(row) })) ?? [];
  const hasSelection = options.some(row => row.value === value);
  const detail = useOperationsRead<T>(detailPath ?? path, Boolean(value && detailPath && !hasSelection && selected?.value !== value));
  if (value && !hasSelection) options.unshift({
    value, label: selected?.value === value ? selected.label : detail.data?.id === value ? name(detail.data) : `Đã chọn ${label.toLowerCase()}`,
  });
  return <>
    <Select id={id} aria-label={label} className="operations-select" placeholder={`Tìm ${label.toLowerCase()}`}
      value={value} showSearch allowClear filterOption={false} onSearch={setSearch} options={options}
      loading={query.isFetching || term !== search.trim().slice(0, 120)}
      notFoundContent={query.isFetching ? "Đang tìm…" : query.isError ? "Tìm kiếm không khả dụng" : "Không tìm thấy kết quả"}
      onChange={(id, option) => {
        setSelected(id && option && !Array.isArray(option) ? option : undefined);
        change(id);
      }} />
    {query.isError && <ErrorState error={query.error} retry={() => void query.refetch()} />}
  </>;
}
