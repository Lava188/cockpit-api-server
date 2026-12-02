// Verify an extracted release BEFORE npm installation. No environment loading.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function verifyRelease(root) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'release-manifest.json'), 'utf8'));
  if (!manifest.content || typeof manifest.content !== 'object' || Array.isArray(manifest.content)) throw new Error('Invalid manifest');
  const expected = new Set(['release-manifest.json']);
  for (const [file, hash] of Object.entries(manifest.content)) {
    const parts = file.split('/');
    if (!/^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(file) || parts.some(p => p === '..' || p === '.') ||
        !/^[a-f0-9]{64}$/.test(hash) || parts.includes('node_modules') || parts.includes('.test-data') ||
        parts.some(p => p === '.env' || p.startsWith('.env.') || /\.(env|log|pem|key|ppk|pfx|p12|dump|age)$/.test(p))) throw new Error('Unsafe release path');
    expected.add(file);
  }
  let count = 0;
  function walk(prefix = '') {
    for (const entry of fs.readdirSync(path.join(root, prefix), {withFileTypes: true})) {
      const file = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) throw new Error('Symlink in release');
      if (entry.isDirectory()) { walk(file); continue; }
      if (!entry.isFile() || !expected.has(file)) throw new Error('Unexpected release member');
      if (file !== 'release-manifest.json') {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex');
        if (hash !== manifest.content[file]) throw new Error('Release content hash mismatch');
        count++;
      }
      expected.delete(file);
    }
  }
  walk();
  if (expected.size) throw new Error('Missing release member');
  return count;
}
module.exports = {verifyRelease};
if (require.main === module) {
  try { console.log('Release content verification PASS: ' + verifyRelease(path.resolve(process.argv[2] || '.')) + ' files'); }
  catch { console.error('Release content verification FAIL; details withheld.'); process.exitCode = 1; }
}
