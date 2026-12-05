/**
 * The webhook address the page set. It lives in its own file in the data folder
 * (`webhook.json`), readable by its owner only, apart from everything else Lattice keeps, so
 * the address (which is a secret for Discord and ntfy) is never written into a log, a
 * history file or a backup of the settings. The page can set it, test it and clear it, and is
 * only ever shown a masked form of it (see `maskUrl`).
 *
 * Environment variables still win over this file, and the settings file edited by hand comes
 * after it: see `parseConfig` in watches.server.ts.
 */
import { readJson, removeFile, webhookPath, writeSecret } from "@/lib/monitor/disk.server";
import { webhookUrlProblem, type WebhookKind } from "@/lib/monitor/webhook";

export type StoredWebhook = {
  url: string;
  /** Missing means "work it out from the address". */
  kind?: WebhookKind;
  names?: boolean;
  digest?: boolean;
};

export type StoredRead =
  | { state: "none" }
  | { state: "ok"; value: StoredWebhook }
  | { state: "unreadable"; error: string };

const isKind = (v: unknown): v is WebhookKind => v === "discord" || v === "ntfy" || v === "json";

export async function readStored(): Promise<StoredRead> {
  const read = await readJson<Record<string, unknown>>(webhookPath());
  if (read.state === "missing") return { state: "none" };
  if (read.state === "unreadable") return { state: "unreadable", error: read.error };
  const v = read.value;
  if (!v || typeof v !== "object" || typeof v.url !== "string" || !v.url.trim()) {
    return { state: "unreadable", error: "it holds no address" };
  }
  return {
    state: "ok",
    value: {
      url: v.url.trim(),
      ...(isKind(v.kind) ? { kind: v.kind } : {}),
      names: v.names === true,
      digest: v.digest === true,
    },
  };
}

export type StoredInput = {
  /** The new address. Left out, the address already stored is kept. */
  url?: string;
  /** "auto" works the kind out from the address. */
  kind: WebhookKind | "auto";
  names: boolean;
  digest: boolean;
};

/** Save the page's webhook settings. Throws a plain reason when the address isn't usable. */
export async function saveStored(input: StoredInput): Promise<void> {
  let url = input.url?.trim() ?? "";
  if (!url) {
    const current = await readStored();
    if (current.state !== "ok") throw new Error("Enter the webhook address.");
    url = current.value.url;
  }
  const problem = webhookUrlProblem(url);
  if (problem) throw new Error(problem);
  const file: StoredWebhook & { v: 1 } = {
    v: 1,
    url,
    ...(input.kind === "auto" ? {} : { kind: input.kind }),
    names: input.names,
    digest: input.digest,
  };
  await writeSecret(webhookPath(), file);
}

/** Remove what the page stored. An address from the environment or the settings file stays. */
export function clearStored(): Promise<void> {
  return removeFile(webhookPath());
}
