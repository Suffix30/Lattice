import { useState } from "react";
import { KeyRound } from "lucide-react";
import { setKey } from "@/lib/auth/key";

/**
 * Shown in Run, Follow and Watches when the server refused this page for want of the launch
 * key. Imports, the sample and the map work without it.
 */
export function KeyNotice({ onKey }: { onKey: () => void }) {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);

  function save() {
    if (setKey(text)) {
      setText("");
      setBad(false);
      onKey();
    } else setBad(true);
  }

  return (
    <div className="grid gap-2 text-xs text-pretty text-muted">
      <p className="flex items-start gap-1.5 text-fg">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" />
        <span>
          Open Lattice at the address <span className="font-mono">npm start</span> printed (it ends
          in <span className="font-mono">#k=…</span>), or paste the key here.
        </span>
      </p>
      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              save();
            }
          }}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="Launch key"
          aria-label="Lattice launch key"
          className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 text-xs text-fg outline-none focus-visible:border-accent"
        />
        <button
          type="button"
          onClick={save}
          disabled={!text.trim()}
          className="h-9 rounded-full bg-accent px-4 text-xs text-accent-ink disabled:opacity-50"
        >
          Use key
        </button>
      </div>
      {bad && <p className="text-fg">That isn't a Lattice key.</p>}
    </div>
  );
}
