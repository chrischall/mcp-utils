/**
 * Per-tool `_meta` and annotation overrides for the shared registrars
 * (`registerWrite`, `registerBatchTool`, `registerConfirmTool`,
 * `registerSessionTools` and the healthcheck factories).
 *
 * Those registrars build their own `registerTool` config, so a server that
 * wanted to add `_meta` (the `_meta.mint` hint) or correct one annotation used
 * to wrap `server` in a Proxy, or patch `registerTool` around the call, to
 * rewrite the config on its way through (fleet centralization 2026-12-05,
 * code-C A3 / code-D A7). These options replace every such patch.
 *
 * Zero imports on purpose: `/healthcheck`, `/session` and `/fetchproxy` read
 * this, and those subpaths must stay free of optional peers.
 */

/**
 * Annotation keys to override. Merged OVER the registrar's defaults: a key
 * set here wins, a key left out keeps the registrar's value.
 */
export interface ToolAnnotationOverrides {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** `_meta` and annotation overrides for one registered tool. */
export interface ToolConfigOverrides {
  /** The tool's `_meta`, e.g. `mintMeta('money')('act')`. Passed through as given. */
  _meta?: Record<string, unknown>;
  /** Merged over the registrar's default annotations, key by key. */
  annotations?: ToolAnnotationOverrides;
}

/**
 * `config` with `overrides` applied: annotations merged key by key over the
 * config's own, and `_meta` set when one is given. Never mutates `config`; with
 * no overrides it returns the config's own shape, so a registrar called
 * without them registers exactly what it did before.
 */
export function applyToolOverrides<C extends { annotations?: object }>(
  config: C,
  overrides: ToolConfigOverrides | undefined,
): C & { _meta?: Record<string, unknown> } {
  if (!overrides) return config;
  const { _meta, annotations } = overrides;
  return {
    ...config,
    ...(annotations !== undefined ? { annotations: { ...config.annotations, ...annotations } } : {}),
    ...(_meta !== undefined ? { _meta } : {}),
  };
}
