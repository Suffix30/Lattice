import { describe, expect, it } from "vitest";
import { parseBbot } from "@/lib/graph/bbot";
import { historyOf, planRun } from "@/lib/monitor/history";
import { ip, port, run } from "@/test/bbot-fixtures";

const graphOf = (ports: number[], extra: string[] = []) => {
  const r = parseBbot(
    run([ip("192.0.2.10"), ...ports.map((p) => port("192.0.2.10", p)), ...extra.map((a) => ip(a))]),
  );
  if (!r.ok) throw new Error("expected ok");
  return r.graph;
};

const finished = {
  format: "bbot" as const,
  scan: { subject: "192.0.2.0/24", run: "run-1", finished: true, profile: "subdomain-enum" },
};

describe("which history a run is saved in", () => {
  it("saves a finished imported scan under its subject, scanner and profile", () => {
    expect(historyOf(finished, undefined, false, false)).toEqual({
      history: { key: "import|bbot|192.0.2.0/24|subdomain-enum", run: "run-1" },
      label: "192.0.2.0/24",
    });
  });

  it("keeps nmap and BBOT runs of the same subject apart", () => {
    const a = historyOf(finished, undefined, false, false).history!.key;
    const b = historyOf({ ...finished, format: "nmap" }, undefined, false, false).history!.key;
    expect(a).not.toBe(b);
  });

  it("leaves out a run that is not the whole picture, and says why", () => {
    expect(historyOf(finished, { partial: "Stopped early" }, false, false)).toEqual({
      why: "Stopped early",
    });
    expect(historyOf({ ...finished, cut: true }, undefined, false, false).why).toMatch(
      /Not every host/,
    );
    const noHosts = { hosts: undefined };
    expect(
      historyOf({ ...finished, cut: true, graph: noHosts }, undefined, false, false).why,
    ).toMatch(/Not every host/);
    const unfinished = { ...finished, scan: { ...finished.scan, finished: false } };
    expect(historyOf(unfinished, undefined, false, false).why).toMatch(/had not finished/);
    const noSubject = { format: "bbot" as const };
    expect(historyOf(noSubject, undefined, false, false).why).toMatch(/doesn't say/);
  });

  it("saves a run cut to fit on the map when it carries the table of every host", () => {
    const withTable = { ...finished, cut: true, graph: { hosts: [] } };
    expect(historyOf(withTable, undefined, false, false)).toEqual({
      history: { key: "import|bbot|192.0.2.0/24|subdomain-enum", run: "run-1" },
      label: "192.0.2.0/24",
    });
    // A partial run is still left out, table or not.
    expect(historyOf(withTable, { partial: "Stopped early" }, false, false).why).toBe(
      "Stopped early",
    );
  });

  it("a partial run is left out even when its history is known", () => {
    const opts = { partial: "Still running", history: { key: "scan|x", run: "1" } };
    expect(historyOf(finished, opts, false, false)).toEqual({ why: "Still running" });
  });

  it("uses the history a scan Lattice ran gives it", () => {
    const opts = { history: { key: "local|bbot|192.0.2.0/24", run: "job-7" } };
    expect(historyOf(finished, opts, true, true)).toEqual({ history: opts.history });
  });

  it("says nothing for a named map or a live feed with no history", () => {
    expect(historyOf(finished, undefined, true, false)).toEqual({});
    expect(historyOf(finished, undefined, false, true)).toEqual({});
  });
});

describe("what a run is compared with", () => {
  const history = { key: "import|bbot|192.0.2.0/24|", run: "" };

  it("the first run has nothing to compare with, and does not wait for review", () => {
    const p = planRun([], graphOf([22]), history, "k", 1000);
    expect(p.prev).toBeNull();
    expect(p.again).toBe(false);
    expect(p.snap.at).toBe(1000);
    expect(p.waiting).toBe(Boolean(p.summary));
  });

  it("a new run is compared with the last one, and waits for review when it changed", () => {
    const first = planRun([], graphOf([22]), { ...history, run: "a" }, "k", 1000).snap;
    const p = planRun([first], graphOf([22, 3389]), { ...history, run: "b" }, "k", 2000);
    expect(p.prev).toBe(first);
    expect(p.again).toBe(false);
    expect(p.summary).toBeTruthy();
    expect(p.waiting).toBe(true);
    expect(p.snap.run).toBe("b");
  });

  it("a run with no change does not wait for review", () => {
    const first = planRun([], graphOf([22]), { ...history, run: "a" }, "k", 1000).snap;
    const p = planRun([first], graphOf([22]), { ...history, run: "b" }, "k", 2000);
    expect(p.summary).toBeNull();
    expect(p.waiting).toBe(false);
  });

  it("the same run drawn again keeps its place and time, and is compared with the one before", () => {
    const a = planRun([], graphOf([22]), { ...history, run: "a" }, "k", 1000).snap;
    const b = planRun([a], graphOf([22, 80]), { ...history, run: "b" }, "k", 2000).snap;
    const c = planRun([a, b], graphOf([22, 80, 443]), { ...history, run: "c" }, "k", 3000).snap;
    const again = planRun([a, b, c], graphOf([22, 80]), { ...history, run: "b" }, "k", 9999);
    expect(again.again).toBe(true);
    expect(again.prev).toBe(a);
    expect(again.snap.at).toBe(2000);
    // Seen before, so it is not new to review even though it differs from the run before.
    expect(again.summary).toBeTruthy();
    expect(again.waiting).toBe(false);
  });

  it("a run with no id of its own is always a new run", () => {
    const a = planRun([], graphOf([22]), history, "k", 1000).snap;
    const p = planRun([a], graphOf([22]), history, "k", 2000);
    expect(p.again).toBe(false);
    expect(p.prev).toBe(a);
  });
});
