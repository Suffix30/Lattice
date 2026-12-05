import { useCallback, useEffect, useRef, useState } from "react";
import { Check, CheckCheck, Undo2 } from "lucide-react";
import { getChanges, markChanges } from "@/lib/monitor/api";
import { describeChange } from "@/lib/monitor/importance";
import type { InboxItem } from "@/lib/monitor/inbox";
import { cleanText } from "@/lib/monitor/webhook";

const stamp = (ms: number) =>
  new Date(ms).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** A colour for how much a change matters: findings loud, the rest quieter. */
function tone(item: InboxItem): string {
  if (item.type === "gone") return "#8b95a1";
  if (item.type === "back") return "#7aa7ff";
  switch (item.kind) {
    case "finding":
      return item.severity === "HIGH" || item.severity === "CRITICAL" ? "#ff6b6b" : "#ffa94d";
    case "web":
    case "host":
      return "#5ee6a0";
    case "port":
      return "#f5c26b";
    default:
      return "#7aa7ff";
  }
}

/** How many changes of a watch are waiting to be reviewed. */
export function UnreadBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="ml-auto shrink-0 rounded-full bg-accent px-2 text-[11px] font-medium text-accent-ink"
      aria-label={`${count} to review`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

const SHOWN = 40;

/**
 * What a watch's runs raised, most important first (a new finding, then a new web origin or
 * host, then a new port, then technology, then anything gone), each unread until it is
 * marked reviewed. Marking changes nothing the scanner or the map shows; it only clears the
 * count on the watch and on the Changes icon.
 */
export function ChangeList({
  watch,
  onChanged,
}: {
  watch: string;
  /** Called after a change is marked, so the counts around it can be read again. */
  onChanged: () => void;
}) {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [showRead, setShowRead] = useState(false);
  const live = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await getChanges({ data: { watch } });
      if (live.current) {
        setItems(next);
        setProblem(null);
      }
    } catch (e) {
      if (live.current) setProblem(e instanceof Error ? e.message : "Couldn't read the changes.");
    }
  }, [watch]);

  useEffect(() => {
    live.current = true;
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => {
      live.current = false;
      window.clearInterval(timer);
    };
  }, [load]);

  async function mark(ids: string[] | "all", reviewed: boolean) {
    try {
      await markChanges({ data: { watch, ids, reviewed } });
      await load();
      onChanged();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Couldn't save that.");
    }
  }

  if (problem) return <p className="text-pretty text-muted">{problem}</p>;
  if (!items) return null;
  const unread = items.filter((i) => i.reviewed === undefined);
  const read = items.filter((i) => i.reviewed !== undefined);
  if (!items.length) {
    return (
      <p className="text-pretty text-muted">
        Nothing to act on yet. New findings, hosts, web origins, ports and technology will be listed
        here, most important first, until you mark them reviewed.
      </p>
    );
  }
  const list = all ? unread : unread.slice(0, SHOWN);
  return (
    <section className="grid gap-1.5" aria-label="Changes worth acting on">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[11px] tracking-widest text-muted uppercase">
          {unread.length ? `${unread.length} to review` : "All reviewed"}
        </h4>
        {unread.length > 0 && (
          <button
            type="button"
            onClick={() => void mark("all", true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-fg hover:border-accent"
          >
            <CheckCheck className="size-3.5" /> Mark all reviewed
          </button>
        )}
      </div>
      {unread.length > 0 && (
        <ul className="grid">
          {list.map((item) => (
            <Row
              key={item.id}
              item={item}
              action={
                <button
                  type="button"
                  onClick={() => void mark([item.id], true)}
                  aria-label={`Mark reviewed: ${cleanText(item.label, 60)}`}
                  className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-surface-2"
                >
                  <Check className="size-4" />
                </button>
              }
            />
          ))}
        </ul>
      )}
      {!all && unread.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="justify-self-start text-muted underline-offset-2 hover:underline"
        >
          Show {unread.length - SHOWN} more
        </button>
      )}
      {read.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowRead((v) => !v)}
            aria-expanded={showRead}
            className="justify-self-start text-muted underline-offset-2 hover:underline"
          >
            {showRead ? "Hide" : "Show"} {read.length} reviewed
          </button>
          {showRead && (
            <ul className="grid opacity-70">
              {read.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  action={
                    <button
                      type="button"
                      onClick={() => void mark([item.id], false)}
                      aria-label={`Mark unread: ${cleanText(item.label, 60)}`}
                      className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-surface-2"
                    >
                      <Undo2 className="size-4" />
                    </button>
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function Row({ item, action }: { item: InboxItem; action: React.ReactNode }) {
  return (
    <li className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-surface-2">
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full"
        style={{ background: tone(item) }}
      />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-sm text-fg" title={cleanText(item.label, 200)}>
          {cleanText(item.label, 120)}
        </span>
        <span className="truncate text-muted">
          {describeChange(item)} · {stamp(item.at)}
        </span>
      </span>
      {action}
    </li>
  );
}
