import { afterEach, describe, expect, it } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NotFoundError,
  UserError,
  openStore,
  parseVerdict,
  type Forge,
  type OpenStoreOptions,
  type Store,
} from "./store.ts";

const SCRIPT = join(import.meta.dir, "orch.ts");
const directories: string[] = [];
const handles: Store[] = [];

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "orch-test-"));
  directories.push(directory);
  return directory;
}

function useStore(
  directory: string,
  options?: OpenStoreOptions
): Store {
  const store = openStore(directory, options);
  handles.push(store);
  return store;
}

async function initializedStore(): Promise<{
  readonly directory: string;
  readonly store: Store;
}> {
  const directory = await makeDirectory();
  const store = useStore(directory);
  await store.init();
  return { directory, store };
}

function git({
  args,
  repo,
}: {
  args: readonly string[];
  repo: string;
}): string {
  const result = Bun.spawnSync(["git", "-C", repo, ...args]);
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.toString()}`
    );
  }
  return result.stdout.toString().trim();
}

async function makeGitStack(directory: string): Promise<{
  readonly repo: string;
  readonly mergedSha: string;
  readonly closedSha: string;
  readonly openSha: string;
  readonly draftSha: string;
}> {
  const repo = join(directory, "repo");
  await mkdir(repo);
  git({ repo, args: ["init", "--initial-branch=main"] });
  git({ repo, args: ["config", "user.name", "Orch Test"] });
  git({ repo, args: ["config", "user.email", "orch@example.com"] });
  await writeFile(join(repo, "main.txt"), "main\n");
  git({ repo, args: ["add", "."] });
  git({ repo, args: ["commit", "-m", "main"] });

  const branches = [
    "stack/merged",
    "stack/closed",
    "stack/open",
    "stack/draft",
  ];
  for (const [index, branch] of branches.entries()) {
    git({ repo, args: ["checkout", "-b", branch] });
    await writeFile(join(repo, `stack-${index}.txt`), `${branch}\n`);
    git({ repo, args: ["add", "."] });
    git({ repo, args: ["commit", "-m", branch] });
  }
  git({ repo, args: ["checkout", "stack/open"] });

  return {
    repo,
    mergedSha: git({ repo, args: ["rev-parse", "stack/merged"] }),
    closedSha: git({ repo, args: ["rev-parse", "stack/closed"] }),
    openSha: git({ repo, args: ["rev-parse", "stack/open"] }),
    draftSha: git({ repo, args: ["rev-parse", "stack/draft"] }),
  };
}

type FixtureState = "open" | "draft" | "merged" | "closed";

const FORGE_FIXTURES: Readonly<
  Record<
    Forge,
    {
      readonly fields: string;
      readonly row: (pr: {
        number: number;
        state: FixtureState;
        head: string;
        base: string;
      }) => Record<string, unknown>;
    }
  >
> = {
  gh: {
    fields: "number,state,headRefName,baseRefName",
    row: ({ number, state, head, base }) => ({
      number,
      state: state === "draft" ? "OPEN" : state.toUpperCase(),
      headRefName: head,
      baseRefName: base,
    }),
  },
  origin: {
    fields: "number,status,headRef,baseRef",
    row: ({ number, state, head, base }) => ({
      number,
      status: state,
      headRef: head,
      baseRef: base,
    }),
  },
};

function forgeRows(
  forge: Forge,
  prs: readonly {
    number: number;
    state: FixtureState;
    head: string;
    base: string;
  }[]
): string {
  return JSON.stringify(prs.map((pr) => FORGE_FIXTURES[forge].row(pr)));
}

async function withFakeForge<T>({
  directory,
  forge,
  operation,
  currentRows,
}: {
  directory: string;
  forge: Forge;
  operation: () => Promise<T>;
  currentRows?: string;
}): Promise<T> {
  const bin = join(directory, "bin");
  const outputPath = join(directory, "forge-output.txt");
  await mkdir(bin, { recursive: true });
  await writeFile(
    outputPath,
    `${
      currentRows ??
      forgeRows(forge, [
        {
          number: 11,
          state: "open",
          head: "stack/open",
          base: "stack/closed",
        },
      ])
    }\n`
  );
  const { fields } = FORGE_FIXTURES[forge];
  const list = (filter: string, branch: string): string =>
    `pr list ${filter} ${branch} --state all --json ${fields}`;
  const fake = join(bin, forge);
  await writeFile(
    fake,
    `#!/usr/bin/env bash
set -euo pipefail
if [ "$(pwd -P)" != "${realpathSync(join(directory, "repo"))}" ]; then
  printf '${forge} ran outside the fixture repo: %s\\n' "$(pwd -P)" >&2
  exit 2
