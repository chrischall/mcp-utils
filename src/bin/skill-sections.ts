#!/usr/bin/env node
/**
 * `mcp-utils-skill-sections` — keep the marker-delimited common sections of a
 * fleet repo's `skills/*\/SKILL.md` generated (`--write`) and verified in CI
 * (`--check`). See `src/skill-sections/index.ts`.
 */
import { runSkillSections } from '../skill-sections/index.js';

process.exitCode = await runSkillSections(process.argv.slice(2));
