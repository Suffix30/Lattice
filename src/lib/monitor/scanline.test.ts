import { describe, expect, it } from "vitest";
import { every, scanLine, scanTrouble, scanWhat } from "@/lib/monitor/scanline";
import type { ScanWatchView } from "@/lib/monitor/watches.server";

const t = (ms: number) => `T${ms}`;
const view = (over: Partial<ScanWatchView> = {}, status = {}): ScanWatchView => ({
  id: "0123456789abcdef",
  name: "Lab",
  location: "local",
  engine: "nmap",
  targets: ["127.0.0.1"],
  everyMs: 30 * 60_000,
  runs: 0,
  hosts: 0,
  ports: 0,
  pending: 0,
  unread: 0,
  ...over,
  status: { state: "waiting", failStreak: 0, ...status },
});

describe("scan watch lines", () => {
  it("says what and where", () => {
    expect(scanWhat(view())).toBe("nmap · This PC · 127.0.0.1 · every 30 minutes");
    expect(
      scanWhat(
        view({
          engine: "bbot",
          location: "wsl:lab",
          targets: ["a.example", "b.example", "c.example"],
          everyMs: 86_400_000,
        }),
      ),
    ).toBe("BBOT · WSL · lab · a.example +2 · every day");
    expect(every(6 * 3_600_000)).toBe("every 6 hours");
  });

  it("mentions quiet hours and what is left out", () => {
    expect(scanWhat(view({ quiet: "22:00-07:00", excluded: 2 }))).toBe(
      "nmap · This PC · 127.0.0.1 · every 30 minutes · quiet 22:00-07:00 · 2 left out",
    );
  });

  it("says what it is doing, how the last run ended, and when it runs next", () => {
    expect(scanLine(view(), t, 0)).toBe("No run yet. Runs at the next check.");
    expect(scanLine(view({}, { state: "running", runningSince: 5 }), t, 0)).toBe(
      "Scanning since T5.",
    );
    expect(scanLine(view({}, { state: "queued" }), t, 0)).toBe(
      "Due, waiting for its location to be free.",
    );
    const last = { runId: "r", startedAt: 1, endedAt: 2, hosts: 3 };
    expect(scanLine(view({}, { nextDue: 100, last: { ...last, outcome: "complete" } }), t, 0)).toBe(
      "Last run T2 complete, 3 hosts. Next run T100.",
    );
    expect(
      scanLine(
        view(
          { pending: 1 },
          {
            nextDue: 100,
            failStreak: 3,
            last: { ...last, outcome: "failed", reason: "nmap exited with code 1." },
          },
        ),
        t,
        0,
      ),
    ).toBe(
      "Last run T2 failed: nmap exited with code 1. 3 failures in a row, so it runs less often. Next run T100. 1 message waiting to send.",
    );
  });

  it("flags a run that did not end well", () => {
    const last = { runId: "r", startedAt: 1, endedAt: 2 };
    expect(scanTrouble(view({}, { last: { ...last, outcome: "skipped" } }))).toBe(true);
    expect(scanTrouble(view({}, { last: { ...last, outcome: "preempted" } }))).toBe(false);
  });
});
