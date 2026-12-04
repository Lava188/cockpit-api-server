import { BadRequestException } from '@nestjs/common';
export type Input = Record<string, unknown>;
export function invalid(): never { throw new BadRequestException('Invalid request'); }
export function object(value: unknown, allowed: string[]): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const input = value as Input;
  if (Object.keys(input).some(key => !allowed.includes(key))) return invalid();
  return input;
}
export function text(value: unknown, max=200): string {
  if (typeof value !== 'string' || !value.trim() || value.length>max) return invalid();
  return value.trim();
}
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return invalid();
  return value;
}
export function boolean(value: unknown): boolean { if (typeof value !== 'boolean') return invalid(); return value; }
export function integer(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if ((typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+$/.test(value))) || !Number.isInteger(Number(value)) || Number(value)<min || Number(value)>max) return invalid();
  return Number(value);
}
export function date(value: unknown, future=false): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)) || (future && Date.parse(value)<=Date.now())) return invalid();
  const calendar=new Date(value.slice(0,10)+'T00:00:00Z');
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0,10)!==value.slice(0,10) || Number(value.slice(11,13))>23 || Number(value.slice(14,16))>59 || Number(value.slice(17,19))>59) return invalid();
  return new Date(value).toISOString();
}
export function enumeration(value: unknown, values: string[]): string { if (typeof value !== 'string' || !values.includes(value)) return invalid(); return value; }
export function page(q: Input) { return {limit:integer(q.limit,50,1,100), offset:integer(q.offset,0,0,100000)}; }
export function range(q: Input) {
  const from=q.from === undefined ? undefined : date(q.from), to=q.to === undefined ? undefined : date(q.to);
  if (from && to && from>to) return invalid();
  return {from,to};
}
export function operationalRange(input: Input) {
  const day=86_400_000;
  const {from,to}=range(input);
  const until=to ?? new Date().toISOString();
  const since=from ?? new Date(Date.parse(until)-30*day).toISOString();
  if (since>=until || Date.parse(until)-Date.parse(since)>366*day) return invalid();
  return {from:since,to:until};
}
export function priority(value: unknown) { if (value !== undefined && typeof value !== 'number') return invalid(); return integer(value,100,-2147483648,2147483647); }
export function source(value: unknown, validateImport=false) {
  const b=object(value,['name','provider','baseUrl','apiKey','expiresAt','sourceType','inventoryPriority','productId','serviceTierId','supplierReference',
    validateImport ? 'validationModel' : 'models']);
  const name=b.name===undefined ? 'Imported Source' : text(b.name),provider=b.provider===undefined ? 'UNKNOWN' : text(b.provider,80),baseUrl=text(b.baseUrl,2048);
  if (/[\u0000-\u001f\u007f]/.test(name) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider)) return invalid();
  if (typeof b.apiKey!=='string' || Buffer.byteLength(b.apiKey)>8192) return invalid();
  const models=b.models===undefined ? [] : b.models;
  if (!Array.isArray(models) || models.length>200 || new Set(models).size!==models.length
    || !models.every(m=>typeof m==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(m))) return invalid();
  const productId=b.productId===undefined ? null : uuid(b.productId);
  const serviceTierId=b.serviceTierId===undefined ? null : uuid(b.serviceTierId);
  const supplierReference=b.supplierReference===undefined ? null : text(b.supplierReference,160);
  if ((serviceTierId && !productId) || (supplierReference && /[\u0000-\u001f\u007f]/.test(supplierReference))) return invalid();
  const validationModel=b.validationModel;
  if (validationModel!==undefined && (typeof validationModel!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}(?![\s\S])/.test(validationModel))) return invalid();
  return {name,provider,baseUrl,models:models as string[],apiKey:b.apiKey,productId,serviceTierId,supplierReference,
    validationModel,expiresAt:b.expiresAt===undefined ? null : date(b.expiresAt,validateImport),
    sourceType:b.sourceType===undefined ? 'MANUAL' : enumeration(b.sourceType,['MANUAL','EXTERNAL_PURCHASED']),
    inventoryPriority:integer(b.inventoryPriority,100,0,1000000)};
}
