import { createApp } from './application.js';
import { ConfigService } from '@nestjs/config';
async function main() {
  const app = await createApp();
  try {
    const config = app.get(ConfigService);
    await app.listen(config.getOrThrow<number>('PORT'), config.getOrThrow<string>('HOST'));
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}
main().catch(() => { console.error('Gateway startup failed; check configuration and database availability.'); process.exitCode = 1; });
