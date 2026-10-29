import { describe, expect, it } from "vitest";
import {
  assertAllowedEnvironment,
  assertExactTargetIdentity,
  assertFixtureDatabaseUrl,
  type FixtureGrant,
  fixtureDatabaseUrl,
  hashSourceManifest,
  TARGET,
  syntheticAuthorityShapeForTest,
  validateRatifiedGrantShape,
} from "./mvp-pilot-test-authority";
import {
  awaitWithCancellation,
  DeadlineExceededError,
  type OperationHandle,
  remainingMs,
  serializeArtifact,
} from "./mvp-pilot-test-bootstrap";
import {
  CATALOG_CATEGORIES,
  extensionDefinitionManifestSha256,
  extensionMembersReceiptSha256,
  validateFreshBaseline,
} from "./mvp-pilot-test-catalog";

const grant: Pick<FixtureGrant, "target"> = {
  target: {
    host: TARGET.host,
    port: TARGET.port,
    database: TARGET.database,
    role: TARGET.role,
    owner: TARGET.role,
    expectedOid: "70001",
    currentUser: TARGET.role,
    sessionUser: TARGET.role,
    serverVersionNum: 180000,
    serverVersion: "PostgreSQL 18.0",
    observedServerAddress: "172.17.0.2/32",
    observedServerPort: 5432,
    postmasterStart: "2026-10-29T12:00:00.000000Z",
    systemIdentifier: "7341182650131166721",
    extensionsBefore: [],
    extensionsAfter: [],
    pgcryptoVersion: "1.3",
    pgcryptoOwner: TARGET.role,
    pgcryptoSchema: "public",
    plpgsqlVersion: "1.0",
    plpgsqlOwner: TARGET.role,
    plpgsqlSchema: "pg_catalog",
  },
};

