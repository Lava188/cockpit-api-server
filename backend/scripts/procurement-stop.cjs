// Graceful stop for the procurement worker: sends SIGTERM to the PID in PROCUREMENT_PID_FILE
// (default ./procurement-worker.pid) and waits for the process to exit.
const { readFileSync, existsSync } = require('node:fs');
const file = process.env.PROCUREMENT_PID_FILE || 'procurement-worker.pid';
if (!existsSync(file)) { console.log('Procurement worker is not running (no PID file).'); process.exit(0); }
const pid = Number(readFileSync(file, 'utf8').trim());
if (!Number.isInteger(pid) || pid <= 1) { console.error('Invalid PID file'); process.exit(1); }
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (!alive()) { console.log('Procurement worker is not running.'); process.exit(0); }
process.kill(pid, 'SIGTERM');
const limit = Date.now() + Number(process.env.PROCUREMENT_STOP_TIMEOUT_MS || 60000);
const wait = () => {
  if (!alive()) { console.log('Procurement worker stopped.'); return; }
  if (Date.now() > limit) { console.error('Procurement worker did not stop in time; it is still running.'); process.exitCode = 1; return; }
  setTimeout(wait, 200);
};
wait();
