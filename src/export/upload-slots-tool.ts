/**
 * The `<prefix>_upload_slots` tool — signed PUT URLs for a caller with no
 * shared filesystem (a claude.ai session talking to a hosted child). Before
 * this, each of skylight, vibo, untappd, warapp, therapyportal, concur, evite,
 * insync, myatriumhealth, microsoft-teams, office-outlook and ofw registered
 * its own 30–40 line copy: the same input schema, the same read-only/open-world
 * annotations, the same "no blob store" refusal and a near-identical
 * description (fleet centralization 2026-12-05, code-E A6).
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { McpToolError } from '../errors/index.js';
import { minifiedResult } from '../response/view.js';
import { toolAnnotations } from '../zod/index.js';
import { applyToolOverrides, type ToolConfigOverrides } from '../internal/tool-overrides.js';
import { blobStoreFromEnv, type BlobStore } from './blob.js';
import {
  MAX_UPLOAD_FILES,
  mintUploadSlot,
  resolveUploadMime,
  sanitizeUploadFilename,
  uploadSlotRequestSchema,
  type MintUploadSlotOptions,
} from './upload.js';

/** Options for {@link registerUploadSlotsTool}. */
export interface UploadSlotsToolOptions extends ToolConfigOverrides {
  /** The tool name, e.g. `'vibo_upload_slots'`. */
  name: string;
  /**
   * Which tools take the resulting `blobKey`, and as what argument — spliced
   * into the description, e.g. ``'vibo_set_profile_photo (`blobKey`)'``.
   */
  consumers: string;
  /** Accept only these MIME types; a slot for any other is refused before it is signed. */
  allowedMime?: readonly string[];
  /** The per-file cap the consumer enforces; reported in the result and the description. */
  maxBytes?: number;
  /** The blob store. Default {@link blobStoreFromEnv}; `undefined` means "none here". */
  store?: () => BlobStore | undefined | null;
  /** Appended to the no-store refusal: what a local install should pass instead. */
  noStoreHint?: string;
  /** Key prefix and TTL for {@link mintUploadSlot}. */
  slot?: Omit<MintUploadSlotOptions, 'now'>;
}

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

function mib(bytes: number): string {
  const m = bytes / (1024 * 1024);
  return Number.isInteger(m) ? `${m} MiB` : `${bytes} bytes`;
}

/**
 * Register the upload-slot tool. Input `{ files: [{ filename, mimeType? }] }`
 * (1..{@link MAX_UPLOAD_FILES}); output `{ slots, maxBytes? }` where each slot
 * is {@link mintUploadSlot}'s `{ blobKey, uploadUrl, curl, expiresAt, … }`.
 * Read-only (it signs URLs locally and changes nothing upstream) and
 * open-world (the URLs point at the blob store). Refuses with a tool error
 * when there is no blob store, or when a file's type is not in `allowedMime`.
 */
export function registerUploadSlotsTool(server: McpServer, opts: UploadSlotsToolOptions): void {
  if (!TOOL_NAME.test(opts.name)) throw new Error(`Upload-slot tool name ${JSON.stringify(opts.name)} is not a valid tool name.`);
  const getStore = opts.store ?? (() => blobStoreFromEnv());
  const types = opts.allowedMime && opts.allowedMime.length > 0 ? ` Accepted types: ${opts.allowedMime.join(', ')}.` : '';
  const cap = opts.maxBytes !== undefined ? ` Files over ${mib(opts.maxBytes)} are refused when used.` : '';

  server.registerTool(
    opts.name,
    applyToolOverrides(
      {
        description:
          `Get signed upload URLs for files this server cannot read from your disk (a hosted/remote connection). ` +
          `For each file, PUT its bytes to \`uploadUrl\` with exactly the returned Content-Type (the \`curl\` field is a ready command), ` +
          `then pass the slot's \`blobKey\` to ${opts.consumers}. Each URL expires in 30 minutes.${types}${cap} ` +
          `Uploads nothing upstream by itself. Only available on a deployment with a blob store.`,
        annotations: toolAnnotations({ title: 'Get upload slots', readOnly: true, destructive: false, openWorld: true }),
        inputSchema: z.object({
          files: z
            .array(uploadSlotRequestSchema)
            .min(1)
            .max(MAX_UPLOAD_FILES)
            .describe(`One entry per file to upload (at most ${MAX_UPLOAD_FILES}).`),
        }),
      },
      opts,
    ),
    async ({ files }) => {
      const store = getStore();
      if (!store) {
        throw new McpToolError(
          `${opts.name} needs the blob store a hosted deployment provides, and this server has no blob store.`,
          opts.noStoreHint !== undefined ? { hint: opts.noStoreHint } : undefined,
        );
      }
      const allowed = opts.allowedMime && opts.allowedMime.length > 0 ? opts.allowedMime : undefined;
      if (allowed) {
        for (const req of files) {
          const filename = sanitizeUploadFilename(req.filename);
          const mimeType = resolveUploadMime(filename, req.mimeType);
          if (!allowed.includes(mimeType)) {
            throw new McpToolError(`${filename}: ${mimeType} is not accepted here (accepted: ${allowed.join(', ')}).`, {
              hint: 'Name the file with its real extension, or pass mimeType.',
            });
          }
        }
      }
      const slots = files.map((req) => mintUploadSlot(store, req, opts.slot ?? {}));
      return minifiedResult(opts.maxBytes !== undefined ? { slots, maxBytes: opts.maxBytes } : { slots });
    },
  );
}
