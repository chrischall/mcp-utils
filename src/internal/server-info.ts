/**
 * The name and version a server was built with, kept beside the server so the
 * healthcheck factories can report them without being told.
 *
 * Why a side table rather than the server itself: the SDK's `McpServer` (2.4)
 * holds its `Implementation` in a PRIVATE field (`Server._serverInfo`; the
 * only accessor, `_outboundServerInfo()`, is protected). Reading either would
 * tie every fleet healthcheck to an internal the SDK may rename in a patch. So
 * `createMcpServer` — the bootstrap every fleet server goes through — records
 * what it passed to the constructor here, keyed weakly on the instance, and the
 * factories read it back. A server built some other way has no record, and the
 * factories' explicit `serverInfo` option covers it. The merge of the two, and
 * the result block, live in `../healthcheck/index.ts`.
 *
 * Zero imports on purpose: `/healthcheck` and `/fetchproxy` read this, and the
 * healthcheck subpath must stay free of optional peers.
 */

/** What a server was constructed as. Never a credential. */
export interface ServerInfo {
  name: string;
  version: string;
}

const recorded = new WeakMap<object, ServerInfo>();

/** Record the name and version `server` was constructed with. */
export function recordServerInfo(server: object, info: ServerInfo): void {
  recorded.set(server, { name: info.name, version: info.version });
}

/**
 * The name and version {@link recordServerInfo} recorded for `server`, or
 * `undefined` when nothing did (a server not built by `createMcpServer`).
 */
export function serverInfoOf(server: object): ServerInfo | undefined {
  const info = recorded.get(server);
  return info === undefined ? undefined : { ...info };
}
