import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { removeWebhook, saveWebhook, sendTestWebhook } from "@/lib/monitor/api";
import type { WebhookView } from "@/lib/monitor/watches.server";

const input =
  "h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm text-fg outline-none placeholder:text-muted focus-visible:border-accent";

const SOURCE = {
  env: "set by an environment variable",
  page: "set here",
  file: "set in config.json",
} as const;

type Kind = "auto" | "discord" | "ntfy" | "json";

/**
 * Set, test and clear the webhook that alerts go to. The address is a secret (Discord and
 * ntfy put it in the path), so it is only ever typed in here, stored by the server in a file
 * only its owner can read, and shown back masked. An environment variable, if one is set,
 * wins over what is set here, and this says so.
 */
export function WebhookSettings({ view, onChanged }: { view: WebhookView; onChanged: () => void }) {
  const [url, setUrl] = useState("");
  // Until an address is set there is no kind to show: work it out from the address typed.
  const shownKind = (v: WebhookView): Kind => (v.active || v.stored ? v.kind : "auto");
  const [kind, setKind] = useState<Kind>(shownKind(view));
  const [names, setNames] = useState(view.names);
  const [digest, setDigest] = useState(view.digest);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // Follow the server when what is in force changes (after a save, or a change made by hand).
  const wantedKind = shownKind(view);
  useEffect(() => setKind(wantedKind), [wantedKind]);
  useEffect(() => setNames(view.names), [view.names]);
  useEffect(() => setDigest(view.digest), [view.digest]);

  async function run(what: string, job: () => Promise<string | null>) {
    setBusy(what);
    setNote(null);
    try {
      setNote(await job());
    } catch (e) {
      setNote(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    run("save", async () => {
      await saveWebhook({ data: { url: url.trim() || undefined, kind, names, digest } });
      setUrl("");
      onChanged();
      return "Saved.";
    });
  const test = () =>
    run("test", async () => {
      const said = await sendTestWebhook({ data: {} });
      onChanged();
      return said;
    });
  const clear = () =>
    run("clear", async () => {
      await removeWebhook({ data: {} });
      onChanged();
      return "Cleared what was set here.";
    });

  const envWins = view.env.length > 0;
  return (
    <section className="grid gap-2" aria-label="Alerts">
      <h3 className="flex items-center gap-2 text-[11px] tracking-widest text-muted uppercase">
        <Bell className="size-3.5" /> Alerts
      </h3>
      <p className="text-pretty text-muted">
        {view.active && view.masked
          ? `Messages go to ${view.masked}${view.source ? ` (${SOURCE[view.source]})` : ""}.`
          : "No webhook is set, so nothing is sent."}{" "}
        Messages carry counts only unless you turn names on.
      </p>
      {envWins && (
        <p className="text-pretty text-fg">
          {view.env.join(", ")} {view.env.length === 1 ? "is" : "are"} set in the environment, and{" "}
          {view.env.length === 1 ? "wins" : "win"} over anything set here. What you save here is
          kept, and used for any setting the environment doesn&apos;t set.
        </p>
      )}
      {view.stored && view.source !== "page" && (
        <p className="text-pretty text-muted">Set here, but not in use: {view.stored}.</p>
      )}
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="grid gap-1.5">
          <span className="text-muted">
            {view.stored ? "Replace the address (leave empty to keep it)" : "Webhook address"}
          </span>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://… (Discord, ntfy or any URL that accepts JSON)"
            aria-label="Webhook address"
            name="lattice-webhook-address"
            autoComplete="off"
            spellCheck={false}
            className={input}
          />
        </label>
        <label className="grid gap-1.5">
          <span className="text-muted">Kind</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as Kind)}
            className={input}
            aria-label="Webhook kind"
          >
            <option value="auto">Work it out from the address</option>
            <option value="discord">Discord</option>
            <option value="ntfy">ntfy</option>
            <option value="json">Generic JSON</option>
          </select>
        </label>
        <label className="flex items-start gap-2 text-fg">
          <input
            type="checkbox"
            checked={names}
            onChange={(e) => setNames(e.target.checked)}
            className="mt-0.5 size-4 accent-(--color-accent)"
          />
          <span className="text-pretty">
            Include names in messages (hosts, findings, web origins). Off, a message says only how
            many.
          </span>
        </label>
        <label className="flex items-start gap-2 text-fg">
          <input
            type="checkbox"
            checked={digest}
            onChange={(e) => setDigest(e.target.checked)}
            className="mt-0.5 size-4 accent-(--color-accent)"
          />
          <span className="text-pretty">
            Daily digest: one message a day for every watch, instead of one per run.
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={busy !== null || (!url.trim() && !view.stored)}
            className="h-9 rounded-full bg-accent px-4 text-xs text-accent-ink disabled:opacity-50"
          >
            {busy === "save" ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => void test()}
            disabled={busy !== null || !view.active}
            className="h-9 rounded-full border border-line px-4 text-fg hover:border-accent disabled:opacity-50"
          >
            {busy === "test" ? "Sending…" : "Send a test"}
          </button>
          <button
            type="button"
            onClick={() => void clear()}
            disabled={busy !== null || !view.stored}
            className="h-9 rounded-full border border-line px-4 text-fg hover:border-accent disabled:opacity-50"
          >
            Clear
          </button>
        </div>
      </form>
      {note && (
        <p className="text-pretty text-fg" role="status">
          {note}
        </p>
      )}
    </section>
  );
}
