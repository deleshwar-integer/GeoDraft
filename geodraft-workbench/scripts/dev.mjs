// Starts web, API and engine together with colored prefixes, then prints a
// banner with the URLs once all three are listening.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { styleText } from 'node:util';
import concurrently from 'concurrently';

const started = performance.now();
const webPort = Number(process.env.GEODRAFT_WEB_PORT || 5173);
const apiPort = Number(process.env.GEODRAFT_API_PORT || 4173);
const engine = new URL(process.env.GEODRAFT_ENGINE || 'http://127.0.0.1:8000');
const services = [
  { label: 'Workbench', host: '127.0.0.1', port: webPort, color: 'cyan' },
  { label: 'API', host: '127.0.0.1', port: apiPort, color: 'magenta' },
  { label: 'Engine', host: engine.hostname, port: Number(engine.port || 80), color: 'green' },
];

// Nobody can sign in without the database, but it can still be started later.
if (process.env.GEODRAFT_DRAFT_STORAGE !== 'files'
  && spawnSync(process.execPath, [resolve(import.meta.dirname, 'db.mjs'), 'start'], { stdio: 'inherit' }).status !== 0) {
  console.log(styleText('yellow', '\n⚠ The database is not running, so nobody can sign in. Start Docker Desktop, then run: pnpm db:start\n'));
}

const { result } = concurrently(
  [
    { name: 'web   ', command: 'pnpm --silent run dev:web', prefixColor: 'cyan' },
    { name: 'api   ', command: 'pnpm --silent run dev:api', prefixColor: 'magenta', env: { GEODRAFT_LOG_FORMAT: 'pretty' } },
    { name: 'engine', command: 'pnpm --silent run dev:engine', prefixColor: 'green' },
  ],
  { prefix: '{name} │', killOthersOn: ['failure', 'success'] },
);

const visibleLength = text => text.replace(/\x1b\[[0-9;]*m/g, '').length;
const dim = text => styleText('dim', text);

function box(lines) {
  const width = Math.max(...lines.map(visibleLength)) + 4;
  const row = text => `${dim('│')}  ${text}${' '.repeat(width - 4 - visibleLength(text))}  ${dim('│')}`;
  return ['', dim(`╭${'─'.repeat(width)}╮`), ...lines.map(row), dim(`╰${'─'.repeat(width)}╯`), ''].join('\n');
}

// A plain TCP connect: no HTTP request, so nothing shows up in the servers' logs.
function listening({ host, port }) {
  return new Promise(done => {
    const socket = connect({ host, port });
    const finish = ok => { socket.destroy(); done(ok); };
    socket.setTimeout(1000, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function announceWhenReady() {
  const deadline = Date.now() + 90_000;
  let up = [];
  while (Date.now() < deadline) {
    up = await Promise.all(services.map(listening));
    if (up.every(Boolean)) break;
    await new Promise(done => setTimeout(done, 400));
  }
  if (!up.every(Boolean)) {
    const down = services.filter((_, index) => !up[index]).map(service => service.label);
    console.log(styleText('yellow', `\n⚠ Still waiting for: ${down.join(', ')}. Check its log lines above.\n`));
    return;
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const wasm = existsSync(resolve(import.meta.dirname, '../public/geometry/geometry.wasm'));
  console.log(box([
    `${styleText(['bold', 'green'], '✔ GeoDraft is ready')} ${dim(`in ${seconds}s`)}`,
    '',
    ...services.map(({ label, host, port, color }) =>
      `${styleText(color, '➜')}  ${styleText('bold', label.padEnd(10))} ${styleText('cyan', `http://${host}:${port}`)}`),
    '',
    `${dim('Geometry')}   ${wasm ? styleText('green', 'Rust/WASM') : styleText('yellow', 'TypeScript (run pnpm build:wasm)')}`,
    `${dim('Stop')}       Ctrl+C`,
  ]));
}

announceWhenReady();
result.then(() => process.exit(0), () => process.exit(1));
