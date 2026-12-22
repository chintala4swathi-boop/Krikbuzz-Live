import { loadConfig } from './config.js';
import { createApp } from './app.js';

const config = loadConfig();
const krik = await createApp(config);
krik.server.listen(config.port, () => console.log(`Krikbuzz Live on http://localhost:${config.port}`));
if (config.simulate) await krik.simulator.start();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(1), 5000).unref();
    await krik.close();
    process.exit(0);
  });
}
