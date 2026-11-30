import type { ScopeState } from "@/lib/graph/scope";

/** Two toggles to mark a host in or out of scope; clicking the active one clears it. */
export function ScopeControl({
  state,
  onSet,
}: {
  state: ScopeState | null;
  onSet: (state: ScopeState | null) => void;
}) {
  return (
    <div className="mt-4 grid gap-1.5">
      <span className="text-xs tracking-widest text-muted uppercase">Scope</span>
      <div className="flex gap-2">
        <button
          type="button"
          aria-pressed={state === "in"}
          onClick={() => onSet(state === "in" ? null : "in")}
          className={
            "inline-flex h-9 flex-1 items-center justify-center rounded-full border px-3 text-xs " +
            (state === "in"
              ? "border-transparent font-medium"
              : "border-line text-muted hover:text-fg")
          }
          style={state === "in" ? { background: "#5ee6a0", color: "#03141a" } : undefined}
        >
          In scope
        </button>
        <button
          type="button"
          aria-pressed={state === "out"}
          onClick={() => onSet(state === "out" ? null : "out")}
          className={
            "inline-flex h-9 flex-1 items-center justify-center rounded-full border px-3 text-xs " +
            (state === "out"
              ? "border-transparent bg-surface-2 text-fg"
              : "border-line text-muted hover:text-fg")
          }
        >
          Out of scope
        </button>
      </div>
    </div>
  );
}
