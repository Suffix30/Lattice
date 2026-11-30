import { useRef } from "react";
import { FileUp } from "lucide-react";
import type { MapMeta } from "@/components/lattice/RunTab";

/** Matches the parser's 8M-character cap, allowing for multi-byte text. */
const MAX_FILE_BYTES = 16_000_000;

export function ImportSection({
  draft,
  onDraft,
  note,
  onNote,
  onMap,
}: {
  draft: string;
  onDraft: (text: string) => void;
  note: string | null;
  onNote: (note: string | null) => void;
  /** Parse and draw text. Returns false when nothing could be drawn. */
  onMap: (text: string, meta?: MapMeta) => boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);

  function openFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      onNote("That file is too large to draw. Export a smaller run first.");
      return;
    }
    file
      .text()
      .then((text) => {
        if (onMap(text)) onDraft(text.length > 200_000 ? text.slice(0, 200_000) : text);
      })
      .catch(() => onNote("Lattice couldn't read that file. Try pasting its contents instead."));
  }

  return (
    <form
      className="grid gap-3 text-xs"
      onSubmit={(e) => {
        e.preventDefault();
        onMap(draft);
      }}
    >
      <p className="text-pretty text-muted">
        Open or paste a scan or exposure export — BBOT <span className="text-fg">output.json</span>,
        nmap XML (<span className="text-fg">-oX</span>), a <span className="text-fg">Shodan</span> /{" "}
        <span className="text-fg">Censys</span> export, or just a{" "}
        <span className="text-fg">list of IP addresses</span> (one per line). Lattice works out which
        one it is and picks the view: a network goes on the graph, internet hosts on the map. A plain
        IP list is placed offline, on your machine, with no API key.
      </p>

      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          openFile(e.dataTransfer.files?.[0]);
        }}
        className="grid place-items-center gap-1 rounded-xl border border-dashed border-line px-3 py-5 text-muted hover:border-accent hover:text-fg"
      >
        <FileUp className="size-5" />
        <span className="text-sm text-fg">Open a file</span>
        <span>or drop one here</span>
      </button>

      <label className="grid gap-1.5">
        <span className="text-muted">Or paste it</span>
        <textarea
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          spellCheck={false}
          aria-label="BBOT JSON events or nmap XML"
          className="h-40 w-full resize-y rounded-xl border border-line bg-bg px-3 py-2 font-sans text-xs text-fg outline-none focus-visible:border-accent"
        />
      </label>
      {note && <p className="text-pretty text-muted">{note}</p>}
      <button
        type="submit"
        disabled={!draft.trim()}
        className="h-11 justify-self-start rounded-full bg-accent px-5 text-sm text-accent-ink disabled:opacity-50"
      >
        Map it
      </button>

      <input
        ref={fileRef}
        type="file"
        accept=".json,.ndjson,.txt,.xml,.csv,application/json,text/xml,application/xml,text/csv"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          openFile(file);
        }}
      />
    </form>
  );
}
