/**
 * Starts the built executable for the .exe tests, with an empty data folder, exactly as a new
 * user would see it. Playwright runs this as its web server (see playwright.exe.config.ts).
 */
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { EXE_DATA_DIR, EXE_PATH } from './constants';

if (!existsSync(EXE_PATH)) {
  console.error(`No executable at ${EXE_PATH}. Run "npm run build:exe" first, or set KINFOLIO_EXE.`);
  process.exit(1);
}
rmSync(resolve(EXE_DATA_DIR), { recursive: true, force: true });
const child = spawn(EXE_PATH, [], { stdio: 'inherit', env: { ...process.env, KINFOLIO_DATA_DIR: resolve(EXE_DATA_DIR) } });
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill());
