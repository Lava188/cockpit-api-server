import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Source checkout keeps private environment files at the repository root.
// Extracted releases and Docker keep their original application-local behavior.
export function environmentDirectory(applicationDirectory = fileURLToPath(new URL('../', import.meta.url))) {
  const parent = dirname(applicationDirectory);
  return basename(applicationDirectory) === 'backend' && existsSync(join(parent, '.git'))
    ? parent : applicationDirectory;
}
export function environmentFile(name = '.env') {
  return join(environmentDirectory(), name);
}
