import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addProjectRun,
  cleanProjectName,
  createProject,
  listProjects,
  newestProjectRuns,
  openProject,
  projectsDir,
  readProjectRun,
  saveProjectState,
} from "@/lib/project/projects.server";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "lattice-projects-"));
  process.env.LATTICE_HOME = home;
});
afterEach(async () => {
  delete process.env.LATTICE_HOME;
  await rm(home, { recursive: true, force: true });
});

const NMAP = '<?xml version="1.0"?><nmaprun><host><address addr="192.0.2.10"/></host></nmaprun>';

describe("projects on disk", () => {
  it("a new project is a folder named by an id, never by its name", async () => {
    const p = await createProject("../../Client A\u0007 external", 5);
    expect(p.name).toBe("../../Client A external");
    expect(p.id).toMatch(/^[a-f0-9]{16}$/);
    expect(await readdir(projectsDir())).toEqual([p.id]);
    expect(await readdir(home)).toEqual(["projects"]);
    expect(await listProjects()).toEqual([{ ...p, runs: 0, updated: 0 }]);
  });

  it("refuses an empty name and a name already used", async () => {
    await expect(createProject("  \u0007 ")).rejects.toThrow(/name/);
    await createProject("Client A");
    await expect(createProject("client a")).rejects.toThrow(/already/);
  });

  it("keeps each scan as the scanner wrote it, once", async () => {
    const p = await createProject("Client A");
    const first = await addProjectRun(p.id, "Client A nmap", NMAP, 10);
    expect(first.added).toBe(true);
    const again = await addProjectRun(p.id, "the same file again", NMAP, 20);
    expect(again).toEqual({ run: first.run, added: false });
    expect(await readProjectRun(p.id, first.run.id)).toBe(NMAP);
    const opened = await openProject(p.id);
    expect(opened.runs.map((r) => r.name)).toEqual(["Client A nmap"]);
    expect((await listProjects())[0]).toMatchObject({ runs: 1, updated: 10 });
    const file = join(projectsDir(), p.id, "runs", `${first.run.id}.txt`);
    expect(await readFile(file, "utf8")).toBe(NMAP);
  });

  it("saves the page's state and gives it back as text", async () => {
    const p = await createProject("Client A");
    expect((await openProject(p.id)).state).toBeNull();
    await saveProjectState(p.id, { kind: "lattice-project", version: 1, set: { labels: {} } });
    const opened = await openProject(p.id);
    expect(JSON.parse(opened.state ?? "")).toMatchObject({ kind: "lattice-project" });
    await expect(saveProjectState(p.id, [] as never)).rejects.toThrow(/not a project/);
  });

  it("only reads ids it made, and runs that are listed", async () => {
    const p = await createProject("Client A");
    await expect(openProject("../../etc/passwd")).rejects.toThrow();
    await expect(openProject("0123456789abcdef")).rejects.toThrow(/gone/);
    await expect(readProjectRun(p.id, "0123456789abcdef")).rejects.toThrow(/not in this project/);
    await expect(readProjectRun(p.id, "..")).rejects.toThrow();
  });

  it("skips a folder that isn't a project and a damaged run list line", async () => {
    const p = await createProject("Client A");
    await addProjectRun(p.id, "scan", NMAP, 1);
    await writeFile(join(projectsDir(), p.id, "runs.jsonl"), '{"broken"\n', { flag: "a" });
    await writeFile(join(projectsDir(), "notes.txt"), "not a project");
    const list = await listProjects();
    expect(list.map((x) => x.name)).toEqual(["Client A"]);
    expect(list[0].runs).toBe(1);
  });

  it("names read as one line of plain text", () => {
    expect(cleanProjectName("  a\n\tb  ")).toBe("a b");
    expect(cleanProjectName("x".repeat(200))?.length).toBe(80);
    expect(cleanProjectName("\u001b\u0007 ")).toBeNull();
  });

  it("gives the newest run of each history every project saved, and nothing else", async () => {
    const a = await createProject("Client A", 1);
    const b = await createProject("Client B", 2);
    await createProject("Empty", 3);
    const snap = (at: number) => ({ target: "k", at, hosts: {} });
    await saveProjectState(a.id, {
      labels: { "192.0.2.1": "secret name" },
      histories: { k: [snap(1), snap(3), snap(2)], none: [] },
    });
    await writeFile(join(projectsDir(), b.id, "state.json"), "not json");
    const got = await newestProjectRuns();
    expect(got).toHaveLength(1);
    expect(got[0].name).toBe("Client A");
    expect(JSON.parse(got[0].histories)).toEqual({ k: [snap(3)] });
    expect(got[0].histories).not.toContain("secret name");
  });
});
