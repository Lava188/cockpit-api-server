import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { SecretResolver, SecretScope } from '../contract.js';

const refPattern = /^[a-z][a-z0-9._-]{2,63}$/;
const ttlMs = 60_000;
const maxFileBytes = 4096;

function failure(ref: string, code: string): Error {
  return new Error(`Supplier secret ${ref}: ${code}`);
}

export class FileSecretResolver implements SecretResolver {
  private readonly cache = new Map<string, { value: string; expires: number }>();

  constructor(private readonly directory = process.env.PROCUREMENT_SECRET_DIR ?? '') {}

  async resolve(secretRef: string, _scope: SecretScope): Promise<string> {
    if (!refPattern.test(secretRef)) throw failure('[invalid ref]', 'INVALID_REF');
    const cached = this.cache.get(secretRef);
    if (cached && cached.expires > performance.now()) return cached.value;
    this.cache.delete(secretRef);
    const uid = process.getuid?.();
    if (uid === undefined || !isAbsolute(this.directory) || constants.O_NOFOLLOW === undefined) {
      throw failure(secretRef, 'INVALID_DIRECTORY');
    }

    let code = 'INVALID_DIRECTORY';
    try {
      // Compare the full path to catch symlinks in ancestors as well as the final directory.
      const directory = resolve(this.directory);
      const before = await lstat(directory);
      if (!before.isDirectory() || before.uid !== uid || (before.mode & 0o7077) !== 0 ||
          await realpath(directory) !== directory) throw new Error();

      code = 'INVALID_FILE';
      const path = join(directory, secretRef);
      const initial = await lstat(path);
      if (!initial.isFile()) throw new Error();
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let value: string;
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o7177) !== 0 ||
            stat.ino !== initial.ino || stat.dev !== initial.dev) throw new Error();
        const after = await lstat(directory);
        if (after.ino !== before.ino || after.dev !== before.dev || after.uid !== uid ||
            (after.mode & 0o7077) !== 0 || await realpath(directory) !== directory) {
          code = 'INVALID_DIRECTORY';
          throw new Error();
        }

        code = 'INVALID_VALUE';
        const bytes = Buffer.alloc(maxFileBytes + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > maxFileBytes) throw new Error();
        value = bytes.subarray(0, length).toString('utf8').trim();
        if (!/^[!-~]{8,512}$/.test(value)) throw new Error();
      } finally {
        await file.close();
      }
      if (this.cache.size >= 128) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(secretRef, { value, expires: performance.now() + ttlMs });
      return value;
    } catch {
      throw failure(secretRef, code);
    }
  }
}
