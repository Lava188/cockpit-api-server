import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export class SourceCredentials {
  private readonly keys: Record<string, string>;
  private readonly version: string;
  private readonly fingerprintKey: Buffer;
  constructor(env: NodeJS.ProcessEnv = process.env) {
    try {
      this.keys = JSON.parse(env.SOURCE_ENCRYPTION_KEYS ?? '{}');
      this.version = env.SOURCE_ENCRYPTION_VERSION ?? '';
      this.fingerprintKey = this.key(env.SOURCE_FINGERPRINT_KEY);
      if (!/^[a-zA-Z0-9_-]{1,40}$/.test(this.version) || !Object.keys(this.keys).length) throw new Error();
      for (const value of Object.values(this.keys)) {
        if (this.key(value).equals(this.fingerprintKey)) throw new Error();
      }
      this.key(this.keys[this.version]);
    } catch { throw new Error('Invalid source encryption configuration'); }
  }
  private key(value: unknown): Buffer {
    if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) throw new Error('Invalid source encryption configuration');
    return Buffer.from(value, 'hex');
  }
  encrypt(raw: string, id: string) {
    if (!raw || raw.length > 8192 || /[\s\x00-\x1f]/.test(raw)) throw new Error('Invalid source credential');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(this.keys[this.version]), nonce);
    cipher.setAAD(Buffer.from(`${id}:${this.version}`));
    const credential = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
    return { credential, nonce, auth_tag: cipher.getAuthTag(), key_version: this.version,
      fingerprint: createHmac('sha256', this.fingerprintKey).update(raw).digest('hex') };
  }
  decrypt(row: { id: string; key_version: string; nonce: Buffer; auth_tag: Buffer; credential: Buffer }): string {
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(this.keys[row.key_version]), row.nonce);
      decipher.setAAD(Buffer.from(`${row.id}:${row.key_version}`));
      decipher.setAuthTag(row.auth_tag);
      return Buffer.concat([decipher.update(row.credential), decipher.final()]).toString('utf8');
    } catch { throw new Error('Source credential unavailable'); }
  }
}
