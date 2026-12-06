import { useState } from "react";
import { cleanSetName, DEFAULT_SET, type SetList } from "@/lib/graph/sets";

/**
 * Which set of host names and scope marks is in use. A set per network or program keeps
 * "Home router" off a client's 192.168.1.1. Also clears the set in use, after a second click.
 */
export function MarkSets({
  sets,
  names,
  marks,
  onUse,
  onClear,
}: {
  sets: SetList;
  names: number;
  marks: number;
  onUse: (name: string) => void;
  onClear: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState(false);
  const isDefault = sets.current === DEFAULT_SET;
  const add = () => {
    const name = cleanSetName(draft);
    if (name) onUse(name);
    setDraft("");
    setAdding(false);
  };
  const count = `${names} ${names === 1 ? "name" : "names"} · ${marks} scope ${marks === 1 ? "mark" : "marks"}`;

  return (
    <div className="mb-4 grid gap-1.5 text-xs">
      <div className="flex items-center gap-2">
        <label htmlFor="mark-set" className="shrink-0 text-muted">
          Names and marks
        </label>
        {adding ? (
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              else if (e.key === "Escape") setAdding(false);
            }}
            onBlur={add}
            placeholder="Set name, e.g. Client A"
            aria-label="New set name"
            maxLength={40}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 text-fg outline-none focus-visible:border-accent"
          />
        ) : (
          <select
            id="mark-set"
            value={sets.current}
            onChange={(e) => {
              setConfirm(false);
              if (e.target.value === "\u0000new") setAdding(true);
              else onUse(e.target.value);
            }}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 text-fg outline-none focus-visible:border-accent"
          >
            {sets.names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
            <option value={"\u0000new"}>New set…</option>
          </select>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 text-muted">
        <span className="tabular-nums">{count}</span>
        {(names > 0 || marks > 0 || !isDefault) &&
          (confirm ? (
            <span className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setConfirm(false);
                  onClear();
                }}
                className="text-fg underline"
              >
                {isDefault ? "Yes, clear them" : `Yes, delete ${sets.current}`}
              </button>
              <button type="button" onClick={() => setConfirm(false)} className="hover:text-fg">
                Keep
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} className="hover:text-fg">
              {isDefault ? "Clear" : "Delete set"}
            </button>
          ))}
      </div>
    </div>
  );
}