describe("fresh MVP pilot bootstrap guards", () => {
  it("keeps one absolute deadline and fails before work after it expires", () => {
    expect(remainingMs(1_500, 1_000, 900)).toBe(500);
    expect(remainingMs(1_500, 1_000, 200)).toBe(200);
    expect(() => remainingMs(1_000, 1_000)).toThrow(DeadlineExceededError);
  });

  it("serializes actual immutable artifacts as parseable JSON with a newline", () => {
    const bytes = serializeArtifact({ status: "HOLD", outcome: undefined });
    expect(bytes.endsWith("\n")).toBe(true);
    expect(bytes.endsWith("\\n")).toBe(false);
    expect(JSON.parse(bytes)).toEqual({ status: "HOLD" });
  });

  it("rejects legacy grants and unknown or missing recursive v2 fields", () => {
    expect(() => validateRatifiedGrantShape({ version: 1 })).toThrow(/unknown or missing fields/);
    expect(() => validateRatifiedGrantShape({ version: 2, purpose: "mvp-pilot-test-bootstrap", unexpected: true })).toThrow(/unknown or missing fields/);
  });

  it("accepts synthetic recursive v2 shapes for all purposes and rejects typed leaf contradictions", () => {
    for (const purpose of ["mvp-pilot-test-bootstrap", "mvp-pilot-native-b1", "mvp-pilot-native-b2"] as const) {
      const synthetic = syntheticAuthorityShapeForTest(purpose);
      expect(() => validateRatifiedGrantShape(synthetic), purpose).not.toThrow();
    }
    const image = syntheticAuthorityShapeForTest("mvp-pilot-test-bootstrap");
    (image.host as Record<string, Record<string, unknown>>).container.imageDigest = "sha256:bad";
    expect(() => validateRatifiedGrantShape(image)).toThrow(/image digest/);
    const byteCount = syntheticAuthorityShapeForTest("mvp-pilot-test-bootstrap");
    (((byteCount.source as Record<string, Record<string, unknown>>).importClosure as Record<string, unknown[]>).links[0] as Record<string, unknown>).bytes = "4";
    expect(() => validateRatifiedGrantShape(byteCount)).toThrow(/byte count/);
  });

  it("hashes canonical source fields without self-reference while preserving array order", () => {
    const source = { commit: "a".repeat(40), manifestSha256: "0".repeat(64), files: [{ path: "a" }, { path: "b" }] };
    const first = hashSourceManifest(source as never);
    source.manifestSha256 = "f".repeat(64);
    expect(hashSourceManifest(source as never)).toBe(first);
    source.files.reverse();
    expect(hashSourceManifest(source as never)).not.toBe(first);
  });

  it("uses UTF-8 canonical object-key order while keeping attested arrays ordered", () => {
    const left = { z: 1, a: { y: 2, b: 3 }, files: [{ path: "a" }, { path: "b" }] };
    const right = { files: [{ path: "a" }, { path: "b" }], a: { b: 3, y: 2 }, z: 1 };
    expect(hashSourceManifest({ ...left, manifestSha256: "0".repeat(64) } as never))
      .toBe(hashSourceManifest({ ...right, manifestSha256: "f".repeat(64) } as never));
    expect(hashSourceManifest({ ...left, files: [...left.files].reverse() } as never))
      .not.toBe(hashSourceManifest(left as never));
  });

  it("binds extension member OIDs before and semantic OID-free definitions after", () => {
    const base = {
      extension_members: [{ extension: "plpgsql", catalog: "pg_language", object_oid: "13563", object_subid: 0, object_description: "language plpgsql" }],
      extension_member_routines: [],
      extension_member_languages: [{ extension: "plpgsql", name: "plpgsql", trusted: true, handler: "plpgsql_call_handler()", inline_handler: "plpgsql_inline_handler(internal)", validator: "plpgsql_validator(oid)" }],
    };
    const before = extensionMembersReceiptSha256(base, "plpgsql");
    const after = extensionDefinitionManifestSha256(base, { name: "plpgsql", version: "1.0", schema: "pg_catalog", owner: "slowlane_test" }, {
      control: [{ path: "/p/extension/plpgsql.control", bytes: 20, sha256: "a".repeat(64) }],
      scripts: [{ path: "/p/extension/plpgsql--1.0.sql", bytes: 21, sha256: "b".repeat(64) }],
      libraries: [{ path: "/p/lib/plpgsql.so", bytes: 22, sha256: "c".repeat(64) }],
    });
    const changedOid = { ...base, extension_members: base.extension_members.map((row) => ({ ...row, object_oid: "90001" })) };
    expect(extensionMembersReceiptSha256(changedOid, "plpgsql")).not.toBe(before);
    expect(extensionDefinitionManifestSha256(changedOid, { name: "plpgsql", version: "1.0", schema: "pg_catalog", owner: "slowlane_test" }, {
      control: [{ path: "/p/extension/plpgsql.control", bytes: 20, sha256: "a".repeat(64) }],
      scripts: [{ path: "/p/extension/plpgsql--1.0.sql", bytes: 21, sha256: "b".repeat(64) }],
      libraries: [{ path: "/p/lib/plpgsql.so", bytes: 22, sha256: "c".repeat(64) }],
    })).toBe(after);
    expect(() => extensionMembersReceiptSha256({ ...base, extension_members: [{ ...base.extension_members[0], catalog: "pg_unreviewed" }] }, "plpgsql"))
      .toThrow(/unhandled member catalog/);
  });

  it("binds the forwarded backend CIDR/port separately from the loopback client tuple and checks both roles", () => {
    const row = {
      database_oid: "70001",
      database_name: TARGET.database,
      database_owner: TARGET.role,
      current_role: TARGET.role,
      session_user: TARGET.role,
      server_address: "172.17.0.2/32",
      server_port: 5432,
      server_version_num: 180000,
      server_version: "18.0",
      postmaster_start: "2026-10-29T12:00:00.000000Z",
      system_identifier: "7341182650131166721",
    };
    expect(() => assertExactTargetIdentity(row, grant)).not.toThrow();
    expect(() => assertExactTargetIdentity({ ...row, session_user: "other_role" }, grant)).toThrow(/session_user/);
    expect(() => assertExactTargetIdentity({ ...row, server_port: TARGET.port }, grant)).toThrow(/server_port/);
  });

  it("cancels the original pending operation and preserves its late rejection", async () => {
    const lateFailure = Object.assign(new Error("late query rejection"), {
      code: "57014",
    });
    let rejectOriginal!: (error: unknown) => void;
    let cancelCalls = 0;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectOriginal = reject;
    });
    const operation = Object.assign(pending, {
      cancel: () => {
        cancelCalls += 1;
        setTimeout(() => rejectOriginal(lateFailure), 2);
        return Promise.resolve();
      },
    }) as OperationHandle<never>;

    let observed: DeadlineExceededError | undefined;
    try {
      await awaitWithCancellation(
        operation,
        8,
        "portable-late-error",
        undefined,
        Date.now,
      );
    } catch (error) {
      observed = error as DeadlineExceededError;
    }

    expect(cancelCalls).toBe(1);
    expect(observed).toBeInstanceOf(DeadlineExceededError);
    expect(observed?.stage).toBe("portable-late-error");
    expect(observed?.outcome).toBe("rejected");
    expect(observed?.lateError).toBe(lateFailure);
    expect(
      (observed as DeadlineExceededError & { cancelAcknowledged?: boolean })
        .cancelAcknowledged,
    ).toBe(true);
  });

  it("holds when cancellation resolves the query late instead of treating it as success", async () => {
    let resolveOriginal!: (value: string) => void;
    let cancelCalls = 0;
    const pending = new Promise<string>((resolve) => {
      resolveOriginal = resolve;
    });
    const operation = Object.assign(pending, {
      cancel: () => {
        cancelCalls += 1;
        setTimeout(() => resolveOriginal("late success"), 2);
      },
    }) as OperationHandle<string>;
    let observed: DeadlineExceededError | undefined;
    try {
      await awaitWithCancellation(operation, 8, "portable-late-resolution");
    } catch (error) {
      observed = error as DeadlineExceededError;
    }
    expect(cancelCalls).toBe(1);
    expect(observed?.outcome).toBe("resolved");
    expect(observed?.message).toContain("original operation resolved");
    expect(
      (observed as DeadlineExceededError & { cancelAcknowledged?: boolean })
        .cancelAcknowledged,
    ).toBe(false);
  });

  it("generates and round-trips only the fixed local database tuple", () => {
    const url = fixtureDatabaseUrl(grant, "local:test/secret");
    expect(url).toContain(
      "127.0.0.1:55432/slowlane_test_mvp_pilot_fresh_20261029",
    );
    assertFixtureDatabaseUrl(url, grant, "local:test/secret");
    expect(() =>
      assertFixtureDatabaseUrl(
        "postgresql://slowlane_test@db.example/slowlane",
        grant,
      ),
    ).toThrow(/canonical generated local fixture URL/);
  });

  it("validates the exact empty public/plpgsql baseline and rejects wrong owners or custom types", () => {
    const empty = Object.fromEntries(
      CATALOG_CATEGORIES.map((name) => [name, [] as unknown[]]),
    );
    empty.schemas = [{ name: "public", owner: "slowlane_test" }];
    empty.extensions = [
      {
        name: "plpgsql",
        version: "1.0",
        owner: "slowlane_test",
        schema: "pg_catalog",
      },
    ];
    empty.application_tables = [{ table_count: 0 }];
    expect(
      validateFreshBaseline(empty, {
        version: "1.0",
        owner: "slowlane_test",
        schema: "pg_catalog",
      }).applicationTableCount,
    ).toBe(0);
    const existingExtension = empty.extensions?.[0];
    if (!existingExtension) throw new Error("baseline fixture lacks its plpgsql extension row");
    expect(() =>
      validateFreshBaseline(
        {
          ...empty,
          extensions: [{ ...existingExtension, owner: "wrong_owner" }],
        },
        { version: "1.0", owner: "slowlane_test", schema: "pg_catalog" },
      ),
    ).toThrow(/baseline differs/);
    expect(() =>
      validateFreshBaseline(
        { ...empty, types_and_enums: [{ name: "unexpected_domain" }] },
        { version: "1.0", owner: "slowlane_test", schema: "pg_catalog" },
      ),
    ).toThrow(/baseline differs/);
  });

  it("bounds cancellation acknowledgement and drains the original late rejection", async () => {
    let rejectOriginal!: (error: unknown) => void;
    const original = new Promise<never>((_resolve, reject) => {
      rejectOriginal = reject;
    });
    const operation = Object.assign(original, {
      cancel: () => new Promise<void>(() => {}),
    }) as OperationHandle<never>;
    const started = Date.now();
    let observed: DeadlineExceededError | undefined;
    try {
      await awaitWithCancellation(
        operation,
        5,
        "portable-unbounded-cancel",
        undefined,
        Date.now,
        () => Date.now() + 30,
      );
    } catch (error) {
      observed = error as DeadlineExceededError;
    }
    expect(observed?.outcome).toBe("still-pending");
    expect(observed?.cancelAcknowledged).toBe(false);
    expect(Date.now() - started).toBeLessThan(250);
    rejectOriginal(new Error("late original rejection"));
  });

  it("rejects inherited production or provider database configuration", () => {
    expect(() =>
      assertAllowedEnvironment({ HOME: "/actual/home" }, ["HOME"]),
    ).not.toThrow();
    expect(() =>
      assertAllowedEnvironment(
        { HOME: "/actual/home", DATABASE_URL: "postgres://example" },
        ["HOME", "DATABASE_URL"],
      ),
    ).toThrow(/forbidden/);
    expect(() =>
      assertAllowedEnvironment({ HOME: "/actual/home", PGHOST: "localhost" }, [
        "HOME",
        "PGHOST",
      ]),
    ).toThrow(/forbidden/);
  });

  it("accepts the Root-captured positive Vitest worker ID instead of assuming worker one", () => {
    expect(() => assertAllowedEnvironment({
      HOME: "/actual/home", PATH: "/usr/bin", NODE_ENV: "test", VITEST: "true",
      VITEST_POOL_ID: "4", VITEST_WORKER_ID: "7",
    }, ["HOME", "PATH", "NODE_ENV", "VITEST", "VITEST_POOL_ID", "VITEST_WORKER_ID"])).not.toThrow();
  });
});
