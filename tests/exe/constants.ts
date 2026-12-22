import { resolve } from 'node:path';

/** The executable under test: KINFOLIO_EXE, or what `npm run build:exe` makes on this system. */
export const EXE_PATH = resolve(process.env.KINFOLIO_EXE ?? (process.platform === 'win32' ? 'dist/HeirFolder.exe' : 'dist/heirfolder'));
export const EXE_PORT = 4397;
export const EXE_URL = `http://localhost:${EXE_PORT}`;
/** Emptied before every run, so the app starts as it would on a new computer. */
export const EXE_DATA_DIR = '.tmp/exe-data';
