import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
const output = spawnSync('cargo', ['build', '--locked', '--manifest-path', 'wasm/Cargo.toml', '--release', '--target', 'wasm32-unknown-unknown'], { stdio: 'inherit' });
if (output.status !== 0) {
  console.error(output.error?.message || 'Rust/WASM build failed.');
  process.exit(output.status ?? 1);
}
mkdirSync('public/geometry', { recursive: true });
copyFileSync('wasm/target/wasm32-unknown-unknown/release/geodraft_geometry.wasm', 'public/geometry/geometry.wasm');
