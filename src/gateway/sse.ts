import { sanitizeJson } from '../provider/sanitize.js';
// Buffer at most one bounded SSE event, never the full response.
export class SseObserver {
  private buffer = '';
  private readonly decoder = new TextDecoder();
  complete = false;
  failed = false;
  usage: unknown;
  constructor(private readonly secret = '') {}
  push(bytes: Uint8Array) {
    this.buffer += this.decoder.decode(bytes, { stream: true });
    const frames: string[] = [];
    let separator: RegExpExecArray | null;
    while ((separator = /\r?\n\r?\n/.exec(this.buffer))) {
      const end = separator.index;
      if (end > 2 * 1024 * 1024) throw new Error('SSE frame exceeds limit');
      let original = this.buffer.slice(0, end + separator[0].length);
      const frame = this.buffer.slice(0, end).replace(/\r\n/g, '\n');
      this.buffer = this.buffer.slice(end + separator[0].length);
      const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
      try {
        const event = JSON.parse(data);
        const type = event.type ?? frame.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
        if (type === 'response.completed') { this.complete = true; this.usage = event.response?.usage; }
        if (['response.failed', 'response.incomplete', 'error'].includes(type)) {
          this.failed = true;
          original = `event: ${type}\ndata: ${JSON.stringify({type,error:{message:'Upstream response did not complete',type:'upstream_error'}})}\n\n`;
        } else if (this.secret) {
          const sanitized = sanitizeJson(event, this.secret);
          if (JSON.stringify(event) !== JSON.stringify(sanitized)) {
            const metadata = frame.split('\n').filter(line => !line.startsWith('data:')).join('\n');
            original = `${metadata ? metadata + '\n' : ''}data: ${JSON.stringify(sanitized)}\n\n`;
          }
        }
      } catch { /* Comments and [DONE] carry no usage. */ }
      frames.push(this.secret ? original.replaceAll(this.secret, '[REDACTED]') : original);
    }
    if (this.buffer.length > 2 * 1024 * 1024) throw new Error('SSE frame exceeds limit');
    return frames;
  }
}
