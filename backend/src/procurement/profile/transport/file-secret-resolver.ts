import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { SecretResolver, SecretScope } from '../contract.js';
import { own, record } from '../engine/language.js';
import { canonicalHost } from './destination.js';

const refPattern = /^[a-z][a-z0-9._-]{2,63}$/;
const maxFileBytes = 4096;
const registryName = 'scopes.json';
const maxRegistryBytes = 65_536;

function failure(ref: string, code: string): Error {
  return new Error(`Supplier secret ${ref}: ${code}`);
}

export class FileSecretResolver implements SecretResolver {
  constructor(private readonly directory = process.env.PROCUREMENT_SECRET_DIR ?? '') {}

  async resolve(secretRef: string, scope: SecretScope): Promise<string> {
    return (await this.readScoped(secretRef, scope)).value;
  }

  async version(secretRef: string, scope: SecretScope): Promise<string> {
    const { value, salt } = await this.readScoped(secretRef, scope);
    return createHash('sha256').update(salt).update(value).digest('hex').slice(0, 32);
  }

  private async readScoped(secretRef: string, scope: SecretScope) {
    if (!refPattern.test(secretRef) || secretRef === registryName || secretRef === 'salt') throw failure('[invalid ref]', 'INVALID_REF');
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

      const read = async (name: string, limit: number, registry = false) => {
        const path = join(directory, name);
        const initial = await lstat(path);
        if (!initial.isFile()) throw new Error();
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o7177) !== 0 ||
              (registry && (stat.mode & 0o7777) !== 0o600) || stat.ino !== initial.ino || stat.dev !== initial.dev) throw new Error();
          const after = await lstat(directory);
          if (after.ino !== before.ino || after.dev !== before.dev || after.uid !== uid ||
              (after.mode & 0o7077) !== 0 || await realpath(directory) !== directory) {
            if (!registry) code = 'INVALID_DIRECTORY';
            throw new Error();
          }
          if (!registry) code = 'INVALID_VALUE';
          const bytes = Buffer.alloc(limit + 1);
          let length = 0;
          while (length < bytes.length) {
            const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
            if (bytesRead === 0) break;
            length += bytesRead;
          }
          if (length > limit) throw new Error();
          return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
        } finally {
          await file.close();
        }
      };

      code = 'SECRET_SCOPE_DENIED';
      const registry: unknown = JSON.parse(await read(registryName, maxRegistryBytes, true));
      const host = canonicalHost(scope.host);
      const salt = own(registry, 'salt');
      const allowed = own(registry, secretRef);
      const includes = (values: unknown, value: string) => Array.isArray(values)
        && values.every(item => typeof item === 'string') && values.includes(value);
      if (!record(allowed) || typeof salt !== 'string' || salt.length < 32 || !host
          || !includes(allowed.hosts, host) || !includes(allowed.suppliers, scope.supplier)
          || !includes(allowed.environments, scope.environment)) throw new Error();

      code = 'INVALID_FILE';
      const value = (await read(secretRef, maxFileBytes)).trim();
      if (!/^[!-~]{8,512}$/.test(value)) throw new Error();
      return { value, salt };
    } catch {
      throw Object.assign(failure(secretRef, code), { code });
    }
  }
}
