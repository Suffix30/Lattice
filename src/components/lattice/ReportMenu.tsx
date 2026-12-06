import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, FileText } from "lucide-react";

/** One Report button: open the report in a new tab, or save it as a file. */
export function ReportMenu({ onOpen, onSave }: { onOpen: () => void; onSave: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const item = (label: string, icon: React.ReactNode, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        setOpen(false);
        run();
      }}
      className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-left text-sm text-fg hover:bg-surface-2"
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        title="A printable report of the hosts, findings and exposure"
        aria-label="Report"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={
          "inline-flex h-11 w-11 shrink-0 items-center justify-center gap-2 rounded-full border text-sm @min-[74rem]:w-auto @min-[74rem]:px-3.5 " +
          "transition-[background-color,border-color,color] duration-150 ease-out " +
          (open
            ? "border-accent bg-accent text-accent-ink"
            : "border-line bg-surface text-fg hover:bg-surface-2")
        }
      >
        <FileText className="size-4" />
        <span className="hidden whitespace-nowrap @min-[74rem]:inline">Report</span>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-12 z-30 grid w-52 gap-0.5 rounded-xl border border-line bg-surface p-1.5 shadow-lg"
        >
          {item("Open the report", <ExternalLink className="size-4 text-muted" />, onOpen)}
          {item("Save as a file", <Download className="size-4 text-muted" />, onSave)}
        </div>
      )}
    </div>
  );
}
