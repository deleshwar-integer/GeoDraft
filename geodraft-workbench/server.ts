import { loadEnvironment } from './scripts/environment.mjs';
import { createApp } from './server/app.ts';
import { readServerConfig } from './server/config.ts';

loadEnvironment();
const config = readServerConfig();
const app = await createApp(config);
await app.listen(config.listen);
