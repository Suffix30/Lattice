import type { ScopeState } from "@/lib/graph/scope";
import { markOf, type ScopeInfo } from "@/lib/graph/scoperules";

/** What decided a host's scope, in words. */
function why(info: ScopeInfo | undefined, rulesOn: boolean): string | null {
  if (!info) return rulesOn ? "Unlisted: no scope rule mentions it." : null;
  if (info.by === "mark") return rulesOn ? "Marked by hand, over the scope rules." : null;
  if (info.by === "rule")
    return `${info.state === "in" ? "In scope" : "Out of scope"} by the rule “${info.rule}”.`;
  return rulesOn ? "Unlisted: no scope rule mentions it. Check before you touch it." : null;
}

/**
 * Two toggles to mark a host in or out of scope; clicking the active one clears it. A mark
 * wins over the scope rules; the line under them says what decided it.
 */
export function ScopeControl({
  info,
  rulesOn = false,
  onSet,
}: {
  info: ScopeInfo | undefined;
  /** Whether the set in use has scope rules, so "unlisted" means something. */
  rulesOn?: boolean;
  onSet: (state: ScopeState | null) => void;
}) {
  const state = markOf(info);
  const reason = why(info, rulesOn);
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
      {reason && <p className="text-xs text-pretty text-muted">{reason}</p>}
    </div>
  );
}
