import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const wasmPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../node_modules/@resvg/resvg-wasm/index_bg.wasm');
const resvgWasmBuffer: Buffer = readFileSync(wasmPath);

export default resvgWasmBuffer;
