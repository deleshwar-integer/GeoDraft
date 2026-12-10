import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const directory = resolve(import.meta.dirname, '../../automation_tool');
const executable = process.env.GEODRAFT_PYTHON || resolve(
  directory,
  process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
);
const engine = new URL(process.env.GEODRAFT_ENGINE || 'http://127.0.0.1:8000');
if (engine.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(engine.hostname)) {
  throw new Error('The combined development command expects a local HTTP automation engine.');
}
if (!existsSync(executable)) {
  throw new Error(`Python environment not found at ${executable}. Set GEODRAFT_PYTHON or set up automation_tool/.venv.`);
}

const child = spawn(executable, ['-B', 'server.py', '--port', engine.port || '80'], {
  cwd: directory,
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
child.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  process.exitCode = signal ? 1 : (code ?? 1);
});
