export function sanitizeJson(value: unknown, secret: string): unknown {
  if (typeof value === 'string') return value.replaceAll(secret, '[REDACTED]');
  if (Array.isArray(value)) return value.map(v => sanitizeJson(v, secret));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key,v]) => [key.replaceAll(secret, '[REDACTED]'), key === 'error' && v ? {message:'Upstream request failed',type:'upstream_error'} : sanitizeJson(v,secret)]));
  }
  return value;
}
export async function readJson(response: Response, signal: AbortSignal, maxBytes = 16 * 1024 * 1024,
  onBytesRead?: (bytes: number) => void) {
  if (!response.body) throw new Error('Missing upstream body');
  let length = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    onBytesRead?.(length);
    signal.throwIfAborted();
    if (length > maxBytes) throw new Error('Upstream body exceeds limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