fi
case "$*" in
  "${list("--head", "stack/open")}")
    cat "${outputPath}"
    ;;
  "${list("--head", "stack/closed")}")
    printf '%s\\n' '${forgeRows(forge, [{ number: 13, state: "closed", head: "stack/closed", base: "stack/merged" }])}'
    ;;
  "${list("--head", "stack/merged")}")
    printf '%s\\n' '${forgeRows(forge, [{ number: 10, state: "merged", head: "stack/merged", base: "main" }])}'
    ;;
  "${list("--base", "stack/open")}")
    printf '%s\\n' '${forgeRows(forge, [
      { number: 14, state: "draft", head: "stack/draft", base: "stack/open" },
      {
        number: 15,
        state: "closed",
        head: "stack/abandoned",
        base: "stack/open",
      },
    ])}'
    ;;
  "${list("--base", "stack/draft")}")
    printf '[]\\n'
    ;;
  *)
    printf 'unexpected ${forge} arguments: %s\\n' "$*" >&2
    exit 2
    ;;
esac
`
  );
  await chmod(fake, 0o755);

  const originalPath = process.env.PATH;
  process.env.PATH = `${bin}:${originalPath ?? ""}`;
  try {
    return await operation();
  } finally {
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
  }
}

function runCli(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env
): RunResult {
  const result = Bun.spawnSync([process.execPath, SCRIPT, ...args], { env });
  return {
    code: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

afterEach(async () => {
  for (const store of handles.splice(0).reverse()) {
    await store.close();
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("Store", () => {
  it("initializes an idempotent plain-file store and releases its lock", async () => {
    const directory = await makeDirectory();
    const store = useStore(directory);

    expect(await store.init()).toEqual({ store: directory });
    const firstUnits = await readFile(join(directory, "units.tsv"), "utf8");
    const firstLedger = await readFile(
      join(directory, "ledger.tsv"),
      "utf8"
    );

    expect(await store.init()).toEqual({ store: directory });
    expect(await readFile(join(directory, "units.tsv"), "utf8")).toBe(
      firstUnits
    );
    expect(await readFile(join(directory, "ledger.tsv"), "utf8")).toBe(
      firstLedger
    );
    expect((await readdir(directory)).sort()).toEqual([
      ".orch.lock",
      "frontier.json",
      "gates.md",
      "inbox",
      "ledger.tsv",
      "preferences.md",
      "units.tsv",
    ]);

    await store.close();
    expect(await readdir(directory)).not.toContain(".orch.lock");
  });

  it("composes unit add, set, get, list, and counts", async () => {
    const { store } = await initializedStore();

    expect(
      await store.units.add({
        id: "u1",
        track: "build",
        brief: "briefs/u1.md",
      })
    ).toMatchObject({ id: "u1", state: "pending" });
    expect(
      await store.units.add({ id: "=SUM(A1)", track: "+build" })
    ).toMatchObject({ id: "'=SUM(A1)", track: "'+build" });

    await store.ledger.record({
      pr: 184530,
      sha: "abc123",
      verdict: "unit-test-verified",
      evidence: "reports/u1.md",
    });
    const updated = await store.units.set({
      id: "u1",
      state: "done",
      branch: "poteto/u1",
      pr: 184530,
      sha: "abc123",
    });
    expect(updated).toEqual({
      id: "u1",
      track: "build",
      state: "done",
      branch: "poteto/u1",
      pr: "184530",
      sha: "abc123",
      brief: "briefs/u1.md",
    });
    expect(await store.units.get("u1")).toEqual(updated);
    expect(
      await store.units.list({ state: "done", track: "build" })
    ).toEqual([updated]);
    expect(await store.units.counts()).toEqual({ done: 1, pending: 1 });
    await expect(
      store.units.add({ id: "u1", track: "build" })
    ).rejects.toThrow("unit u1 already exists");
    await expect(
      store.units.set({ id: "missing", state: "done" })
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("records, replaces, checks, and summarizes typed ledger verdicts", async () => {
    const { store } = await initializedStore();

    try {
      await store.ledger.check({ pr: 184530, sha: "abc123" });
      throw new Error("expected ledger check to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(NotFoundError);
      if (error instanceof NotFoundError) {
        expect(error.output).toEqual({
          compact: "NOT-VERIFIED",
          json: {
            pr: "184530",
            sha: "abc123",
            verdict: "NOT-VERIFIED",
          },
        });
      }
    }
    expect(() => parseVerdict("looks-good")).toThrow("verdict must be");

    const recorded = await store.ledger.record({
      pr: 184530,
      sha: "abc123",
      verdict: "unit-test-verified",
      evidence: "reports/verify.md",
      verifier: "sol",
    });
    expect(await store.ledger.check({ pr: 184530, sha: "abc123" })).toEqual(
      recorded
    );
    expect(await store.ledger.summary()).toEqual({
      "unit-test-verified": 1,
    });

    await store.ledger.record({
      pr: 184530,
      sha: "abc123",
      verdict: "live-ui-verified",
      evidence: "reports/live.md",
      verifier: "sol",
    });
    expect(await store.ledger.summary()).toEqual({
      "live-ui-verified": 1,
    });
  });

  it("enforces unit state enum across API, CLI, and persisted units.tsv", async () => {
    const { directory, store } = await initializedStore();
    await store.units.add({ id: "u1", track: "build" });

    await expect(
      store.units.set({ id: "u1", state: "shipped" as never })
    ).rejects.toThrow("state must be");
    await expect(
      store.units.list({ state: "shipped" as never })
    ).rejects.toThrow("state must be");

    const cliSet = runCli([
      "--store",
      directory,
      "unit",
      "set",
      "u1",
      "--state",
      "shipped",
    ]);
    expect(cliSet.code).toBe(1);
    expect(cliSet.stderr).toContain("state must be");

    const cliList = runCli([
      "--store",
      directory,
      "unit",
      "list",
      "--state",
      "shipped",
    ]);
    expect(cliList.code).toBe(1);
    expect(cliList.stderr).toContain("state must be");

    await writeFile(
      join(directory, "units.tsv"),
      "id\ttrack\tstate\tbranch\tpr\tsha\tbrief\nu1\tbuild\tlanded\t\t\t\t\n"
    );
    await expect(store.units.list()).rejects.toThrow(
      "units.tsv row 2 (u1) has invalid state landed"
    );
  });

  it("enforces verifier provenance and verdict-class precedence", async () => {
    const { directory, store } = await initializedStore();
    await store.units.add({ id: "u1", track: "build" });

    for (const verdict of [
      "live-ui-verified",
      "verifier-blocked",
      "verifier-failed",
    ] as const) {
      await expect(
        store.ledger.record({
          pr: 42,
          sha: "deadbeef",
          verdict,
          evidence: "reports/check.md",
        })
      ).rejects.toThrow(`verdict ${verdict} requires a verifier`);
      await expect(
        store.ledger.record({
          pr: 42,
          sha: "deadbeef",
          verdict,
          evidence: "reports/check.md",
          verifier: "   \t  ",
        })
      ).rejects.toThrow("verifier must not be empty");
    }

    await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "verifier-failed",
      evidence: "reports/fail.md",
      verifier: "opus",
    });
    await expect(
      store.ledger.record({
        pr: 42,
        sha: "deadbeef",
        verdict: "unit-test-verified",
        evidence: "reports/self.md",
      })
    ).rejects.toThrow("self-report cannot replace a verifier verdict");
    await expect(
      store.ledger.record({
        pr: 42,
        sha: "deadbeef",
        verdict: "unit-test-verified",
        evidence: "reports/self-named.md",
        verifier: "worker-self-report",
      })
    ).rejects.toThrow(
      "verdict unit-test-verified cannot replace verifier verdict verifier-failed"
    );
    await expect(
      store.ledger.record({
        pr: 42,
        sha: "deadbeef",
        verdict: "type-check-only",
        evidence: "reports/type-named.md",
        verifier: "worker-self-report",
      })
    ).rejects.toThrow(
      "verdict type-check-only cannot replace verifier verdict verifier-failed"
    );
    await expect(
      store.ledger.record({
        pr: 42,
        sha: "deadbeef",
        verdict: "verifier-blocked",
        evidence: "reports/blocked-after-fail.md",
        verifier: "opus",
      })
    ).rejects.toThrow(
      "verdict verifier-blocked cannot replace verifier verdict verifier-failed"
    );
    expect((await store.ledger.check({ pr: 42, sha: "deadbeef" })).verdict).toBe(
      "verifier-failed"
    );

    await store.ledger.record({
      pr: 43,
      sha: "cafe",
      verdict: "unit-test-verified",
      evidence: "reports/named-unit.md",
      verifier: "sol",
    });
    await expect(
      store.ledger.record({
        pr: 43,
        sha: "cafe",
        verdict: "type-check-only",
        evidence: "reports/unnamed-type.md",
      })
    ).rejects.toThrow("self-report cannot replace a verifier verdict");

    for (const verdict of [
      "verifier-failed",
      "verifier-blocked",
      "live-ui-verified",
    ] as const) {
      const legacySha = `legacy-${verdict}`;
      await writeFile(
        join(directory, "ledger.tsv"),
        `pr\tsha\tverdict\tevidence\tverifier\tts\n44\t${legacySha}\t${verdict}\treports/legacy.md\t\t2026-01-01T00:00:00.000Z\n`
      );
      await expect(
        store.ledger.record({
          pr: 44,
          sha: legacySha,
          verdict: "unit-test-verified",
          evidence: "reports/self.md",
        })
      ).rejects.toThrow("self-report cannot replace a verifier verdict");
      expect(
        (await store.ledger.check({ pr: 44, sha: legacySha })).verdict
      ).toBe(verdict);
      if (verdict !== "live-ui-verified") {
        await expect(
          store.units.set({
            id: "u1",
            state: "done",
            pr: 44,
            sha: legacySha,
          })
        ).rejects.toThrow(verdict);
      }
      if (verdict === "verifier-blocked") {
        const cleared = await store.ledger.record({
          pr: 44,
          sha: legacySha,
          verdict: "unit-test-verified",
          evidence: "reports/rerun-unit.md",
          verifier: "opus",
        });
        expect(cleared.verdict).toBe("unit-test-verified");
        expect(
          await store.ledger.check({ pr: 44, sha: legacySha })
        ).toEqual(cleared);
        expect(
          (
            await store.units.set({
              id: "u1",
              state: "done",
              pr: 44,
              sha: legacySha,
            })
          ).state
        ).toBe("done");
      } else {
        await expect(
          store.ledger.record({
            pr: 44,
            sha: legacySha,
            verdict: "unit-test-verified",
            evidence: "reports/self-named.md",
            verifier: "worker-self-report",
          })
        ).rejects.toThrow(
          `verdict unit-test-verified cannot replace verifier verdict ${verdict}`
        );
        const replaced = await store.ledger.record({
          pr: 44,
          sha: legacySha,
          verdict: "live-ui-verified",
          evidence: "reports/new-live.md",
          verifier: "opus",
        });
        expect(replaced.verdict).toBe("live-ui-verified");
        expect(
          await store.ledger.check({ pr: 44, sha: legacySha })
        ).toEqual(replaced);
      }
    }
  });

  it("retains append-only ledger rows and timestamps across updates", async () => {
    const { directory, store } = await initializedStore();
    const first = await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "unit-test-verified",
      evidence: "reports/unit.md",
    });
    const second = await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "verifier-blocked",
      evidence: "reports/blocked.md",
      verifier: "sol",
    });
    const third = await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "verifier-failed",
      evidence: "reports/fail.md",
      verifier: "opus",
    });
    const fourth = await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "live-ui-verified",
      evidence: "reports/pass.md",
      verifier: "opus",
    });
    const expected = [first, second, third, fourth];

    expect(
      await store.ledger.check({ pr: 42, sha: "deadbeef" })
    ).toEqual(fourth);
    expect(await store.ledger.summary()).toEqual({ "live-ui-verified": 1 });

    const report = await store.status.render();
    expect(report.summary.ledgerVerdicts).toEqual({ "live-ui-verified": 1 });
    expect(report.ledger).toEqual(expected);

    const ledgerLines = (await readFile(join(directory, "ledger.tsv"), "utf8"))
      .trim()
      .split("\n");
    expect(ledgerLines).toEqual([
      "pr\tsha\tverdict\tevidence\tverifier\tts",
      ...expected.map(
        (row) =>
          `${row.pr}\t${row.sha}\t${row.verdict}\t${row.evidence}\t${row.verifier}\t${row.ts}`
      ),
    ]);
  });

  it("applies verifier precedence when replaying pre-existing ledger history", async () => {
    const { directory, store } = await initializedStore();
    await store.units.add({ id: "u1", track: "build" });

    const cases = [
      {
        name: "increasing timestamps",
        rows: [
          "42\tinc\tverifier-failed\treports/fail.md\topus\t2026-01-01T00:00:00.000Z",
          "42\tinc\tunit-test-verified\treports/self.md\t\t2026-01-01T00:01:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "opus",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "decreasing timestamps",
        rows: [
          "42\tdec\tverifier-failed\treports/fail.md\topus\t2026-01-02T00:00:00.000Z",
          "42\tdec\tunit-test-verified\treports/self.md\t\t2026-01-01T00:00:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "opus",
        expectedTs: "2026-01-02T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "equal timestamps",
        rows: [
          "42\teq\tverifier-failed\treports/fail.md\topus\t2026-01-01T00:00:00.000Z",
          "42\teq\tunit-test-verified\treports/self.md\t\t2026-01-01T00:00:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "opus",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "named self-report after verifier",
        rows: [
          "42\tnamed\tverifier-failed\treports/fail.md\topus\t2026-01-01T00:00:00.000Z",
          "42\tnamed\tunit-test-verified\treports/self.md\tworker-self-report\t2026-01-01T00:01:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "opus",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "legacy blank verifier followed by self-report",
        rows: [
          "42\tlegacy\tverifier-failed\treports/fail.md\t\t2026-01-01T00:00:00.000Z",
          "42\tlegacy\tunit-test-verified\treports/self.md\t\t2026-01-01T00:01:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "attributed verifier-failed followed by legacy blank live-ui-verified",
        rows: [
          "42\tlegacy-live\tverifier-failed\treports/fail.md\topus\t2026-01-01T00:00:00.000Z",
          "42\tlegacy-live\tlive-ui-verified\treports/live.md\t\t2026-01-01T00:01:00.000Z",
        ],
        expectedVerdict: "verifier-failed",
        expectedVerifier: "opus",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: true,
      },
      {
        name: "named unit-test-verified followed by unnamed type-check-only",
        rows: [
          "42\tmid\tunit-test-verified\treports/unit.md\tsol\t2026-01-01T00:00:00.000Z",
          "42\tmid\ttype-check-only\treports/type.md\t\t2026-01-01T00:01:00.000Z",
        ],
        expectedVerdict: "unit-test-verified",
        expectedVerifier: "sol",
        expectedTs: "2026-01-01T00:00:00.000Z",
        blocking: false,
      },
    ] as const;

    for (const fixture of cases) {
      const [pr, sha] = fixture.rows[0].split("\t");
      await writeFile(
        join(directory, "ledger.tsv"),
        `pr\tsha\tverdict\tevidence\tverifier\tts\n${fixture.rows.join("\n")}\n`
      );
      expect(await store.ledger.check({ pr: Number(pr), sha: sha ?? "" })).toMatchObject({
        verdict: fixture.expectedVerdict,
        verifier: fixture.expectedVerifier,
        ts: fixture.expectedTs,
      });
      expect(await store.ledger.summary()).toEqual({
        [fixture.expectedVerdict]: 1,
      });
      expect((await store.status.render()).summary.ledgerVerdicts).toEqual({
        [fixture.expectedVerdict]: 1,
      });
      if (fixture.blocking) {
        await expect(
          store.units.set({
            id: "u1",
            state: "done",
            pr: Number(pr),
            sha: sha ?? "",
          })
        ).rejects.toThrow("verifier-failed");
      } else {
        expect(
          (
            await store.units.set({
              id: "u1",
              state: "done",
              pr: Number(pr),
              sha: sha ?? "",
            })
          ).state
        ).toBe("done");
      }
    }
  });

  it("gates done transitions on non-blocking ledger verification for PR units", async () => {
    const { store } = await initializedStore();
    await store.units.add({ id: "u1", track: "build" });
    await store.units.add({ id: "u2", track: "build" });
    await store.units.add({ id: "u3", track: "docs" });
    await store.units.add({ id: "u4", track: "backend" });

    await expect(
      store.units.set({
        id: "u1",
        state: "done",
        pr: 42,
        sha: "deadbeef",
      })
    ).rejects.toThrow("NOT-VERIFIED");

    await store.units.set({
      id: "u1",
      state: "needs-verify",
      pr: 42,
      sha: "deadbeef",
    });
    await expect(
      store.units.set({ id: "u1", state: "done" })
    ).rejects.toThrow("NOT-VERIFIED");

    await expect(
      store.units.set({
        id: "u2",
        state: "done",
        pr: 43,
      })
    ).rejects.toThrow("missing a head SHA");

    await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "verifier-blocked",
      evidence: "reports/blocked.md",
      verifier: "opus",
    });
    await expect(
      store.units.set({ id: "u1", state: "done" })
    ).rejects.toThrow("verifier-blocked");

    await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "verifier-failed",
      evidence: "reports/fail.md",
      verifier: "opus",
    });
    await expect(
      store.units.set({ id: "u1", state: "done" })
    ).rejects.toThrow("verifier-failed");

    await store.ledger.record({
      pr: 42,
      sha: "deadbeef",
      verdict: "live-ui-verified",
      evidence: "reports/pass.md",
      verifier: "opus",
    });
    expect((await store.units.set({ id: "u1", state: "done" })).state).toBe(
      "done"
    );

    await store.ledger.record({
      pr: 43,
      sha: "cafebabe",
      verdict: "unit-test-verified",
      evidence: "reports/unit.md",
    });
    expect(
      (
        await store.units.set({
          id: "u2",
          state: "done",
          pr: 43,
          sha: "cafebabe",
        })
      ).state
    ).toBe("done");

    await store.ledger.record({
      pr: 44,
      sha: "backend1",
      verdict: "verifier-blocked",
      evidence: "reports/env-blocked.md",
      verifier: "opus",
    });
    await expect(
      store.ledger.record({
        pr: 44,
        sha: "backend1",
        verdict: "unit-test-verified",
        evidence: "reports/self.md",
      })
    ).rejects.toThrow("self-report cannot replace a verifier verdict");
    await expect(
      store.units.set({
        id: "u4",
        state: "done",
        pr: 44,
        sha: "backend1",
      })
    ).rejects.toThrow("verifier-blocked");
    const recovered = await store.ledger.record({
      pr: 44,
      sha: "backend1",
      verdict: "unit-test-verified",
      evidence: "reports/backend-pass.md",
      verifier: "opus",
    });
    expect(
      await store.ledger.check({ pr: 44, sha: "backend1" })
    ).toEqual(recovered);
    expect(
      (
        await store.units.set({
          id: "u4",
          state: "done",
          pr: 44,
          sha: "backend1",
        })
      ).state
    ).toBe("done");

    expect((await store.units.set({ id: "u3", state: "done" })).state).toBe(
      "done"
    );
  });

  it("serializes concurrent writes on a single store handle", async () => {
    const firstStore = await initializedStore();
    await firstStore.store.units.add({ id: "u1", track: "build" });

    const [verifierResult, selfResult] = await Promise.allSettled([
      firstStore.store.ledger.record({
        pr: 50,
        sha: "aaa",
        verdict: "verifier-failed",
        evidence: "reports/fail.md",
        verifier: "opus",
      }),
      firstStore.store.ledger.record({
        pr: 50,
        sha: "aaa",
        verdict: "unit-test-verified",
        evidence: "reports/self.md",
      }),
    ]);
    expect(verifierResult.status).toBe("fulfilled");
    expect(selfResult.status).toBe("rejected");
    const firstLines = (
      await readFile(join(firstStore.directory, "ledger.tsv"), "utf8")
    )
      .trim()
      .split("\n");
    expect(firstLines).toHaveLength(2);
    expect(
      (await firstStore.store.ledger.check({ pr: 50, sha: "aaa" })).verdict
    ).toBe("verifier-failed");

    const secondStore = await initializedStore();
    await secondStore.store.units.add({ id: "u1", track: "build" });
    const [selfFirst, verifierSecond] = await Promise.all([
      secondStore.store.ledger.record({
        pr: 51,
        sha: "bbb",
        verdict: "unit-test-verified",
        evidence: "reports/self.md",
      }),
      secondStore.store.ledger.record({
        pr: 51,
        sha: "bbb",
        verdict: "verifier-failed",
        evidence: "reports/fail.md",
        verifier: "opus",
      }),
    ]);
    const secondLines = (
      await readFile(join(secondStore.directory, "ledger.tsv"), "utf8")
    )
      .trim()
      .split("\n");
    expect(secondLines).toEqual([
      "pr\tsha\tverdict\tevidence\tverifier\tts",
      `51\tbbb\tunit-test-verified\treports/self.md\t\t${selfFirst.ts}`,
      `51\tbbb\tverifier-failed\treports/fail.md\topus\t${verifierSecond.ts}`,
    ]);
    expect(
      (await secondStore.store.ledger.check({ pr: 51, sha: "bbb" })).verdict
    ).toBe("verifier-failed");
    await expect(
      secondStore.store.units.set({
        id: "u1",
        state: "done",
        pr: 51,
        sha: "bbb",
      })
    ).rejects.toThrow("verifier-failed");

    await Promise.all([
      secondStore.store.units.add({ id: "u2", track: "build" }),
      secondStore.store.units.add({ id: "u3", track: "build" }),
      secondStore.store.units.add({ id: "u4", track: "build" }),
    ]);
    expect((await secondStore.store.units.list()).map((u) => u.id)).toEqual([
      "u1",
      "u2",
      "u3",
      "u4",
    ]);
  });

  it("pushes, peeks, and atomically drains inbox pointers", async () => {
    const { directory, store } = await initializedStore();

    const first = await store.inbox.push({
      agent: "worker-1",
      unit: "u1",
      status: "done",
      report: "reports/u1.md",
    });
    expect(first.pointer).toMatchObject({ unit: "u1", status: "done" });
    expect(first.filename).toEndWith(".tsv");
    await store.inbox.push({
      agent: "worker-2",
      unit: "u2",
      status: "failed",
    });

    expect(await store.inbox.count()).toBe(2);
    expect(await store.inbox.peek()).toHaveLength(2);
    expect(await store.inbox.count()).toBe(2);
    expect(await store.inbox.drain()).toHaveLength(2);
    expect(await store.inbox.count()).toBe(0);
    expect(await readdir(join(directory, "inbox"))).toEqual([]);
    expect(
      (await readdir(directory)).filter((name) =>
        name.startsWith(".inbox-drain-")
      )
    ).toEqual([]);
  });

  it("replaces a stale lock whose holder pid is dead", async () => {
    const { directory } = await initializedStore();
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    await writeFile(join(directory, ".orch.lock"), `${exited.pid}\n`);

    const stale: string[] = [];
    const recovered = useStore(directory, {
      onStaleLock: (holder) => stale.push(holder),
    });
    expect(
      await recovered.units.add({ id: "u1", track: "build" })
    ).toMatchObject({ id: "u1" });
    expect(stale).toEqual([String(exited.pid)]);
    await recovered.close();
    expect(await readdir(directory)).not.toContain(".orch.lock");
  });

  it("blocks a writer and steals the pid lock only with force", async () => {
    const { directory, store } = await initializedStore();
    await store.close();
    await writeFile(join(directory, ".orch.lock"), `${process.pid}\n`);

    const blocked = useStore(directory);
    await expect(
      blocked.units.add({ id: "u1", track: "build" })
    ).rejects.toThrow(`store lock held by pid ${process.pid}`);

    const stolen: string[] = [];
    const forced = useStore(directory, {
      force: true,
      onLockStolen: (holder) => stolen.push(holder),
    });
    expect(
      await forced.units.add({ id: "u1", track: "build" })
    ).toMatchObject({ id: "u1" });
    expect(stolen).toEqual([String(process.pid)]);
    await forced.close();
    expect(await readdir(directory)).not.toContain(".orch.lock");
  });

  it("parks gates, stores standing orders, and renders status", async () => {
    const { directory, store } = await initializedStore();
    await store.units.add({ id: "u1", track: "build" });
    expect(
      await store.gates.park({
        id: "release",
        question: "Ship now?",
        options: "ship,wait",
        defaultAnswer: "wait",
      })
    ).toMatchObject({ kind: "open", id: "release" });
    expect(
      await store.standing.add({ line: "Never force push." })
    ).toEqual({ number: 1, line: "Never force push." });

    const first = await store.status.render();
    expect(first.changed).toBe("first render");
    expect(first.summary.openGateIds).toEqual(["release"]);
    expect(await readFile(join(directory, "status.md"), "utf8")).toContain(
      "| release | open | Ship now? |"
    );
    expect((await store.status.render()).changed).toBe("no derived changes");

    expect(
      await store.gates.resolve({ id: "release", answer: "ship" })
    ).toMatchObject({ kind: "resolved", answer: "ship" });
    expect((await store.status.render()).changed).toBe("open gates 1->0");
    expect(await store.gates.list()).toEqual([]);
    expect(await store.standing.show()).toEqual([
      { number: 1, line: "Never force push." },
    ]);
  });

  for (const forge of ["gh", "origin"] as const) {
    it(`resolves the ordered frontier from the ${forge} base chain and validates an optional pin`, async () => {
      const { directory, store } = await initializedStore();
      const stack = await makeGitStack(directory);
      const forgeParams = forge === "gh" ? {} : { forge };

      await withFakeForge({
        directory,
        forge,
        operation: async () => {
          expect(
            await store.frontier.set({ repo: stack.repo, ...forgeParams })
          ).toEqual({
            generation: 1,
            prs: [
              {
                pr: 10,
                branches: "stack/merged",
                sha: stack.mergedSha,
                state: "MERGED",
              },
              {
                pr: 13,
                branches: "stack/closed",
                sha: stack.closedSha,
                state: "CLOSED",
              },
              {
                pr: 11,
                branches: "stack/open",
                sha: stack.openSha,
                state: "OPEN",
              },
              {
                pr: 14,
                branches: "stack/draft",
                sha: stack.draftSha,
                state: "OPEN",
              },
            ],
            lowestUnmerged: 11,
          });
          expect(
            (
              await store.frontier.set({
                repo: stack.repo,
                ...forgeParams,
                prs: [10, 13, 11, 14],
              })
            ).generation
          ).toBe(2);
          expect((await store.frontier.show()).generation).toBe(2);
          await expect(
            store.frontier.set({
              repo: stack.repo,
              ...forgeParams,
              prs: [10, 11, 12],
            })
          ).rejects.toThrow(
            "frontier pin mismatch: missing from resolved chain: 12; extra in resolved chain: 13,14"
          );
          await expect(
            store.frontier.set({
              repo: stack.repo,
              ...forgeParams,
              prs: [13, 10, 11, 14],
            })
          ).rejects.toThrow(
            "frontier pin mismatch: order differs: expected 13,10,11,14; resolved 10,13,11,14"
          );
          await expect(
            store.frontier.set({
              repo: stack.repo,
              ...forgeParams,
              prs: [10, 10],
            })
          ).rejects.toThrow("--prs must not contain duplicates");
        },
      });
    });

    it(`rejects unparseable ${forge} output loudly`, async () => {
      const { directory, store } = await initializedStore();
      const stack = await makeGitStack(directory);

      await withFakeForge({
        directory,
        forge,
        currentRows: "this line is not forge output",
        operation: async () => {
          await expect(
            store.frontier.set({ repo: stack.repo, forge })
          ).rejects.toThrow(
            `${forge} pr list --head stack/open output is not valid JSON`
          );
        },
      });
    });
  }

  it("names the missing pull request when a chain branch has none", async () => {
    const { directory, store } = await initializedStore();
    const stack = await makeGitStack(directory);

    await withFakeForge({
      directory,
      forge: "gh",
      currentRows: "[]",
      operation: async () => {
        await expect(store.frontier.set({ repo: stack.repo })).rejects.toThrow(
          "branch stack/open has no pull request; open one with gh pr create"
        );
      },
    });
  });

  it("rejects malformed TSV, verdict, frontier, and inbox data", async () => {
    const { directory, store } = await initializedStore();

    await writeFile(join(directory, "units.tsv"), "wrong\n");
    await expect(store.units.list()).rejects.toThrow(
      "units.tsv has an invalid header"
    );
    await writeFile(
      join(directory, "units.tsv"),
      "id\ttrack\tstate\tbranch\tpr\tsha\tbrief\nshort\trow\n"
    );
    await expect(store.units.list()).rejects.toThrow(
      "units.tsv has a malformed row"
    );

    await writeFile(
      join(directory, "ledger.tsv"),
      "pr\tsha\tverdict\tevidence\tverifier\tts\n1\tsha\tinvalid\treport\tme\tnow\n"
    );
    await expect(store.ledger.summary()).rejects.toThrow(
      "ledger.tsv has invalid verdict invalid"
    );

    await writeFile(join(directory, "frontier.json"), '{"generation":"1"}\n');
    await expect(store.frontier.show()).rejects.toThrow(
      "frontier.json has an invalid shape"
    );

    await writeFile(join(directory, "inbox", "bad.tsv"), "too\tshort\n");
    await expect(store.inbox.peek()).rejects.toThrow(
      "inbox pointer bad.tsv is malformed"
    );
  });

  it("rejects operations after close", async () => {
    const { store } = await initializedStore();
    await store.close();
    await expect(store.units.list()).rejects.toThrow("store is closed");
    await expect(store.status.render()).rejects.toBeInstanceOf(UserError);
  });
});

describe("orch CLI", () => {
  it("prints commander help and rejects invalid parsing with exit 1", async () => {
    const help = runCli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("Commands:");
    expect(help.stdout).toContain("unit");
    expect(help.stdout).toContain("ledger");

    const frontierHelp = runCli(["frontier", "set", "--help"]);
    expect(frontierHelp.code).toBe(0);
    expect(frontierHelp.stdout).toContain("--repo <dir>");
    expect(frontierHelp.stdout).toContain("--forge <forge>");
    expect(frontierHelp.stdout).toContain("--prs <n,...>");

    const directory = await makeDirectory();
    const invalid = runCli(["--store", directory, "unit", "add", "u1"]);
    expect(invalid.code).toBe(1);
    expect(invalid.stderr).toContain("required option '--track <track>'");

    const badForge = runCli([
      "--store",
      directory,
      "frontier",
      "set",
      "--repo",
      directory,
      "--forge",
      "gt",
    ]);
    expect(badForge.code).toBe(1);
    expect(badForge.stderr).toContain("Allowed choices are gh, origin");
  });

  it("accepts ORCH_STORE and emits complete JSON", async () => {
    const directory = await makeDirectory();
    const env = { ...process.env, ORCH_STORE: directory };
    expect(runCli(["init"], env).code).toBe(0);

    const added = runCli(
      ["unit", "add", "u1", "--track", "build", "--json"],
      env
    );
    expect(added.code).toBe(0);
    expect(JSON.parse(added.stdout)).toEqual({
      id: "u1",
      track: "build",
      state: "pending",
      branch: "",
      pr: "",
      sha: "",
      brief: "",
    });
  });

  it("maps user and not-found outcomes to the preserved exit codes", async () => {
    const directory = await makeDirectory();
    expect(runCli(["--store", directory, "init"]).code).toBe(0);

    const missingRepo = runCli([
      "--store",
      directory,
      "frontier",
      "set",
    ]);
    expect(missingRepo.code).toBe(1);
    expect(missingRepo.stderr).toContain(
      "set --repo <dir> or ORCH_REPO"
    );

    const userError = runCli([
      "--store",
      directory,
      "unit",
      "add",
      "",
      "--track",
      "build",
    ]);
    expect(userError.code).toBe(1);
    expect(userError.stderr).toContain("unit id must not be empty");

    const missingUnit = runCli([
      "--store",
      directory,
      "unit",
      "get",
      "missing",
    ]);
    expect(missingUnit.code).toBe(2);
    expect(missingUnit.stderr).toContain("unit missing not found");

    const missingLedger = runCli([
      "--store",
      directory,
      "--json",
      "ledger",
      "check",
      "184530",
      "abc123",
    ]);
    expect(missingLedger.code).toBe(2);
    expect(JSON.parse(missingLedger.stdout)).toEqual({
      pr: "184530",
      sha: "abc123",
      verdict: "NOT-VERIFIED",
    });
    expect(missingLedger.stderr).toBe("");
  });
});
