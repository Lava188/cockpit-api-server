import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// Task 3.9 (Owner item 10): a bot token can be supplied as a private file instead of an environment value.
// The file must be a regular file owned by this user with mode 0600. Errors carry a fixed code only: never the
// token, the file contents or its path.
export class TokenFileError extends Error {
  constructor(readonly code: 'TOKEN_FILE_PATH' | 'TOKEN_FILE_UNREADABLE' | 'TOKEN_FILE_PERMISSIONS' | 'TOKEN_FILE_INVALID') {
    super('Telegram token file refused: ' + code);
  }
}

export const telegramTokenPattern = /^\d{1,20}:[A-Za-z0-9_-]{30,100}$/;

export interface TokenFileSystem {
  open(path: string): number;
  stat(fd: number): { isFile(): boolean; uid: number; mode: number; size: number };
  read(fd: number, buffer: Buffer): number;
  close(fd: number): void;
  uid(): number | undefined;
}

const nodeFileSystem: TokenFileSystem = {
  open: path => openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)),
  stat: fd => fstatSync(fd),
  read: (fd, buffer) => readSync(fd, buffer, 0, buffer.length, 0),
  close: fd => closeSync(fd),
  uid: () => process.getuid?.(),
};

export function readTelegramTokenFile(path: unknown, fs: TokenFileSystem = nodeFileSystem): string {
  if (typeof path !== 'string' || !isAbsolute(path) || /[\x00-\x1f]/.test(path)) throw new TokenFileError('TOKEN_FILE_PATH');
  let fd: number;
  try { fd = fs.open(path); } catch { throw new TokenFileError('TOKEN_FILE_UNREADABLE'); }
  try {
    const info = fs.stat(fd);
    const uid = fs.uid();
    if (!info.isFile() || (uid !== undefined && info.uid !== uid) || (info.mode & 0o7777) !== 0o600) {
      throw new TokenFileError('TOKEN_FILE_PERMISSIONS');
    }
    if (info.size < 1 || info.size > 512) throw new TokenFileError('TOKEN_FILE_INVALID');
    const buffer = Buffer.alloc(info.size);
    const length = fs.read(fd, buffer);
    const token = buffer.subarray(0, length).toString('utf8').trim();
    buffer.fill(0);
    if (!telegramTokenPattern.test(token)) throw new TokenFileError('TOKEN_FILE_INVALID');
    return token;
  } catch (error) {
    if (error instanceof TokenFileError) throw error;
    throw new TokenFileError('TOKEN_FILE_UNREADABLE');
  } finally {
    fs.close(fd);
  }
}
