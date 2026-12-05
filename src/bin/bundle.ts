#!/usr/bin/env node
/**
 * `mcp-utils-bundle` — build a fleet MCP's `dist/bundle.js` with the shared
 * esbuild options. Replaces each repo's `scripts.bundle` one-liner; see
 * `src/bundle/index.ts` for the flags and why each default exists.
 */
import { runBundle } from '../bundle/index.js';

process.exitCode = await runBundle(process.argv.slice(2));
