export class UpstreamJsonError extends Error {
  constructor(readonly reason: 'content_type' | 'size' | 'json') {
    super('Invalid upstream JSON response');
  }
}

export async function boundedUpstreamJson(response: Response, maxBytes: number): Promise<unknown> {
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamJsonError('content_type');
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new UpstreamJsonError('size');
      chunks.push(value);
    }
    try {
      return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
    } catch {
      throw new UpstreamJsonError('json');
    }
  } finally { await reader.cancel().catch(() => {}); }
}
