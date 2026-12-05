import { describe, expect, it } from "vitest";
import { heartbeat } from "@/lib/monitor/heartbeat";
import { emptyTally } from "@/lib/monitor/inventory";
import type { WatchView } from "@/lib/monitor/watches.server";

const base: WatchView = {
  id: "0123456789abcdef",
  name: "example",
  location: "local",
  folder: "/scans",
  state: "ok",
  runs: 0,
  hosts: 0,
  ports: 0,
  pending: 0,
  unread: 0,
};
const time = () => "03:12";
const last = {
  at: 1,
  key: "k",
  scan: "s",
  hosts: 412,
  ports: 9,
  tally: emptyTally(),
  baseline: false,
};

describe("heartbeat", () => {
  it("says what it is waiting for before there is a run", () => {
    expect(heartbeat(base, time)).toBe("Waiting for the first check.");
    expect(heartbeat({ ...base, checkedAt: 5 }, time)).toMatch(/No complete run yet/);
  });
  it("reports a quiet run as no changes", () => {
    expect(heartbeat({ ...base, last }, time)).toBe(
      "Last complete run 03:12, 412 hosts, no changes",
    );
  });
  it("lists what changed and what is waiting to send", () => {
    const line = heartbeat(
      {
        ...base,
        pending: 1,
        last: { ...last, tally: { ...emptyTally(), newHosts: 2, goneHosts: 1 } },
      },
      time,
    );
    expect(line).toBe(
      "Last complete run 03:12, 412 hosts, 2 new hosts, 1 gone, 1 message waiting to send",
    );
  });
  it("shows a problem instead of an old run", () => {
    expect(
      heartbeat({ ...base, last, state: "error", error: "There is no folder at /scans." }, time),
    ).toBe("There is no folder at /scans.");
  });
});

describe("heartbeat for history", () => {
  it("does not call a run that was already in the folder a change", () => {
    expect(heartbeat({ ...base, last: { ...last, quiet: true } }, time)).toBe(
      "Last complete run 03:12, 412 hosts, already in the folder when the watch began",
    );
  });
});
