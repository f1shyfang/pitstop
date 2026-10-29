import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, readlink, readdir, realpath, stat } from "node:fs/promises";
import { builtinModules, createRequire } from "node:module";
import { isIP } from "node:net";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { CATALOG_CATEGORIES, validateFreshBaseline } from "./mvp-pilot-test-catalog";

export const PLAN_SHA256 =
  "ce27803555a95affeaf13cd3a4e4b88f7fb5b5f2b2ad976fdd90b5ebde10fd26";
export const PLAN_COMMIT = "92cc9c13f683d7095a3df1dabb68b1be5f40bab8";
export const SOURCE_BASE_COMMIT = "3e315a53d65dcd17addef5d2551b5226a2949881";
export const TARGET = Object.freeze({
  host: "127.0.0.1",
  port: 55432,
  database: "slowlane_test_mvp_pilot_fresh_20261029",
  role: "slowlane_test",
});

export const CANONICAL_SQL = Object.freeze([
  [
    "0000_create_users.sql",
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  ],
  [
    "0001_sudden_salo.sql",
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  ],
  [
    "0002_identity_foundation.sql",
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  ],
  [
    "0003_brand.sql",
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  ],
  [
    "0004_intelligence.sql",
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  ],
  [
    "0005_planning.sql",
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  ],
  [
    "0006_creative.sql",
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  ],
  [
    "0007_publishing.sql",
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
  ],
  [
    "0008_advertising.sql",
    "2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4",
  ],
  [
    "0009_performance.sql",
    "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
  ],
  [
    "0010_billing.sql",
    "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
  ],
  [
    "0011_provisioning.sql",
    "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
  ],
  [
    "0012_billing_resource_allocation_workspace_id_unique.sql",
    "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de",
  ],
] as const);
const LEGACY_FINANCIAL_TABLES = Object.freeze([
  "billing_accounts",
  "billing_adjustments",
  "billing_allocations",
  "billing_catalog_versions",
  "billing_checkout_intents",
  "billing_credit_lots",
  "billing_feedback",
  "billing_ledger",
  "billing_media_quota_deletions",
  "billing_media_quota_reservations",
  "billing_occupancy",
  "billing_operations",
  "billing_provider_inbox",
  "billing_provider_outbox",
  "billing_provider_reconciliation_leases",
  "billing_purchase_effects",
  "billing_purchase_payments",
  "billing_quotes",
  "billing_referral_attributions",
  "billing_referral_codes",
  "billing_referral_commissions",
  "billing_resource_allocations",
  "billing_subscription_grant_schedules",
  "billing_subscriptions",
  "billing_usage_buckets",
  "billing_workspace_links",
] as const);

export const INHERITED_METADATA = Object.freeze([
  [
    "meta/0000_snapshot.json",
    "1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb",
  ],
  [
    "meta/0001_snapshot.json",
    "b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602",
  ],
  [
    "meta/0002_snapshot.json",
    "ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e",
  ],
  [
    "meta/_journal.json",
    "a497cd30c33f01914c9e5e87e483cb6e6833a0c0888012f2c7a7cf22d8d90a1b",
  ],
] as const);

const supportPaths = [
  "apps/web/scripts/recovery/mvp-pilot-test-authority.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-catalog.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.test.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts",
  "apps/web/scripts/recovery/mvp-pilot-test-native-guard.test.ts",
  "apps/web/scripts/recovery/vitest.mvp-pilot-native.config.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-schema.sql",
  "apps/web/src/modules/billing/infrastructure/pilot-schema.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-repository.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-runtime.ts",
  "apps/web/src/modules/billing/infrastructure/pilot-runtime.test.ts",
  "apps/web/src/modules/billing/infrastructure/pilot.postgres.integration.test.ts",
  "apps/web/src/modules/billing/application/pilot-service.ts",
  "apps/web/src/modules/billing/application/pilot-enrollment-lock.ts",
  "apps/web/src/modules/billing/application/pilot-ports.ts",
  "apps/web/src/modules/billing/presentation/pilot-summary.ts",
  "apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/route.ts",
  "apps/web/src/lib/db/schema.ts",
  "apps/web/src/lib/db/index.ts",
  "apps/web/src/lib/audit.ts",
  "apps/web/package.json",
  "package.json",
  "pnpm-lock.yaml",
  "apps/web/src/modules/users/infrastructure/schema.ts",
  "apps/web/src/modules/identity/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/media-schema.ts",
  "apps/web/src/modules/intelligence/infrastructure/schema.ts",
  "apps/web/src/modules/planning/infrastructure/schema.ts",
  "apps/web/src/modules/creative/infrastructure/schema.ts",
  "apps/web/src/modules/publishing/infrastructure/schema.ts",
  "apps/web/src/modules/advertising/infrastructure/schema.ts",
  "apps/web/src/modules/performance/infrastructure/schema.ts",
  "apps/web/src/modules/provisioning/infrastructure/schema.ts",
] as const;
const b2Paths = [
  "apps/web/src/modules/identity/application/core.ts",
  "apps/web/src/modules/identity/application/pilot-enrollment.ts",
  "apps/web/src/app/api/billing/workspaces/[workspaceId]/pilot/enroll/route.ts",
  "apps/web/src/modules/identity/application/pilot-enrollment.postgres.integration.test.ts",
] as const;
const readOnlyClosurePaths = [
  "apps/web/src/lib/api/contracts.ts",
  "apps/web/src/lib/api/errors.ts",
  "apps/web/src/lib/auth/actor.ts",
  "apps/web/src/lib/auth/workspace.ts",
  "apps/web/src/lib/jobs/service.ts",
  "apps/web/src/modules/billing/domain/pilot-accounting.ts",
  "apps/web/src/modules/billing/domain/pilot-policy.ts",
  "apps/web/src/modules/identity/domain/ids.ts",
  "packages/env/src/server-env.ts",
  "packages/env/package.json",
] as const;
const APPROVED_WORKSPACE_PACKAGE_ROOTS = Object.freeze(["packages/env"] as const);

const canonicalPaths = CANONICAL_SQL.map(
  ([name]) => `apps/web/drizzle/${name}`,
);
const metadataPaths = INHERITED_METADATA.map(
  ([name]) => `apps/web/drizzle/${name}`,
);
const modelPaths = [
  "apps/web/src/modules/users/infrastructure/schema.ts",
  "apps/web/src/modules/identity/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/schema.ts",
  "apps/web/src/modules/brand/infrastructure/media-schema.ts",
  "apps/web/src/modules/intelligence/infrastructure/schema.ts",
  "apps/web/src/modules/planning/infrastructure/schema.ts",
  "apps/web/src/modules/creative/infrastructure/schema.ts",
  "apps/web/src/modules/publishing/infrastructure/schema.ts",
  "apps/web/src/modules/advertising/infrastructure/schema.ts",
  "apps/web/src/modules/performance/infrastructure/schema.ts",
  "apps/web/src/modules/billing/infrastructure/schema.ts",
  "apps/web/src/modules/provisioning/infrastructure/schema.ts",
] as const;
export const ALLOWED_SOURCE_PATHS = Object.freeze(
  [
    ...new Set([
      ...canonicalPaths,
      ...metadataPaths,
      ...modelPaths,
      ...supportPaths,
      ...b2Paths,
      ...readOnlyClosurePaths,
    ]),
  ].sort(),
);
export const PURPOSES = Object.freeze([
  "mvp-pilot-test-bootstrap",
  "mvp-pilot-native-b1",
  "mvp-pilot-native-b2",
] as const);
export type Purpose = (typeof PURPOSES)[number];

const RATIFIED_SHAPE_V2: unknown = {
  version: 2,
  purpose: "<one of three ratified purposes>",
  runId: "<pilot-[a-z0-9][a-z0-9-]{0,47}>",
  plan: {
    commit: "92cc9c13f683d7095a3df1dabb68b1be5f40bab8",
    sha256: "ce27803555a95affeaf13cd3a4e4b88f7fb5b5f2b2ad976fdd90b5ebde10fd26",
  },
  source: {
    commit: "<Root-reviewed exact40hex>",
    gitTree: "<exact40hex>",
    manifestSha256: "<canonical manifest64hex>",
    schemaManifestSha256: "<canonical SQL/additive model pin submanifest64hex>",
    inputInventory: {
      version: 1,
      trackedSourceSha256: "<C2 tracked input64hex>",
      lockSha256: "<exact tracked lockfile64hex>",
      packageManifestSetSha256: "<sorted tracked package manifest set64hex>",
      resolvedDependencyRootsSha256: "<sorted package/.bin referent roots64hex>",
      sha256: "<canonical input inventory64hex>",
    },
    files: [
      {
        path: "<absolute or root-relative path as specified>",
        realPath: "<Root-observed absolute realpath>",
        kind: "file",
        bytes: "<nonnegative integer>",
        sha256: "<64 lowercase hex>",
      },
    ],
    importClosure: {
      entrypoints: ["<Root-reviewed finite source/config/test/loader entries>"],
      edges: [],
      members: [
        {
          path: "<absolute or root-relative path as specified>",
          realPath: "<Root-observed absolute realpath>",
          kind: "file",
          bytes: "<nonnegative integer>",
          sha256: "<64 lowercase hex>",
        },
      ],
      links: [
        {
          path: "<Root-observed absolute link path>",
          realPath: "<Root-observed absolute target>",
          kind: "symlink",
          targetText: "<exact readlink bytes encoded as UTF-8>",
          bytes: "<link target text byte count>",
          sha256: "<SHA256 of exact target text>",
        },
      ],
    },
    dependencyClosure: {
      roots: ["<exact node_modules roots plus the pinned packages/env workspace root>"],
      resolvedRoots: [
        {
          path: "<absolute package referent or exact .bin entry>",
          sha256: "<C2 referent-tree64hex>",
        },
      ],
      members: [
        {
          path: "<absolute or root-relative path as specified>",
          realPath: "<Root-observed absolute realpath>",
          kind: "file",
          bytes: "<nonnegative integer>",
          sha256: "<64 lowercase hex>",
        },
      ],
      links: [
        {
          path: "<Root-observed absolute link path>",
          realPath: "<Root-observed absolute target>",
          kind: "symlink",
          targetText: "<exact readlink bytes encoded as UTF-8>",
          bytes: "<link target text byte count>",
          sha256: "<SHA256 of exact target text>",
        },
      ],
      packageManifests: [
        {
          name: "<package name incl postgres/drizzle-orm/vitest/typescript/tsx if loaded>",
          version: "<actual version>",
          manifestPath: "<pinned member path>",
          manifestSha256: "<64hex>",
          referentTreeSha256: "<exact full package referent-tree64hex>",
          entrypoints: ["<actual resolved pinned entries>"],
        },
      ],
    },
    tools: {
      node: {
        path: "/workspace/slowlane-toolchain/node_modules/.bin/node",
        realPath: "<actual>",
        version: "<actual>",
        bytes: "<integer>",
        sha256: "<64hex>",
      },
      pnpm: {
        path: "<actual reviewed tool entry; NOT executed by fixture>",
        realPath: "<actual>",
        version: "<actual>",
        bytes: "<integer>",
        sha256: "<64hex>",
      },
      git: {
        path: "<absolute exact git executable>",
        realPath: "<Root-observed absolute realpath>",
        version: "<actual exact git version>",
        bytes: "<integer>",
        sha256: "<64hex>",
      },
      loaders: [
        {
          path: "<absolute or root-relative path as specified>",
          realPath: "<Root-observed absolute realpath>",
          kind: "file",
          bytes: "<nonnegative integer>",
          sha256: "<64 lowercase hex>",
        },
      ],
    },
  },
  host: {
    rootAttestation: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
    container: {
      id: "<full64hex; not5902 prefix>",
      imageDigest: "<sha256 digest with exactly 64 lowercase hex characters>",
      runtimeExecutable: {
        path: "<absolute or root-relative path as specified>",
        realPath: "<Root-observed absolute realpath>",
        kind: "file",
        bytes: "<nonnegative integer>",
        sha256: "<64 lowercase hex>",
      },
      inspectSha256: "<sanitized immutable inspection64hex>",
    },
    postgres: {
      serverExecutable: {
        path: "<absolute or root-relative path as specified>",
        realPath: "<Root-observed absolute realpath>",
        kind: "file",
        bytes: "<nonnegative integer>",
        sha256: "<64 lowercase hex>",
      },
      version: "<actual full version>",
      systemIdentifier: "<actual positive decimal string>",
      sharedLibraries: [
        {
          path: "<absolute or root-relative path as specified>",
          realPath: "<Root-observed absolute realpath>",
          kind: "file",
          bytes: "<nonnegative integer>",
          sha256: "<64 lowercase hex>",
        },
      ],
      extensionFiles: [
        {
          extension: "<plpgsql|pgcrypto>",
          control: [
            {
              path: "<absolute or root-relative path as specified>",
              realPath: "<Root-observed absolute realpath>",
              kind: "file",
              bytes: "<nonnegative integer>",
              sha256: "<64 lowercase hex>",
            },
          ],
          scripts: [
            {
              path: "<absolute or root-relative path as specified>",
              realPath: "<Root-observed absolute realpath>",
              kind: "file",
              bytes: "<nonnegative integer>",
              sha256: "<64 lowercase hex>",
            },
          ],
          libraries: [
            {
              path: "<absolute or root-relative path as specified>",
              realPath: "<Root-observed absolute realpath>",
              kind: "file",
              bytes: "<nonnegative integer>",
              sha256: "<64 lowercase hex>",
            },
          ],
        },
      ],
    },
    authentication: {
      method: "<Root-observed fixed local auth method>",
      hbaRuleSha256: "<actual matched rule64hex>",
      passwordInput: "<PGPASSWORD|required-none-approved>",
    },
    roleReview: {
      role: "slowlane_test",
      oid: "<positive decimal>",
      attributes: {
        superuser: "<boolean>",
        inherit: "<boolean>",
        createRole: "<boolean>",
        createDatabase: "<boolean>",
        canLogin: "<boolean>",
        replication: "<boolean>",
        bypassRls: "<boolean>",
      },
      memberships: [
        {
          role: "<reviewed exact name>",
          adminOption: "<boolean>",
          inheritOption: "<boolean>",
          setOption: "<boolean>",
        },
      ],
      settings: ["<exact sorted settings>"],
      databasePrivileges: ["<exact sorted effective privileges>"],
      schemaPrivileges: [
        { schema: "<actual>", privileges: ["<exact sorted values>"] },
      ],
      reviewReceiptSha256: "<Root acceptance64hex>",
    },
  },
  target: {
    client: {
      host: "127.0.0.1",
      port: 55432,
      database: "slowlane_test_mvp_pilot_fresh_20261029",
      role: "slowlane_test",
      ssl: false,
      prepare: false,
    },
    observed: {
      databaseOid:
        "<new positive decimal; no value before Root creates target>",
      databaseOwner: "slowlane_test",
      currentUser: "slowlane_test",
      sessionUser: "slowlane_test",
      serverAddressRaw:
        "<Root raw server CIDR; current host reportedly172.17.0.2/32>",
      serverPort: "<Root actual backend port; current host reportedly5432>",
      serverVersionNum: "<actual integer>",
      postmasterStart: "<exact Root raw microsecond UTC value>",
      systemIdentifier: "<same actual cluster ID as host.postgres>",
    },
    extensionsBefore: [
      {
        name: "<plpgsql for bootstrap; exact approved predecessor set for B1/B2>",
        version: "<actual>",
        owner: "<actual>",
        schema: "<actual>",
        membersReceiptSha256: "<catalog/member64hex>",
      },
    ],
    extensionsAfter: [
      {
        name: "<plpgsql or pgcrypto>",
        version: "<approved actual>",
        owner: "<approved actual>",
        schema: "<approved actual>",
        definitionManifestSha256:
          "<Root-reviewed expected extension object signatures/definitions/control-script profile64hex; no guessed future OIDs>",
      },
    ],
  },
  predecessor: {
    kind: "<fresh-empty|structural-ratified|b1-ratified>",
    phase: "<root-target-baseline|bootstrap-structural|native-b1>",
    runId: "<predecessor immutable runId>",
    receipt: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
    catalogIndex: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
    dataImages: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
    pidInventory: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
    rootDecision: {
      path: "<private immutable regular-file path>",
      bytes: "<integer>",
      sha256: "<64hex>",
      sourceCommit: "<40hex>",
      manifestSha256: "<64hex>",
      schemaManifestSha256: "<64hex>",
    },
  },
  runner: {
    phase: "<bootstrap|native-b1|native-b2>",
    cwd: "<exact canonical checkout/apps/web>",
    nodeArgv: ["<exact argv before main script>"],
    mainArgv: [
      "<exact executable script/loader/config/filter/arguments; no shell>",
    ],
    testFiles: ["<empty for bootstrap; exact single B1 or B2 native file>"],
    worker: {
      entrypoint: "<null for bootstrap; actual pinned worker member>",
      argv: ["<actual captured worker argv>"],
      idFormat: "<null for bootstrap; positive-safe-decimal native>",
      execArgv: [
        "<actual captured worker process.execArgv; pinned loader/conditions only>",
      ],
    },
    environment: {
      inheritedNames: [
        "HOME",
        "PATH",
        "<PGPASSWORD only if approved method requires>",
        "<MVP_PILOT_TEST_GRANT_FILE native only>",
      ],
      actualHome: "<actual retained HOME>",
      runnerInjected: [
        {
          name: "<NODE_ENV|VITEST|VITEST_POOL_ID|VITEST_WORKER_ID>",
          value: "<actual fixed observed string>",
        },
      ],
      derived: [
        {
          name: "<DATABASE_URL native only; APP_ORIGIN B2 only if required>",
          derivation:
            "<exact-reviewed-local-tuple+PGPASSWORD|Root-fixed-fixture-origin>",
          value:
            "<null for secret-bearing DATABASE_URL; actual nonsecret origin otherwise>",
        },
      ],
    },
    connections: {
      applicationNamePrefix: "<purpose+runId fixed nonsecret prefix>",
      poolMax: "<1bootstrap or5native>",
      observerMax: 1,
      totalSessionMax: "<2bootstrap or6native>",
      ownedPidPolicy:
        "<bootstrap-stablePID+observer|native-owned-poolPIDs+single-observer>",
      unexpectedSessionAction: "HOLD-preserve-no-terminate",
    },
  },
  budgets: {
    workMs: "<600000bootstrap|300000native>",
    connectMs: 10000,
    lockMs: "<3000bootstrap|5000native>",
    statementMs: "<90000bootstrap|10000native>",
    captureMs: 30000,
    artifactMs: 10000,
    assertionMs: "<nullbootstrap|15000native>",
    contentionMs: "<nullbootstrap|45000native>",
    progressMs: 30000,
    cleanupMs: 20000,
  },
  sqlScope: {
    canonicalFiles: [
      {
        ordinal: "<0..12>",
        path: "<exact ratified canonical SQL>",
        bytes: "<actual integer>",
        sha256: "<ratified64hex>",
      },
    ],
    additiveDdl: {
      path: "apps/web/src/modules/billing/infrastructure/pilot-schema.sql",
      bytes: "<actual integer>",
      sha256: "<SOURCE-PASS64hex>",
    },
    commands: [
      {
        id: "<fixed BEGIN/COMMIT/ROLLBACK/identity/PID/session/catalog command ID>",
        sqlSha256: "<exact whole SQL bytes64hex>",
        sourcePath: "<pinned collector/support member>",
        allowedPhases: ["<purpose phases>"],
        parameterContractSha256:
          "<finite source-defined parameter type/bounds64hex>",
      },
    ],
    semanticProbes: [
      {
        id: "<nativeB1 only source-enumerated probe>",
        sourcePath: "<pinned native file>",
        sqlSha256: "<exact64hex>",
        rollbackRequired: true,
      },
    ],
    tableDispositions: {
      version: 1,
      tableUniverseSha256: "<accepted complete table universe64hex>",
      profileSha256: "<canonical complete disposition profile64hex>",
      tables: [
        {
          schema: "<exact accepted schema>",
          name: "<exact accepted table>",
          mode: "<exact|preserve-predecessor|review-mutations>",
          operations: [
            {
              role: "<application|fixture-setup>",
              operationId: "<Root-approved source operation>",
              sourcePath: "<pinned application entrypoint>",
              export: "<exact source export>",
              fixtureIdsReceiptSha256: "<exact fixture identity receipt64hex>",
              verbs: ["<insert|update|delete>"],
            },
          ],
        },
      ],
    },
    savepointRoster: [
      {
        operationId: "<Root-approved source operation>",
        sourcePath: "<pinned actual native entrypoint>",
        export: "<exact source export>",
        ordinals: ["<source-derived nonnegative driver ordinal>"],
      },
    ],
    applicationEntrypoints: [
      {
        sourcePath: "<pinned actual native runtime/route path>",
        export: "<actual export>",
        allowedOperationIds: ["<source-defined bounded operations>"],
        fixtureIdsReceiptSha256:
          "<finite synthetic actor/workspace/resource identities64hex>",
      },
    ],
  },
  artifacts: {
    authorityPath: "<root>/.work/mvp-pilot-test/authority/<grantRunId>.json",
    runDirectory: "<root>/.work/mvp-pilot-test/<runId>",
    formatVersion: 1,
    parentMode: "0700",
    fileMode: "0600",
    createExclusive: true,
    noSymlinkComponents: true,
    existingRunAction: "HOLD-without-writing-existing-directory",
    failureAction: "preserve-target-and-prefixes-no-resume",
    terminalState:
      "<awaiting-structural-review|awaiting-B1-review|awaiting-B2-review>",
  },
  issuedAt: "<Root actual UTC timestamp>",
  expiresAt: "<Root finite UTC expiry>",
  cleanupExpiresAt: "<Root finite cleanup expiry <=expiresAt+20s>",
};

export type FilePin = { path: string; bytes: number; sha256: string };
export type Ref = Readonly<{ path: string; bytes: number; sha256: string }>;
export type RuntimeManifest = {
  nodeVersion: string;
  nodeBinarySha256: string;
  postgresVersion: string;
  vitestVersion: string;
  pnpmVersion: string;
  cwd: "apps/web";
  argv: string[];
  environmentNames: string[];
};
export type SourceManifest = Record<string, unknown> & {
  sourceCommit: string;
  manifestSha256: string;
  schemaManifestSha256: string;
  files: Array<FilePin & { realPath: string }>;
  runtime: RuntimeManifest;
  authority: Record<string, unknown>;
};

export type FixtureTarget = {
  host: string;
  port: number;
  database: string;
  role: string;
  owner: string;
  expectedOid: string;
  currentUser: string;
  sessionUser: string;
  serverVersionNum: number;
  serverVersion: string;
  observedServerAddress: string;
  observedServerPort: number;
  postmasterStart: string;
  systemIdentifier: string;
  extensionsBefore: Array<Record<string, unknown>>;
  extensionsAfter: Array<Record<string, unknown>>;
  pgcryptoVersion: string;
  pgcryptoOwner: string;
  pgcryptoSchema: string;
  plpgsqlVersion: string;
  plpgsqlOwner: string;
  plpgsqlSchema: string;
};

export type FixtureGrant = {
  version: 2;
  purpose: Purpose;
  authority: NativeGrantAuthority;
  planSha256: string;
  planCommit: string;
  sourceCommit: string;
  manifestSha256: string;
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  target: FixtureTarget;
  sourceManifest: SourceManifest;
};

export type WorkerIds = Readonly<{ poolId: string; workerId: string }>;
export type NativeProcessProfile = Readonly<{
  capturedAt: string;
  bootId: string;
  pid: number;
  parentPid: number;
  startTicks: string;
  executable: Readonly<FilePin>;
  cwd: string;
  argv: readonly string[];
  execArgv: readonly string[];
  workerIds: WorkerIds;
}>;
export type SourceIdentity = Readonly<{
  commit: string;
  manifestSha256: string;
  schemaManifestSha256: string;
}>;
export type ExternalProcess = Readonly<{
  identity: string;
  role: "launcher" | "worker" | "ancestor";
  observedAt: string;
  bootId: string;
  pid: number;
  parentPid: number;
  startTicks: string;
  executable: FilePin;
  cwd: string;
  commandLine: readonly string[];
  workerIds: WorkerIds | null;
}>;
export type InputObservation = Readonly<{
  trackedSourceSha256: string;
  lockSha256: string;
  packageManifestSetSha256: string;
  resolvedDependencyRootsSha256: string;
  inputInventorySha256: string;
  toolPinsSha256: string;
}>;
export type ExecutionObservation = Readonly<{
  version: 1;
  kind: "mvp-pilot-root-execution-observation";
  purpose: "mvp-pilot-native-b1";
  runId: string;
  authority: Ref;
  invocation: Ref;
  source: SourceIdentity;
  inputsBefore: InputObservation;
  inputsAfter: InputObservation;
  launch: Readonly<{ cwd: string; nodePath: string; nodeArgv: readonly string[]; mainArgv: readonly string[] }>;
  processes: readonly ExternalProcess[];
  guardReports: readonly Ref[];
  coverage: Readonly<{
    launcherIdentity: string;
    requiredWorkerIdentities: readonly string[];
    observedWorkerIdentities: readonly string[];
    parentChains: readonly { workerIdentity: string; chain: readonly string[] }[];
    complete: boolean;
    gaps: readonly { stage: "launch" | "worker" | "parent" | "shutdown"; reason: "missed-worker" | "missing-parent" | "pid-reuse" | "sampling-gap" | "identity-mismatch" }[];
  }>;
  startedAt: string;
  endedAt: string;
  exitCode: number | null;
  timedOut: boolean;
  log: Ref;
  results: Ref;
}>;
export type RootAcceptanceBundle = Readonly<{
  version: 1;
  kind: "mvp-pilot-root-predecessor-acceptance";
  acceptedScope: "fresh-empty" | "structural-ratified" | "b1-ratified";
  forPurpose: Purpose;
  predecessor: Readonly<Record<string, unknown>>;
  currentCapture: Readonly<Record<string, unknown>>;
  currentSource: SourceIdentity;
  compatibility: Readonly<Record<string, unknown>>;
  decision: Readonly<Record<string, unknown>>;
  executionObservation: Ref | null;
}>;

export type NativePurpose = "mvp-pilot-native-b1" | "mvp-pilot-native-b2";
export type NativeFixtureBinding = Readonly<{
  sourceCommit: string;
  testFile: string;
  workerProfile: Readonly<{
    entrypoint: string;
    argv: readonly string[];
    execArgv: readonly string[];
    idFormat: "positive-safe-decimal";
  }>;
  requiredCaseIds: readonly string[];
  guardReportCount: number;
  allowedOperationIds: readonly string[];
  allowedProbeIds: readonly string[];
  allowedCommandIds: readonly string[];
  expectedRejectedProbeIds: readonly string[];
}>;
// These phases have no independently reviewed source-bound profile/roster yet.
// Root must add a pinned binding in a separately reviewed source change before
// either native purpose can parse authority or accept a prior execution.
const NATIVE_FIXTURE_BINDINGS: Readonly<Record<NativePurpose, NativeFixtureBinding | null>> = Object.freeze({
  "mvp-pilot-native-b1": null,
  "mvp-pilot-native-b2": null,
});

function requireNativeFixtureBinding(purpose: NativePurpose): NativeFixtureBinding {
  const binding = NATIVE_FIXTURE_BINDINGS[purpose];
  if (!binding)
    throw new AuthorityError(`${purpose} is held: no independently reviewed source-bound fixture profile, case roster, or guard-report roster is registered`);
  return binding;
}

export type NativeTableOperation = Readonly<{
  role: "application" | "fixture-setup";
  operationId: string;
  sourcePath: string;
  export: string;
  fixtureIdsReceiptSha256: string;
  verbs: readonly ("insert" | "update" | "delete")[];
}>;
export type NativeTableDisposition = Readonly<{
  schema: string;
  name: string;
  mode: "exact" | "preserve-predecessor" | "review-mutations";
  operations: readonly NativeTableOperation[];
}>;
export type NativeTableDispositions = Readonly<{
  version: 1;
  tableUniverseSha256: string;
  profileSha256: string;
  tables: readonly NativeTableDisposition[];
}>;
export type NativeSqlCommand = Readonly<{
  id: string;
  sqlSha256: string;
  sourcePath: string;
  allowedPhases: readonly string[];
  parameterContractSha256: string;
}>;
export type NativeApplicationEntrypoint = Readonly<{
  sourcePath: string;
  export: string;
  allowedOperationIds: readonly string[];
  fixtureIdsReceiptSha256: string;
}>;
export type NativeSqlScope = Readonly<Record<string, unknown>> & {
  commands: readonly NativeSqlCommand[];
  tableDispositions: NativeTableDispositions;
  savepointRoster: readonly NativeSavepointBinding[];
  applicationEntrypoints: readonly NativeApplicationEntrypoint[];
};
export type NativeGrantAuthority = Readonly<Record<string, unknown>> & {
  purpose: Purpose;
  runId: string;
  sqlScope: NativeSqlScope;
};
export type DeepReadonly<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly DeepReadonly<U>[]
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

declare const verifiedNativeContextBrand: unique symbol;
export type VerifiedNativeContext = { readonly [verifiedNativeContextBrand]: true };
export type NativeFacts = Readonly<{
  purpose: NativePurpose;
  runId: string;
  canonicalRoot: string;
  grant: DeepReadonly<FixtureGrant>;
  acceptedPredecessor: DeepReadonly<Record<string, unknown>>;
  processProfile: DeepReadonly<NativeProcessProfile>;
}>;

type NativeContextEntry = {
  facts: NativeFacts;
  issuedAt: number;
  expiresAt: number;
  cleanupExpiresAt: number;
};
const verifiedNativeContexts = new WeakMap<object, NativeContextEntry>();

export const BOOTSTRAP_BUDGETS = Object.freeze({
  totalMs: 600_000,
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 90_000,
  captureMs: 30_000,
  artifactMs: 10_000,
  cleanupMs: 20_000,
});
export const NATIVE_BUDGETS = Object.freeze({
  totalMs: 300_000,
  connectMs: 10_000,
  lockMs: 5_000,
  statementMs: 10_000,
  assertionMs: 15_000,
  contentionMs: 45_000,
  cleanupMs: 20_000,
});
export const NATIVE_CONNECTION_CAP = 6;
export const NATIVE_POOL_MAX = 5;
export const NATIVE_OBSERVER_CONNECTIONS = 1;
export const ALLOWED_ENVIRONMENT_NAMES = Object.freeze([
  "HOME",
  "PATH",
  "PGPASSWORD",
  "MVP_PILOT_TEST_GRANT_FILE",
  "NODE_ENV",
  "VITEST",
  "VITEST_POOL_ID",
  "VITEST_WORKER_ID",
] as const);

export class AuthorityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorityError";
  }
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashSourceManifest(manifest: SourceManifest): string {
  return digestWithout(manifest, "manifestSha256");
}

export function hashSchemaPinSubmanifest(files: Array<Record<string, unknown>>): string {
  return sha256(stableJson(requiredSchemaPins(files)));
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  label: string,
) {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (
    keys.length !== wanted.length ||
    keys.some((key, i) => key !== wanted[i])
  ) {
    throw new AuthorityError(`${label} has unknown or missing fields`);
  }
}

export const AUTHORITY_CONTRACT_SHA256 =
  "00b72876d6ebcf60815d2b08023e5b076c2141354a21e087afc6a7796456f2c5";

function shapeLeaf(value: unknown, marker: string, path: string): void {
  if (!marker.startsWith("<") || !marker.endsWith(">")) {
    if (value !== marker)
      throw new AuthorityError(`${path} differs from the ratified constant`);
    return;
  }
  if (typeof value === "string" && value.startsWith("<"))
    throw new AuthorityError(`${path} still contains a contract placeholder`);
  const field = path.replace(/\[\d+\]/g, "[]");
  if (field.endsWith(".bytes")) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new AuthorityError(`${path} must be a nonnegative byte count`);
    return;
  }
  if (field === "sqlScope.canonicalFiles[].ordinal") {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 12)
      throw new AuthorityError(`${path} must be a canonical ordinal from 0 through 12`);
    return;
  }
  if (field === "sqlScope.savepointRoster[].ordinals[]") {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0))
      throw new AuthorityError(`${path} must be a source-derived nonnegative savepoint ordinal`);
    return;
  }
  if (["target.observed.serverVersionNum", "target.observed.serverPort", "runner.connections.poolMax", "runner.connections.observerMax", "runner.connections.totalSessionMax", "budgets.workMs", "budgets.connectMs", "budgets.lockMs", "budgets.statementMs", "budgets.captureMs", "budgets.artifactMs", "budgets.assertionMs", "budgets.contentionMs", "budgets.progressMs", "budgets.cleanupMs"].includes(field)) {
    if (value === null && ["budgets.assertionMs", "budgets.contentionMs"].includes(field)) return;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
      throw new AuthorityError(`${path} must be a positive safe integer`);
    if (field === "target.observed.serverPort" && value > 65_535)
      throw new AuthorityError(`${path} must be a valid TCP port`);
    return;
  }
  if (["runner.worker.entrypoint", "runner.worker.idFormat", "runner.environment.derived[].value"].includes(field) && value === null) return;
  const boolFields = new Set(["superuser", "inherit", "createRole", "createDatabase", "canLogin", "replication", "bypassRls", "adminOption", "inheritOption", "setOption", "ssl", "prepare", "rollbackRequired"]);
  if (boolFields.has(field.slice(field.lastIndexOf(".") + 1))) {
    if (typeof value !== "boolean")
      throw new AuthorityError(`${path} must be boolean`);
    return;
  }
  if (typeof value !== "string" || value.length === 0)
    throw new AuthorityError(`${path} must be a nonempty string`);
  if (["source.commit", "source.gitTree", "predecessor.receipt.sourceCommit", "predecessor.catalogIndex.sourceCommit", "predecessor.dataImages.sourceCommit", "predecessor.pidInventory.sourceCommit", "predecessor.rootDecision.sourceCommit"].includes(field) && !/^[a-f0-9]{40}$/.test(value))
    throw new AuthorityError(
      `${path} must be a 40-character lowercase hex value`,
    );
  if (field === "host.container.imageDigest") {
    if (!/^sha256:[a-f0-9]{64}$/.test(value)) throw new AuthorityError(`${path} must be a SHA256 image digest`);
    return;
  }
  if (field === "sqlScope.tableDispositions.tables[].mode") {
    if (!(value === "exact" || value === "preserve-predecessor" || value === "review-mutations"))
      throw new AuthorityError(`${path} has an unsupported table disposition`);
    return;
  }
  if (field === "sqlScope.tableDispositions.tables[].operations[].role") {
    if (!(value === "application" || value === "fixture-setup"))
      throw new AuthorityError(`${path} has an unsupported table operation role`);
    return;
  }
  if (field === "sqlScope.tableDispositions.tables[].operations[].verbs[]") {
    if (!(value === "insert" || value === "update" || value === "delete"))
      throw new AuthorityError(`${path} has an unsupported table mutation verb`);
    return;
  }
  if (field.endsWith("Sha256") || field.endsWith("sha256") || field.endsWith("manifestSha256") || field.endsWith("Digest"))
    validDigest(value, `${path} SHA256`);
  if (["target.observed.databaseOid", "target.observed.systemIdentifier", "host.postgres.systemIdentifier", "host.roleReview.oid"].includes(field) && !/^[1-9][0-9]{0,19}$/.test(value))
    throw new AuthorityError(`${path} must be a positive decimal string`);
  if (["issuedAt", "expiresAt", "cleanupExpiresAt", "target.observed.postmasterStart"].includes(field) && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value))
    throw new AuthorityError(
      `${path} must be an exact microsecond UTC timestamp`,
    );
  if (field === "runId" && !/^pilot-[a-z0-9][a-z0-9-]{0,47}$/.test(value))
    throw new AuthorityError(`${path} is not a valid run ID`);
  if (
    field === "target.observed.serverAddressRaw" &&
    !/^\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}$/.test(value)
  ) {
    throw new AuthorityError(`${path} must retain the backend IPv4 CIDR`);
  }
  if (field === "target.observed.serverAddressRaw") {
    const [address, prefixText] = value.split("/");
    const octets = address.split(".").map(Number);
    const prefix = Number(prefixText);
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32)
      throw new AuthorityError(`${path} must be a valid IPv4 CIDR`);
  }
}

const arrayCaps: Record<string, number> = {
  "source.files": 128,
  "source.importClosure.entrypoints": 64,
  "source.importClosure.members": 256,
  "source.importClosure.links": 256,
  "source.dependencyClosure.roots": 4,
  "source.dependencyClosure.members": 4096,
  "source.dependencyClosure.links": 1024,
  "source.dependencyClosure.packageManifests": 256,
  "source.dependencyClosure.resolvedRoots": 4096,
  "source.tools.loaders": 32,
  "host.postgres.sharedLibraries": 256,
  "host.postgres.extensionFiles": 2,
  "host.roleReview.memberships": 32,
  "host.roleReview.settings": 64,
  "host.roleReview.databasePrivileges": 64,
  "host.roleReview.schemaPrivileges": 16,
  "target.extensionsBefore": 8,
  "target.extensionsAfter": 8,
  "runner.nodeArgv": 32,
  "runner.mainArgv": 64,
  "runner.testFiles": 1,
  "runner.worker.argv": 64,
  "runner.worker.execArgv": 32,
  "runner.environment.inheritedNames": 4,
  "runner.environment.runnerInjected": 4,
  "runner.environment.derived": 4,
  "sqlScope.canonicalFiles": 13,
  "sqlScope.commands": 512,
  "sqlScope.semanticProbes": 64,
  "sqlScope.tableDispositions.tables": 512,
  "sqlScope.tableDispositions.tables.operations": 512,
  "sqlScope.tableDispositions.tables.operations.verbs": 3,
  "sqlScope.applicationEntrypoints": 32,
};

function validateShape(value: unknown, shape: unknown, path = "$"): void {
  if (Array.isArray(shape)) {
    if (!Array.isArray(value))
      throw new AuthorityError(`${path} must be an array`);
    const key = path.replace(/^\$\.?/, "").replace(/\[\d+\]/g, "");
    const cap = arrayCaps[key] ?? 512;
    if (value.length > cap)
      throw new AuthorityError(`${path} exceeds its finite item cap`);
    if (key === "runner.environment.inheritedNames") {
      if (
        value.length < 2 ||
        value[0] !== "HOME" ||
        value[1] !== "PATH" ||
        value.some((entry) => typeof entry !== "string") ||
        value
          .slice(2)
          .some(
            (entry) =>
              !["PGPASSWORD", "MVP_PILOT_TEST_GRANT_FILE"].includes(
                entry as string,
              ),
          ) ||
        new Set(value).size !== value.length
      )
        throw new AuthorityError(
          "runner inherited environment names differ from the ratified profile",
        );
      return;
    }
    if (shape.length === 1) {
      for (let index = 0; index < value.length; index += 1)
        validateShape(value[index], shape[0], `${path}[${index}]`);
    } else {
      if (value.length !== shape.length)
        throw new AuthorityError(`${path} has an invalid fixed item count`);
      for (let index = 0; index < shape.length; index += 1)
        validateShape(value[index], shape[index], `${path}[${index}]`);
    }
    const sortedKey = sortedIdentityKey(key);
    if (sortedKey) {
      const identities = key === "sqlScope.savepointRoster.ordinals"
        ? (value as number[]).map(String)
        : value.map((item) => {
            if (typeof item === "string") return item;
            const record = asRecord(item, `${path} item`);
            return sortedKey
              .map((part) => String(record[part] ?? ""))
              .join("\u0000");
          });
      const ordered = key === "sqlScope.canonicalFiles"
        ? (value as Array<Record<string, unknown>>).map((item) => item.ordinal as number)
        : key === "sqlScope.savepointRoster.ordinals"
          ? value as number[]
          : identities;
      if (
        new Set(identities).size !== identities.length ||
        ordered.some((item, index) => index > 0 && ordered[index - 1] >= item)
      )
        throw new AuthorityError(`${path} must have unique sorted identities`);
    }
    return;
  }
  if (shape && typeof shape === "object") {
    const actual = asRecord(value, path);
    const expected = Object.keys(shape as Record<string, unknown>);
    exactKeys(actual, expected, path);
    for (const [key, child] of Object.entries(shape as Record<string, unknown>))
      validateShape(actual[key], child, path === "$" ? key : `${path}.${key}`);
    return;
  }
  if (typeof shape === "string") {
    shapeLeaf(value, shape, path);
    return;
  }
  if (value !== shape)
    throw new AuthorityError(`${path} differs from the ratified shape`);
}

function sortedIdentityKey(path: string): string[] | undefined {
  if (
    [
      "source.importClosure.entrypoints",
      "source.dependencyClosure.roots",
      "host.roleReview.settings",
      "host.roleReview.databasePrivileges",
      "runner.environment.inheritedNames",
    ].includes(path)
  )
    return [];
  if (
    [
      "source.files",
      "source.importClosure.members",
      "source.importClosure.links",
      "source.dependencyClosure.members",
      "source.dependencyClosure.links",
      "source.dependencyClosure.resolvedRoots",
      "source.tools.loaders",
      "host.postgres.sharedLibraries",
    ].includes(path)
  )
    return ["path"];
  if (path === "source.dependencyClosure.packageManifests") return ["name", "manifestPath"];
  if (
    path === "host.postgres.extensionFiles" ||
    path === "target.extensionsBefore" ||
    path === "target.extensionsAfter"
  )
    return ["extension", "name"];
  if (path === "host.roleReview.memberships") return ["role"];
  if (path === "host.roleReview.schemaPrivileges") return ["schema"];
  if (path === "sqlScope.canonicalFiles") return ["ordinal"];
  if (path === "sqlScope.commands") return ["id"];
  if (path === "sqlScope.semanticProbes") return ["id"];
  if (path === "sqlScope.tableDispositions.tables") return ["schema", "name"];
  if (path === "sqlScope.tableDispositions.tables.operations") return ["role", "operationId", "sourcePath", "export", "fixtureIdsReceiptSha256"];
  if (path === "sqlScope.tableDispositions.tables.operations.verbs") return [];
  if (path === "sqlScope.savepointRoster") return ["operationId", "sourcePath", "export"];
  if (path === "sqlScope.savepointRoster.ordinals") return [];
  if (path === "sqlScope.applicationEntrypoints") return ["sourcePath"];
  if (
    path.endsWith(".control") ||
    path.endsWith(".scripts") ||
    path.endsWith(".libraries")
  )
    return ["path"];
  if (
    path.endsWith(".entrypoints") ||
    path.endsWith(".allowedPhases") ||
    path.endsWith(".allowedOperationIds") ||
    path.endsWith(".privileges")
  )
    return [];
  if (path === "runner.environment.runnerInjected") return ["name"];
  return undefined;
}

export function validateRatifiedGrantShape(
  input: unknown,
): Record<string, unknown> {
  validateShape(input, RATIFIED_SHAPE_V2);
  return asRecord(input, "Root v2 authority");
}

/** Synthetic schema-only fixture. It cannot pass parseGrant or authorize any operation. */
export function syntheticAuthorityShapeForTest(purpose: Purpose): Record<string, unknown> {
  const sha = "a".repeat(64);
  const fieldValue = (path: string): unknown => {
    const normalized = path.replace(/\[\d+\]/g, "[]");
    if (normalized === "purpose") return purpose;
    if (normalized === "runId") return "pilot-synthetic-shape-20261029";
    if (path === "runner.environment.inheritedNames[2]") return "PGPASSWORD";
    if (normalized.endsWith(".bytes")) return 0;
    if (normalized === "sqlScope.savepointRoster[].ordinals[]") return Number(path.match(/\.ordinals\[(\d+)\]$/)?.[1] ?? 0);
    if (normalized === "sqlScope.canonicalFiles[].ordinal") return Number(path.match(/\[(\d+)\]\.ordinal$/)?.[1] ?? 0);
    if (["target.observed.serverVersionNum", "target.observed.serverPort", "runner.connections.poolMax", "runner.connections.observerMax", "runner.connections.totalSessionMax", "budgets.workMs", "budgets.connectMs", "budgets.lockMs", "budgets.statementMs", "budgets.captureMs", "budgets.artifactMs", "budgets.assertionMs", "budgets.contentionMs", "budgets.progressMs", "budgets.cleanupMs"].includes(normalized)) return normalized === "budgets.assertionMs" || normalized === "budgets.contentionMs" ? null : 1;
    if (["runner.worker.entrypoint", "runner.worker.idFormat", "runner.environment.derived[].value"].includes(normalized)) return null;
    if (normalized === "host.container.imageDigest") return `sha256:${sha}`;
    if (["source.commit", "source.gitTree", "predecessor.receipt.sourceCommit", "predecessor.catalogIndex.sourceCommit", "predecessor.dataImages.sourceCommit", "predecessor.pidInventory.sourceCommit", "predecessor.rootDecision.sourceCommit"].includes(normalized)) return "b".repeat(40);
    if (normalized.endsWith("Sha256") || normalized.endsWith("sha256") || normalized.endsWith("manifestSha256") || normalized.endsWith("Digest")) return sha;
    if (["target.observed.databaseOid", "target.observed.systemIdentifier", "host.postgres.systemIdentifier", "host.roleReview.oid"].includes(normalized)) return "1";
    if (["issuedAt", "expiresAt", "cleanupExpiresAt", "target.observed.postmasterStart"].includes(normalized)) return "2026-10-29T12:00:00.000000Z";
    if (normalized.endsWith(".rollbackRequired")) return true;
    if (["superuser", "inherit", "createRole", "createDatabase", "canLogin", "replication", "bypassRls", "adminOption", "inheritOption", "setOption"].includes(normalized.slice(normalized.lastIndexOf(".") + 1))) return false;
    if (normalized === "target.observed.serverAddressRaw") return "172.17.0.2/32";
    return `synthetic:${normalized}`;
  };
  const build = (shape: unknown, path: string): unknown => {
    if (Array.isArray(shape)) {
      if (path === "sqlScope.canonicalFiles") return [0, 2, 10, 12].map((ordinal) => build(shape[0], `${path}[${ordinal}]`));
      return shape.length === 1 ? [build(shape[0], `${path}[0]`)] : shape.map((child, index) => build(child, `${path}[${index}]`));
    }
    if (shape && typeof shape === "object") return Object.fromEntries(Object.entries(shape as Record<string, unknown>).map(([key, child]) => [key, build(child, path ? `${path}.${key}` : key)]));
    if (typeof shape === "string" && shape.startsWith("<")) return fieldValue(path);
    return shape;
  };
  const synthetic = build(RATIFIED_SHAPE_V2, "") as Record<string, unknown>;
  const runner = recordAt(synthetic, "runner", "synthetic runner");
  const worker = recordAt(runner, "worker", "synthetic worker");
  const environment = recordAt(runner, "environment", "synthetic environment");
  const sqlScope = recordAt(synthetic, "sqlScope", "synthetic SQL scope");
  const dispositions = recordAt(sqlScope, "tableDispositions", "synthetic table dispositions");
  recordAt(synthetic, "artifacts", "synthetic artifacts").authorityPath = "<root>/.work/mvp-pilot-test/authority/<grantRunId>.json";
  if (purpose === "mvp-pilot-test-bootstrap") {
    environment.inheritedNames = ["HOME", "PATH"];
    environment.runnerInjected = [];
    worker.entrypoint = null;
    worker.idFormat = null;
    worker.argv = [];
    worker.execArgv = [];
    dispositions.tables = [];
  } else {
    environment.inheritedNames = ["HOME", "PATH", "MVP_PILOT_TEST_GRANT_FILE"];
    environment.runnerInjected = [
      { name: "NODE_ENV", value: "test" },
      { name: "VITEST", value: "true" },
    ];
    worker.entrypoint = "/synthetic/vitest-worker.js";
    worker.idFormat = "positive-safe-decimal";
    worker.argv = ["/synthetic/vitest-worker.js"];
    worker.execArgv = [];
    dispositions.tables = [
      { schema: "public", name: "synthetic_table", mode: "exact", operations: [] },
    ];
  }
  dispositions.profileSha256 = digestWithout(dispositions, "profileSha256");
  return synthetic;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AuthorityError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function validDigest(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new AuthorityError(`${label} must be a lowercase SHA256`);
  }
}

function recordAt(parent: Record<string, unknown>, key: string, label: string) {
  return asRecord(parent[key], label);
}

function stringAt(
  parent: Record<string, unknown>,
  key: string,
  label = key,
): string {
  const value = parent[key];
  if (typeof value !== "string" || value.length === 0)
    throw new AuthorityError(`${label} must be a nonempty string`);
  return value;
}

function digestWithout(record: Record<string, unknown>, key: string): string {
  const copy = { ...record };
  delete copy[key];
  return sha256(stableJson(copy));
}

function normalizePinPath(value: unknown): string {
  if (typeof value !== "string")
    throw new AuthorityError("source pin path must be a string");
  const posix = value.replaceAll("\\", "/");
  const match = ALLOWED_SOURCE_PATHS.find(
    (allowed) => posix === allowed || posix.endsWith(`/${allowed}`),
  );
  if (!match)
    throw new AuthorityError(
      "source manifest path is outside the Root-approved source allowlist",
    );
  return match;
}

function sourceFilePins(
  source: Record<string, unknown>,
): Array<Record<string, unknown>> {
  if (!Array.isArray(source.files))
    throw new AuthorityError("source.files must be an array");
  const pins = source.files.map((item) => {
    const pin = asRecord(item, "source file pin");
    return pin;
  });
  const requiredPaths = [
    ...new Set([
      ...canonicalPaths,
      ...metadataPaths,
      ...modelPaths,
      ...supportPaths,
      ...readOnlyClosurePaths,
      ...(pins.some((pin) => normalizePinPath(pin.path) === b2Paths[0])
        ? b2Paths
        : []),
    ]),
  ].sort();
  const actualPaths = pins.map((pin) => normalizePinPath(pin.path)).sort();
  if (
    actualPaths.length !== requiredPaths.length ||
    actualPaths.some((path, index) => path !== requiredPaths[index])
  )
    throw new AuthorityError(
      "source.files is incomplete, duplicated, or exceeds the authoring allowlist",
    );
  for (const pin of pins) {
    const path = normalizePinPath(pin.path);
    const expected = new Map(
      [...CANONICAL_SQL, ...INHERITED_METADATA].map(([name, hash]) => [
        `apps/web/drizzle/${name}`,
        hash,
      ]),
    ).get(path);
    if (expected && pin.sha256 !== expected)
      throw new AuthorityError(`frozen SQL/metadata hash differs for ${path}`);
    if (
      pin.kind !== "file" ||
      !Number.isSafeInteger(pin.bytes) ||
      (pin.bytes as number) < 0
    )
      throw new AuthorityError(`invalid source file pin ${path}`);
    validDigest(pin.sha256, `${path} sha256`);
  }
  return pins.sort((left, right) =>
    normalizePinPath(left.path) < normalizePinPath(right.path)
      ? -1
      : normalizePinPath(left.path) > normalizePinPath(right.path)
        ? 1
        : 0,
  );
}

function requiredSchemaPins(files: Array<Record<string, unknown>>) {
  const paths = [
    ...canonicalPaths,
    ...metadataPaths,
    ...modelPaths,
    "apps/web/src/modules/billing/infrastructure/pilot-schema.sql",
    "apps/web/src/modules/billing/infrastructure/pilot-schema.ts",
    "apps/web/src/lib/db/schema.ts",
  ];
  const byPath = new Map(files.map((pin) => [normalizePinPath(pin.path), pin]));
  if (paths.some((path) => !byPath.has(path)))
    throw new AuthorityError("schema pin submanifest is incomplete");
  return paths.sort().map((path) => byPath.get(path));
}

export type NativeSavepointBinding = Readonly<{
  operationId: string;
  sourcePath: string;
  export: string;
  ordinals: readonly number[];
}>;

function validateTableDispositionProfile(
  sqlScope: Record<string, unknown>,
): NativeTableDispositions {
  const profile = recordAt(sqlScope, "tableDispositions", "table disposition profile");
  exactKeys(profile, ["version", "tableUniverseSha256", "profileSha256", "tables"], "table disposition profile");
  if (profile.version !== 1 || !Array.isArray(profile.tables))
    throw new AuthorityError("table disposition profile version/tables are invalid");
  validDigest(profile.tableUniverseSha256, "table disposition universe digest");
  validDigest(profile.profileSha256, "table disposition profile digest");
  if (digestWithout(profile, "profileSha256") !== profile.profileSha256)
    throw new AuthorityError("canonical table disposition profile digest differs");
  const tables = profile.tables as Array<Record<string, unknown>>;
  const entrypoints = sqlScope.applicationEntrypoints as Array<Record<string, unknown>>;
  for (const [tableIndex, rawTable] of tables.entries()) {
    const table = asRecord(rawTable, `table disposition ${tableIndex}`);
    exactKeys(table, ["schema", "name", "mode", "operations"], `table disposition ${tableIndex}`);
    for (const key of ["schema", "name"])
      if (typeof table[key] !== "string" || !String(table[key]).length || String(table[key]).includes("\u0000"))
        throw new AuthorityError(`table disposition ${tableIndex}.${key} is invalid`);
    if (!(table.mode === "exact" || table.mode === "preserve-predecessor" || table.mode === "review-mutations") || !Array.isArray(table.operations))
      throw new AuthorityError(`table disposition ${tableIndex} mode/operations are invalid`);
    const operations = table.operations as Array<Record<string, unknown>>;
    if (table.mode === "exact" && operations.length !== 0)
      throw new AuthorityError(`exact table ${String(table.schema)}.${String(table.name)} cannot authorize mutations`);
    if (table.mode === "review-mutations" && operations.length === 0)
      throw new AuthorityError(`review-mutations table ${String(table.schema)}.${String(table.name)} needs explicit source bindings`);
    for (const [operationIndex, rawOperation] of operations.entries()) {
      const operation = asRecord(rawOperation, `table operation ${tableIndex}.${operationIndex}`);
      exactKeys(operation, ["role", "operationId", "sourcePath", "export", "fixtureIdsReceiptSha256", "verbs"], `table operation ${tableIndex}.${operationIndex}`);
      if (operation.role !== "application")
        throw new AuthorityError("fixture-setup dispositions remain unavailable until a separately reviewed enforcement path exists");
      for (const key of ["operationId", "sourcePath", "export"])
        if (typeof operation[key] !== "string" || !String(operation[key]).length)
          throw new AuthorityError(`table operation ${key} is empty`);
      normalizePinPath(operation.sourcePath);
      validDigest(operation.fixtureIdsReceiptSha256, "table operation fixture receipt hash");
      const entrypoint = entrypoints.find((candidate) =>
        normalizePinPath(candidate.sourcePath) === normalizePinPath(operation.sourcePath) &&
        candidate.export === operation.export &&
        candidate.fixtureIdsReceiptSha256 === operation.fixtureIdsReceiptSha256 &&
        Array.isArray(candidate.allowedOperationIds) && candidate.allowedOperationIds.includes(operation.operationId));
      if (!entrypoint)
        throw new AuthorityError("table operation does not match an exact Root-approved application entrypoint/fixture identity tuple");
      if (!Array.isArray(operation.verbs) || !operation.verbs.length ||
        (operation.verbs as unknown[]).some((verb) => !(verb === "insert" || verb === "update" || verb === "delete")))
        throw new AuthorityError("table operation verbs are empty or unsupported");
      if (table.mode === "preserve-predecessor" && (operation.verbs as string[]).some((verb) => verb !== "insert"))
        throw new AuthorityError("preserve-predecessor permits only explicit insert bindings");
    }
  }
  return profile as unknown as NativeTableDispositions;
}

function validateSavepointRoster(sqlScope: Record<string, unknown>): NativeSavepointBinding[] {
  const rawRoster = sqlScope.savepointRoster;
  if (!Array.isArray(rawRoster)) throw new AuthorityError("savepoint roster is not an array");
  const entries = rawRoster as Array<Record<string, unknown>>;
  const sqlEntrypoints = sqlScope.applicationEntrypoints as Array<Record<string, unknown>>;
  for (const [index, raw] of entries.entries()) {
    const item = asRecord(raw, `savepoint roster ${index}`);
    exactKeys(item, ["operationId", "sourcePath", "export", "ordinals"], `savepoint roster ${index}`);
    for (const key of ["operationId", "sourcePath", "export"])
      if (typeof item[key] !== "string" || !String(item[key]).length)
        throw new AuthorityError(`savepoint roster ${key} is empty`);
    normalizePinPath(item.sourcePath);
    const entrypoint = sqlEntrypoints.find((entry) =>
      normalizePinPath(entry.sourcePath) === normalizePinPath(item.sourcePath) &&
      entry.export === item.export &&
      Array.isArray(entry.allowedOperationIds) && entry.allowedOperationIds.includes(item.operationId));
    if (!entrypoint) throw new AuthorityError("savepoint roster is not bound to an exact application entrypoint operation");
    if (!Array.isArray(item.ordinals) || item.ordinals.length === 0 ||
      (item.ordinals as unknown[]).some((ordinal) => typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal < 0))
      throw new AuthorityError("savepoint roster ordinals are empty or invalid");
  }
  return entries as unknown as NativeSavepointBinding[];
}

function quoteSqlIdentifier(value: string): string {
  if (!value || value.includes("\u0000")) throw new AuthorityError("SQL identifier is invalid");
  return `"${value.replaceAll('"', '""')}"`;
}

export type NativeTableImageParameterContract = Readonly<{
  version: 1;
  kind: "table-image";
  schema: string;
  name: string;
  parameters: readonly [];
  rowEncoding: "postgres-jsonb-text";
  order: "C-UTF8-bytewise";
}>;
export type NativeTableImageCommandDescriptor = Readonly<{
  id: string;
  sql: string;
  sqlSha256: string;
  parameterContract: NativeTableImageParameterContract;
  parameterContractSha256: string;
}>;

export function nativeTableImageSql(schema: string, name: string): string {
  return `SELECT to_jsonb(t)::text AS row FROM ${quoteSqlIdentifier(schema)}.${quoteSqlIdentifier(name)} AS t ORDER BY to_jsonb(t)::text COLLATE "C"`;
}

export function nativeTableImageCommandDescriptor(schema: string, name: string): NativeTableImageCommandDescriptor {
  const sql = nativeTableImageSql(schema, name);
  const parameterContract: NativeTableImageParameterContract = Object.freeze({
    version: 1,
    kind: "table-image",
    schema,
    name,
    parameters: [] as const,
    rowEncoding: "postgres-jsonb-text",
    order: "C-UTF8-bytewise",
  });
  return Object.freeze({
    id: `data-image:${schema}.${name}`,
    sql,
    sqlSha256: sha256(sql),
    parameterContract,
    parameterContractSha256: sha256(stableJson(parameterContract)),
  });
}

function savepointDependencyPins(authority: Record<string, unknown>): { identifier: Record<string, unknown>; drizzleSession: Record<string, unknown> } {
  const source = recordAt(authority, "source", "source");
  const dependencies = recordAt(source, "dependencyClosure", "dependency closure");
  const members = dependencies.members as Array<Record<string, unknown>>;
  const identifierMatches = members.filter((pin) => String(pin.realPath).replaceAll("\\", "/").endsWith("/postgres/src/types.js"));
  const drizzleMatches = members.filter((pin) => String(pin.realPath).replaceAll("\\", "/").endsWith("/drizzle-orm/postgres-js/session.js"));
  const packageManifests = dependencies.packageManifests as Array<Record<string, unknown>>;
  if (identifierMatches.length !== 1 || drizzleMatches.length !== 1 ||
    packageManifests.find((entry) => entry.name === "postgres")?.version !== "3.4.9" ||
    packageManifests.find((entry) => entry.name === "drizzle-orm")?.version !== "0.44.7")
    throw new AuthorityError("savepoint control requires exact postgres 3.4.9 and Drizzle 0.44.7 driver source pins");
  return { identifier: identifierMatches[0], drizzleSession: drizzleMatches[0] };
}

export type NativeSavepointParameterContract = Readonly<{
  version: 1;
  kind: "postgres-js-original-savepoint-query";
  ordinal: number;
  driver: Readonly<Record<string, unknown>>;
  drizzle: Readonly<Record<string, unknown>>;
  originalQuery: Readonly<Record<string, unknown>>;
  parent: Readonly<Record<string, unknown>>;
  child: Readonly<Record<string, unknown>>;
}>;
export type NativeSavepointCommandDescriptor = Readonly<{
  id: string;
  sql: string;
  sqlSha256: string;
  parameterContract: NativeSavepointParameterContract;
  parameterContractSha256: string;
}>;

export function nativeSavepointCommandDescriptor(
  authority: Record<string, unknown>,
  kind: "savepoint" | "rollback-to-savepoint",
  ordinal: number,
): NativeSavepointCommandDescriptor {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0)
    throw new AuthorityError("savepoint descriptor ordinal is invalid");
  const { identifier: identifierPin, drizzleSession } = savepointDependencyPins(authority);
  const savepointName = `s${ordinal}`;
  const isRollback = kind === "rollback-to-savepoint";
  const strings = isRollback ? ["rollback to ", ""] : ["savepoint ", ""];
  const renderedSql = `${strings[0]}"${savepointName}"`;
  const parameterContract: NativeSavepointParameterContract = {
    version: 1,
    kind: "postgres-js-original-savepoint-query",
    ordinal,
    driver: {
      package: "postgres",
      version: "3.4.9",
      identifierModule: {
        path: identifierPin.path,
        realPath: identifierPin.realPath,
        bytes: identifierPin.bytes,
        sha256: identifierPin.sha256,
      },
      identifierClass: "Identifier",
    },
    drizzle: {
      package: "drizzle-orm",
      version: "0.44.7",
      sessionModule: {
        path: drizzleSession.path,
        realPath: drizzleSession.realPath,
        bytes: drizzleSession.bytes,
        sha256: drizzleSession.sha256,
      },
      transactionClass: "PostgresJsTransaction",
      transactionMethod: "transaction",
      clientMethod: "savepoint",
    },
    originalQuery: {
      strings,
      boundParameters: [],
      identifierArgument: { class: "same-pinned-module-Identifier", value: `"${savepointName}"` },
      renderedSql,
    },
    parent: { identity: "privately-registered-original-outer-transaction", physicalBackend: "same" },
    child: {
      identity: "original-driver-child-Sql",
      registration: "before-application-callback",
      transition: isRollback ? "open-child-to-rollback-to-acknowledged" : "open-parent-to-open-child",
    },
  };
  return Object.freeze({
    id: `transaction-${isRollback ? "rollback-to-savepoint" : "savepoint"}:${ordinal}`,
    sql: renderedSql,
    sqlSha256: sha256(renderedSql),
    parameterContract: deepFreeze(parameterContract) as NativeSavepointParameterContract,
    parameterContractSha256: sha256(stableJson(parameterContract)),
  });
}

function validateNativeSqlCommandContracts(
  authority: Record<string, unknown>,
  dispositions: NativeTableDispositions,
  roster: NativeSavepointBinding[],
  commands: Array<Record<string, unknown>>,
): void {
  const guardPath = "apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts";
  const expectedTableIds = new Set<string>();
  for (const table of dispositions.tables) {
    const id = `data-image:${table.schema}.${table.name}`;
    expectedTableIds.add(id);
    const descriptor = nativeTableImageCommandDescriptor(table.schema, table.name);
    const command = commands.find((entry) => entry.id === id);
    if (!command || normalizePinPath(command.sourcePath) !== guardPath || command.sqlSha256 !== descriptor.sqlSha256 ||
      command.parameterContractSha256 !== descriptor.parameterContractSha256)
      throw new AuthorityError(`native per-table data-image command is absent or not exactly bound: ${id}`);
  }
  const dataImageCommands = commands.filter((entry) => String(entry.id).startsWith("data-image:"));
  if (dataImageCommands.length !== expectedTableIds.size || dataImageCommands.some((entry) => !expectedTableIds.has(String(entry.id))))
    throw new AuthorityError("native data-image command set differs from the complete table disposition universe");

  const expectedOrdinals = new Set(roster.flatMap((item) => [...item.ordinals]));
  const actualSavepoints = new Map<number, Record<string, unknown>>();
  const actualRollbacks = new Map<number, Record<string, unknown>>();
  for (const command of commands) {
    const id = String(command.id);
    if (id.startsWith("transaction-") && !/^(?:transaction-(?:begin|commit|rollback|backend-identity)|transaction-(?:savepoint|rollback-to-savepoint):(0|[1-9][0-9]*))$/.test(id))
      throw new AuthorityError(`native transaction command ID is outside the closed driver-control families: ${id}`);
    if (["transaction-begin", "transaction-commit", "transaction-rollback", "transaction-backend-identity", "reserved-backend-identity"].includes(id) &&
      normalizePinPath(command.sourcePath) !== guardPath)
      throw new AuthorityError(`native driver control must be owned by the fixed guard source: ${id}`);
    if (id === "transaction-begin" && command.sqlSha256 !== sha256("begin "))
      throw new AuthorityError("postgres-js outer begin command must retain its exact trailing ASCII space");
    if (id === "transaction-commit" && command.sqlSha256 !== sha256("commit"))
      throw new AuthorityError("postgres-js outer commit command differs from the exact original bytes");
    if (id === "transaction-rollback" && command.sqlSha256 !== sha256("rollback"))
      throw new AuthorityError("postgres-js outer rollback command differs from the exact original bytes");
    if (!id.includes("savepoint")) continue;
    const match = id.match(/^transaction-(savepoint|rollback-to-savepoint):(0|[1-9][0-9]*)$/);
    if (!match) throw new AuthorityError(`savepoint command ID is not exact: ${id}`);
    const ordinal = Number(match[2]);
    if (!Number.isSafeInteger(ordinal) || !expectedOrdinals.has(ordinal) || normalizePinPath(command.sourcePath) !== guardPath)
      throw new AuthorityError(`savepoint command has no source-derived roster binding: ${id}`);
    const kind = match[1] === "savepoint" ? "savepoint" : "rollback-to-savepoint";
    const descriptor = nativeSavepointCommandDescriptor(authority, kind, ordinal);
    if (command.sqlSha256 !== descriptor.sqlSha256 || command.parameterContractSha256 !== descriptor.parameterContractSha256)
      throw new AuthorityError(`savepoint command hash/parameter contract differs from its original driver Query: ${id}`);
    const target = kind === "savepoint" ? actualSavepoints : actualRollbacks;
    if (target.has(ordinal)) throw new AuthorityError(`savepoint command ordinal is duplicated: ${id}`);
    target.set(ordinal, command);
  }
  for (const ordinal of expectedOrdinals)
    if (!actualSavepoints.has(ordinal) || !actualRollbacks.has(ordinal))
      throw new AuthorityError(`savepoint roster ordinal lacks paired original commands: ${ordinal}`);
  if (actualSavepoints.size !== expectedOrdinals.size || actualRollbacks.size !== expectedOrdinals.size)
    throw new AuthorityError("savepoint commands include an undeclared ordinal");
}

function validatePurposeContract(grant: Record<string, unknown>) {
  const purpose = grant.purpose as Purpose;
  const source = recordAt(grant, "source", "grant source");
  const host = recordAt(grant, "host", "grant host");
  const target = recordAt(grant, "target", "grant target");
  const predecessor = recordAt(grant, "predecessor", "grant predecessor");
  const runner = recordAt(grant, "runner", "grant runner");
  const runnerConnections = recordAt(
    runner,
    "connections",
    "runner connections",
  );
  const budgets = recordAt(grant, "budgets", "grant budgets");
  const sqlScope = recordAt(grant, "sqlScope", "grant SQL scope");
  const dispositions = validateTableDispositionProfile(sqlScope);
  const savepointRoster = validateSavepointRoster(sqlScope);
  const client = recordAt(target, "client", "target client");
  const observed = recordAt(target, "observed", "target observed identity");
  const pg = recordAt(host, "postgres", "host postgres");
  const roleReview = recordAt(host, "roleReview", "host role review");
  const roleAttributes = recordAt(roleReview, "attributes", "role attributes");
  if (
    client.host !== TARGET.host ||
    client.port !== TARGET.port ||
    client.database !== TARGET.database ||
    client.role !== TARGET.role ||
    client.ssl !== false ||
    client.prepare !== false
  )
    throw new AuthorityError(
      "client endpoint differs from the fixed local fixture tuple",
    );
  if (
    observed.databaseOwner !== TARGET.role ||
    observed.currentUser !== TARGET.role ||
    observed.sessionUser !== TARGET.role ||
    observed.systemIdentifier !== pg.systemIdentifier
  )
    throw new AuthorityError(
      "database owner/current/session/cluster identity is inconsistent",
    );
  const postgresVersion = stringAt(pg, "version");
  const postgresMajor = postgresVersion.match(/PostgreSQL\)?\s+(\d+)/i)?.[1];
  if (
    !postgresMajor ||
    Math.floor(Number(observed.serverVersionNum) / 10_000) !==
      Number(postgresMajor)
  )
    throw new AuthorityError(
      "host executable and observed server version numbers differ",
    );
  const address = stringAt(observed, "serverAddressRaw");
  const [ip, maskText, extra] = address.split("/");
  if (
    extra !== undefined ||
    !maskText ||
    !/^(?:0|[1-9][0-9]{0,2})$/.test(maskText)
  )
    throw new AuthorityError("raw backend address must retain its CIDR mask");
  const maxMask = isIP(ip) === 6 ? 128 : 32;
  if (
    isIP(ip) === 0 ||
    Number(maskText) > maxMask ||
    Number(maskText) !== maxMask
  )
    throw new AuthorityError(
      "raw backend address must be the exact server-host CIDR",
    );
  if (
    roleReview.role !== TARGET.role ||
    roleAttributes.superuser !== false ||
    roleAttributes.createRole !== false ||
    roleAttributes.createDatabase !== false ||
    roleAttributes.canLogin !== true ||
    roleAttributes.replication !== false ||
    roleAttributes.bypassRls !== false
  )
    throw new AuthorityError(
      "effective fixture role exceeds the reviewed least-privilege profile",
    );
  const memberships = roleReview.memberships as Array<Record<string, unknown>>;
  if (memberships.length !== 0)
    throw new AuthorityError(
      "fixture login role must have no inherited role memberships",
    );
  const container = recordAt(host, "container", "container provenance");
  if (
    !/^[a-f0-9]{64}$/.test(String(container.id)) ||
    !/^sha256:[a-f0-9]{64}$/.test(String(container.imageDigest))
  )
    throw new AuthorityError("container ID or image digest is incomplete");
  const postgresSystemId = stringAt(pg, "systemIdentifier");
  if (
    !/^[1-9][0-9]{0,19}$/.test(postgresSystemId) ||
    postgresSystemId !== observed.systemIdentifier
  )
    throw new AuthorityError(
      "database and host PostgreSQL system identifiers differ",
    );
  const extensionFiles = recordAt(host, "postgres", "postgres")
    .extensionFiles as Array<Record<string, unknown>>;
  if (
    extensionFiles
      .map((entry) => entry.extension)
      .sort()
      .join(",") !== "pgcrypto,plpgsql"
  )
    throw new AuthorityError(
      "host extension control/script provenance must pin exactly plpgsql and pgcrypto",
    );
  for (const extension of extensionFiles) {
    for (const key of ["control", "scripts"])
      if (
        !Array.isArray(extension[key]) ||
        (extension[key] as unknown[]).length === 0
      )
        throw new AuthorityError(
          `host extension provenance lacks ${String(extension.extension)} ${key}`,
        );
  }
  const authentication = recordAt(host, "authentication", "authentication");
  if (
    !["PGPASSWORD", "required-none-approved"].includes(
      String(authentication.passwordInput),
    )
  )
    throw new AuthorityError(
      "authentication credential input is not a closed reviewed option",
    );
  const sourceTools = recordAt(source, "tools", "source tools");
  const nodeTool = recordAt(sourceTools, "node", "Node tool");
  if (nodeTool.path !== "/workspace/slowlane-toolchain/node_modules/.bin/node")
    throw new AuthorityError(
      "launcher must use the absolute pinned Node tool entry",
    );
  const runId = stringAt(grant, "runId");
  const expectedRunnerPhase =
    purpose === "mvp-pilot-test-bootstrap"
      ? "bootstrap"
      : purpose === "mvp-pilot-native-b1"
        ? "native-b1"
        : "native-b2";
  if (
    runner.phase !== expectedRunnerPhase ||
    runner.cwd === "" ||
    !String(runner.cwd).endsWith("/apps/web")
  )
    throw new AuthorityError(
      "runner phase or canonical cwd differs from the purpose",
    );
  const expectedPredecessor =
    purpose === "mvp-pilot-test-bootstrap"
      ? ["fresh-empty", "root-target-baseline"]
      : purpose === "mvp-pilot-native-b1"
        ? ["structural-ratified", "bootstrap-structural"]
        : ["b1-ratified", "native-b1"];
  if (
    predecessor.kind !== expectedPredecessor[0] ||
    predecessor.phase !== expectedPredecessor[1]
  )
    throw new AuthorityError(
      "predecessor is not the exact required phase predecessor",
    );
  const prefix = String(runnerConnections.applicationNamePrefix);
  if (
    prefix.length > 52 ||
    !/^[A-Za-z0-9:_-]+$/.test(prefix) ||
    !prefix.includes(purpose) ||
    !prefix.includes(runId)
  )
    throw new AuthorityError(
      "connection application-name prefix must bind purpose and run without secrets",
    );
  if (
    runnerConnections.ownedPidPolicy !==
    (purpose === "mvp-pilot-test-bootstrap"
      ? "bootstrap-stablePID+observer"
      : "native-owned-poolPIDs+single-observer")
  )
    throw new AuthorityError(
      "owned-session PID policy differs from the purpose",
    );
  const worker = recordAt(runner, "worker", "worker profile");
  const environment = recordAt(runner, "environment", "environment profile");
  const injected = environment.runnerInjected as Array<Record<string, unknown>>;
  if (purpose === "mvp-pilot-test-bootstrap") {
    if (
      worker.entrypoint !== null ||
      worker.idFormat !== null ||
      (worker.argv as unknown[]).length ||
      (worker.execArgv as unknown[]).length ||
      injected.length
    )
      throw new AuthorityError(
        "bootstrap phase cannot inherit a Vitest worker profile",
      );
  } else {
    if (
      typeof worker.entrypoint !== "string" ||
      worker.idFormat !== "positive-safe-decimal" ||
      !Array.isArray(worker.argv) ||
      !Array.isArray(worker.execArgv) ||
      injected.length !== 2 ||
      new Set(injected.map((entry) => entry.name)).size !== 2 ||
      ["NODE_ENV", "VITEST"].some((name) => !injected.some((entry) => entry.name === name))
    )
      throw new AuthorityError(
        "native phase lacks a closed actual runner and decimal worker profile",
      );
  }
  const inherited = environment.inheritedNames as string[];
  if (
    environment.actualHome === "" ||
    !inherited.includes("HOME") ||
    !inherited.includes("PATH") ||
    (authentication.passwordInput === "PGPASSWORD") !==
      inherited.includes("PGPASSWORD")
  )
    throw new AuthorityError(
      "inherited environment profile differs from the Root authentication receipt",
    );
  const derived = environment.derived as Array<Record<string, unknown>>;
  if (
    derived.some(
      (entry) => !["DATABASE_URL", "APP_ORIGIN"].includes(String(entry.name)),
    )
  )
    throw new AuthorityError(
      "derived environment includes an unapproved input",
    );
  if (
    derived.some(
      (entry) =>
        entry.name === "DATABASE_URL" &&
        (entry.value !== null ||
          entry.derivation !== "exact-reviewed-local-tuple+PGPASSWORD"),
    )
  )
    throw new AuthorityError(
      "database URL must be derived from the local tuple and omitted from authority artifacts",
    );
  if (purpose === "mvp-pilot-test-bootstrap") {
    if (
      JSON.stringify(runner.testFiles) !== "[]" ||
      budgets.workMs !== 600_000 ||
      runnerConnections.poolMax !== 1 ||
      runnerConnections.observerMax !== 1 ||
      runnerConnections.totalSessionMax !== 2
    )
      throw new AuthorityError(
        "bootstrap purpose has native runner or connection authority",
      );
    if (
      !Array.isArray(sqlScope.canonicalFiles) ||
      sqlScope.canonicalFiles.length !== 13 ||
      !Array.isArray(sqlScope.semanticProbes) ||
      sqlScope.semanticProbes.length ||
      !Array.isArray(sqlScope.applicationEntrypoints) ||
      sqlScope.applicationEntrypoints.length
    )
      throw new AuthorityError(
        "bootstrap SQL scope includes non-bootstrap operations",
      );
    const before = target.extensionsBefore as Array<Record<string, unknown>>;
    const after = target.extensionsAfter as Array<Record<string, unknown>>;
    if (
      before.length !== 1 ||
      before[0].name !== "plpgsql" ||
      after.length !== 2 ||
      after.map((entry) => entry.name).join(",") !== "pgcrypto,plpgsql"
    )
      throw new AuthorityError(
        "bootstrap extension predecessor/successor profile must be plpgsql then pgcrypto plus plpgsql",
      );
    if (dispositions.tables.length || savepointRoster.length)
      throw new AuthorityError("bootstrap authority cannot carry native table or savepoint mutation permissions");
  } else {
    const requiredFile =
      purpose === "mvp-pilot-native-b1"
        ? "src/modules/billing/infrastructure/pilot.postgres.integration.test.ts"
        : "src/modules/identity/application/pilot-enrollment.postgres.integration.test.ts";
    if (
      JSON.stringify(runner.testFiles) !== JSON.stringify([requiredFile]) ||
      budgets.workMs !== 300_000 ||
      runnerConnections.poolMax !== 5 ||
      runnerConnections.observerMax !== 1 ||
      runnerConnections.totalSessionMax !== 6
    )
      throw new AuthorityError(
        "native phase runner/file/pool bounds differ from its purpose",
      );
    if (Array.isArray(sqlScope.canonicalFiles) && sqlScope.canonicalFiles.length)
      throw new AuthorityError(
        "native phase cannot redispatch canonical schema files",
      );
    if (
      purpose === "mvp-pilot-native-b2" &&
      (sqlScope.semanticProbes as unknown[]).length
    )
      throw new AuthorityError(
        "B2 authority cannot include B1 semantic probes",
      );
    if (!(sqlScope.applicationEntrypoints as unknown[]).length ||
      (purpose === "mvp-pilot-native-b1" && !(sqlScope.semanticProbes as unknown[]).length))
      throw new AuthorityError("native authority lacks its exact application entrypoint or B1 semantic probes");
    const extensionIdentities = (value: unknown) =>
      (value as Array<Record<string, unknown>>)
        .map(({ name, version, schema, owner }) => ({ name, version, schema, owner }))
        .sort((left, right) => String(left.name) < String(right.name) ? -1 : String(left.name) > String(right.name) ? 1 : 0);
    if (
      stableJson(extensionIdentities(target.extensionsBefore)) !==
      stableJson(extensionIdentities(target.extensionsAfter))
    )
      throw new AuthorityError(
        "native phase cannot alter the Root-ratified extension identities or versions",
      );
  }
  const commandPhase = purpose === "mvp-pilot-test-bootstrap"
    ? "bootstrap"
    : purpose === "mvp-pilot-native-b1" ? "native-b1" : "native-b2";
  const commands = sqlScope.commands as Array<Record<string, unknown>>;
  if (!commands.length || commands.some((command) => {
    const phases = command.allowedPhases as unknown[];
    return phases.length !== 1 || phases[0] !== commandPhase;
  }))
    throw new AuthorityError("command permissions must be nonempty and closed to this single authority purpose");
  validateNativeSqlCommandContracts(grant, dispositions, savepointRoster, commands);
  const budgetsExpected =
    purpose === "mvp-pilot-test-bootstrap"
      ? {
          connectMs: 10_000,
          lockMs: 3_000,
          statementMs: 90_000,
          captureMs: 30_000,
          artifactMs: 10_000,
          assertionMs: null,
          contentionMs: null,
          progressMs: 30_000,
          cleanupMs: 20_000,
        }
      : {
          connectMs: 10_000,
          lockMs: 5_000,
          statementMs: 10_000,
          captureMs: 30_000,
          artifactMs: 10_000,
          assertionMs: 15_000,
          contentionMs: 45_000,
          progressMs: 30_000,
          cleanupMs: 20_000,
        };
  for (const [key, value] of Object.entries(budgetsExpected))
    if (budgets[key] !== value)
      throw new AuthorityError(
        `budget ${key} differs from the ratified phase budget`,
      );
  const artifacts = recordAt(grant, "artifacts", "artifact policy");
  if (
    artifacts.formatVersion !== 1 ||
    artifacts.parentMode !== "0700" ||
    artifacts.fileMode !== "0600" ||
    artifacts.createExclusive !== true ||
    artifacts.noSymlinkComponents !== true ||
    artifacts.existingRunAction !== "HOLD-without-writing-existing-directory" ||
    artifacts.failureAction !== "preserve-target-and-prefixes-no-resume" ||
    artifacts.terminalState !==
      (purpose === "mvp-pilot-test-bootstrap"
        ? "awaiting-structural-review"
        : purpose === "mvp-pilot-native-b1"
          ? "awaiting-B1-review"
          : "awaiting-B2-review")
  )
    throw new AuthorityError(
      "artifact mode, exclusivity, or terminal status differs from Root policy",
    );
  if (
    runnerConnections.unexpectedSessionAction !== "HOLD-preserve-no-terminate"
  )
    throw new AuthorityError(
      "unexpected sessions must be preserved under HOLD",
    );
  if (artifacts.runDirectory !== `<root>/.work/mvp-pilot-test/${runId}`)
    throw new AuthorityError(
      "artifact directory policy differs from the fixed run ID",
    );
}

export function parseGrant(input: unknown, now = Date.now()): FixtureGrant {
  const authority = validateRatifiedGrantShape(input);
  if (
    authority.version !== 2 ||
    !PURPOSES.includes(authority.purpose as Purpose)
  )
    throw new AuthorityError("Root authority version or purpose is invalid");
  if (authority.purpose === "mvp-pilot-native-b1" || authority.purpose === "mvp-pilot-native-b2")
    requireNativeFixtureBinding(authority.purpose);
  const plan = recordAt(authority, "plan", "plan");
  if (plan.commit !== PLAN_COMMIT || plan.sha256 !== PLAN_SHA256)
    throw new AuthorityError("Root authority differs from the ratified plan");
  const issued = Date.parse(String(authority.issuedAt));
  const expires = Date.parse(String(authority.expiresAt));
  const cleanup = Date.parse(String(authority.cleanupExpiresAt));
  if (
    !Number.isFinite(issued) ||
    !Number.isFinite(expires) ||
    !Number.isFinite(cleanup) ||
    issued > now ||
    expires <= now ||
    expires <= issued ||
    cleanup < expires ||
    cleanup - expires > BOOTSTRAP_BUDGETS.cleanupMs
  )
    throw new AuthorityError(
      "Root authority time window is expired or inconsistent",
    );
  const source = recordAt(authority, "source", "grant source");
  validateInputInventoryShape(source);
  const sourceCommit = stringAt(source, "commit");
  if (!/^[a-f0-9]{40}$/.test(sourceCommit))
    throw new AuthorityError("source commit is invalid");
  const files = sourceFilePins(source);
  const manifestSha256 = stringAt(source, "manifestSha256");
  validDigest(manifestSha256, "source manifest hash");
  if (digestWithout(source, "manifestSha256") !== manifestSha256)
    throw new AuthorityError("canonical source manifest digest differs");
  const schemaManifestSha256 = stringAt(source, "schemaManifestSha256");
  validDigest(schemaManifestSha256, "schema manifest hash");
  if (hashSchemaPinSubmanifest(files) !== schemaManifestSha256)
    throw new AuthorityError("canonical schema pin submanifest digest differs");
  const root = recordAt(authority, "host", "grant host")
    .rootAttestation as Record<string, unknown>;
  if (
    root.sourceCommit !== sourceCommit ||
    root.manifestSha256 !== manifestSha256 ||
    root.schemaManifestSha256 !== schemaManifestSha256
  )
    throw new AuthorityError(
      "Root host attestation is bound to another source/schema manifest",
    );
  validatePurposeContract(authority);
  const runner = recordAt(authority, "runner", "runner");
  const tools = recordAt(source, "tools", "source tools");
  const node = recordAt(tools, "node", "Node tool pin");
  const postgres = recordAt(
    recordAt(authority, "host", "host"),
    "postgres",
    "postgres host pin",
  );
  const packages = recordAt(source, "dependencyClosure", "dependencies")
    .packageManifests as Array<Record<string, unknown>>;
  const vitest = packages.find((entry) => entry.name === "vitest");
  if (!vitest)
    throw new AuthorityError("installed Vitest package is not pinned");
  const env = recordAt(runner, "environment", "runner environment");
  const envNames = [
    ...(env.inheritedNames as string[]),
    ...(env.runnerInjected as Array<Record<string, string>>).map(
      (entry) => entry.name,
    ),
    ...(env.derived as Array<Record<string, string>>).map(
      (entry) => entry.name,
    ),
  ]
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort();
  const runtime = {
    nodeVersion: stringAt(node, "version"),
    nodeBinarySha256: stringAt(node, "sha256"),
    postgresVersion: stringAt(postgres, "version"),
    vitestVersion: String(vitest.version),
    pnpmVersion: stringAt(recordAt(tools, "pnpm", "pnpm tool pin"), "version"),
    cwd: "apps/web" as const,
    argv: [...(runner.nodeArgv as string[]), ...(runner.mainArgv as string[])],
    environmentNames: envNames,
  };
  const targetInput = recordAt(authority, "target", "target");
  const targetClient = recordAt(targetInput, "client", "target client");
  const targetObserved = recordAt(targetInput, "observed", "target observed");
  const extensionsBefore = targetInput.extensionsBefore as Array<
    Record<string, string>
  >;
  const extensionsAfter = targetInput.extensionsAfter as Array<
    Record<string, string>
  >;
  const beforePlpgsql = extensionsBefore.find(
    (entry) => entry.name === "plpgsql",
  );
  const afterPgcrypto = extensionsAfter.find(
    (entry) => entry.name === "pgcrypto",
  );
  const afterPlpgsql = extensionsAfter.find(
    (entry) => entry.name === "plpgsql",
  );
  if (!beforePlpgsql || !afterPlpgsql)
    throw new AuthorityError("required plpgsql extension profile is missing");
  const target = {
    host: String(targetClient.host),
    port: Number(targetClient.port),
    database: String(targetClient.database),
    role: String(targetClient.role),
    owner: String(targetObserved.databaseOwner),
    expectedOid: String(targetObserved.databaseOid),
    currentUser: String(targetObserved.currentUser),
    sessionUser: String(targetObserved.sessionUser),
    serverVersionNum: Number(targetObserved.serverVersionNum),
    serverVersion: String(recordAt(recordAt(authority, "host", "host"), "postgres", "postgres").version),
    observedServerAddress: String(targetObserved.serverAddressRaw),
    observedServerPort: Number(targetObserved.serverPort),
    postmasterStart: String(targetObserved.postmasterStart),
    systemIdentifier: String(targetObserved.systemIdentifier),
    extensionsBefore,
    extensionsAfter,
    plpgsqlVersion: beforePlpgsql.version,
    plpgsqlOwner: beforePlpgsql.owner,
    plpgsqlSchema: beforePlpgsql.schema,
    pgcryptoVersion: afterPgcrypto?.version ?? "",
    pgcryptoOwner: afterPgcrypto?.owner ?? "",
    pgcryptoSchema: afterPgcrypto?.schema ?? "",
  };
  return {
    version: 2,
    authority: authority as unknown as NativeGrantAuthority,
    purpose: authority.purpose as Purpose,
    planSha256: String(recordAt(authority, "plan", "plan").sha256),
    planCommit: String(recordAt(authority, "plan", "plan").commit),
    sourceCommit,
    manifestSha256,
    runId: String(authority.runId),
    issuedAt: String(authority.issuedAt),
    expiresAt: String(authority.expiresAt),
    cleanupExpiresAt: String(authority.cleanupExpiresAt),
    target,
    sourceManifest: {
      ...source,
      sourceCommit,
      files: files.map((pin) => ({
        path: normalizePinPath(pin.path),
        bytes: Number(pin.bytes),
        sha256: String(pin.sha256),
        realPath: String(pin.realPath),
      })),
      runtime,
      authority,
    } as SourceManifest,
  };
}

export function assertAllowedEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[],
  derivedNames: readonly string[] = [],
) {
  const expected = new Set(names);
  const derived = new Set(derivedNames);
  for (const name of Object.keys(env)) {
    if (derived.has(name))
      throw new AuthorityError(
        `derived environment variable must be absent until authority validation: ${name}`,
      );
    if (
      /(?:DATABASE_URL|POSTGRES_URL|NEON|SUPABASE|PGHOST|PGPORT|PGDATABASE|PGUSER|PGSERVICE|PGOPTIONS|PGPASSFILE|PGSSLMODE)/i.test(
        name,
      )
    ) {
      if (name !== "PGPASSWORD")
        throw new AuthorityError(
          `database override environment variable is forbidden: ${name}`,
        );
    }
    if (env[name] !== undefined && !expected.has(name))
      throw new AuthorityError(
        `environment variable is outside the grant allowlist: ${name}`,
      );
  }
  for (const name of expected)
    if (env[name] === undefined && name === "HOME")
      throw new AuthorityError("HOME must retain the actual process value");
  if (env.NODE_ENV !== undefined && env.NODE_ENV !== "test")
    throw new AuthorityError(
      "NODE_ENV is accepted only as Vitest's fixed test value",
    );
  if (
    (env.VITEST !== undefined && env.VITEST !== "true") ||
    (env.VITEST_POOL_ID !== undefined &&
      !/^[1-9][0-9]{0,4}$/.test(env.VITEST_POOL_ID)) ||
    (env.VITEST_WORKER_ID !== undefined &&
      !/^[1-9][0-9]{0,4}$/.test(env.VITEST_WORKER_ID))
  ) {
    throw new AuthorityError(
      "Vitest runner environment must identify its single granted worker",
    );
  }
}

export async function assertRunnerExecution(
  grant: FixtureGrant,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Readonly<NativeProcessProfile> | null> {
  const authority = grant.authority;
  const runner = recordAt(authority, "runner", "runner");
  const environment = recordAt(runner, "environment", "runner environment");
  const inherited = environment.inheritedNames as string[];
  const injected = environment.runnerInjected as Array<Record<string, string>>;
  const derived = environment.derived as Array<Record<string, unknown>>;
  const injectedValues = new Map(
    injected.map((entry) => [entry.name, entry.value]),
  );
  const derivedNames = derived.map((entry) => String(entry.name));
  const expectedNames = new Set([
    ...inherited,
    ...injectedValues.keys(),
    ...(grant.purpose === "mvp-pilot-test-bootstrap" ? [] : ["VITEST_POOL_ID", "VITEST_WORKER_ID"]),
  ]);
  assertAllowedEnvironment(env, [...expectedNames], derivedNames);
  if (env.HOME !== environment.actualHome || env.HOME !== process.env.HOME)
    throw new AuthorityError("runner did not retain the actual HOME value");
  if (
    inherited.includes("PGPASSWORD") !==
    (environmentPasswordMode(authority) === "PGPASSWORD")
  )
    throw new AuthorityError(
      "PGPASSWORD inheritance differs from the attested authentication method",
    );
  for (const [name, value] of injectedValues) {
    if (env[name] !== value)
      throw new AuthorityError(
        `runner-injected ${name} differs from the Root-captured profile`,
      );
  }
  const cwd = await realpath(process.cwd());
  if (cwd !== runner.cwd)
    throw new AuthorityError(
      "runner cwd differs from the Root-captured canonical checkout",
    );
  const worker = recordAt(runner, "worker", "worker profile");
  const phase = String(runner.phase);
  const expectedArgv = phase === "bootstrap" ? runner.mainArgv : worker.argv;
  const expectedExecArgv =
    phase === "bootstrap" ? runner.nodeArgv : worker.execArgv;
  if (stableJson(process.argv.slice(1)) !== stableJson(expectedArgv))
    throw new AuthorityError(
      "actual process argv differs from its phase-specific Root-captured profile",
    );
  if (stableJson(process.execArgv) !== stableJson(expectedExecArgv))
    throw new AuthorityError(
      "actual process execArgv differs from its phase-specific Root-captured profile",
    );
  if (phase === "bootstrap") return null;
  if (phase !== "bootstrap") {
    const poolId = env.VITEST_POOL_ID;
    const workerId = env.VITEST_WORKER_ID;
    if (worker.idFormat !== "positive-safe-decimal" || !poolId || !workerId || !/^[1-9][0-9]*$/.test(poolId) || !/^[1-9][0-9]*$/.test(workerId) ||
      !Number.isSafeInteger(Number(poolId)) || !Number.isSafeInteger(Number(workerId)))
      throw new AuthorityError(
        "actual Vitest worker IDs are not positive safe decimal values",
      );
    const entrypoint = String(worker.entrypoint);
    const expectedEntrypoint = await realpath(
      isAbsolute(entrypoint) ? entrypoint : resolve(cwd, entrypoint),
    );
    const source = recordAt(authority, "source", "source manifest");
    const sourceFiles = source.files as Array<Record<string, unknown>>;
    const dependency = recordAt(source, "dependencyClosure", "source dependency closure");
    const dependencyMembers = dependency.members as Array<Record<string, unknown>>;
    const pinnedEntrypoints = [...sourceFiles, ...dependencyMembers].some((pin) => {
      const pinnedPath = typeof pin.realPath === "string"
        ? String(pin.realPath)
        : isAbsolute(String(pin.path))
          ? String(pin.path)
          : resolve(String(runner.cwd), "../..", String(pin.path));
      return resolve(pinnedPath) === expectedEntrypoint;
    });
    if (!pinnedEntrypoints)
      throw new AuthorityError("actual worker entrypoint is absent from the complete pinned source/dependency inventory");
    if (!process.argv[1] || (await realpath(process.argv[1])) !== expectedEntrypoint)
      throw new AuthorityError("actual worker entrypoint differs from the pinned worker member");
    const nodeTool = recordAt(recordAt(source, "tools", "source tools"), "node", "Node tool");
    const executablePath = await realpath(process.execPath);
    const pinnedNodePath = await realpath(String(nodeTool.path));
    const executableBytes = await readFile(executablePath);
    const executableStats = await stat(executablePath);
    if (executablePath !== pinnedNodePath || sha256(executableBytes) !== nodeTool.sha256)
      throw new AuthorityError("actual worker executable differs from the pinned Node bytes");
    const [bootIdRaw, processStatRaw, actualCwd] = await Promise.all([
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readFile("/proc/self/stat", "utf8"),
      realpath(process.cwd()),
    ]);
    const bootId = bootIdRaw.trim().toLowerCase();
    const statMatch = /^\d+ \((.*)\) ([\s\S]+)$/.exec(processStatRaw.trim());
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(bootId) || !statMatch)
      throw new AuthorityError("actual Linux process identity is unavailable");
    const statFields = statMatch[2].split(" ");
    const parentPid = Number(statFields[1]);
    const startTicks = statFields[19];
    if (!Number.isSafeInteger(parentPid) || parentPid < 1 || !/^[1-9][0-9]*$/.test(startTicks ?? ""))
      throw new AuthorityError("actual Linux parent/start identity is malformed");
    const capturedAt = new Date().toISOString().replace(/\.\d{3}Z$/, (part) => `${part.slice(0, 4)}000Z`);
    const profile: NativeProcessProfile = {
      capturedAt,
      bootId,
      pid: process.pid,
      parentPid,
      startTicks,
      executable: { path: executablePath, bytes: executableStats.size, sha256: sha256(executableBytes) },
      cwd: actualCwd,
      argv: [...process.argv],
      execArgv: [...process.execArgv],
      workerIds: { poolId, workerId },
    };
    return deepFreeze(profile) as NativeProcessProfile;
  }
  return null;
}

function validateInputInventoryShape(source: Record<string, unknown>): void {
  const inventory = recordAt(source, "inputInventory", "source input inventory");
  exactKeys(inventory, [
    "version",
    "trackedSourceSha256",
    "lockSha256",
    "packageManifestSetSha256",
    "resolvedDependencyRootsSha256",
    "sha256",
  ], "source input inventory");
  if (inventory.version !== 1 || inputInventoryDigest(source) !== inventory.sha256)
    throw new AuthorityError("canonical source input inventory digest/version differs");
  for (const key of ["trackedSourceSha256", "lockSha256", "packageManifestSetSha256", "resolvedDependencyRootsSha256", "sha256"])
    validDigest(inventory[key], `source input inventory ${key}`);
  const dependency = recordAt(source, "dependencyClosure", "source dependency closure");
  const resolvedRoots = dependency.resolvedRoots as Array<Record<string, unknown>>;
  if (inventory.resolvedDependencyRootsSha256 !== sha256(stableJson(resolvedRoots)))
    throw new AuthorityError("input inventory digest differs from the exact resolved dependency roots");
  const lock = (source.files as Array<Record<string, unknown>>).find((pin) => normalizePinPath(pin.path) === "pnpm-lock.yaml");
  if (!lock || inventory.lockSha256 !== lock.sha256)
    throw new AuthorityError("input inventory lock hash differs from its exact tracked source pin");
}

function inputInventoryDigest(source: Record<string, unknown>): string {
  const inventory = recordAt(source, "inputInventory", "source input inventory");
  const { sha256: _sha256, ...fields } = inventory;
  return sha256(stableJson(fields));
}

function environmentPasswordMode(authority: Record<string, unknown>): string {
  return String(
    recordAt(
      recordAt(authority, "host", "host"),
      "authentication",
      "authentication",
    ).passwordInput,
  );
}

export function assertTargetConnectionOptions(
  options: Record<string, unknown>,
  expectedApplicationNames: readonly string[] = [],
) {
  const keys = [
    "host",
    "port",
    "database",
    "username",
    "password",
    "ssl",
    "prepare",
    "max",
    "connect_timeout",
    "connection",
  ];
  exactKeys(options, keys, "postgres connection options");
  if (
    options.host !== TARGET.host ||
    options.port !== TARGET.port ||
    options.database !== TARGET.database ||
    options.username !== TARGET.role ||
    options.ssl !== false ||
    options.prepare !== false ||
    options.max !== 1 ||
    options.connect_timeout !== 10
  ) {
    throw new AuthorityError(
      "connection options do not match the fixed local fixture profile",
    );
  }
  const connection = asRecord(
    options.connection,
    "postgres connection settings",
  );
  const observer = String(connection.application_name).endsWith(":observer");
  exactKeys(
    connection,
    observer
      ? ["lock_timeout", "statement_timeout", "application_name", "default_transaction_read_only"]
      : ["lock_timeout", "statement_timeout", "application_name"],
    "postgres connection settings",
  );
  if (
    connection.lock_timeout !== BOOTSTRAP_BUDGETS.lockMs ||
    connection.statement_timeout !== BOOTSTRAP_BUDGETS.statementMs ||
    !expectedApplicationNames.includes(String(connection.application_name)) ||
    (observer && connection.default_transaction_read_only !== "on")
  ) {
    throw new AuthorityError(
      "bootstrap timeout/application settings differ from the reviewed profile",
    );
  }
}

export async function verifySourceFiles(
  root: string,
  manifest: SourceManifest,
): Promise<{ acceptedScope: string; currentCatalogCapture: Record<string, unknown[]>; acceptedPredecessor: Record<string, unknown> }> {
  const canonicalRoot = await realpath(root);
  const authority = manifest.authority;
  const source = recordAt(authority, "source", "source manifest");
  const host = recordAt(authority, "host", "host provenance");
  const predecessor = recordAt(authority, "predecessor", "predecessor");
  await verifyToolPins(canonicalRoot, source, host);
  await verifyTrackedSourceInventory(canonicalRoot, source);
  const sourcePins = source.files as Array<Record<string, unknown>>;
  if (authority.purpose === "mvp-pilot-native-b2")
    for (const path of b2Paths)
      if (!sourcePins.some((pin) => normalizePinPath(pin.path) === path))
        throw new AuthorityError(`B2 source closure omits its allocated identity file: ${path}`);
  const closure = recordAt(source, "importClosure", "source import closure");
  const closureMembers = closure.members as Array<Record<string, unknown>>;
  const sourcePaths = new Set(sourcePins.map((pin) => normalizePinPath(pin.path)));
  for (const workspaceRoot of APPROVED_WORKSPACE_PACKAGE_ROOTS) {
    const packageManifest = `${workspaceRoot}/package.json`;
    if (!sourcePaths.has(packageManifest) || !sourcePaths.has(`${workspaceRoot}/src/server-env.ts`))
      throw new AuthorityError(`approved workspace package ${workspaceRoot} lacks exact tracked-source/member pins`);
  }
  for (const pin of sourcePins) {
    normalizePinPath(pin.path);
    await verifyFilePin(canonicalRoot, pin, true);
  }
  await verifyLegacyFinancialTableDeclarations(canonicalRoot, sourcePins);
  for (const pin of closureMembers) {
    normalizePinPath(pin.path);
    await verifyFilePin(canonicalRoot, pin, true);
  }
  const entrypoints = (closure.entrypoints as string[]).map(normalizePinPath);
  const declaredMembers = new Set(
    closureMembers.map((pin) => normalizePinPath(pin.path)),
  );
  const requiredEntryPoints = [
    "apps/web/scripts/recovery/mvp-pilot-test-authority.ts",
    "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.ts",
    "apps/web/scripts/recovery/mvp-pilot-test-bootstrap.test.ts",
    "apps/web/scripts/recovery/mvp-pilot-test-native-guard.test.ts",
    "apps/web/scripts/recovery/vitest.mvp-pilot-native.config.ts",
    "apps/web/src/modules/billing/infrastructure/pilot.postgres.integration.test.ts",
  ];
  if (sourcePins.some((pin) => normalizePinPath(pin.path) === b2Paths[3]))
    requiredEntryPoints.push(b2Paths[3]);
  if (
    entrypoints.length === 0 ||
    requiredEntryPoints.some((path) => !entrypoints.includes(path)) ||
    declaredMembers.size === 0 ||
    [...declaredMembers].some((path) => !sourcePaths.has(path))
  )
    throw new AuthorityError("source input inventory contains edges, unpinned members, or omits a required execution entrypoint");
  if (entrypoints.some((path) => !declaredMembers.has(path)))
    throw new AuthorityError(
      "source import entrypoint is absent from the pinned closure",
    );
  await verifySymlinkPins(
    canonicalRoot,
    closure.links as Array<Record<string, unknown>>,
    [canonicalRoot],
  );

  const dependency = recordAt(
    source,
    "dependencyClosure",
    "dependency closure",
  );
  const roots = dependency.roots as string[];
  const expectedRoots = await Promise.all([
    realpath(resolve(canonicalRoot, "node_modules")),
    realpath(resolve(canonicalRoot, "apps/web/node_modules")),
    realpath("/workspace/slowlane-toolchain/node_modules"),
    ...APPROVED_WORKSPACE_PACKAGE_ROOTS.map((path) => realpath(resolve(canonicalRoot, path))),
  ]);
  if (
    stableJson([...roots].sort()) !== stableJson([...expectedRoots].sort()) ||
    new Set(roots).size !== 4
  )
    throw new AuthorityError(
      "dependency closure roots differ from the exact workspace/toolchain roots",
    );
  const dependencyRoots = roots.map((path) => resolve(path));
  const workspaceRootPaths = await Promise.all(APPROVED_WORKSPACE_PACKAGE_ROOTS.map((path) => realpath(resolve(canonicalRoot, path))));
  const dependencyMembers = dependency.members as Array<
    Record<string, unknown>
  >;
  if (
    dependencyMembers.length === 0 ||
    (dependency.packageManifests as unknown[]).length === 0
  )
    throw new AuthorityError("dependency byte closure is empty or lacks package/symlink provenance");
  const dependencyMemberPaths = new Set<string>();
  for (const pin of dependencyMembers) {
    const resolved = await verifyFilePin(canonicalRoot, pin, false);
    if (
      !dependencyRoots.some((base) => {
        const rel = relative(base, resolved);
        return Boolean(rel) && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
      })
    )
      throw new AuthorityError(
        "dependency byte member is outside the Root-pinned workspace roots",
      );
    dependencyMemberPaths.add(resolved);
  }
  await verifySymlinkPins(
    canonicalRoot,
    dependency.links as Array<Record<string, unknown>>,
    dependencyRoots,
  );
  await verifyPackageManifestPins(dependency);
  await verifyDependencyInputInventory(canonicalRoot, source, dependency, dependencyRoots, dependencyMemberPaths, workspaceRootPaths);
  await verifyHostPins(canonicalRoot, host);
  await verifyRootAttestation(
    canonicalRoot,
    source,
    host,
    recordAt(authority, "target", "grant target"),
    stringAt(authority, "issuedAt"),
  );
  return verifyPredecessorFiles(canonicalRoot, authority);
}

async function pinnedGitOutput(
  root: string,
  source: Record<string, unknown>,
  args: string[],
): Promise<Buffer> {
  const tools = recordAt(source, "tools", "source tools");
  const git = recordAt(tools, "git", "pinned Git executable");
  const executable = stringAt(git, "path");
  if (!isAbsolute(executable))
    throw new AuthorityError("pinned Git executable path must be absolute");
  const actualExecutable = await realpath(executable);
  if (actualExecutable !== git.realPath)
    throw new AuthorityError("pinned Git executable realpath changed");
  const result = await execFileAsync(executable, [
    "--no-pager",
    "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.untrackedCache=false",
    ...args,
  ], {
    cwd: root,
    env: {
      PATH: dirname(executable),
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      LC_ALL: process.env.LC_ALL,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
    },
    encoding: null,
    timeout: 5_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return Buffer.from(result.stdout as Buffer);
}

async function verifyTrackedSourceInventory(
  root: string,
  source: Record<string, unknown>,
): Promise<void> {
  const input = recordAt(source, "inputInventory", "source input inventory");
  const head = (await pinnedGitOutput(root, source, ["rev-parse", "HEAD"])).toString("utf8").trim();
  const tree = (await pinnedGitOutput(root, source, ["rev-parse", "HEAD^{tree}"])).toString("utf8").trim();
  if (head !== source.commit || tree !== source.gitTree)
    throw new AuthorityError("checked-out Git commit/tree differs from the Root-pinned source identity");
  const status = (await pinnedGitOutput(root, source, ["status", "--porcelain=v1", "--untracked-files=all"])).toString("utf8");
  if (status.length !== 0)
    throw new AuthorityError("source checkout has tracked changes or untracked inputs");
  const ignored = (await pinnedGitOutput(root, source, ["status", "--short", "--ignored=matching", "--untracked-files=all"])).toString("utf8");
  const allowedIgnored = new Set(["node_modules", "apps/web/node_modules", ".work", ".work/mvp-pilot-test"]);
  for (const line of ignored.split("\n").filter(Boolean)) {
    if (!line.startsWith("!! ")) continue;
    const ignoredPath = line.slice(3).replace(/\/$/, "");
    if (!allowedIgnored.has(ignoredPath))
      throw new AuthorityError(`ignored input is outside the finite dependency/private-output roots: ${ignoredPath}`);
  }
  const actualTrackedHash = await hashTrackedSourceBytes(root, source);
  if (actualTrackedHash !== input.trackedSourceSha256)
    throw new AuthorityError("complete tracked source bytes differ from the Root input inventory");
  const actualLockHash = await hashTrackedFile(root, source, "pnpm-lock.yaml");
  if (actualLockHash !== input.lockSha256)
    throw new AuthorityError("tracked pnpm lockfile differs from the Root input inventory");
  const packageManifestSetSha256 = await hashPackageManifestSet(root, source);
  if (packageManifestSetSha256 !== input.packageManifestSetSha256)
    throw new AuthorityError("tracked package manifest set differs from the Root input inventory");
}

async function hashTrackedSourceBytes(root: string, source: Record<string, unknown>): Promise<string> {
  const listing = await pinnedGitOutput(root, source, ["ls-tree", "-rz", "-l", "--full-tree", "HEAD"]);
  const hasher = createHash("sha256");
  const records = listing.toString("utf8").split("\0").filter(Boolean);
  if (!records.length) throw new AuthorityError("Git tracked source tree is empty");
  const seen = new Set<string>();
  for (const record of records) {
    const tab = record.indexOf("\t");
    if (tab < 0) throw new AuthorityError("Git tracked source entry is malformed");
    const [mode, type, objectId] = record.slice(0, tab).split(" ");
    const filePath = record.slice(tab + 1);
    if (!mode || type !== "blob" || !objectId || !filePath || mode === "160000" || seen.has(filePath))
      throw new AuthorityError(`unsupported or duplicate Git tracked source entry: ${filePath}`);
    seen.add(filePath);
    const absolute = resolve(root, filePath);
    const info = await lstat(absolute);
    hasher.update(`${mode}\0${filePath}\0`);
    if (mode === "120000") {
      if (!info.isSymbolicLink()) throw new AuthorityError(`tracked source symlink changed type: ${filePath}`);
      const linkText = await readlink(absolute);
      const referent = await realpath(absolute);
      if (!pathInside(root, referent)) throw new AuthorityError(`tracked source symlink escapes the approved checkout: ${filePath}`);
      hasher.update(`L\0${linkText}\0R\0${referent}\0${await hashReferentTree(absolute)}\n`);
    } else {
      if (!info.isFile() || info.isSymbolicLink())
        throw new AuthorityError(`tracked source file changed type: ${filePath}`);
      const actualMode = info.mode & 0o777;
      if ((mode === "100755") !== Boolean(actualMode & 0o111))
        throw new AuthorityError(`tracked source executable mode changed: ${filePath}`);
      const bytes = await readFile(absolute);
      hasher.update(`${actualMode}\0${sha256(bytes)}\n`);
    }
  }
  return hasher.digest("hex");
}

async function hashTrackedFile(root: string, source: Record<string, unknown>, path: string): Promise<string> {
  const tracked = (await pinnedGitOutput(root, source, ["ls-files", "--error-unmatch", "--", path]))
    .toString("utf8").trim();
  if (tracked !== path)
    throw new AuthorityError(`required input is not the exact tracked file ${path}`);
  const absolute = resolve(root, path);
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink())
    throw new AuthorityError(`required tracked input is not a regular file ${path}`);
  return sha256(await readFile(absolute));
}

async function hashPackageManifestSet(root: string, source: Record<string, unknown>): Promise<string> {
  const output = await pinnedGitOutput(root, source, ["ls-files", "-z", "--", "package.json", "**/package.json"]);
  const paths = output.toString("utf8").split("\0").filter(Boolean).sort();
  if (!paths.length) throw new AuthorityError("tracked package manifest set is empty");
  const hasher = createHash("sha256");
  for (const path of paths) {
    const bytes = await readFile(resolve(root, path));
    hasher.update(`${path}\0${sha256(bytes)}\n`);
  }
  return hasher.digest("hex");
}

function pathInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return Boolean(rel) && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function hashReferentTree(rootPath: string): Promise<string> {
  const hasher = createHash("sha256");
  const visitedDirectories = new Set<string>();
  const visitDirectory = async (path: string, relativePath: string): Promise<void> => {
    const real = await realpath(path);
    if (visitedDirectories.has(real)) {
      hasher.update(`DUP\0${relativePath}\0${real}\n`);
      return;
    }
    visitedDirectories.add(real);
    hasher.update(`D\0${relativePath}\0${real}\n`);
    const names = (await readdir(path)).sort();
    for (const name of names) await visit(join(path, name), `${relativePath}/${name}`);
  };
  const visit = async (path: string, relativePath: string): Promise<void> => {
    const info = await lstat(path);
    if (info.isSymbolicLink()) {
      const targetText = await readlink(path);
      hasher.update(`L\0${relativePath}\0${targetText}\n`);
      const target = await realpath(path);
      hasher.update(`R\0${relativePath}\0${target}\n`);
      const targetInfo = await stat(target);
      if (targetInfo.isDirectory()) await visitDirectory(target, `${relativePath}/@referent`);
      else if (targetInfo.isFile()) hasher.update(await readFile(target));
      else throw new AuthorityError(`unsupported symlink referent object: ${path}`);
      return;
    }
    if (info.isDirectory()) return visitDirectory(path, relativePath);
    if (!info.isFile()) throw new AuthorityError(`unsupported dependency input object: ${path}`);
    hasher.update(`F\0${relativePath}\0${info.mode & 0o777}\0${info.size}\n`);
    hasher.update(await readFile(path));
  };
  await visit(rootPath, ".");
  return hasher.digest("hex");
}

type DiscoveredPackage = {
  name: string;
  version: string;
  manifestPath: string;
  packageRoot: string;
  manifestSha256: string;
};

async function readPackageManifest(manifestPath: string): Promise<Record<string, unknown>> {
  const bytes = await readFile(manifestPath);
  let manifest: unknown;
  try { manifest = JSON.parse(bytes.toString("utf8")); }
  catch { throw new AuthorityError(`installed package manifest is invalid JSON: ${manifestPath}`); }
  return { ...asRecord(manifest, `installed package manifest ${manifestPath}`), __sha256: sha256(bytes) };
}

async function installedPackageRoot(from: ReturnType<typeof createRequire>, name: string): Promise<string> {
  for (const searchPath of from.resolve.paths(name) ?? []) {
    const manifestPath = join(searchPath, ...name.split("/"), "package.json");
    try {
      const manifest = await readPackageManifest(manifestPath);
      if (manifest.name === name) return realpath(dirname(manifestPath));
    } catch {
      // Packages without an installed manifest at this resolution root are not candidates.
    }
  }
  throw new AuthorityError(`required installed package cannot resolve from its pinned manifest: ${name}`);
}

async function discoverInstalledPackages(root: string): Promise<DiscoveredPackage[]> {
  const queue = [
    { manifestPath: resolve(root, "package.json"), includeDev: true },
    { manifestPath: resolve(root, "apps/web/package.json"), includeDev: true },
  ];
  const visited = new Set<string>();
  const found = new Map<string, DiscoveredPackage>();
  while (queue.length) {
    const current = queue.shift()!;
    const currentPath = await realpath(current.manifestPath);
    if (visited.has(currentPath)) continue;
    visited.add(currentPath);
    const manifest = await readPackageManifest(currentPath);
    const required = {
      ...(manifest.dependencies as Record<string, string> | undefined),
      ...(current.includeDev ? manifest.devDependencies as Record<string, string> | undefined : {}),
      ...(manifest.peerDependencies as Record<string, string> | undefined),
    };
    const optional = {
      ...(manifest.optionalDependencies as Record<string, string> | undefined),
      ...Object.fromEntries(Object.entries((manifest.peerDependenciesMeta as Record<string, { optional?: boolean }> | undefined) ?? {})
        .filter(([, metadata]) => metadata.optional)
        .map(([name]) => [name, "optional-peer"])),
    };
    const packageNames = [...new Set([...Object.keys(required), ...Object.keys(optional)])].sort();
    const from = createRequire(currentPath);
    for (const name of packageNames) {
      if (builtinModules.includes(name) || builtinModules.includes(`node:${name}`))
        continue;
      let packageRoot: string;
      try {
        packageRoot = await installedPackageRoot(from, name);
      } catch (error) {
        if (Object.hasOwn(optional, name)) continue;
        throw error;
      }
      const childManifestPath = await realpath(join(packageRoot, "package.json"));
      const child = await readPackageManifest(childManifestPath);
      if (child.name !== name || typeof child.version !== "string" || !child.version)
        throw new AuthorityError(`installed package identity differs: ${name}`);
      const pin: DiscoveredPackage = {
        name,
        version: child.version,
        manifestPath: childManifestPath,
        packageRoot,
        manifestSha256: String(child.__sha256),
      };
      found.set(`${name}\u0000${childManifestPath}`, pin);
      if (!visited.has(childManifestPath)) queue.push({ manifestPath: childManifestPath, includeDev: false });
    }
  }
  return [...found.values()].sort((left, right) => {
    const leftKey = `${left.name}\u0000${left.manifestPath}`;
    const rightKey = `${right.name}\u0000${right.manifestPath}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

async function discoverResolvedDependencyRoots(
  root: string,
  packageRoots?: DiscoveredPackage[],
): Promise<Array<{ path: string; sha256: string }>> {
  const packages = packageRoots ?? await discoverInstalledPackages(root);
  const paths = new Set(packages.map((item) => item.packageRoot));
  for (const binDirectory of [
    resolve(root, "node_modules/.bin"),
    resolve(root, "apps/web/node_modules/.bin"),
  ]) {
    try {
      const info = await stat(binDirectory);
      if (!info.isDirectory()) throw new AuthorityError(`dependency .bin root is not a directory: ${binDirectory}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const entry of await readdir(binDirectory)) paths.add(join(binDirectory, entry));
  }
  const roots = [...paths].sort();
  return Promise.all(roots.map(async (path) => ({ path, sha256: await hashReferentTree(path) })));
}

async function verifyDependencyInputInventory(
  root: string,
  source: Record<string, unknown>,
  dependency: Record<string, unknown>,
  dependencyRoots: string[],
  dependencyMemberPaths: Set<string>,
  workspaceRootPaths: string[],
): Promise<void> {
  const actualPackages = await discoverInstalledPackages(root);
  const suppliedPackages = dependency.packageManifests as Array<Record<string, unknown>>;
  if (suppliedPackages.length !== actualPackages.length)
    throw new AuthorityError("installed package manifest inventory is incomplete or has extras");
  const actualRoots = await discoverResolvedDependencyRoots(root, actualPackages);
  const suppliedRoots = dependency.resolvedRoots as Array<Record<string, unknown>>;
  if (stableJson(suppliedRoots) !== stableJson(actualRoots))
    throw new AuthorityError("resolved package/.bin referent inventory differs from the exact complete membership");
  const actualRootHashes = new Map(actualRoots.map((entry) => [entry.path, entry.sha256]));
  for (const [index, actual] of actualPackages.entries()) {
    const supplied = suppliedPackages[index];
    const suppliedManifest = stringAt(supplied, "manifestPath");
    if (!isAbsolute(suppliedManifest))
      throw new AuthorityError("installed package manifest path must be the exact absolute observed path");
    const resolvedManifest = await realpath(isAbsolute(suppliedManifest) ? suppliedManifest : resolve(root, suppliedManifest));
    if (supplied.name !== actual.name || supplied.version !== actual.version || resolvedManifest !== actual.manifestPath ||
      supplied.manifestSha256 !== actual.manifestSha256 || supplied.referentTreeSha256 !== undefined &&
      supplied.referentTreeSha256 !== actualRootHashes.get(actual.packageRoot))
      throw new AuthorityError(`installed package inventory differs from the exact resolved package tree: ${actual.name}`);
    if (supplied.referentTreeSha256 === undefined)
      throw new AuthorityError(`installed package lacks a complete referent-tree digest: ${actual.name}`);
    const packageRel = relative(actual.packageRoot, resolvedManifest);
    if (packageRel !== "package.json")
      throw new AuthorityError(`installed package manifest is not at its exact package root: ${actual.name}`);
  }
  for (const manifest of suppliedPackages) {
    const manifestPath = stringAt(manifest, "manifestPath");
    const resolved = await realpath(isAbsolute(manifestPath) ? manifestPath : resolve(root, manifestPath));
    if (!dependencyMemberPaths.has(resolved))
      throw new AuthorityError("installed package manifest lacks its explicit source-byte pin");
  }
  const inventory = recordAt(source, "inputInventory", "source input inventory");
  if (inventory.resolvedDependencyRootsSha256 !== sha256(stableJson(actualRoots)))
    throw new AuthorityError("resolved package/.bin referent digest differs from the input inventory");
  const dependencyRootRealPaths = dependencyRoots.map((item) => resolve(item));
  for (const item of actualRoots) {
    const actualPath = await realpath(item.path);
    const insideNodeModules = dependencyRootRealPaths
      .filter((base) => !workspaceRootPaths.includes(base))
      .some((base) => pathInside(base, actualPath));
    const exactWorkspacePackageRoot = workspaceRootPaths.some((base) => resolve(base) === actualPath);
    if (!insideNodeModules && !exactWorkspacePackageRoot)
      throw new AuthorityError(`resolved dependency root escapes the exact node_modules and tracked workspace roots: ${item.path}`);
  }
}

async function verifyLegacyFinancialTableDeclarations(
  root: string,
  sourcePins: Array<Record<string, unknown>>,
): Promise<void> {
  const relativePath = "apps/web/drizzle/0010_billing.sql";
  const pin = sourcePins.find((item) => normalizePinPath(item.path) === relativePath);
  const expectedHash = CANONICAL_SQL.find(([filename]) => filename === "0010_billing.sql")?.[1];
  if (!pin || pin.sha256 !== expectedHash)
    throw new AuthorityError("legacy financial table validation lacks its exact canonical SQL pin");
  const bytes = await readFile(resolve(root, relativePath));
  if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
    throw new AuthorityError("legacy financial SQL bytes changed during declaration validation");
  const sql = bytes.toString("utf8");
  const createStarts = [...sql.matchAll(/^\s*CREATE\s+TABLE\b/gim)];
  const declarations = [...sql.matchAll(/^\s*CREATE\s+TABLE\s+(?:(?:IF\s+NOT\s+EXISTS)\s+)?(?:(?:"([^"]+)"|([a-z_][a-z0-9_$]*))\s*\.\s*)?(?:"([^"]+)"|([a-z_][a-z0-9_$]*))\s*\(/gim)];
  if (createStarts.length !== declarations.length)
    throw new AuthorityError("0010_billing.sql contains an unsupported table declaration form");
  const declared: string[] = [];
  for (const match of declarations) {
    const schema = match[1] ?? match[2] ?? "public";
    const name = match[3] ?? match[4];
    if (schema !== "public" || !name)
      throw new AuthorityError("legacy financial table declaration is not an exact public table");
    declared.push(name);
  }
  if (declared.length !== LEGACY_FINANCIAL_TABLES.length ||
    stableJson(declared.slice().sort()) !== stableJson([...LEGACY_FINANCIAL_TABLES].sort()) ||
    new Set(declared).size !== declared.length)
    throw new AuthorityError("0010_billing.sql CREATE TABLE declarations differ from the exact 26-table financial set");
}

async function verifyFilePin(
  root: string,
  pin: Record<string, unknown>,
  inRepository: boolean,
): Promise<string> {
  const filePath = stringAt(pin, "path");
  const absolute = isAbsolute(filePath)
    ? resolve(filePath)
    : resolve(root, filePath);
  const resolved = await realpath(absolute);
  const expectedReal = stringAt(pin, "realPath");
  if (resolved !== expectedReal)
    throw new AuthorityError(`pinned file realpath changed: ${filePath}`);
  const rel = relative(root, resolved);
  if (inRepository && (!rel || rel.startsWith(`..${sep}`) || isAbsolute(rel)))
    throw new AuthorityError("source closure file escaped the exact checkout");
  const info = await lstat(absolute);
  if (info.isSymbolicLink() || !info.isFile())
    throw new AuthorityError(
      `pinned source is not a regular file: ${filePath}`,
    );
  const bytes = await readFile(absolute);
  if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
    throw new AuthorityError(`pinned file bytes differ: ${filePath}`);
  return resolved;
}

async function verifySymlinkPins(
  root: string,
  pins: Array<Record<string, unknown>>,
  allowedRoots: string[],
): Promise<void> {
  for (const pin of pins) {
    const filePath = stringAt(pin, "path");
    const absolute = isAbsolute(filePath)
      ? resolve(filePath)
      : resolve(root, filePath);
    const info = await lstat(absolute);
    if (!info.isSymbolicLink())
      throw new AuthorityError(`pinned link is not a symlink: ${filePath}`);
    const targetText = await readlink(absolute);
    const targetBytes = Buffer.from(targetText, "utf8");
    if (
      targetText !== pin.targetText ||
      targetBytes.byteLength !== pin.bytes ||
      sha256(targetBytes) !== pin.sha256
    )
      throw new AuthorityError(`pinned symlink text changed: ${filePath}`);
    const resolved = await realpath(absolute);
    if (
      resolved !== pin.realPath ||
      !allowedRoots.some((base) => {
        const rel = relative(base, resolved);
        return !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
      })
    )
      throw new AuthorityError(
        `pinned symlink resolves outside its attested roots: ${filePath}`,
      );
  }
}

async function verifyPackageManifestPins(
  dependency: Record<string, unknown>,
) {
  const members = dependency.members as Array<Record<string, unknown>>;
  const byPath = new Map(members.map((pin) => [String(pin.path), pin]));
  const memberRealPaths = new Set(members.map((pin) => String(pin.realPath)));
  for (const item of dependency.packageManifests as Array<
    Record<string, unknown>
  >) {
    const name = stringAt(item, "name");
    const manifestPath = stringAt(item, "manifestPath");
    const pin = byPath.get(manifestPath);
    if (!pin || pin.sha256 !== item.manifestSha256)
      throw new AuthorityError(`package manifest pin is unbound: ${name}`);
    const manifestBytes = await readFile(stringAt(pin, "realPath"));
    if (manifestBytes.byteLength !== pin.bytes || sha256(manifestBytes) !== pin.sha256)
      throw new AuthorityError(`package manifest bytes changed after pin verification: ${name}`);
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as Record<string, unknown>;
    if (manifest.name !== name || manifest.version !== item.version)
      throw new AuthorityError(
        `installed package manifest identity differs: ${name}`,
      );
    if (!Array.isArray(item.entrypoints) || item.entrypoints.length === 0)
      throw new AuthorityError(
        `package manifest has no pinned runtime entrypoints: ${name}`,
      );
    for (const entry of item.entrypoints as string[]) {
      const candidate = String(entry);
      const member = byPath.get(candidate);
      const resolved = member
        ? String(member.realPath)
        : candidate.startsWith("/")
          ? await realpath(candidate)
          : undefined;
      if (!resolved || !memberRealPaths.has(resolved))
        throw new AuthorityError(
          `package runtime entrypoint is outside the actual byte closure: ${name}`,
        );
    }
  }
  for (const required of [
    "postgres",
    "drizzle-orm",
    "vitest",
    "typescript",
    "tsx",
  ])
    if (
      !(dependency.packageManifests as Array<Record<string, unknown>>).some(
        (item) => item.name === required,
      )
    )
      throw new AuthorityError(
        `required installed package closure is missing ${required}`,
      );
}


export async function verifyToolPins(
  root: string,
  source: Record<string, unknown>,
  host: Record<string, unknown>,
) {
  const tools = recordAt(source, "tools", "tools");
  const node = recordAt(tools, "node", "Node tool");
  const expectedNode = await realpath(
    "/workspace/slowlane-toolchain/node_modules/.bin/node",
  );
  if (
    node.path !== "/workspace/slowlane-toolchain/node_modules/.bin/node" ||
    node.realPath !== expectedNode
  )
    throw new AuthorityError("absolute pinned Node tool path differs");
  const git = recordAt(tools, "git", "Git tool");
  for (const pin of [node, recordAt(tools, "pnpm", "pnpm tool"), git]) {
    const resolved = await realpath(stringAt(pin, "path"));
    if (resolved !== pin.realPath)
      throw new AuthorityError("pinned tool realpath differs");
    const bytes = await readFile(resolved);
    if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
      throw new AuthorityError("pinned tool bytes differ");
  }
  const gitVersion = (await pinnedGitOutput(root, source, ["--version"]))
    .toString("utf8")
    .trim();
  if (gitVersion !== git.version)
    throw new AuthorityError("pinned Git executable version differs");
  for (const pin of tools.loaders as Array<Record<string, unknown>>)
    await verifyFilePin(root, pin, false);
  const expectedProcess = await realpath(process.execPath);
  if (
    expectedProcess !== node.realPath ||
    process.version.slice(1) !== node.version ||
    sha256(await readFile(process.execPath)) !== node.sha256
  )
    throw new AuthorityError(
      "running launcher/worker Node differs from the pinned tool bytes",
    );
  void host;
}

async function verifyHostPins(root: string, host: Record<string, unknown>) {
  const container = recordAt(host, "container", "container provenance");
  await verifyFilePin(
    root,
    recordAt(container, "runtimeExecutable", "container runtime"),
    false,
  );
  const postgres = recordAt(host, "postgres", "postgres provenance");
  await verifyFilePin(
    root,
    recordAt(postgres, "serverExecutable", "postgres executable"),
    false,
  );
  for (const pin of postgres.sharedLibraries as Array<Record<string, unknown>>)
    await verifyFilePin(root, pin, false);
  for (const extension of postgres.extensionFiles as Array<
    Record<string, unknown>
  >) {
    for (const key of ["control", "scripts", "libraries"])
      for (const pin of extension[key] as Array<Record<string, unknown>>)
        await verifyFilePin(root, pin, false);
  }
}

async function verifyRootAttestation(
  root: string,
  source: Record<string, unknown>,
  host: Record<string, unknown>,
  target: Record<string, unknown>,
  issuedAtText: string,
) {
  const attestation = recordAt(
    host,
    "rootAttestation",
    "Root host attestation",
  );
  const bytes = await readPinnedPrivateBytes(root, attestation, undefined, source);
  let value: Record<string, unknown>;
  try { value = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>; }
  catch { throw new AuthorityError("Root host attestation is not valid JSON"); }
  exactKeys(value, ["version", "observedAt", "source", "target", "host"], "Root host attestation");
  if (value.version !== 1) throw new AuthorityError("Root host attestation version is unsupported");
  const observedAtText = stringAt(value, "observedAt");
  const observedAt = Date.parse(observedAtText);
  const issuedAt = Date.parse(issuedAtText);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(observedAtText) ||
    !Number.isFinite(observedAt) || Date.now() - observedAt > 300_000 || observedAt - Date.now() > 5_000)
    throw new AuthorityError("Root host observation is stale or future-dated");
  const sourceBody = recordAt(value, "source", "attested source");
  exactKeys(sourceBody, ["commit", "manifestSha256", "schemaManifestSha256"], "attested source");
  if (stableJson(sourceBody) !== stableJson({ commit: source.commit, manifestSha256: source.manifestSha256, schemaManifestSha256: source.schemaManifestSha256 }))
    throw new AuthorityError("Root host attestation does not bind exact source and schema hashes");
  if (observedAt - issuedAt > 5_000 || issuedAt - observedAt > 300_000)
    throw new AuthorityError("Root host capture is outside the issuance observation window");
  const targetBody = recordAt(value, "target", "attested target");
  exactKeys(targetBody, ["client", "observed", "extensionsBefore"], "attested target");
  const targetExpected = { client: target.client, observed: target.observed, extensionsBefore: target.extensionsBefore };
  if (stableJson(targetBody) !== stableJson(targetExpected))
    throw new AuthorityError("Root host attestation target differs from the exact grant target identity");
  const hostBody = recordAt(value, "host", "attested host");
  exactKeys(hostBody, ["container", "postgres", "authentication", "roleReview"], "attested host");
  const { rootAttestation: _rootAttestation, ...expectedHost } = host as Record<string, unknown>;
  if (stableJson(hostBody) !== stableJson(expectedHost))
    throw new AuthorityError("Root host attestation host facts differ from the exact grant provenance");
}

async function readPinnedPrivateBytes(
  root: string,
  pin: Record<string, unknown>,
  expectedRunId?: string,
  source?: Record<string, unknown>,
): Promise<Buffer> {
  const value = stringAt(pin, "path");
  const absolute = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const rel = relative(root, absolute).split(sep).join("/");
  if (!rel.startsWith(".work/mvp-pilot-test/") ||
    (expectedRunId && !rel.startsWith(`.work/mvp-pilot-test/${expectedRunId}/`)))
    throw new AuthorityError("private pinned file is outside its exact pilot artifact path");
  if (await realpath(absolute) !== absolute)
    throw new AuthorityError("private pinned file path is symlinked or noncanonical");
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
    throw new AuthorityError("private pinned file must be a mode-0600 regular file");
  const bytes = await readFile(absolute);
  if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
    throw new AuthorityError("private pinned file bytes differ from the Root grant");
  let cursor = root;
  for (const part of rel.split("/").slice(0, -1)) {
    cursor = resolve(cursor, part);
    const component = await lstat(cursor);
    if (component.isSymbolicLink() || !component.isDirectory() || (component.mode & 0o077) !== 0)
      throw new AuthorityError("private pinned file parents must be private and symlink-free");
  }
  if (!source) throw new AuthorityError("private artifact ignore verification lacks the exact pinned source tools");
  const ignored = await pinnedGitOutput(root, source, ["check-ignore", "-q", rel]).then(() => true, () => false);
  if (!ignored) throw new AuthorityError("private pinned file is not Git-ignored");
  return bytes;
}

async function verifyPredecessorFiles(
  root: string,
  authority: Record<string, unknown>,
): Promise<{ acceptedScope: string; currentCatalogCapture: Record<string, unknown[]>; acceptedPredecessor: Record<string, unknown> }> {
  const source = recordAt(authority, "source", "grant source");
  const target = recordAt(authority, "target", "grant target");
  const host = recordAt(authority, "host", "grant host");
  const predecessorPin = recordAt(authority, "predecessor", "grant predecessor");
  const bundlePin = recordAt(predecessorPin, "rootDecision", "Root acceptance bundle pin");
  const bundleBytes = await readPinnedPrivateBytes(root, bundlePin, stringAt(predecessorPin, "runId"), source);
  const bundle = parseJsonRecord(bundleBytes, "Root predecessor acceptance bundle");
  return validateRootAcceptanceBundle(root, authority, bundle, bundleBytes, bundlePin, source, target, host);
}

function parseJsonRecord(bytes: Uint8Array, label: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.from(bytes).toString("utf8")); }
  catch { throw new AuthorityError(`${label} is not valid JSON`); }
  return asRecord(parsed, label);
}

function validateSourceIdentity(value: unknown, label: string): Record<string, unknown> {
  const source = asRecord(value, label);
  exactKeys(source, ["commit", "manifestSha256", "schemaManifestSha256"], label);
  if (!/^[a-f0-9]{40}$/.test(String(source.commit))) throw new AuthorityError(`${label} commit is invalid`);
  validDigest(source.manifestSha256, `${label} manifest hash`);
  validDigest(source.schemaManifestSha256, `${label} schema manifest hash`);
  return source;
}

function validateBundleTarget(value: unknown, label: string): Record<string, unknown> {
  const target = asRecord(value, label);
  exactKeys(target, ["databaseOid", "databaseName", "databaseOwner", "currentUser", "sessionUser", "serverAddressRaw", "serverPort", "serverVersionNum", "postmasterStart", "systemIdentifier", "containerId", "imageDigest"], label);
  for (const key of ["databaseOid", "systemIdentifier"])
    if (!/^[1-9][0-9]{0,19}$/.test(String(target[key]))) throw new AuthorityError(`${label}.${key} is not a positive decimal`);
  if (Number(target.databaseOid) > 4_294_967_295)
    throw new AuthorityError(`${label}.databaseOid exceeds PostgreSQL's unsigned OID range`);
  for (const key of ["databaseName", "databaseOwner", "currentUser", "sessionUser", "serverAddressRaw", "postmasterStart", "containerId", "imageDigest"])
    if (typeof target[key] !== "string" || !String(target[key]).length) throw new AuthorityError(`${label}.${key} is empty`);
  if (!Number.isSafeInteger(target.serverPort) || Number(target.serverPort) < 1 || Number(target.serverPort) > 65_535 || !Number.isSafeInteger(target.serverVersionNum))
    throw new AuthorityError(`${label} backend port/server version is invalid`);
  if (!/^[a-f0-9]{64}$/.test(String(target.containerId)) || !/^sha256:[a-f0-9]{64}$/.test(String(target.imageDigest)))
    throw new AuthorityError(`${label} host container identity is incomplete`);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(String(target.postmasterStart)))
    throw new AuthorityError(`${label} postmaster timestamp is invalid`);
  return target;
}

function grantTargetProjection(
  target: Record<string, unknown>,
  host: Record<string, unknown>,
): Record<string, unknown> {
  const client = recordAt(target, "client", "grant target client");
  const observed = recordAt(target, "observed", "grant target observation");
  const container = recordAt(host, "container", "grant container");
  return {
    databaseOid: observed.databaseOid,
    databaseName: client.database,
    databaseOwner: observed.databaseOwner,
    currentUser: observed.currentUser,
    sessionUser: observed.sessionUser,
    serverAddressRaw: observed.serverAddressRaw,
    serverPort: observed.serverPort,
    serverVersionNum: observed.serverVersionNum,
    postmasterStart: observed.postmasterStart,
    systemIdentifier: observed.systemIdentifier,
    containerId: container.id,
    imageDigest: container.imageDigest,
  };
}

function validateRef(value: unknown, label: string): Record<string, unknown> {
  const ref = asRecord(value, label);
  exactKeys(ref, ["path", "bytes", "sha256"], label);
  if (typeof ref.path !== "string" || !String(ref.path).length || !Number.isSafeInteger(ref.bytes) || Number(ref.bytes) < 0)
    throw new AuthorityError(`${label} path/byte count is invalid`);
  validDigest(ref.sha256, `${label} hash`);
  return ref;
}

function refFromGrantPin(pin: Record<string, unknown>): Record<string, unknown> {
  return { path: pin.path, bytes: pin.bytes, sha256: pin.sha256 };
}

function sameRef(left: unknown, right: unknown): boolean {
  return stableJson(left) === stableJson(right);
}

function ensureTimestamp(value: unknown, label: string): number {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value))
    throw new AuthorityError(`${label} must be microsecond UTC`);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new AuthorityError(`${label} is invalid`);
  return timestamp;
}

async function validateRootAcceptanceBundle(
  root: string,
  authority: Record<string, unknown>,
  bundle: Record<string, unknown>,
  bundleBytes: Buffer,
  bundleGrantPin: Record<string, unknown>,
  grantSourceValue: Record<string, unknown>,
  grantTargetValue: Record<string, unknown>,
  grantHost: Record<string, unknown>,
): Promise<{ acceptedScope: string; currentCatalogCapture: Record<string, unknown[]>; acceptedPredecessor: Record<string, unknown> }> {
  exactKeys(bundle, ["version", "kind", "acceptedScope", "forPurpose", "predecessor", "currentCapture", "currentSource", "compatibility", "decision", "executionObservation"], "Root acceptance bundle");
  if (bundle.version !== 1 || bundle.kind !== "mvp-pilot-root-predecessor-acceptance" || bundle.decision === undefined)
    throw new AuthorityError("Root acceptance bundle kind/version is invalid");
  const predecessorPin = recordAt(authority, "predecessor", "grant predecessor");
  const prior = recordAt(bundle, "predecessor", "bundle predecessor");
  exactKeys(prior, ["purpose", "runId", "source", "target", "terminalKind", "terminalReceipt", "catalog", "completeDataImages", "idlePidInventory", "acknowledgements"], "bundle predecessor");
  const previousSource = validateSourceIdentity(prior.source, "predecessor source");
  const currentSource = validateSourceIdentity(bundle.currentSource, "current source");
  const grantSource = validateSourceIdentity({commit: grantSourceValue.commit, manifestSha256: grantSourceValue.manifestSha256, schemaManifestSha256: grantSourceValue.schemaManifestSha256}, "grant source");
  const priorTarget = validateBundleTarget(prior.target, "predecessor target");
  const grantTarget = validateBundleTarget(grantTargetProjection(grantTargetValue, grantHost), "grant target");
  if (stableJson(priorTarget) !== stableJson(grantTarget)) throw new AuthorityError("predecessor target differs from exact grant/host target facts");
  if (stableJson(currentSource) !== stableJson(grantSource)) throw new AuthorityError("current capture source differs from this grant");
  const currentCapture = recordAt(bundle, "currentCapture", "current capture");
  exactKeys(currentCapture, ["runId", "capturedAt", "source", "target", "catalog", "completeDataImages", "idlePidInventory", "collectorSource"], "current capture");
  const currentRunId = stringAt(currentCapture, "runId");
  if (!/^pilot-[a-z0-9][a-z0-9-]{0,47}$/.test(currentRunId) || currentRunId === prior.runId)
    throw new AuthorityError("current capture run identity is invalid or reused");
  const currentCaptureAt = ensureTimestamp(currentCapture.capturedAt, "current capture timestamp");
  if (stableJson(validateSourceIdentity(currentCapture.source, "current capture source")) !== stableJson(currentSource) ||
    stableJson(validateBundleTarget(currentCapture.target, "current capture target")) !== stableJson(grantTarget))
    throw new AuthorityError("current capture source/target differs from the exact grant");
  const decision = recordAt(bundle, "decision", "Root decision");
  exactKeys(decision, ["accepted", "issuedAt", "expiresAt", "independentStructuralReview", "independentBehaviorReview"], "Root decision");
  if (decision.accepted !== true) throw new AuthorityError("Root acceptance decision is not explicitly accepted");
  const decisionIssued = ensureTimestamp(decision.issuedAt, "Root decision issuedAt");
  const decisionExpires = ensureTimestamp(decision.expiresAt, "Root decision expiresAt");
  if (decisionIssued > Date.now() || decisionExpires <= Date.now() || decisionExpires <= decisionIssued)
    throw new AuthorityError("Root acceptance decision is not current");
  const grantIssued = Date.parse(String(authority.issuedAt));
  const grantExpires = Date.parse(String(authority.expiresAt));
  if (grantIssued < decisionIssued || grantExpires > decisionExpires)
    throw new AuthorityError("grant window is outside the Root acceptance decision window");
  for (const key of ["independentStructuralReview", "independentBehaviorReview"])
    if (decision[key] !== null) validateRef(decision[key], `decision ${key}`);
  const scopePurpose: Record<string, { purpose: string; grantKind: string; grantPhase: string; predecessorPurpose: string; terminalKind: string }> = {
    "fresh-empty": {purpose: "mvp-pilot-test-bootstrap", grantKind: "fresh-empty", grantPhase: "root-target-baseline", predecessorPurpose: "root-target-baseline", terminalKind: "root-fresh-target-baseline"},
    "structural-ratified": {purpose: "mvp-pilot-native-b1", grantKind: "structural-ratified", grantPhase: "bootstrap-structural", predecessorPurpose: "mvp-pilot-test-bootstrap", terminalKind: "bootstrap-awaiting-structural-review"},
    "b1-ratified": {purpose: "mvp-pilot-native-b2", grantKind: "b1-ratified", grantPhase: "native-b1", predecessorPurpose: "mvp-pilot-native-b1", terminalKind: "native-awaiting-b1-review"},
  };
  const mapping = scopePurpose[String(bundle.acceptedScope)];
  if (!mapping || bundle.forPurpose !== mapping.purpose || authority.purpose !== mapping.purpose ||
    predecessorPin.kind !== mapping.grantKind || predecessorPin.phase !== mapping.grantPhase ||
    prior.purpose !== mapping.predecessorPurpose || prior.terminalKind !== mapping.terminalKind || prior.runId !== predecessorPin.runId)
    throw new AuthorityError("Root acceptance scope/purpose/predecessor chain is not closed");
  if ((bundle.acceptedScope === "fresh-empty" && decision.independentBehaviorReview !== null) ||
    (bundle.acceptedScope !== "fresh-empty" && decision.independentStructuralReview === null) ||
    (bundle.acceptedScope === "b1-ratified" && decision.independentBehaviorReview === null))
    throw new AuthorityError("Root acceptance is missing its phase-required independent review");
  if (bundle.acceptedScope === "fresh-empty" && decision.independentStructuralReview === null)
    throw new AuthorityError("fresh target decision lacks its independent baseline/provenance review");
  const compatibility = recordAt(bundle, "compatibility", "source compatibility");
  exactKeys(compatibility, ["schemaUnchanged", "sourceChangeApproved", "reviewReceipt"], "source compatibility");
  if (compatibility.schemaUnchanged !== true || previousSource.schemaManifestSha256 !== currentSource.schemaManifestSha256 || currentSource.schemaManifestSha256 !== grantSource.schemaManifestSha256)
    throw new AuthorityError("predecessor/current/grant schema manifests are not unchanged");
  const sourceSame = previousSource.commit === currentSource.commit && previousSource.manifestSha256 === currentSource.manifestSha256;
  if (sourceSame) {
    if (compatibility.sourceChangeApproved !== false || compatibility.reviewReceipt !== null)
      throw new AuthorityError("unchanged source must not carry a source-change approval");
  } else {
    if (compatibility.sourceChangeApproved !== true || compatibility.reviewReceipt === null)
      throw new AuthorityError("changed source lacks its independent compatibility review");
    const reviewRef = validateRef(compatibility.reviewReceipt, "source compatibility review");
    const reviewBytes = await readAcceptanceRef(root, reviewRef, undefined, recordAt(authority, "source", "grant source"));
    await validateCompatibilityReview(
      root,
      parseJsonRecord(reviewBytes, "source compatibility review"),
      recordAt(authority, "source", "grant source"),
      previousSource,
      currentSource,
      grantTarget,
      decisionIssued,
    );
  }
  if (bundleGrantPin.bytes !== bundleBytes.byteLength || bundleGrantPin.sha256 !== sha256(bundleBytes))
    throw new AuthorityError("Root acceptance bundle raw bytes differ from the grant pin");
  const verified = await validateAcceptanceEvidence(root, authority, bundle, prior, currentCapture, previousSource, currentSource, grantTarget, bundleBytes);
  if (bundle.acceptedScope === "b1-ratified") {
    const observationRef = validateRef(bundle.executionObservation, "Root execution observation");
    await validateExecutionObservation(root, observationRef, authority, prior, previousSource, {
      decisionIssued,
      currentCaptureAt,
      target: priorTarget,
    });
  } else if (bundle.executionObservation !== null) {
    throw new AuthorityError("only a B1 predecessor acceptance may contain an execution observation");
  }
  return { acceptedScope: String(bundle.acceptedScope), currentCatalogCapture: verified.currentCatalogCapture, acceptedPredecessor: bundle };
}

async function validateExecutionObservation(
  root: string,
  ref: Record<string, unknown>,
  currentAuthority: Record<string, unknown>,
  predecessor: Record<string, unknown>,
  predecessorSourceIdentity: Record<string, unknown>,
  acceptance: { decisionIssued: number; currentCaptureAt: number; target: Record<string, unknown> },
): Promise<void> {
  const runId = stringAt(predecessor, "runId");
  const source = recordAt(currentAuthority, "source", "current source");
  const bytes = await readAcceptanceRef(root, ref, runId, source);
  const observation = parseJsonRecord(bytes, "Root execution observation");
  exactKeys(observation, ["version", "kind", "purpose", "runId", "authority", "invocation", "source", "inputsBefore", "inputsAfter", "launch", "processes", "guardReports", "coverage", "startedAt", "endedAt", "exitCode", "timedOut", "log", "results"], "Root execution observation");
  if (observation.version !== 1 || observation.kind !== "mvp-pilot-root-execution-observation" || observation.purpose !== "mvp-pilot-native-b1" || observation.runId !== runId)
    throw new AuthorityError("Root execution observation kind, purpose, or run differs from the accepted B1 predecessor");
  if (stableJson(validateSourceIdentity(observation.source, "execution observation source")) !== stableJson(predecessorSourceIdentity))
    throw new AuthorityError("execution observation source differs from the accepted B1 source");
  const inputsBefore = validateInputObservation(observation.inputsBefore, "execution inputsBefore");
  const inputsAfter = validateInputObservation(observation.inputsAfter, "execution inputsAfter");
  if (stableJson(inputsBefore) !== stableJson(inputsAfter))
    throw new AuthorityError("execution input inventory changed during the native run");
  const historicalRef = validateRef(observation.authority, "historical B1 grant ref");
  const invocationRef = validateRef(observation.invocation, "historical B1 invocation ref");
  const historicalBytes = await readAcceptanceRef(root, historicalRef, undefined, source);
  const historicalRaw = parseJsonRecord(historicalBytes, "historical B1 grant");
  const historical = validateRatifiedGrantShape(historicalRaw);
  const historicalPlan = recordAt(historical, "plan", "historical B1 plan");
  if (historicalPlan.commit !== PLAN_COMMIT || historicalPlan.sha256 !== PLAN_SHA256)
    throw new AuthorityError("historical B1 grant uses an unknown ratified plan version");
  validatePurposeContract(historical);
  if (historical.purpose !== "mvp-pilot-native-b1" || historical.runId !== runId)
    throw new AuthorityError("execution observation historical authority is not this B1 run");
  const fixtureBinding = requireNativeFixtureBinding("mvp-pilot-native-b1");
  const issuedAt = ensureTimestamp(historical.issuedAt, "historical B1 grant issuedAt");
  const expiresAt = ensureTimestamp(historical.expiresAt, "historical B1 grant expiresAt");
  const cleanupExpiresAt = ensureTimestamp(historical.cleanupExpiresAt, "historical B1 grant cleanupExpiresAt");
  const startedAt = ensureTimestamp(observation.startedAt, "execution startedAt");
  const endedAt = ensureTimestamp(observation.endedAt, "execution endedAt");
  if (issuedAt > startedAt || startedAt > expiresAt || endedAt > cleanupExpiresAt || endedAt > acceptance.decisionIssued || endedAt > acceptance.currentCaptureAt || endedAt < startedAt || expiresAt <= issuedAt || cleanupExpiresAt < expiresAt || cleanupExpiresAt - expiresAt > NATIVE_BUDGETS.cleanupMs)
    throw new AuthorityError("historical grant window does not contain the observed run and cleanup");
  const historicalSource = recordAt(historical, "source", "historical B1 source");
  if (historicalSource.commit !== fixtureBinding.sourceCommit)
    throw new AuthorityError("historical B1 source commit is not in the independently reviewed fixture binding");
  validateInputInventoryShape(historicalSource);
  const historicalFiles = sourceFilePins(historicalSource);
  if (digestWithout(historicalSource, "manifestSha256") !== historicalSource.manifestSha256 ||
    hashSchemaPinSubmanifest(historicalFiles) !== historicalSource.schemaManifestSha256)
    throw new AuthorityError("historical B1 source/schema manifest digests are invalid");
  if (stableJson(validateSourceIdentity({commit: historicalSource.commit, manifestSha256: historicalSource.manifestSha256, schemaManifestSha256: historicalSource.schemaManifestSha256}, "historical B1 source")) !== stableJson(predecessorSourceIdentity))
    throw new AuthorityError("historical B1 grant source differs from its terminal and Root observation");
  const historicalTarget = validateBundleTarget(grantTargetProjection(
    recordAt(historical, "target", "historical B1 target"),
    recordAt(historical, "host", "historical B1 host"),
  ), "historical B1 target projection");
  if (stableJson(historicalTarget) !== stableJson(acceptance.target))
    throw new AuthorityError("historical B1 target/host facts differ from the Root-accepted predecessor target");
  const inventory = recordAt(historicalSource, "inputInventory", "historical input inventory");
  const toolPinsDigest = sha256(stableJson(historicalSource.tools));
  const expectedInputs = {
    trackedSourceSha256: inventory.trackedSourceSha256,
    lockSha256: inventory.lockSha256,
    packageManifestSetSha256: inventory.packageManifestSetSha256,
    resolvedDependencyRootsSha256: inventory.resolvedDependencyRootsSha256,
    inputInventorySha256: inventory.sha256,
    toolPinsSha256: toolPinsDigest,
  };
  if (stableJson(inputsBefore) !== stableJson(expectedInputs))
    throw new AuthorityError("observed complete input digests differ from historical B1 source pins");
  const launch = recordAt(observation, "launch", "execution launch");
  exactKeys(launch, ["cwd", "nodePath", "nodeArgv", "mainArgv"], "execution launch");
  const runner = recordAt(historical, "runner", "historical B1 runner");
  const workerProfile = recordAt(runner, "worker", "historical B1 worker profile");
  if (stableJson(runner.testFiles) !== stableJson([fixtureBinding.testFile]) ||
    workerProfile.entrypoint !== fixtureBinding.workerProfile.entrypoint ||
    stableJson(workerProfile.argv) !== stableJson(fixtureBinding.workerProfile.argv) ||
    stableJson(workerProfile.execArgv) !== stableJson(fixtureBinding.workerProfile.execArgv) ||
    workerProfile.idFormat !== fixtureBinding.workerProfile.idFormat)
    throw new AuthorityError("historical B1 runner profile differs from the independently reviewed fixture binding");
  const nodeTool = recordAt(recordAt(historicalSource, "tools", "historical tools"), "node", "historical Node tool");
  if (launch.cwd !== runner.cwd || launch.nodePath !== nodeTool.path || stableJson(launch.nodeArgv) !== stableJson(runner.nodeArgv) || stableJson(launch.mainArgv) !== stableJson(runner.mainArgv))
    throw new AuthorityError("observed B1 launch differs from its exact historical invocation profile");
  const invocationPath = resolve(String(historicalRef.path)) + ".invocation.json";
  if (resolve(String(invocationRef.path)) !== invocationPath)
    throw new AuthorityError("historical invocation ref is not adjacent to its exact grant");
  const invocationBytes = await readAcceptanceRef(root, invocationRef, undefined, source);
  const invocation = parseJsonRecord(invocationBytes, "historical B1 invocation");
  exactKeys(invocation, ["version", "purpose", "runId", "authority", "source", "runner", "issuedAt", "expiresAt"], "historical B1 invocation");
  const binding = validateRef(invocation.authority, "historical invocation authority binding");
  if (!sameRef(binding, historicalRef) || invocation.version !== 1 || invocation.purpose !== historical.purpose || invocation.runId !== runId || invocation.issuedAt !== historical.issuedAt || invocation.expiresAt !== historical.expiresAt)
    throw new AuthorityError("historical invocation does not bind its exact grant window");
  const boundSource = recordAt(invocation, "source", "historical invocation source");
  const boundRunner = recordAt(invocation, "runner", "historical invocation runner");
  exactKeys(boundSource, ["commit", "manifestSha256", "schemaManifestSha256"], "historical invocation source");
  exactKeys(boundRunner, ["cwd", "nodePath", "nodeArgv", "mainArgv"], "historical invocation runner");
  if (stableJson(boundSource) !== stableJson({commit: historicalSource.commit, manifestSha256: historicalSource.manifestSha256, schemaManifestSha256: historicalSource.schemaManifestSha256}) ||
    stableJson(boundRunner) !== stableJson({cwd: runner.cwd, nodePath: nodeTool.path, nodeArgv: runner.nodeArgv, mainArgv: runner.mainArgv}))
    throw new AuthorityError("historical invocation source/launcher binding differs from its grant");
  const catalog = validateCatalogBinding(predecessor.catalog, "observed B1 predecessor catalog");
  const priorIndex = await readArtifactIndex(root, catalog, runId, "predecessor", source);
  const observationPath = relative(root, isAbsolute(String(ref.path)) ? resolve(String(ref.path)) : resolve(root, String(ref.path))).split(sep).join("/");
  if (priorIndex.files.has(observationPath)) throw new AuthorityError("Root execution observation must remain outside the predecessor index");
  const terminalRef = validateRef(predecessor.terminalReceipt, "observed B1 terminal ref");
  const terminalBytes = await readAcceptanceRef(root, terminalRef, runId, source);
  const terminal = parseJsonRecord(terminalBytes, "observed B1 terminal");
  if (!sameRef(observation.results, terminal.caseResults)) throw new AuthorityError("execution observation result ref differs from the actual B1 case results");
  const historicalPredecessor = recordAt(historical, "predecessor", "historical B1 predecessor");
  const beforeImageRef = refFromGrantPin(recordAt(historicalPredecessor, "dataImages", "historical B1 starting data image"));
  const beforeImageBytes = await readAcceptanceRef(root, beforeImageRef, undefined, source);
  const beforeImage = validateImageRowsOnly(parseJsonRecord(beforeImageBytes, "historical B1 starting data image"), "historical B1 starting data image");
  const afterImageRef = validateRef(predecessor.completeDataImages, "B1 terminal complete data image");
  const afterImageBytes = await readAcceptanceRef(root, afterImageRef, runId, source);
  const afterImage = validateImageRowsOnly(parseJsonRecord(afterImageBytes, "B1 terminal complete data image"), "B1 terminal complete data image");
  const dispositionOutcome = validateTableDispositionsAgainstImages(historical, "b1-ratified", beforeImage, afterImage);
  if (!Array.isArray(terminal.requiredCaseIds) || stableJson(terminal.requiredCaseIds) !== stableJson(fixtureBinding.requiredCaseIds) || !Array.isArray(observation.guardReports) || observation.guardReports.length !== fixtureBinding.guardReportCount)
    throw new AuthorityError("B1 terminal case/report roster differs from the independently reviewed fixture binding");
  await validateExecutionProcesses(observation, historical);
  const coverage = recordAt(observation, "coverage", "execution coverage");
  exactKeys(coverage, ["launcherIdentity", "requiredWorkerIdentities", "observedWorkerIdentities", "parentChains", "complete", "gaps"], "execution coverage");
  if (coverage.complete !== true || !Array.isArray(coverage.gaps) || coverage.gaps.length !== 0 || observation.exitCode !== 0 || observation.timedOut !== false)
    throw new AuthorityError("B1 execution observation is incomplete or reports an unsuccessful run");
  const reports = observation.guardReports as unknown[];
  if (!Array.isArray(reports) || reports.length === 0) throw new AuthorityError("B1 execution observation lacks guard reports");
  const reportRefs = reports.map((report, index) => validateRef(report, `guard report ${index}`));
  const required = coverage.requiredWorkerIdentities as unknown[];
  const observed = coverage.observedWorkerIdentities as unknown[];
  if (!Array.isArray(required) || !Array.isArray(observed) || stableJson(required) !== stableJson(observed) || required.length !== reportRefs.length ||
    required.some((identity, index) => typeof identity !== "string" || (index > 0 && String(required[index - 1]) >= identity)) ||
    reportRefs.length === 0)
    throw new AuthorityError("guard report roster differs from independently observed workers");
  const processRows = observation.processes as Array<Record<string, unknown>>;
  const byIdentity = new Map(processRows.map((process) => [String(process.identity), process]));
  if (processRows.filter((process) => process.role === "launcher").length !== 1)
    throw new AuthorityError("execution observation must identify exactly one launcher");
  const launcherIdentity = String(coverage.launcherIdentity);
  const launcher = byIdentity.get(launcherIdentity);
  if (!launcher || launcher.role !== "launcher") throw new AuthorityError("execution coverage does not bind an observed launcher");
  const workerIds = processRows.filter((process) => process.role === "worker").map((process) => String(process.identity)).sort();
  if (stableJson(workerIds) !== stableJson(required)) throw new AuthorityError("required worker set differs from all independently observed workers");
  if (!Array.isArray(coverage.parentChains) || coverage.parentChains.length !== workerIds.length)
    throw new AuthorityError("execution observation lacks a complete parent chain for every worker");
  let priorWorker = "";
  const chainedIdentities = new Set<string>();
  for (const [index, rawChain] of (coverage.parentChains as unknown[]).entries()) {
    const entry = asRecord(rawChain, `execution parent chain ${index}`);
    exactKeys(entry, ["workerIdentity", "chain"], `execution parent chain ${index}`);
    if (typeof entry.workerIdentity !== "string" || (index > 0 && String(entry.workerIdentity) <= priorWorker) || !Array.isArray(entry.chain) || entry.chain.some((identity) => typeof identity !== "string"))
      throw new AuthorityError(`execution parent chain ${index} is malformed or unsorted`);
    priorWorker = entry.workerIdentity;
    const chain = entry.chain as string[];
    if (entry.workerIdentity !== workerIds[index] || chain.length < 2 || chain[0] !== entry.workerIdentity || chain[chain.length - 1] !== launcherIdentity || new Set(chain).size !== chain.length)
      throw new AuthorityError(`execution parent chain ${index} does not reach the actual launcher`);
    for (let node = 0; node < chain.length; node += 1) {
      const child = byIdentity.get(chain[node]!);
      if (!child) throw new AuthorityError(`execution parent chain ${index} references an unobserved process`);
      if (node === 0 && child.role !== "worker") throw new AuthorityError("execution parent chain does not start at a worker");
      if (node === chain.length - 1 && child.role !== "launcher") throw new AuthorityError("execution parent chain does not end at a launcher");
      if (node > 0 && node < chain.length - 1 && child.role !== "ancestor") throw new AuthorityError("execution parent chain contains a non-ancestor intermediate process");
      if (node < chain.length - 1) {
        const parent = byIdentity.get(chain[node + 1]!);
        if (!parent || child.parentPid !== parent.pid || child.bootId !== parent.bootId)
          throw new AuthorityError(`execution parent chain ${index} does not match observed parent identity`);
      }
      chainedIdentities.add(chain[node]!);
    }
  }
  if (chainedIdentities.size !== processRows.length || processRows.some((process) => !chainedIdentities.has(String(process.identity))))
    throw new AuthorityError("execution process list contains an identity outside every required worker parent chain");
  const normalizedReportPaths = reportRefs.map((report) => relative(root, isAbsolute(String(report.path)) ? resolve(String(report.path)) : resolve(root, String(report.path))).split(sep).join("/"));
  if (new Set(normalizedReportPaths).size !== normalizedReportPaths.length || normalizedReportPaths.some((path, index) => index > 0 && normalizedReportPaths[index - 1]! >= path))
    throw new AuthorityError("guard report refs are not uniquely sorted by normalized path");
  const observedWorkers = processRows.filter((process) => process.role === "worker");
  const workerByIdentity = new Map(observedWorkers.map((process) => [String(process.identity), process]));
  const reportedWorkers = new Set<string>();
  for (const [index, reportRef] of reportRefs.entries()) {
    const reportBytes = await readAcceptanceRef(root, reportRef, runId, source);
    const report = parseJsonRecord(reportBytes, `native guard report ${index}`);
    const profile = validateNativeProcessProfile(report.processProfile, `native guard report ${index} process profile`);
    const identity = processIdentity(profile);
    const observedWorker = workerByIdentity.get(identity);
    if (!observedWorker || reportedWorkers.has(identity))
      throw new AuthorityError(`native guard report ${index} does not identify one unique observed worker`);
    reportedWorkers.add(identity);
    validateNativeGuardReport(report, runId, profile, historical, fixtureBinding, dispositionOutcome, `native guard report ${index}`);
    validateProfileMatchesExternal(profile, observedWorker, workerProfile, `native guard report ${index}`);
  }
  if (reportedWorkers.size !== observedWorkers.length)
    throw new AuthorityError("not every externally observed worker has exactly one validated native guard report");
  for (const key of ["log", "results"]) await readAcceptanceRef(root, validateRef(observation[key], `execution ${key}`), runId, source);
}

function processIdentity(profile: NativeProcessProfile): string {
  return stableJson({ bootId: profile.bootId, pid: profile.pid, startTicks: profile.startTicks });
}

function validateProfileMatchesExternal(profile: NativeProcessProfile, process: Record<string, unknown>, runnerWorker: Record<string, unknown>, label: string): void {
  const ids = asRecord(process.workerIds, `${label} externally observed worker IDs`);
  const sameIdentity = profile.bootId === process.bootId && profile.pid === process.pid && profile.parentPid === process.parentPid && profile.startTicks === process.startTicks;
  const actualCommand = [profile.argv[0], ...profile.execArgv, ...profile.argv.slice(1)];
  if (!sameIdentity || !sameRef(profile.executable, process.executable) || profile.cwd !== process.cwd ||
    stableJson(profile.argv.slice(1)) !== stableJson(runnerWorker.argv) || stableJson(profile.execArgv) !== stableJson(runnerWorker.execArgv) ||
    stableJson(actualCommand) !== stableJson(process.commandLine) || profile.workerIds.poolId !== ids.poolId || profile.workerIds.workerId !== ids.workerId)
    throw new AuthorityError(`${label} process profile differs from Root's external worker observation`);
}

function validateNativeProcessProfile(value: unknown, label: string): NativeProcessProfile {
  const profile = asRecord(value, label);
  exactKeys(profile, ["capturedAt", "bootId", "pid", "parentPid", "startTicks", "executable", "cwd", "argv", "execArgv", "workerIds"], label);
  ensureTimestamp(profile.capturedAt, `${label}.capturedAt`);
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(String(profile.bootId)) || !Number.isSafeInteger(profile.pid) || Number(profile.pid) < 1 || !Number.isSafeInteger(profile.parentPid) || Number(profile.parentPid) < 1 || !/^[1-9][0-9]*$/.test(String(profile.startTicks)))
    throw new AuthorityError(`${label} process identity is malformed`);
  const executable = validateRef(profile.executable, `${label}.executable`);
  if (typeof profile.cwd !== "string" || !isAbsolute(profile.cwd) || !Array.isArray(profile.argv) || profile.argv.some((arg) => typeof arg !== "string") || !Array.isArray(profile.execArgv) || profile.execArgv.some((arg) => typeof arg !== "string"))
    throw new AuthorityError(`${label} executable/cwd/argv is malformed`);
  const workerIds = asRecord(profile.workerIds, `${label}.workerIds`);
  exactKeys(workerIds, ["poolId", "workerId"], `${label}.workerIds`);
  for (const key of ["poolId", "workerId"])
    if (typeof workerIds[key] !== "string" || !/^[1-9][0-9]*$/.test(workerIds[key] as string) || !Number.isSafeInteger(Number(workerIds[key])))
      throw new AuthorityError(`${label}.${key} must be a positive safe decimal string`);
  return { ...profile, executable, workerIds } as unknown as NativeProcessProfile;
}

function validateNativeGuardReport(
  report: Record<string, unknown>,
  runId: string,
  profile: NativeProcessProfile,
  historical: Record<string, unknown>,
  binding: NativeFixtureBinding,
  dispositionOutcome: { changed: boolean; changedTables: readonly { identity: string; operationIds: readonly string[] }[] },
  label: string,
): void {
  const keys = ["status", "purpose", "runId", "processProfile", "firstHold", "startedAt", "cleanupDeadline", "queries", "transactions", "sessions", "close", "transports", "artifacts", "mutationDisposition", "baselineDataChanged", "terminalFindings", "terminalCaptureComplete", "catalogAfterRef"];
  if (Object.keys(report).some((key) => !keys.includes(key)) || ["status", "purpose", "runId", "processProfile", "startedAt", "queries", "transactions", "sessions", "close", "transports", "mutationDisposition", "baselineDataChanged", "terminalFindings", "terminalCaptureComplete"].some((key) => !(key in report)))
    throw new AuthorityError(`${label} has unknown or missing fields`);
  if (report.status !== "CLOSED_AWAITING_REVIEW" || report.purpose !== "mvp-pilot-native-b1" || report.runId !== runId || stableJson(validateNativeProcessProfile(report.processProfile, `${label}.processProfile`)) !== stableJson(profile))
    throw new AuthorityError(`${label} is not the successful reviewed B1 process receipt`);
  if (report.firstHold !== undefined || !Number.isFinite(report.startedAt) ||
    !Number.isFinite(report.cleanupDeadline) ||
    !Array.isArray(report.queries) || !Array.isArray(report.transactions) || !Array.isArray(report.sessions) ||
    !Array.isArray(report.terminalFindings) || report.terminalFindings.length !== 0 || report.terminalCaptureComplete !== true ||
    typeof report.baselineDataChanged !== "boolean" || report.baselineDataChanged !== dispositionOutcome.changed || report.mutationDisposition !== "validated-finite-table-dispositions; root-review-afterimage")
    throw new AuthorityError(`${label} reports a HOLD or incomplete terminal lifecycle`);
  const sqlScope = recordAt(historical, "sqlScope", "historical SQL scope");
  const commands = sqlScope.commands as Array<Record<string, unknown>>;
  const probes = sqlScope.semanticProbes as Array<Record<string, unknown>>;
  const entrypoints = sqlScope.applicationEntrypoints as Array<Record<string, unknown>>;
  const expectedRejected = new Set(binding.expectedRejectedProbeIds);
  const resolvedOperations = new Set<string>();
  for (const [index, raw] of (report.queries as unknown[]).entries()) {
    const query = asRecord(raw, `${label}.queries[${index}]`);
    const queryKeys = ["kind", "phase", "operationId", "probeId", "commandId", "sourcePath", "sqlSha256", "createdAt", "dispatchedAt", "settledAt", "outcome", "backendPid", "backendWitness", "cancelRequested", "cancelAcknowledged", "cancelOutcome", "caseId", "caseState", "savepointOrdinal", "transactionBackendPid", "reservationRelease"];
    if (Object.keys(query).some((key) => !queryKeys.includes(key)) || ["kind", "phase", "sqlSha256", "createdAt", "outcome", "cancelRequested", "cancelAcknowledged", "cancelOutcome", "reservationRelease"].some((key) => !(key in query)))
      throw new AuthorityError(`${label}.queries[${index}] has unknown or missing fields`);
    if (!["ordinary", "contention", "observer", "probe", "internal"].includes(String(query.kind)) || !["target", "semantic", "application", "cleanup", "closed"].includes(String(query.phase)) || !["pending", "resolved", "rejected"].includes(String(query.outcome)))
      throw new AuthorityError(`${label}.queries[${index}] kind/phase/outcome is invalid`);
    const sqlHash = query.sqlSha256;
    if (sqlHash !== "unclassified") validDigest(sqlHash, `${label}.queries[${index}].sqlSha256`);
    for (const name of ["operationId", "probeId", "commandId", "sourcePath", "caseId"])
      if (query[name] !== undefined && (typeof query[name] !== "string" || !query[name])) throw new AuthorityError(`${label}.queries[${index}].${name} is malformed`);
    for (const [field, allowed] of [["operationId", binding.allowedOperationIds], ["probeId", binding.allowedProbeIds], ["commandId", binding.allowedCommandIds]] as const)
      if (query[field] !== undefined && !allowed.includes(String(query[field]))) throw new AuthorityError(`${label}.queries[${index}].${field} is outside the reviewed fixture binding`);
    const createdAt = Number(query.createdAt);
    const dispatchedAt = query.dispatchedAt === undefined ? undefined : Number(query.dispatchedAt);
    const settledAt = query.settledAt === undefined ? undefined : Number(query.settledAt);
    if (!Number.isFinite(createdAt) || createdAt < Number(report.startedAt) || createdAt > Number(report.cleanupDeadline) ||
      (dispatchedAt !== undefined && (!Number.isFinite(dispatchedAt) || dispatchedAt < createdAt || dispatchedAt > Number(report.cleanupDeadline))) ||
      (settledAt !== undefined && (!Number.isFinite(settledAt) || settledAt < (dispatchedAt ?? createdAt) || settledAt > Number(report.cleanupDeadline))))
      throw new AuthorityError(`${label}.queries[${index}] timestamps are malformed or unordered`);
    if (query.outcome === "pending" || settledAt === undefined)
      throw new AuthorityError(`${label}.queries[${index}] original query is still pending`);
    if (query.outcome === "rejected" && (!query.probeId || !expectedRejected.has(String(query.probeId))))
      throw new AuthorityError(`${label}.queries[${index}] has an unreviewed rejected outcome`);
    if (query.operationId !== undefined && query.outcome === "resolved") resolvedOperations.add(String(query.operationId));
    if ((query.kind === "observer" || query.kind === "internal") && query.commandId === undefined)
      throw new AuthorityError(`${label}.queries[${index}] observer/control query lacks its exact command identity`);
    if (query.kind === "probe") {
      const probe = probes.find((entry) => entry.id === query.probeId);
      if (!probe || query.sqlSha256 !== probe.sqlSha256 || query.sourcePath !== probe.sourcePath) throw new AuthorityError(`${label}.queries[${index}] probe hash/ID/source differs from the historical SQL scope`);
    } else if (query.commandId !== undefined) {
      const command = commands.find((entry) => entry.id === query.commandId);
      if (!command || query.sqlSha256 !== command.sqlSha256 ||
        (query.kind === "internal"
          ? normalizePinPath(command.sourcePath) !== "apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts"
          : query.sourcePath !== command.sourcePath))
        throw new AuthorityError(`${label}.queries[${index}] command hash/ID/source differs from the historical SQL scope`);
      if (query.kind === "internal" && query.operationId !== undefined) {
        const entrypoint = entrypoints.find((entry) => entry.sourcePath === query.sourcePath && Array.isArray(entry.allowedOperationIds) && entry.allowedOperationIds.includes(query.operationId));
        if (!entrypoint) throw new AuthorityError(`${label}.queries[${index}] internal control does not retain its exact parent application operation/source`);
      }
      if (query.kind === "internal" && query.probeId !== undefined) {
        const probe = probes.find((entry) => entry.id === query.probeId);
        if (!probe || probe.sourcePath !== query.sourcePath)
          throw new AuthorityError(`${label}.queries[${index}] internal control does not retain its exact parent semantic probe/source`);
      }
    } else if (query.operationId !== undefined) {
      const entrypoint = entrypoints.find((entry) => entry.sourcePath === query.sourcePath && Array.isArray(entry.allowedOperationIds) && entry.allowedOperationIds.includes(query.operationId));
      if (!entrypoint) throw new AuthorityError(`${label}.queries[${index}] operation/source pair differs from the historical SQL scope`);
    }
    if (typeof query.cancelRequested !== "boolean" || typeof query.cancelAcknowledged !== "boolean" || !["pending", "resolved", "rejected"].includes(String(query.cancelOutcome)) || query.cancelAcknowledged !== (query.cancelOutcome === "resolved") ||
      (query.cancelRequested && query.cancelOutcome !== "resolved") || (!query.cancelRequested && query.cancelOutcome !== "pending"))
      throw new AuthorityError(`${label}.queries[${index}] cancellation request/acknowledgement is inconsistent`);
    if (query.reservationRelease !== null && query.reservationRelease !== "resolved")
      throw new AuthorityError(`${label}.queries[${index}] reservation release is unresolved, rejected, or skipped`);
    if (query.caseId !== undefined && query.caseState !== "closed")
      throw new AuthorityError(`${label}.queries[${index}] actual private case lease is not closed`);
    if (query.caseId === undefined && query.caseState !== undefined) throw new AuthorityError(`${label}.queries[${index}] has an unbound case lease state`);
    for (const field of ["backendPid", "transactionBackendPid"])
      if (query[field] !== undefined && query[field] !== null && (!Number.isSafeInteger(query[field]) || Number(query[field]) < 1)) throw new AuthorityError(`${label}.queries[${index}].${field} is invalid`);
    if (query.savepointOrdinal !== undefined && (!Number.isSafeInteger(query.savepointOrdinal) || Number(query.savepointOrdinal) < 0)) throw new AuthorityError(`${label}.queries[${index}].savepointOrdinal is invalid`);
    if (query.backendWitness !== undefined) validateBackendWitness(query.backendWitness, query.backendPid, `${label}.queries[${index}].backendWitness`);
  }
  for (const changedTable of dispositionOutcome.changedTables)
    if (!changedTable.operationIds.some((operationId) => resolvedOperations.has(operationId)))
      throw new AuthorityError(`${label} lacks a successful original query bound to changed table ${changedTable.identity.replace("\u0000", ".")}`);
  for (const [index, raw] of (report.transactions as unknown[]).entries()) {
    const transaction = asRecord(raw, `${label}.transactions[${index}]`);
    const allowed = ["scopeKind", "operationId", "probeId", "startedAt", "backendPid", "outcome", "backendWitness"];
    if (Object.keys(transaction).some((key) => !allowed.includes(key)) || !("scopeKind" in transaction) || !("startedAt" in transaction) || !("outcome" in transaction))
      throw new AuthorityError(`${label}.transactions[${index}] has unknown or missing fields`);
    if (!["outer", "savepoint-scope", "savepoint-callback"].includes(String(transaction.scopeKind))) throw new AuthorityError(`${label}.transactions[${index}].scopeKind is invalid`);
    if (![transaction.operationId, transaction.probeId].some((value) => typeof value === "string" && value.length > 0) ||
      (transaction.operationId !== undefined && typeof transaction.operationId !== "string") ||
      (transaction.probeId !== undefined && typeof transaction.probeId !== "string"))
      throw new AuthorityError(`${label}.transactions[${index}] lacks a valid operation/probe identity`);
    if (transaction.operationId !== undefined && !binding.allowedOperationIds.includes(String(transaction.operationId))) throw new AuthorityError(`${label}.transactions[${index}].operationId is outside the reviewed fixture binding`);
    if (transaction.probeId !== undefined && !binding.allowedProbeIds.includes(String(transaction.probeId))) throw new AuthorityError(`${label}.transactions[${index}].probeId is outside the reviewed fixture binding`);
    if (!Number.isFinite(transaction.startedAt) || Number(transaction.startedAt) < Number(report.startedAt) || Number(transaction.startedAt) > Number(report.cleanupDeadline) || !["pending", "resolved", "rejected"].includes(String(transaction.outcome)) || transaction.outcome === "pending") throw new AuthorityError(`${label}.transactions[${index}] has an out-of-window or pending/unknown original transaction outcome`);
    if (transaction.outcome === "rejected" && (!transaction.probeId || !expectedRejected.has(String(transaction.probeId)))) throw new AuthorityError(`${label}.transactions[${index}] has an unreviewed rejected outcome`);
    if (transaction.backendPid !== undefined && transaction.backendPid !== null && (!Number.isSafeInteger(transaction.backendPid) || Number(transaction.backendPid) < 1)) throw new AuthorityError(`${label}.transactions[${index}].backendPid is invalid`);
    if (transaction.backendWitness !== undefined) validateBackendWitness(transaction.backendWitness, transaction.backendPid, `${label}.transactions[${index}].backendWitness`);
  }
  const transactionRows = (report.transactions as unknown[]).map((row, index) => asRecord(row, `${label}.transactions[${index}]`));
  const queryRows = (report.queries as unknown[]).map((row, index) => asRecord(row, `${label}.queries[${index}]`));
  validateRuntimeLeaseChains(queryRows, runId, historical, label);
  for (const [index, query] of queryRows.entries()) {
    if (query.reservationRelease !== null) continue;
    const queryWitness = query.backendWitness === undefined ? undefined : asRecord(query.backendWitness, `${label}.queries[${index}].backendWitness`);
    const backendPid = query.transactionBackendPid ?? queryWitness?.pid ?? query.backendPid;
    if (query.kind === "observer") {
      if (query.commandId === undefined || query.dispatchedAt === undefined ||
        !Number.isSafeInteger(backendPid) || Number(backendPid) < 1 || !queryWitness || queryWitness.pid !== backendPid || query.transactionBackendPid !== undefined)
        throw new AuthorityError(`${label}.queries[${index}] null reservation release lacks an actual observer command/backend witness`);
      continue;
    }
    if (query.kind === "internal") {
      const commandId = String(query.commandId ?? "");
      if (!commandId || query.dispatchedAt === undefined)
        throw new AuthorityError(`${label}.queries[${index}] null reservation release lacks an exact dispatched guard control`);
      if (commandId.startsWith("transaction-")) {
        if (!hasResolvedTransactionWitness(query, transactionRows))
          throw new AuthorityError(`${label}.queries[${index}] null reservation release lacks a matching resolved transaction/backend witness`);
      } else if (commandId === "reserved-backend-identity") {
        if (query.backendWitness === undefined)
          throw new AuthorityError(`${label}.queries[${index}] reserved identity query lacks its actual backend result witness`);
      } else {
        throw new AuthorityError(`${label}.queries[${index}] null reservation release is not a verified control command`);
      }
      continue;
    }
    if (!["ordinary", "contention", "probe"].includes(String(query.kind)) || query.transactionBackendPid === undefined ||
      !hasResolvedTransactionWitness(query, transactionRows))
      throw new AuthorityError(`${label}.queries[${index}] null reservation release lacks a genuine transaction-bound application/probe witness`);
  }
  const observedSessionPids = new Set<number>();
  const target = recordAt(historical, "target", `${label} historical target`);
  const targetClient = recordAt(target, "client", `${label} historical target client`);
  const targetObserved = recordAt(target, "observed", `${label} historical target observed identity`);
  const runner = recordAt(historical, "runner", `${label} historical runner`);
  const connections = recordAt(runner, "connections", `${label} historical runner connections`);
  const applicationPrefix = stringAt(connections, "applicationNamePrefix");
  const ownedApplicationNames = new Set([`${applicationPrefix}:mutator`, `${applicationPrefix}:observer`]);
  const allBackendWitnesses = [
    ...queryRows.map((query) => query.backendWitness),
    ...transactionRows.map((transaction) => transaction.backendWitness),
  ].filter((witness) => witness !== undefined);
  const witnessByPid = new Map<number, string>();
  for (const [index, rawWitness] of allBackendWitnesses.entries()) {
    const witness = asRecord(rawWitness, `${label} backend witness ${index}`);
    validateBackendWitness(witness, witness.pid, `${label} backend witness ${index}`);
    validateHistoricalBackendTarget(witness, targetClient, targetObserved, ownedApplicationNames, `${label} backend witness ${index}`);
    const pid = Number(witness.pid);
    const stable = stableJson(witness);
    const prior = witnessByPid.get(pid);
    if (prior !== undefined && prior !== stable)
      throw new AuthorityError(`${label} reuses backend PID ${pid} with a different backend identity`);
    witnessByPid.set(pid, stable);
  }
  for (const [index, raw] of (report.sessions as unknown[]).entries()) {
    const session = asRecord(raw, `${label}.sessions[${index}]`);
    exactKeys(session, ["pid", "backend_start", "datid", "datname", "usename", "application_name"], `${label}.sessions[${index}]`);
    if (!Number.isSafeInteger(session.pid) || Number(session.pid) < 1 || observedSessionPids.has(Number(session.pid)) || typeof session.backend_start !== "string" || !session.backend_start || typeof session.datid !== "string" || !/^[1-9][0-9]*$/.test(session.datid) || ["datname", "usename", "application_name"].some((key) => typeof session[key] !== "string" || !(session[key] as string)))
      throw new AuthorityError(`${label}.sessions[${index}] witness is malformed or duplicated`);
    validateHistoricalBackendTarget(session, targetClient, targetObserved, ownedApplicationNames, `${label}.sessions[${index}]`);
    const sessionStable = stableJson(session);
    if (witnessByPid.get(Number(session.pid)) !== sessionStable)
      throw new AuthorityError(`${label}.sessions[${index}] does not match an actual query/transaction witness or reuses a PID`);
    observedSessionPids.add(Number(session.pid));
  }
  if (report.catalogAfterRef !== undefined) validateRef(report.catalogAfterRef, `${label}.catalogAfterRef`);
  if (report.artifacts !== undefined) {
    const artifacts = recordAt(report, "artifacts", `${label}.artifacts`);
    const artifactKeys = ["receipt", "index", "catalogAfter", "completeDataImagesAfter", "terminalDataCapture"];
    if (Object.keys(artifacts).some((key) => !artifactKeys.includes(key))) throw new AuthorityError(`${label}.artifacts has unknown fields`);
    for (const [key, value] of Object.entries(artifacts)) if (value !== undefined) validateRef(value, `${label}.artifacts.${key}`);
  }
  const close = recordAt(report, "close", `${label}.close`);
  exactKeys(close, ["defaultDb", "observer", "environmentRestored", "networkRestored"], `${label}.close`);
  if (close.defaultDb !== "resolved" || close.observer !== "resolved" || close.environmentRestored !== true || close.networkRestored !== true)
    throw new AuthorityError(`${label} lacks complete native close/restore acknowledgements`);
  const transports = recordAt(report, "transports", `${label}.transports`);
  exactKeys(transports, ["opened", "live"], `${label}.transports`);
  const opened = recordAt(transports, "opened", `${label}.transports.opened`);
  const live = recordAt(transports, "live", `${label}.transports.live`);
  exactKeys(opened, ["client", "cancel", "observer"], `${label}.transports.opened`);
  exactKeys(live, ["client", "cancel", "observer"], `${label}.transports.live`);
  if (["client", "cancel", "observer"].some((key) => !Number.isSafeInteger(opened[key]) || Number(opened[key]) < 0 || live[key] !== 0))
    throw new AuthorityError(`${label} transport close evidence is incomplete`);
}

function validateBackendWitness(value: unknown, expectedPid: unknown, label: string): void {
  const witness = asRecord(value, label);
  exactKeys(witness, ["pid", "backend_start", "datid", "datname", "usename", "application_name"], label);
  if (!Number.isSafeInteger(witness.pid) || Number(witness.pid) < 1 || (expectedPid !== undefined && expectedPid !== null && witness.pid !== expectedPid) ||
    typeof witness.backend_start !== "string" || !witness.backend_start || typeof witness.datid !== "string" || !/^[1-9][0-9]*$/.test(witness.datid) ||
    ["datname", "usename", "application_name"].some((key) => typeof witness[key] !== "string" || !(witness[key] as string)))
    throw new AuthorityError(`${label} fields do not form an actual backend witness`);
}

function validateHistoricalBackendTarget(
  witness: Record<string, unknown>,
  client: Record<string, unknown>,
  observed: Record<string, unknown>,
  applicationNames: ReadonlySet<string>,
  label: string,
): void {
  if (witness.datid !== String(observed.databaseOid) || witness.datname !== client.database ||
    witness.usename !== client.role || !applicationNames.has(String(witness.application_name)))
    throw new AuthorityError(`${label} backend witness differs from the historical target or application identity`);
}

function hasResolvedTransactionWitness(
  query: Record<string, unknown>,
  transactions: Record<string, unknown>[],
): boolean {
  const queryWitness = query.backendWitness === undefined ? undefined : asRecord(query.backendWitness, "transaction-bound query backend witness");
  const pid = query.transactionBackendPid ?? queryWitness?.pid;
  if (!Number.isSafeInteger(pid) || Number(pid) < 1) return false;
  return transactions.some((transaction) =>
    transaction.outcome === "resolved" && transaction.backendPid === pid &&
    transaction.operationId === query.operationId && transaction.probeId === query.probeId &&
    transaction.backendWitness !== undefined &&
    (query.backendWitness === undefined
      ? query.backendPid === pid
      : stableJson(transaction.backendWitness) === stableJson(query.backendWitness)),
  );
}

function validateRuntimeLeaseChains(
  queries: Record<string, unknown>[],
  runId: string,
  historical: Record<string, unknown>,
  label: string,
): void {
  const prefix = `${runId}:`;
  const parsed = new Map<Record<string, unknown>, { id: string; kind: string; ordinal: number; parents: Array<{ id: string; ordinal: number }> }>();
  const leaseIds = new Set<string>();
  const scope = recordAt(historical, "sqlScope", `${label} historical SQL scope`);
  const roster = scope.savepointRoster;
  const entrypoints = scope.applicationEntrypoints;
  if (!Array.isArray(roster) || !Array.isArray(entrypoints))
    throw new AuthorityError(`${label} historical savepoint/application roster is malformed`);
  const ownerByRootLease = new Map<string, string>();
  const ownerByLease = new Map<string, string>();
  for (const [index, query] of queries.entries()) {
    const caseId = query.caseId;
    if (caseId === undefined) {
      if (query.savepointOrdinal !== undefined)
        throw new AuthorityError(`${label}.queries[${index}] has a savepoint ordinal without an actual parent lease`);
      continue;
    }
    if (typeof caseId !== "string" || !caseId.startsWith(prefix))
      throw new AuthorityError(`${label}.queries[${index}] runtime lease is not bound to this run`);
    const parts = caseId.slice(prefix.length).split(":");
    if (parts.length < 2 || !["ordinary", "contention", "probe"].includes(parts[0] ?? "") || !/^[1-9][0-9]*$/.test(parts[1] ?? ""))
      throw new AuthorityError(`${label}.queries[${index}] runtime case lease identity is malformed`);
    const rootOrdinal = Number(parts[1]);
    if (!Number.isSafeInteger(rootOrdinal) || rootOrdinal < 1)
      throw new AuthorityError(`${label}.queries[${index}] runtime case ordinal is not a positive safe integer`);
    const operationId = typeof query.operationId === "string" ? query.operationId : undefined;
    const probeId = typeof query.probeId === "string" ? query.probeId : undefined;
    if ((operationId === undefined) === (probeId === undefined) || typeof query.sourcePath !== "string" || !query.sourcePath)
      throw new AuthorityError(`${label}.queries[${index}] runtime lease lacks exactly one operation-or-probe/source owner`);
    const owner = stableJson({ operationId: operationId ?? null, probeId: probeId ?? null, sourcePath: query.sourcePath });
    const rootLeaseId = `${prefix}${parts[0]}:${parts[1]}`;
    const priorRootOwner = ownerByRootLease.get(rootLeaseId);
    if (priorRootOwner !== undefined && priorRootOwner !== owner)
      throw new AuthorityError(`${label}.queries[${index}] reuses a root case lease for a different immutable owner tuple`);
    ownerByRootLease.set(rootLeaseId, owner);
    const priorLeaseOwner = ownerByLease.get(caseId);
    if (priorLeaseOwner !== undefined && priorLeaseOwner !== owner)
      throw new AuthorityError(`${label}.queries[${index}] reuses a descendant case lease for a different immutable owner tuple`);
    ownerByLease.set(caseId, owner);
    if (query.kind !== "internal" && query.kind !== parts[0])
      throw new AuthorityError(`${label}.queries[${index}] runtime case kind differs from the actual query kind`);
    const parents: Array<{ id: string; ordinal: number }> = [];
    let parent = `${prefix}${parts[0]}:${parts[1]}`;
    for (let cursor = 2; cursor < parts.length; cursor += 2) {
      if (parts[cursor] !== "savepoint" || cursor + 1 >= parts.length || !/^(0|[1-9][0-9]*)$/.test(parts[cursor + 1] ?? ""))
        throw new AuthorityError(`${label}.queries[${index}] savepoint lease parent chain is malformed`);
      const ordinal = Number(parts[cursor + 1]);
      if (!Number.isSafeInteger(ordinal) || ordinal < 0)
        throw new AuthorityError(`${label}.queries[${index}] savepoint ordinal is not a nonnegative safe integer`);
      parents.push({ id: parent, ordinal });
      parent += `:savepoint:${ordinal}`;
    }
    if (parent !== caseId)
      throw new AuthorityError(`${label}.queries[${index}] runtime lease chain is not canonical`);
    if (query.savepointOrdinal !== undefined && (!Number.isSafeInteger(query.savepointOrdinal) || Number(query.savepointOrdinal) < 0))
      throw new AuthorityError(`${label}.queries[${index}] savepoint ordinal is invalid`);
    if (query.savepointOrdinal !== undefined) {
      const ordinal = Number(query.savepointOrdinal);
      if (query.kind !== "internal" || ![`transaction-savepoint:${ordinal}`, `transaction-rollback-to-savepoint:${ordinal}`].includes(String(query.commandId)))
        throw new AuthorityError(`${label}.queries[${index}] savepoint ordinal is not bound to its exact internal SQL command`);
      assertSavepointRosterBinding(query, ordinal, roster, entrypoints, label);
    }
    if (parents.length > 0) {
      for (const { id, ordinal } of parents) {
        const controls = queries.filter((candidate) => candidate.caseId === id && candidate.kind === "internal" &&
          candidate.commandId === `transaction-savepoint:${ordinal}` && candidate.savepointOrdinal === ordinal &&
          candidate.operationId === query.operationId && candidate.probeId === query.probeId && candidate.sourcePath === query.sourcePath);
        if (controls.length !== 1)
          throw new AuthorityError(`${label}.queries[${index}] savepoint child lacks one actual declared parent control`);
        assertSavepointRosterBinding(controls[0]!, ordinal, roster, entrypoints, label);
      }
    }
    parsed.set(query, { id: caseId, kind: String(parts[0]), ordinal: rootOrdinal, parents });
    leaseIds.add(caseId);
  }
  for (const [index, query] of queries.entries()) {
    if (query.caseId === undefined) continue;
    const item = parsed.get(query);
    if (!item) throw new AuthorityError(`${label}.queries[${index}] runtime lease parse was lost`);
    if (item.parents.length > 0 && !leaseIds.has(item.parents[item.parents.length - 1]!.id))
      throw new AuthorityError(`${label}.queries[${index}] savepoint parent lease has no actual ledger row`);
  }
}

function assertSavepointRosterBinding(
  query: Record<string, unknown>,
  ordinal: number,
  roster: unknown[],
  entrypoints: unknown[],
  label: string,
): void {
  const operationId = query.operationId;
  const sourcePath = query.sourcePath;
  if (typeof operationId !== "string" || typeof sourcePath !== "string")
    throw new AuthorityError(`${label} savepoint control lacks its actual operation/source parent`);
  const matchingEntrypoints = entrypoints.filter((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const entry = raw as Record<string, unknown>;
    return entry.sourcePath === sourcePath && Array.isArray(entry.allowedOperationIds) && entry.allowedOperationIds.includes(operationId);
  }) as Array<Record<string, unknown>>;
  if (matchingEntrypoints.length !== 1) throw new AuthorityError(`${label} savepoint operation/source has no unique reviewed SQL-scope entrypoint`);
  const matchingRoster = roster.filter((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const binding = raw as Record<string, unknown>;
    return binding.operationId === operationId && binding.sourcePath === sourcePath && binding.export === matchingEntrypoints[0]!.export;
  }) as Array<Record<string, unknown>>;
  if (matchingRoster.length !== 1 || !Array.isArray(matchingRoster[0]!.ordinals) || !matchingRoster[0]!.ordinals.includes(ordinal))
    throw new AuthorityError(`${label} savepoint ordinal is absent from its exact reviewed operation/source roster`);
}

function validateInputObservation(value: unknown, label: string): InputObservation {
  const observation = asRecord(value, label);
  exactKeys(observation, ["trackedSourceSha256", "lockSha256", "packageManifestSetSha256", "resolvedDependencyRootsSha256", "inputInventorySha256", "toolPinsSha256"], label);
  for (const [key, digest] of Object.entries(observation)) validDigest(digest, `${label}.${key}`);
  return observation as InputObservation;
}

async function validateExecutionProcesses(observation: Record<string, unknown>, historical: Record<string, unknown>): Promise<void> {
  if (!Array.isArray(observation.processes) || observation.processes.length === 0)
    throw new AuthorityError("execution observation process list is empty");
  let previousIdentity = "";
  const identities = new Set<string>();
  const startedAt = ensureTimestamp(observation.startedAt, "execution startedAt");
  const endedAt = ensureTimestamp(observation.endedAt, "execution endedAt");
  const runner = recordAt(historical, "runner", "historical B1 runner");
  const workerProfile = recordAt(runner, "worker", "historical worker profile");
  const source = recordAt(historical, "source", "historical source");
  const nodeTool = recordAt(recordAt(source, "tools", "historical tools"), "node", "historical Node tool");
  const nodeRealPath = await realpath(String(nodeTool.path));
  const launch = recordAt(observation, "launch", "execution launch");
  for (const [index, raw] of observation.processes.entries()) {
    const process = asRecord(raw, `observed process ${index}`);
    exactKeys(process, ["identity", "role", "observedAt", "bootId", "pid", "parentPid", "startTicks", "executable", "cwd", "commandLine", "workerIds"], `observed process ${index}`);
    if (!["launcher", "worker", "ancestor"].includes(String(process.role)) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(String(process.bootId)) || !Number.isSafeInteger(process.pid) || Number(process.pid) < 1 || !Number.isSafeInteger(process.parentPid) || Number(process.parentPid) < 1 || !/^[1-9][0-9]*$/.test(String(process.startTicks)))
      throw new AuthorityError(`observed process ${index} identity is malformed`);
    const expectedIdentity = stableJson({bootId: process.bootId, pid: process.pid, startTicks: process.startTicks});
    if (process.identity !== expectedIdentity || identities.has(expectedIdentity) || String(process.identity) <= previousIdentity)
      throw new AuthorityError("observed process identities are not canonical, unique and sorted");
    previousIdentity = String(process.identity);
    identities.add(expectedIdentity);
    const observedAt = ensureTimestamp(process.observedAt, `observed process ${index} timestamp`);
    if (observedAt < startedAt || observedAt > endedAt) throw new AuthorityError(`observed process ${index} timestamp is outside the execution window`);
    const executablePin = validateRef(process.executable, `observed process ${index} executable`);
    if (typeof process.cwd !== "string" || !isAbsolute(process.cwd) || !Array.isArray(process.commandLine) || process.commandLine.some((arg) => typeof arg !== "string"))
      throw new AuthorityError(`observed process ${index} command/cwd is malformed`);
    if (process.role === "worker" && process.workerIds === null) throw new AuthorityError("worker observation omits actual worker IDs");
    if (process.role !== "worker" && process.workerIds !== null) throw new AuthorityError("non-worker observation carries worker IDs");
    if ((process.role === "worker" || process.role === "launcher") && executablePin.sha256 !== nodeTool.sha256)
      throw new AuthorityError(`observed ${String(process.role)} executable differs from the historical pinned Node bytes`);
    if (process.role === "launcher") {
      const actualExecutable = await realpath(String(process.commandLine[0] ?? ""));
      const expectedArgs = [...(launch.nodeArgv as string[]), ...(launch.mainArgv as string[])];
      if (actualExecutable !== await realpath(String(launch.nodePath)) || stableJson((process.commandLine as string[]).slice(1)) !== stableJson(expectedArgs) || process.cwd !== launch.cwd)
        throw new AuthorityError("observed launcher executable/cwd/argv differs from its exact historical invocation");
    }
    if (process.role === "worker") {
      const actualExecutable = await realpath(String(process.commandLine[0] ?? ""));
      const expectedArgs = [...(workerProfile.execArgv as string[]), ...(workerProfile.argv as string[])];
      if (actualExecutable !== nodeRealPath || stableJson((process.commandLine as string[]).slice(1)) !== stableJson(expectedArgs))
        throw new AuthorityError("observed worker command line differs from the exact reviewed Node argv convention");
      const entrypoint = String(workerProfile.entrypoint);
      const staticEntrypoint = await realpath(isAbsolute(entrypoint) ? entrypoint : resolve(String(runner.cwd), entrypoint));
      const commandEntrypoint = String((workerProfile.argv as string[])[0] ?? "");
      if (!commandEntrypoint || await realpath(isAbsolute(commandEntrypoint) ? commandEntrypoint : resolve(String(runner.cwd), commandEntrypoint)) !== staticEntrypoint)
        throw new AuthorityError("observed worker entrypoint differs from the exact static worker profile");
    }
    if (process.workerIds !== null) {
      const ids = asRecord(process.workerIds, `observed process ${index} worker IDs`);
      exactKeys(ids, ["poolId", "workerId"], `observed process ${index} worker IDs`);
      for (const key of ["poolId", "workerId"]) if (!/^[1-9][0-9]*$/.test(String(ids[key])) || !Number.isSafeInteger(Number(ids[key]))) throw new AuthorityError(`observed process ${index} has invalid ${key}`);
    }
  }
}

function validateCatalogBinding(value: unknown, label: string): Record<string, unknown> {
  const binding = asRecord(value, label);
  exactKeys(binding, ["index", "finalIndependentCapture", "categoryNames", "categorySetSha256"], label);
  validateRef(binding.index, `${label}.index`);
  validateRef(binding.finalIndependentCapture, `${label}.finalIndependentCapture`);
  const expectedNames = [...CATALOG_CATEGORIES].sort();
  if (stableJson(binding.categoryNames) !== stableJson(expectedNames))
    throw new AuthorityError(`${label} category list differs from the fixed complete catalog`);
  if (binding.categorySetSha256 !== sha256(stableJson(expectedNames)))
    throw new AuthorityError(`${label} category-set digest differs`);
  return binding;
}

function validateCatalogCapture(value: unknown, label: string): Record<string, unknown[]> {
  const capture = asRecord(value, label);
  const names = Object.keys(capture).sort();
  if (stableJson(names) !== stableJson([...CATALOG_CATEGORIES].sort()))
    throw new AuthorityError(`${label} omits or adds catalog categories`);
  for (const [name, rows] of Object.entries(capture))
    if (!Array.isArray(rows)) throw new AuthorityError(`${label}.${name} is not an explicit row array`);
  return capture as Record<string, unknown[]>;
}

function canonicalizeJsonText(text: string): { canonical: string; keys?: string[] } {
  let at = 0;
  const ws = () => { while (/\s/.test(text[at] ?? "")) at += 1; };
  const parseString = (): string => {
    if (text[at] !== '"') throw new AuthorityError("row JSON contains a non-string object key");
    const start = at++;
    let escaped = false;
    while (at < text.length) {
      const ch = text[at++];
      if (!escaped && ch === '"') return JSON.parse(text.slice(start, at)) as string;
      if (!escaped && ch === "\\") escaped = true;
      else escaped = false;
    }
    throw new AuthorityError("row JSON string is unterminated");
  };
  const parse = (top = false): { canonical: string; keys?: string[] } => {
    ws();
    const ch = text[at];
    if (ch === '"') return { canonical: JSON.stringify(parseString()) };
    if (ch === "[") {
      at += 1; ws(); const items: string[] = [];
      if (text[at] === "]") { at += 1; return { canonical: "[]" }; }
      while (true) {
        items.push(parse().canonical); ws();
        if (text[at] === "]") { at += 1; break; }
        if (text[at++] !== ",") throw new AuthorityError("row JSON array separator is invalid");
      }
      return { canonical: `[${items.join(",")}]` };
    }
    if (ch === "{") {
      at += 1; ws(); const pairs: Array<[string, string]> = [];
      if (text[at] === "}") { at += 1; return { canonical: "{}", keys: top ? [] : undefined }; }
      while (true) {
        ws(); const key = parseString(); ws();
        if (text[at++] !== ":") throw new AuthorityError("row JSON object colon is missing");
        const child = parse(); pairs.push([key, child.canonical]); ws();
        if (text[at] === "}") { at += 1; break; }
        if (text[at++] !== ",") throw new AuthorityError("row JSON object separator is invalid");
      }
      const keys = pairs.map(([key]) => key);
      if (new Set(keys).size !== keys.length) throw new AuthorityError("row JSON contains duplicate column names");
      pairs.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
      return { canonical: `{${pairs.map(([key, child]) => `${JSON.stringify(key)}:${child}`).join(",")}}`, keys: top ? keys : undefined };
    }
    const number = text.slice(at).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (number) { at += number[0].length; return { canonical: number[0] }; }
    for (const literal of ["true", "false", "null"])
      if (text.startsWith(literal, at)) { at += literal.length; return { canonical: literal }; }
    throw new AuthorityError("row JSON contains an invalid value");
  };
  const result = parse(true); ws();
  if (at !== text.length || !result.keys) throw new AuthorityError("data image row must be one JSON object");
  return result as { canonical: string; keys: string[] };
}

function deriveTableUniverse(capture: Record<string, unknown[]>): Array<Record<string, unknown>> {
  const groups = new Map<string, { schema: string; name: string; columns: Array<{ ordinal: number; name: string }> }>();
  for (const raw of capture.relations_and_columns ?? []) {
    const row = raw as Record<string, unknown>;
    // Foreign tables are table objects too. Their data must be captured in
    // full or the predecessor image cannot close over the catalog universe.
    if (row.kind !== "r" && row.kind !== "p" && row.kind !== "f") continue;
    const schema = String(row.schema); const name = String(row.name); const id = `${schema}\u0000${name}`;
    let group = groups.get(id);
    if (!group) { group = { schema, name, columns: [] }; groups.set(id, group); }
    if (row.column_name !== null && row.column_name !== undefined)
      group.columns.push({ ordinal: Number(row.ordinal), name: String(row.column_name) });
  }
  return [...groups.values()].map((table) => ({
    schema: table.schema,
    name: table.name,
    columns: table.columns.sort((a, b) => a.ordinal - b.ordinal).map((column) => column.name),
  })).sort((a, b) => String(a.schema) < String(b.schema) ? -1 : String(a.schema) > String(b.schema) ? 1 : String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0);
}

function validateCompleteDataImages(
  value: unknown,
  label: string,
  expectedRunId: string,
  expectedSource: Record<string, unknown>,
  expectedTarget: Record<string, unknown>,
  catalogBinding: Record<string, unknown>,
  catalogCapture: Record<string, unknown[]>,
): Record<string, unknown> {
  const image = asRecord(value, label);
  exactKeys(image, ["version", "kind", "runId", "source", "target", "capturedAt", "catalogCapture", "tableUniverseSha256", "tables"], label);
  if (image.version !== 1 || image.kind !== "mvp-pilot-complete-data-images" || image.runId !== expectedRunId)
    throw new AuthorityError(`${label} kind/version/run ID differs`);
  if (stableJson(validateSourceIdentity(image.source, `${label} source`)) !== stableJson(expectedSource) ||
    stableJson(validateBundleTarget(image.target, `${label} target`)) !== stableJson(expectedTarget))
    throw new AuthorityError(`${label} source or target differs from its acceptance bundle`);
  ensureTimestamp(image.capturedAt, `${label} capturedAt`);
  if (!sameRef(validateRef(image.catalogCapture, `${label} catalogCapture`), catalogBinding.finalIndependentCapture))
    throw new AuthorityError(`${label} is bound to a different catalog capture`);
  const universe = deriveTableUniverse(catalogCapture);
  if (image.tableUniverseSha256 !== sha256(stableJson(universe)))
    throw new AuthorityError(`${label} table-universe digest differs from the complete catalog`);
  validDigest(image.tableUniverseSha256, `${label} table universe hash`);
  if (!Array.isArray(image.tables)) throw new AuthorityError(`${label} tables is not an array`);
  const tables = image.tables as Array<Record<string, unknown>>;
  const orderedNames = tables.map((table) => `${String(table.schema)}\u0000${String(table.name)}`);
  if (orderedNames.some((name, index) => index > 0 && orderedNames[index - 1] >= name) || new Set(orderedNames).size !== orderedNames.length)
    throw new AuthorityError(`${label} table images are not uniquely sorted by schema/name`);
  if (stableJson(tables.map(({ schema, name, columns }) => ({ schema, name, columns }))) !== stableJson(universe))
    throw new AuthorityError(`${label} does not cover every table/column from the catalog`);
  for (const [index, table] of tables.entries()) {
    exactKeys(table, ["schema", "name", "columns", "rowCount", "rows", "rowsSha256"], `${label}.tables[${index}]`);
    if (!Array.isArray(table.columns) || !Array.isArray(table.rows) || !Number.isSafeInteger(table.rowCount) || Number(table.rowCount) !== table.rows.length)
      throw new AuthorityError(`${label}.tables[${index}] row/column counts are invalid`);
    const rows = table.rows as unknown[];
    const utf8Rows = rows.map((row) => {
      if (typeof row !== "string") throw new AuthorityError(`${label} row image must preserve the original PostgreSQL JSON string`);
      const parsed = canonicalizeJsonText(row);
      if (!parsed.keys) throw new AuthorityError(`${label} row image must be a JSON object`);
      const expectedColumns = (table.columns as string[]).slice().sort();
      if (stableJson(parsed.keys.slice().sort()) !== stableJson(expectedColumns))
        throw new AuthorityError(`${label} row object columns differ from its catalog table`);
      return Buffer.from(row, "utf8");
    });
    if (utf8Rows.some((row, rowIndex) => rowIndex > 0 && Buffer.compare(utf8Rows[rowIndex - 1], row) > 0))
      throw new AuthorityError(`${label} original row strings are not sorted in PostgreSQL C UTF-8 byte order`);
    if (table.rowsSha256 !== sha256(stableJson(rows)))
      throw new AuthorityError(`${label}.tables[${index}] row-string digest differs`);
    validDigest(table.rowsSha256, `${label}.tables[${index}] row hash`);
  }
  return image;
}

function validateImageRowsOnly(value: unknown, label: string): Record<string, unknown> {
  const image = asRecord(value, label);
  if (!Array.isArray(image.tables)) throw new AuthorityError(`${label} tables is not an array`);
  const tables = image.tables as Array<Record<string, unknown>>;
  const identities = tables.map((table) => `${String(table.schema)}\u0000${String(table.name)}`);
  if (identities.some((id, index) => index > 0 && identities[index - 1]! >= id) || new Set(identities).size !== identities.length)
    throw new AuthorityError(`${label} tables are not uniquely sorted by schema/name`);
  for (const [index, table] of tables.entries()) {
    exactKeys(table, ["schema", "name", "columns", "rowCount", "rows", "rowsSha256"], `${label}.tables[${index}]`);
    if (typeof table.schema !== "string" || typeof table.name !== "string" || !Array.isArray(table.columns) ||
      table.columns.some((column) => typeof column !== "string") || !Array.isArray(table.rows) ||
      !Number.isSafeInteger(table.rowCount) || Number(table.rowCount) !== table.rows.length)
      throw new AuthorityError(`${label}.tables[${index}] row/column counts are invalid`);
    const rows = table.rows as unknown[];
    const utf8Rows = rows.map((row) => {
      if (typeof row !== "string") throw new AuthorityError(`${label} row image must preserve the original PostgreSQL JSON string`);
      const parsed = canonicalizeJsonText(row);
      if (!parsed.keys || stableJson(parsed.keys.slice().sort()) !== stableJson((table.columns as string[]).slice().sort()))
        throw new AuthorityError(`${label} row object columns differ from its table image`);
      return Buffer.from(row, "utf8");
    });
    if (utf8Rows.some((row, rowIndex) => rowIndex > 0 && Buffer.compare(utf8Rows[rowIndex - 1]!, row) > 0))
      throw new AuthorityError(`${label} original row strings are not sorted in PostgreSQL C UTF-8 byte order`);
    validDigest(table.rowsSha256, `${label}.tables[${index}] row hash`);
    if (table.rowsSha256 !== sha256(stableJson(rows)))
      throw new AuthorityError(`${label}.tables[${index}] row-string digest differs`);
  }
  return image;
}

function validateBackend(value: unknown, label: string): Record<string, unknown> {
  const backend = asRecord(value, label);
  exactKeys(backend, ["pid", "backendStart", "datid", "database", "role", "applicationName"], label);
  if (!Number.isSafeInteger(backend.pid) || Number(backend.pid) <= 0 || !/^[1-9][0-9]{0,19}$/.test(String(backend.datid)))
    throw new AuthorityError(`${label} pid/datid is invalid`);
  ensureTimestamp(backend.backendStart, `${label} backendStart`);
  for (const key of ["database", "role", "applicationName"])
    if (typeof backend[key] !== "string" || !String(backend[key]).length) throw new AuthorityError(`${label}.${key} is empty`);
  return backend;
}

function validateIdlePidFile(
  value: unknown,
  label: string,
  expectedRunId: string,
  expectedSource: Record<string, unknown>,
  expectedTarget: Record<string, unknown>,
): Record<string, unknown> {
  const capture = asRecord(value, label);
  exactKeys(capture, ["version", "kind", "runId", "source", "target", "capturedAt", "querySha256", "captureSession", "sessionsExcludingCapture"], label);
  if (capture.version !== 1 || capture.kind !== "mvp-pilot-idle-session-capture" || capture.runId !== expectedRunId)
    throw new AuthorityError(`${label} kind/version/run ID differs`);
  if (stableJson(validateSourceIdentity(capture.source, `${label} source`)) !== stableJson(expectedSource) ||
    stableJson(validateBundleTarget(capture.target, `${label} target`)) !== stableJson(expectedTarget))
    throw new AuthorityError(`${label} source or target differs`);
  ensureTimestamp(capture.capturedAt, `${label} capturedAt`);
  validDigest(capture.querySha256, `${label} query digest`);
  const session = recordAt(capture, "captureSession", `${label} capture session`);
  exactKeys(session, ["backend", "originalEndAcknowledged"], `${label} capture session`);
  validateBackend(session.backend, `${label} backend`);
  if (session.originalEndAcknowledged !== true || !Array.isArray(capture.sessionsExcludingCapture) || capture.sessionsExcludingCapture.length !== 0)
    throw new AuthorityError(`${label} is not a closed idle-PID capture`);
  return capture;
}

async function readAcceptanceRef(
  root: string,
  value: unknown,
  runId?: string,
  source?: Record<string, unknown>,
): Promise<Buffer> {
  const ref = validateRef(value, "acceptance evidence ref");
  return readPinnedPrivateBytes(root, ref, runId, source);
}

async function readArtifactIndex(
  root: string,
  binding: Record<string, unknown>,
  runId: string,
  label: string,
  source: Record<string, unknown>,
): Promise<{ index: Record<string, unknown>; files: Map<string, Buffer> }> {
  const ref = validateRef(binding.index, `${label} index ref`);
  const bytes = await readAcceptanceRef(root, ref, runId, source);
  const index = parseJsonRecord(bytes, `${label} artifact index`);
  exactKeys(index, ["runId", "files"], `${label} artifact index`);
  if (index.runId !== runId || !Array.isArray(index.files))
    throw new AuthorityError(`${label} artifact index run ID/files differ`);
  const files = new Map<string, Buffer>();
  const indexPath = relative(root, isAbsolute(String(ref.path)) ? resolve(String(ref.path)) : resolve(root, String(ref.path))).split(sep).join("/");
  for (const [position, raw] of (index.files as unknown[]).entries()) {
    const entry = asRecord(raw, `${label} artifact index file ${position}`);
    exactKeys(entry, ["path", "bytes", "sha256"], `${label} artifact index file ${position}`);
    const path = String(entry.path);
    const normalized = relative(root, isAbsolute(path) ? resolve(path) : resolve(root, path)).split(sep).join("/");
    if (!normalized.startsWith(`.work/mvp-pilot-test/${runId}/`) || files.has(normalized))
      throw new AuthorityError(`${label} artifact index has an outside or duplicate path`);
    const fileBytes = await readPinnedPrivateBytes(root, entry, runId, source);
    files.set(normalized, fileBytes);
  }
  if (files.has(indexPath)) throw new AuthorityError(`${label} artifact index must not index itself`);
  return { index, files };
}

function indexedArtifact(
  root: string,
  refValue: unknown,
  files: Map<string, Buffer>,
  label: string,
): Buffer {
  const ref = validateRef(refValue, label);
  const path = relative(root, isAbsolute(String(ref.path)) ? resolve(String(ref.path)) : resolve(root, String(ref.path))).split(sep).join("/");
  const bytes = files.get(path);
  if (!bytes || bytes.byteLength !== ref.bytes || sha256(bytes) !== ref.sha256)
    throw new AuthorityError(`${label} is absent or differs from the indexed raw artifact bytes`);
  return bytes;
}

function assertExactArtifactRoster(
  root: string,
  files: Map<string, Buffer>,
  refs: unknown[],
  label: string,
): void {
  const expected = refs.map((value) => {
    const ref = validateRef(value, `${label} artifact ref`);
    return relative(
      root,
      isAbsolute(String(ref.path)) ? resolve(String(ref.path)) : resolve(root, String(ref.path)),
    ).split(sep).join("/");
  });
  if (new Set(expected).size !== expected.length ||
    expected.length !== files.size ||
    expected.some((path) => !files.has(path)) ||
    [...files.keys()].some((path) => !expected.includes(path)))
    throw new AuthorityError(`${label} index differs from its exact purpose evidence roster`);
}

function validateAcknowledgements(
  value: unknown,
  label: string,
  scope: string,
  target: Record<string, unknown>,
): Record<string, unknown> {
  const ack = asRecord(value, label);
  exactKeys(ack, ["evidence", "bootstrapFiles", "originalOperations", "transactions", "cancellation", "clients"], label);
  validateRef(ack.evidence, `${label}.evidence`);
  if (!Array.isArray(ack.bootstrapFiles) || !Array.isArray(ack.clients))
    throw new AuthorityError(`${label} bootstrapFiles/clients must be arrays`);
  const ops = recordAt(ack, "originalOperations", `${label} original operations`);
  exactKeys(ops, ["started", "resolved", "rejectedExpected", "rejectedUnexpected", "stillPending"], `${label} original operations`);
  const transactions = recordAt(ack, "transactions", `${label} transactions`);
  exactKeys(transactions, ["began", "commitAcknowledged", "rollbackAcknowledged", "unknown"], `${label} transactions`);
  const cancellation = recordAt(ack, "cancellation", `${label} cancellation`);
  exactKeys(cancellation, ["requested", "intrinsicAcknowledged", "originalsDrained", "unknown"], `${label} cancellation`);
  for (const [record, keys] of [[ops, ["started", "resolved", "rejectedExpected", "rejectedUnexpected", "stillPending"]], [transactions, ["began", "commitAcknowledged", "rollbackAcknowledged", "unknown"]], [cancellation, ["requested", "intrinsicAcknowledged", "originalsDrained", "unknown"]]] as Array<[Record<string, unknown>, string[]]>)
    for (const key of keys) if (!Number.isSafeInteger(record[key]) || Number(record[key]) < 0) throw new AuthorityError(`${label}.${key} must be a nonnegative integer`);
  if (
    Number(ops.started) !== Number(ops.resolved) + Number(ops.rejectedExpected) + Number(ops.rejectedUnexpected) + Number(ops.stillPending) ||
    Number(ops.stillPending) !== 0 || Number(ops.rejectedUnexpected) !== 0 ||
    Number(transactions.began) !== Number(transactions.commitAcknowledged) + Number(transactions.rollbackAcknowledged) ||
    Number(transactions.unknown) !== 0 || Number(cancellation.intrinsicAcknowledged) !== Number(cancellation.requested) ||
    Number(cancellation.unknown) !== 0 || Number(cancellation.originalsDrained) !== Number(cancellation.requested)
  )
    throw new AuthorityError(`${label} contains unclosed operations, unexpected errors, or transaction/cancellation uncertainty`);
  const clients = ack.clients as unknown[];
  const clientKinds = new Set<string>();
  for (const [index, raw] of clients.entries()) {
    const client = asRecord(raw, `${label}.clients[${index}]`);
    exactKeys(client, ["kind", "ownedBackends", "originalEndAcknowledged"], `${label}.clients[${index}]`);
    if (!Array.isArray(client.ownedBackends) || client.originalEndAcknowledged !== true)
      throw new AuthorityError(`${label}.clients[${index}] lacks closed original end acknowledgement`);
    const kind = String(client.kind);
    if (!(["root-capture", "bootstrap", "observer", "default-pool"] as string[]).includes(kind) || clientKinds.has(kind))
      throw new AuthorityError(`${label} client kinds are unsupported or duplicated`);
    clientKinds.add(kind);
    (client.ownedBackends as unknown[]).forEach((backend, backendIndex) => {
      const parsed = validateBackend(backend, `${label}.clients[${index}].ownedBackends[${backendIndex}]`);
      if (parsed.datid !== String((target as Record<string, unknown>).databaseOid) ||
        parsed.database !== (target as Record<string, unknown>).databaseName)
        throw new AuthorityError(`${label} backend identity differs from the accepted target`);
    });
  }
  if (scope === "fresh-empty") {
    if ((ack.bootstrapFiles as unknown[]).length !== 0 || Number(transactions.began) !== 0 || Number(transactions.commitAcknowledged) !== 0 || Number(transactions.rollbackAcknowledged) !== 0 || !clientKinds.has("root-capture") || clientKinds.has("bootstrap") || clientKinds.has("observer") || clientKinds.has("default-pool"))
      throw new AuthorityError("fresh-empty predecessor contains application/DDL execution acknowledgements");
  } else if (scope === "structural-ratified") {
    const files = ack.bootstrapFiles as unknown[];
    if (files.length !== 14 || !clientKinds.has("bootstrap") || !clientKinds.has("observer") || Number(transactions.began) !== 14 || Number(transactions.commitAcknowledged) !== 14 || Number(transactions.rollbackAcknowledged) !== 0)
      throw new AuthorityError("structural predecessor lacks exact 14-file bootstrap and close acknowledgements");
    for (const [ordinal, raw] of files.entries()) {
      const file = asRecord(raw, `${label}.bootstrapFiles[${ordinal}]`);
      exactKeys(file, ["ordinal", "path", "bytes", "sha256", "beginAcknowledged", "wholeFileDispatchAcknowledged", "transactionCatalogAcknowledged", "commitAcknowledged", "samePidIdleAcknowledged", "independentPrefixCaptureAcknowledged"], `${label}.bootstrapFiles[${ordinal}]`);
      if (file.ordinal !== ordinal || ["beginAcknowledged", "wholeFileDispatchAcknowledged", "transactionCatalogAcknowledged", "commitAcknowledged", "samePidIdleAcknowledged", "independentPrefixCaptureAcknowledged"].some((key) => file[key] !== true))
        throw new AuthorityError(`${label} file ACK ${ordinal} is incomplete or unordered`);
    }
  } else {
    if (!clientKinds.has("default-pool") || !clientKinds.has("observer") || (ack.bootstrapFiles as unknown[]).length !== 0)
      throw new AuthorityError("B1 predecessor lacks default-pool/observer close acknowledgements");
  }
  return ack;
}

async function validateAcceptanceEvidence(
  root: string,
  authority: Record<string, unknown>,
  bundle: Record<string, unknown>,
  prior: Record<string, unknown>,
  current: Record<string, unknown>,
  previousSource: Record<string, unknown>,
  currentSource: Record<string, unknown>,
  target: Record<string, unknown>,
  bundleBytes: Buffer,
): Promise<{ currentCatalogCapture: Record<string, unknown[]> }> {
  const sourceToolsBinding = recordAt(authority, "source", "grant source");
  const grantPredecessor = recordAt(authority, "predecessor", "grant predecessor");
  const grantPins = ["receipt", "catalogIndex", "dataImages", "pidInventory", "rootDecision"] as const;
  for (const name of grantPins) {
    const pin = recordAt(grantPredecessor, name, `grant predecessor ${name}`);
    if (pin.sourceCommit !== previousSource.commit || pin.manifestSha256 !== previousSource.manifestSha256 || pin.schemaManifestSha256 !== previousSource.schemaManifestSha256)
      throw new AuthorityError(`grant predecessor ${name} source metadata differs from the accepted predecessor source`);
  }
  const priorRun = String(prior.runId);
  const currentRun = String(current.runId);
  const priorCatalog = validateCatalogBinding(prior.catalog, "predecessor catalog binding");
  const currentCatalog = validateCatalogBinding(current.catalog, "current catalog binding");
  const priorIndexRef = validateRef(priorCatalog.index, "predecessor catalog index");
  const currentIndexRef = validateRef(currentCatalog.index, "current catalog index");
  const priorIndex = await readArtifactIndex(root, priorCatalog, priorRun, "predecessor", sourceToolsBinding);
  const currentIndex = await readArtifactIndex(root, currentCatalog, currentRun, "current capture", sourceToolsBinding);
  const priorCatalogBytes = indexedArtifact(root, priorCatalog.finalIndependentCapture, priorIndex.files, "predecessor final independent catalog capture");
  const currentCatalogBytes = indexedArtifact(root, currentCatalog.finalIndependentCapture, currentIndex.files, "current final independent catalog capture");
  const priorCatalogCapture = validateCatalogCapture(parseJsonRecord(priorCatalogBytes, "predecessor catalog capture"), "predecessor catalog capture");
  const currentCatalogCapture = validateCatalogCapture(parseJsonRecord(currentCatalogBytes, "current catalog capture"), "current catalog capture");
  const priorImageRef = validateRef(prior.completeDataImages, "predecessor complete data image ref");
  const priorPidRef = validateRef(prior.idlePidInventory, "predecessor idle PID ref");
  const priorTerminalRef = validateRef(prior.terminalReceipt, "predecessor terminal receipt ref");
  if (!sameRef(prior.terminalReceipt, refFromGrantPin(recordAt(grantPredecessor, "receipt", "terminal receipt pin"))) ||
    !sameRef(priorIndexRef, refFromGrantPin(recordAt(grantPredecessor, "catalogIndex", "catalog index pin"))) ||
    !sameRef(priorImageRef, refFromGrantPin(recordAt(grantPredecessor, "dataImages", "data image pin"))) ||
    !sameRef(priorPidRef, refFromGrantPin(recordAt(grantPredecessor, "pidInventory", "PID inventory pin"))))
    throw new AuthorityError("Root acceptance bundle predecessor refs differ from the grant's exact five pins");
  const grantBundlePin = recordAt(grantPredecessor, "rootDecision", "Root acceptance bundle pin");
  if (bundleBytes.byteLength !== grantBundlePin.bytes || sha256(bundleBytes) !== grantBundlePin.sha256)
    throw new AuthorityError("Root acceptance bundle bytes differ from the grant pin");
  const scope = String(bundle.acceptedScope);
  const terminalBytes = scope === "structural-ratified"
    ? indexedArtifact(root, prior.terminalReceipt, priorIndex.files, "predecessor bootstrap receipt")
    : await readAcceptanceRef(root, prior.terminalReceipt, priorRun, sourceToolsBinding);
  const terminal = parseJsonRecord(terminalBytes, "predecessor terminal receipt");
  if (scope !== "structural-ratified") {
    const terminalPath = relative(
      root,
      isAbsolute(String(priorTerminalRef.path))
        ? resolve(String(priorTerminalRef.path))
        : resolve(root, String(priorTerminalRef.path)),
    ).split(sep).join("/");
    if (priorIndex.files.has(terminalPath))
      throw new AuthorityError("fresh/native terminal receipt must be a direct Root-pinned ref outside its artifact index");
  }
  const ack = validateAcknowledgements(prior.acknowledgements, "predecessor acknowledgements", scope, target);
  const evidenceBytes = scope === "structural-ratified"
    ? indexedArtifact(root, ack.evidence, priorIndex.files, "bootstrap acknowledgement evidence")
    : await readAcceptanceRef(root, ack.evidence, priorRun, sourceToolsBinding);
  if (scope === "structural-ratified") {
    const receipt = terminal;
    exactKeys(receipt, ["version", "status", "purpose", "planSha256", "sourceCommit", "runId", "target", "canonicalDispatchCount", "additivePilotDispatchCount", "extensions", "noJournalOrMigrationMarkerCreated", "connectionOwnership", "closeAcknowledgements", "elapsedMs", "artifacts"], "bootstrap terminal receipt");
    if (receipt.version !== 1 || receipt.status !== "fixture-constructed-awaiting-independent-structural-review" || receipt.purpose !== "mvp-pilot-test-bootstrap" || receipt.runId !== priorRun || receipt.sourceCommit !== previousSource.commit || receipt.canonicalDispatchCount !== 13 || receipt.additivePilotDispatchCount !== 1)
      throw new AuthorityError("bootstrap terminal receipt is not the exact unaccepted 13+1 fixture receipt");
    const close = recordAt(receipt, "closeAcknowledgements", "bootstrap terminal closes");
    exactKeys(close, ["bootstrap", "observer"], "bootstrap terminal closes");
    if (close.bootstrap !== true || close.observer !== true) throw new AuthorityError("bootstrap terminal clients lack original end acknowledgements");
    if (receipt.planSha256 !== PLAN_SHA256 || receipt.noJournalOrMigrationMarkerCreated !== true || receipt.elapsedMs === null || !Number.isFinite(receipt.elapsedMs))
      throw new AuthorityError("bootstrap receipt plan/marker/elapsed evidence differs");
    const receiptTarget = recordAt(receipt, "target", "bootstrap receipt target");
    exactKeys(receiptTarget, ["database", "oid", "serverAddress", "serverPort", "role"], "bootstrap receipt target");
    if (receiptTarget.database !== target.databaseName || receiptTarget.oid !== target.databaseOid || receiptTarget.serverAddress !== target.serverAddressRaw || receiptTarget.serverPort !== target.serverPort || receiptTarget.role !== target.currentUser)
      throw new AuthorityError("bootstrap receipt target identity differs from the accepted target");
    if (stableJson(receipt.extensions) !== stableJson((recordAt(authority, "target", "grant target").extensionsAfter as Array<Record<string, unknown>>).map(({ name, version }) => ({ name, version }))))
      throw new AuthorityError("bootstrap receipt extension list differs from the Root-approved extension set");
    if (!Array.isArray(receipt.artifacts)) throw new AuthorityError("bootstrap receipt artifact list is malformed");
    const receiptPaths = new Set<string>();
    for (const [index, rawRef] of (receipt.artifacts as unknown[]).entries()) {
      const receiptRef = validateRef(rawRef, `bootstrap receipt artifact ${index}`);
      const path = relative(root, isAbsolute(String(receiptRef.path)) ? resolve(String(receiptRef.path)) : resolve(root, String(receiptRef.path))).split(sep).join("/");
      if (receiptPaths.has(path) || !priorIndex.files.has(path)) throw new AuthorityError("bootstrap receipt names a duplicate or unindexed artifact");
      indexedArtifact(root, receiptRef, priorIndex.files, `bootstrap receipt artifact ${index}`);
      receiptPaths.add(path);
    }
    if (priorIndex.files.size !== receiptPaths.size + 1) throw new AuthorityError("bootstrap artifact index contains unreferenced files beyond its terminal receipt");
    const evidence = JSON.parse(evidenceBytes.toString("utf8")) as unknown;
    if (!Array.isArray(evidence) || evidence.length !== 14) throw new AuthorityError("bootstrap acknowledgement evidence is not the exact 14-file array");
    const sqlPins = sourcePinsForAuthority(authority);
    const expectedFiles = CANONICAL_SQL.map(([name, sha256], ordinal) => ({ ordinal, path: `apps/web/drizzle/${name}`, bytes: sqlPins.get(`apps/web/drizzle/${name}`)?.bytes, sha256 }));
    const additive = sqlPins.get("apps/web/src/modules/billing/infrastructure/pilot-schema.sql");
    if (!additive) throw new AuthorityError("source manifest lacks the exact additive DDL pin");
    expectedFiles.push({ ordinal: 13, path: "apps/web/src/modules/billing/infrastructure/pilot-schema.sql", bytes: additive.bytes, sha256: additive.sha256 } as never);
    const ackFiles = ack.bootstrapFiles as Array<Record<string, unknown>>;
    for (let ordinal = 0; ordinal < 14; ordinal += 1) {
      const actual = ackFiles[ordinal];
      const expected = expectedFiles[ordinal] as Record<string, unknown>;
      const evidenceRow = asRecord(evidence[ordinal], `bootstrap evidence ${ordinal}`);
      exactKeys(evidenceRow, ["ordinal", "path", "bytes", "sha256", "beginAcknowledged", "wholeFileDispatchAcknowledged", "transactionCatalogAcknowledged", "commitAcknowledged", "samePidIdleAcknowledged", "independentPrefixCaptureAcknowledged"], `bootstrap evidence ${ordinal}`);
      if (actual.ordinal !== ordinal || actual.path !== expected.path || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256 ||
        ["ordinal", "path", "bytes", "sha256"].some((key) => evidenceRow[key] !== actual[key]))
        throw new AuthorityError(`bootstrap ACK ${ordinal} differs from the frozen source SQL bytes`);
      if (["beginAcknowledged", "wholeFileDispatchAcknowledged", "transactionCatalogAcknowledged", "commitAcknowledged", "samePidIdleAcknowledged", "independentPrefixCaptureAcknowledged"].some((key) => evidenceRow[key] !== true))
        throw new AuthorityError(`bootstrap evidence ACK ${ordinal} is incomplete`);
    }
    const finalPath = `prefix-13-independent.json`;
    const finalCatalogCaptureRef = validateRef(priorCatalog.finalIndependentCapture, "predecessor final independent catalog capture");
    const finalRelative = relative(root, isAbsolute(String(finalCatalogCaptureRef.path)) ? resolve(String(finalCatalogCaptureRef.path)) : resolve(root, String(finalCatalogCaptureRef.path))).split(sep).join("/");
    if (!finalRelative.endsWith(`/${finalPath}`)) throw new AuthorityError("structural catalog capture is not the original final independent ordinal-13 capture");
    const indexedPaths = [...priorIndex.files.keys()];
    for (const ref of [prior.terminalReceipt, priorCatalog.finalIndependentCapture, ack.evidence]) {
      const refPath = relative(root, isAbsolute(String((ref as Record<string, unknown>).path)) ? resolve(String((ref as Record<string, unknown>).path)) : resolve(root, String((ref as Record<string, unknown>).path))).split(sep).join("/");
      if (indexedPaths.filter((path) => path === refPath).length !== 1) throw new AuthorityError("named bootstrap evidence ref is not indexed exactly once");
    }
  } else if (scope === "b1-ratified") {
    validateNativeTerminal(root, terminal, priorRun, previousSource, target, priorIndex.files, prior);
    assertExactArtifactRoster(
      root,
      priorIndex.files,
      [priorCatalog.finalIndependentCapture, terminal.caseResults, terminal.semanticCoverage],
      "native predecessor",
    );
  } else {
    validateFreshBaselineTerminal(root, terminal, priorRun, previousSource, target, prior, priorIndex.files);
    assertExactArtifactRoster(
      root,
      priorIndex.files,
      [priorCatalog.finalIndependentCapture, terminal.creationReceipt],
      "fresh baseline predecessor",
    );
  }
  const priorImageBytes = await readAcceptanceRef(root, priorImageRef, priorRun, sourceToolsBinding);
  const currentImageBytes = await readAcceptanceRef(root, current.completeDataImages, currentRun, sourceToolsBinding);
  const priorImage = validateCompleteDataImages(parseJsonRecord(priorImageBytes, "predecessor complete data image"), "predecessor complete data image", priorRun, previousSource, target, priorCatalog, priorCatalogCapture);
  const currentImage = validateCompleteDataImages(parseJsonRecord(currentImageBytes, "current complete data image"), "current complete data image", currentRun, currentSource, target, currentCatalog, currentCatalogCapture);
  validateTableDispositionsAgainstImages(authority, scope, priorImage, currentImage);
  const priorPidBytes = await readAcceptanceRef(root, priorPidRef, priorRun, sourceToolsBinding);
  const currentPidBytes = await readAcceptanceRef(root, current.idlePidInventory, currentRun, sourceToolsBinding);
  const priorPid = validateIdlePidFile(parseJsonRecord(priorPidBytes, "predecessor idle PID inventory"), "predecessor idle PID inventory", priorRun, previousSource, target);
  const currentPid = validateIdlePidFile(parseJsonRecord(currentPidBytes, "current idle PID inventory"), "current idle PID inventory", currentRun, currentSource, target);
  if (stableJson(priorCatalogCapture) !== stableJson(currentCatalogCapture) || stableJson(priorImage.tables) !== stableJson(currentImage.tables))
    throw new AuthorityError("current catalog/data image differs from the Root-accepted predecessor state");
  const captureRef = validateRef(current.collectorSource, "current collector source ref");
  await readAcceptanceRef(root, captureRef, currentRun, sourceToolsBinding);
  const decision = recordAt(bundle, "decision", "decision");
  for (const review of [decision.independentStructuralReview, decision.independentBehaviorReview])
    if (review !== null) await readAcceptanceRef(root, review, undefined, sourceToolsBinding);
  if (scope === "fresh-empty" && (priorImage.tables as unknown[]).length !== 0)
    throw new AuthorityError("fresh-empty predecessor data image contains application tables");
  if (scope === "fresh-empty") {
    const targetGrant = recordAt(authority, "target", "grant target");
    const before = (targetGrant.extensionsBefore as Array<Record<string, unknown>>).find((item) => item.name === "plpgsql");
    if (!before) throw new AuthorityError("fresh-empty grant lacks its captured plpgsql profile");
    const baselineProfile = { version: String(before.version), owner: String(before.owner), schema: String(before.schema) };
    validateFreshBaseline(priorCatalogCapture, baselineProfile);
    validateFreshBaseline(currentCatalogCapture, baselineProfile);
  }
  return { currentCatalogCapture };
}

function validateTableDispositionsAgainstImages(
  authority: Record<string, unknown>,
  scope: string,
  priorImage: Record<string, unknown>,
  currentImage: Record<string, unknown>,
): { changed: boolean; changedTables: readonly { identity: string; operationIds: readonly string[] }[] } {
  const sqlScope = recordAt(authority, "sqlScope", "SQL scope");
  const profile = validateTableDispositionProfile(sqlScope);
  if (profile.tableUniverseSha256 !== priorImage.tableUniverseSha256 ||
    profile.tableUniverseSha256 !== currentImage.tableUniverseSha256)
    throw new AuthorityError("table disposition universe hash differs from the accepted predecessor/current complete images");
  const priorTables = priorImage.tables as Array<Record<string, unknown>>;
  const currentTables = currentImage.tables as Array<Record<string, unknown>>;
  const tableIdentity = (table: Record<string, unknown>) => `${String(table.schema)}\u0000${String(table.name)}`;
  const expectedIdentities = currentTables.map(tableIdentity);
  const priorIdentities = priorTables.map(tableIdentity);
  if (stableJson(priorIdentities) !== stableJson(expectedIdentities))
    throw new AuthorityError("accepted predecessor/current complete table universes differ");
  const declaredIdentities = profile.tables.map((table) => `${table.schema}\u0000${table.name}`);
  if (stableJson(declaredIdentities) !== stableJson(expectedIdentities))
    throw new AuthorityError("table disposition profile omits, adds, or reorders accepted tables");
  if (scope === "fresh-empty") {
    if (profile.tables.length !== 0)
      throw new AuthorityError("fresh-empty predecessor cannot authorize future application table dispositions");
    return { changed: false, changedTables: [] };
  }
  const byIdentity = new Map(profile.tables.map((table) => [`${table.schema}\u0000${table.name}`, table]));
  const changedTables: Array<{ identity: string; operationIds: readonly string[] }> = [];
  let changed = false;
  const priorByIdentity = new Map(priorTables.map((table) => [tableIdentity(table), table]));
  const currentByIdentity = new Map(currentTables.map((table) => [tableIdentity(table), table]));
  for (const identity of expectedIdentities) {
    const disposition = byIdentity.get(identity);
    const before = priorByIdentity.get(identity);
    const after = currentByIdentity.get(identity);
    if (!disposition || !before || !after) throw new AuthorityError("table disposition image binding is incomplete");
    const beforeRows = before.rows as string[];
    const afterRows = after.rows as string[];
    const tableChanged = before.rowsSha256 !== after.rowsSha256;
    if (!tableChanged) continue;
    changed = true;
    if (disposition.mode === "exact")
      throw new AuthorityError(`exact table ${identity.replace("\u0000", ".")} changed from its accepted predecessor`);
    if (disposition.mode === "preserve-predecessor") {
      const remaining = new Map<string, number>();
      for (const row of afterRows) remaining.set(row, (remaining.get(row) ?? 0) + 1);
      for (const row of beforeRows) {
        const count = remaining.get(row) ?? 0;
        if (count === 0) throw new AuthorityError(`preserve-predecessor table ${identity.replace("\u0000", ".")} lost a prior row`);
        remaining.set(row, count - 1);
      }
    }
    if (disposition.mode === "review-mutations" || disposition.mode === "preserve-predecessor")
      changedTables.push({ identity, operationIds: disposition.operations.map((operation) => operation.operationId) });
  }
  for (const name of LEGACY_FINANCIAL_TABLES) {
    const table = byIdentity.get(`public\u0000${name}`);
    if (!table || table.mode !== "exact" || table.operations.length !== 0)
      throw new AuthorityError(`legacy financial table ${name} must remain exact with no operations`);
  }
  return { changed, changedTables };
}

async function validateCompatibilityReview(
  root: string,
  review: Record<string, unknown>,
  sourceToolsBinding: Record<string, unknown>,
  oldSource: Record<string, unknown>,
  newSource: Record<string, unknown>,
  target: Record<string, unknown>,
  decisionIssuedAt: number,
): Promise<void> {
  exactKeys(review, ["version", "kind", "accepted", "scope", "oldSource", "newSource", "schemaUnchanged", "reviewer", "evidence", "capturedAt"], "source compatibility review");
  if (review.version !== 1 || review.kind !== "mvp-pilot-source-compatibility-review" || review.accepted !== true || review.scope !== "test-fixture-phase-source-transition" || review.schemaUnchanged !== true)
    throw new AuthorityError("source compatibility review is not the exact Root-approved transition decision");
  if (stableJson(validateSourceIdentity(review.oldSource, "compatibility old source")) !== stableJson(oldSource) ||
    stableJson(validateSourceIdentity(review.newSource, "compatibility new source")) !== stableJson(newSource) ||
    stableJson(validateBundleTarget(review.target, "compatibility target")) !== stableJson(target) ||
    oldSource.schemaManifestSha256 !== newSource.schemaManifestSha256)
    throw new AuthorityError("source compatibility review is bound to different source/schema/target identities");
  const reviewer = recordAt(review, "reviewer", "compatibility reviewer");
  exactKeys(reviewer, ["agent", "model", "effort"], "compatibility reviewer");
  if (typeof reviewer.agent !== "string" || !/^\/?[a-z0-9][a-z0-9_/-]{0,127}$/.test(reviewer.agent) || reviewer.model !== "gpt-6.1-sol" || reviewer.effort !== "medium")
    throw new AuthorityError("source compatibility reviewer identity differs from the ratified reviewer profile");
  const capturedAt = ensureTimestamp(review.capturedAt, "source compatibility review capturedAt");
  if (capturedAt > decisionIssuedAt) throw new AuthorityError("source compatibility review was captured after Root acceptance issuance");
  if (!Array.isArray(review.evidence) || review.evidence.length === 0 || review.evidence.length > 32)
    throw new AuthorityError("source compatibility review evidence must be a nonempty finite list");
  const keys = review.evidence.map((item, index) => stableJson(validateRef(item, `compatibility evidence ${index}`)));
  if (new Set(keys).size !== keys.length) throw new AuthorityError("source compatibility review evidence refs are duplicated");
  for (const [index, item] of review.evidence.entries())
    await readAcceptanceRef(root, item, undefined, sourceToolsBinding);
}

function sourcePinsForAuthority(authority: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const source = recordAt(authority, "source", "source");
  return new Map((source.files as Array<Record<string, unknown>>).map((pin) => [normalizePinPath(pin.path), pin]));
}

function validateNativeTerminal(
  root: string,
  terminal: Record<string, unknown>,
  runId: string,
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  indexFiles: Map<string, Buffer>,
  predecessor: Record<string, unknown>,
): void {
  const fixtureBinding = requireNativeFixtureBinding("mvp-pilot-native-b1");
  exactKeys(terminal, ["version", "kind", "purpose", "runId", "source", "target", "outcome", "caseResults", "requiredCaseIds", "actualCaseCounts", "semanticCoverage", "acknowledgements", "catalogAfter", "completeDataImagesAfter", "artifactsIndex", "firstHold"], "native terminal receipt");
  if (terminal.version !== 1 || terminal.kind !== "mvp-pilot-native-terminal" || terminal.purpose !== "mvp-pilot-native-b1" || terminal.runId !== runId || terminal.outcome !== "completed-awaiting-review" || terminal.firstHold !== null)
    throw new AuthorityError("native B1 terminal is not a completed awaiting-review result");
  if (stableJson(validateSourceIdentity(terminal.source, "native terminal source")) !== stableJson(source) || stableJson(validateBundleTarget(terminal.target, "native terminal target")) !== stableJson(target))
    throw new AuthorityError("native terminal source/target identity differs");
  if (source.commit !== fixtureBinding.sourceCommit)
    throw new AuthorityError("native terminal source is not the independently reviewed fixture source");
  const counts = recordAt(terminal, "actualCaseCounts", "native case counts");
  exactKeys(counts, ["passed", "failed", "skipped", "unrun"], "native case counts");
  const countValues = [counts.passed, counts.failed, counts.skipped, counts.unrun];
  if (countValues.some((count) => typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) ||
    counts.failed !== 0 || counts.unrun !== 0 || counts.skipped !== 0)
    throw new AuthorityError("native B1 case result counts contain failure, skip, or unrun cases");
  if (!Array.isArray(terminal.requiredCaseIds) || !terminal.requiredCaseIds.length ||
    terminal.requiredCaseIds.some((id) => typeof id !== "string" || id.length === 0) ||
    new Set(terminal.requiredCaseIds).size !== terminal.requiredCaseIds.length)
    throw new AuthorityError("native B1 required case IDs are empty or duplicated");
  const requiredIds = terminal.requiredCaseIds as string[];
  if (stableJson(requiredIds) !== stableJson(fixtureBinding.requiredCaseIds))
    throw new AuthorityError("native terminal case roster differs from the independently reviewed fixture binding");
  if (requiredIds.some((id, index) => index > 0 && requiredIds[index - 1] >= id))
    throw new AuthorityError("native B1 required case IDs are not lexically sorted");
  if (counts.passed !== requiredIds.length)
    throw new AuthorityError("native B1 passed count differs from the exact required case roster");
  validateRef(terminal.caseResults, "native case results");
  if (terminal.semanticCoverage === null) throw new AuthorityError("native B1 terminal lacks semantic coverage");
  validateRef(terminal.semanticCoverage, "native semantic coverage");
  validateAcknowledgements(terminal.acknowledgements, "native terminal acknowledgements", "b1-ratified", target);
  if (stableJson(terminal.acknowledgements) !== stableJson(predecessor.acknowledgements))
    throw new AuthorityError("Root accepted ACK ledger differs from the terminal ACK ledger");
  if (!sameRef(terminal.artifactsIndex, recordAt(recordAt(predecessor, "catalog", "predecessor catalog"), "index", "predecessor artifact index")))
    throw new AuthorityError("native terminal artifact index differs from the accepted predecessor index");
  const caseBytes = indexedArtifact(root, terminal.caseResults, indexFiles, "native case results");
  const cases = JSON.parse(caseBytes.toString("utf8")) as unknown;
  if (!Array.isArray(cases) || cases.length !== terminal.requiredCaseIds.length)
    throw new AuthorityError("native case result list does not cover every required case exactly once");
  const ids = cases.map((item) => {
    const id = asRecord(item, "native case result").id;
    if (typeof id !== "string" || id.length === 0)
      throw new AuthorityError("native case result ID must be a nonempty string");
    return id;
  });
  if (stableJson(ids.slice().sort()) !== stableJson((terminal.requiredCaseIds as string[]).slice().sort()))
    throw new AuthorityError("native case result IDs differ from the Root-required case set");
  for (const item of cases) {
    const result = asRecord(item, "native case result");
    if (result.status !== "passed") throw new AuthorityError("native case result is not an actual pass");
  }
  if (!sameRef(terminal.catalogAfter, recordAt(predecessor, "catalog", "predecessor catalog binding")) ||
    !sameRef(terminal.completeDataImagesAfter, predecessor.completeDataImages))
    throw new AuthorityError("native terminal catalog/data refs differ from the accepted B1 predecessor capture");
  indexedArtifact(root, terminal.semanticCoverage, indexFiles, "native semantic coverage");
}

function validateFreshBaselineTerminal(
  root: string,
  terminal: Record<string, unknown>,
  runId: string,
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  predecessor: Record<string, unknown>,
  indexFiles: Map<string, Buffer>,
): void {
  exactKeys(terminal, ["version", "kind", "purpose", "runId", "source", "target", "capturedAt", "outcome", "catalog", "completeDataImages", "idlePidInventory", "acknowledgements", "creationReceipt"], "fresh target baseline terminal");
  if (terminal.version !== 1 || terminal.kind !== "root-fresh-target-baseline" || terminal.purpose !== "root-target-baseline" || terminal.runId !== runId || terminal.outcome !== "observed-awaiting-root-acceptance")
    throw new AuthorityError("fresh target terminal is not the Root-captured unaccepted baseline");
  if (stableJson(validateSourceIdentity(terminal.source, "fresh target source")) !== stableJson(source) || stableJson(validateBundleTarget(terminal.target, "fresh target")) !== stableJson(target))
    throw new AuthorityError("fresh target terminal source/target differs");
  ensureTimestamp(terminal.capturedAt, "fresh target capturedAt");
  if (!sameRef(terminal.catalog, predecessor.catalog) || !sameRef(terminal.completeDataImages, predecessor.completeDataImages) || !sameRef(terminal.idlePidInventory, predecessor.idlePidInventory))
    throw new AuthorityError("fresh terminal catalog/data/PID refs differ from the accepted bundle");
  validateAcknowledgements(terminal.acknowledgements, "fresh target terminal acknowledgements", "fresh-empty", target);
  if (stableJson(terminal.acknowledgements) !== stableJson(predecessor.acknowledgements))
    throw new AuthorityError("fresh target terminal ACK ledger differs from the accepted bundle");
  const creationRef = validateRef(terminal.creationReceipt, "fresh target creation receipt");
  const creationBytes = indexedArtifact(root, creationRef, indexFiles, "fresh target creation receipt");
  const creation = parseJsonRecord(creationBytes, "fresh target creation receipt");
  exactKeys(creation, ["version", "kind", "databaseName", "absenceCount", "createAcknowledged", "createExitCode", "createAck", "capturedAt", "source", "target"], "fresh target creation receipt");
  if (creation.version !== 1 || creation.kind !== "mvp-pilot-target-creation" || creation.databaseName !== target.databaseName || creation.absenceCount !== 0 || creation.createAcknowledged !== true || creation.createExitCode !== 0 || creation.createAck !== "CREATE DATABASE")
    throw new AuthorityError("Root target creation evidence is not the exact acknowledged absent-to-created operation");
  ensureTimestamp(creation.capturedAt, "target creation capturedAt");
  if (stableJson(validateSourceIdentity(creation.source, "creation source")) !== stableJson(source) || stableJson(validateBundleTarget(creation.target, "creation target")) !== stableJson(target))
    throw new AuthorityError("Root target creation evidence source/target differs");
}

async function verifyPrivatePin(
  root: string,
  pin: Record<string, unknown>,
  expectedRunId?: string,
  source?: Record<string, unknown>,
): Promise<string> {
  const value = stringAt(pin, "path");
  const absolute = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const rel = relative(root, absolute).split(sep).join("/");
  if (!rel.startsWith(".work/mvp-pilot-test/"))
    throw new AuthorityError(
      "private authority/predecessor file is outside the ignored pilot artifact root",
    );
  if (
    expectedRunId &&
    !rel.startsWith(`.work/mvp-pilot-test/${expectedRunId}/`)
  )
    throw new AuthorityError(
      "predecessor artifact path is outside its bound run directory",
    );
  const resolved = await realpath(absolute);
  if (resolved !== absolute)
    throw new AuthorityError(
      "private artifact path is a symlink or noncanonical path",
    );
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
    throw new AuthorityError(
      "private artifact must be a mode-0600 regular file",
    );
  const bytes = await readFile(absolute);
  if (bytes.byteLength !== pin.bytes || sha256(bytes) !== pin.sha256)
    throw new AuthorityError(
      "private artifact bytes differ from the immutable grant pin",
    );
  let cursor = root;
  for (const part of rel.split("/").slice(0, -1)) {
    cursor = resolve(cursor, part);
    const component = await lstat(cursor);
    if (component.isSymbolicLink() || !component.isDirectory() || (component.mode & 0o077) !== 0)
      throw new AuthorityError("private artifact parent directories must be private and symlink-free");
  }
  if (!source) throw new AuthorityError("private artifact verification lacks the exact pinned source tools");
  const ignored = await pinnedGitOutput(root, source, ["check-ignore", "-q", rel]).then(() => true, () => false);
  if (!ignored) throw new AuthorityError("private authority/predecessor artifact is not Git-ignored");
  return absolute;
}

export async function verifyPrivateArtifactFile(
  root: string,
  path: string,
  bytes: Uint8Array,
  source: Record<string, unknown>,
): Promise<string> {
  const canonicalRoot = await realpath(root);
  const absolute = isAbsolute(path) ? resolve(path) : resolve(canonicalRoot, path);
  const digest = sha256(bytes);
  const verified = await verifyPrivatePin(canonicalRoot, {
    path: absolute,
    bytes: bytes.byteLength,
    sha256: digest,
  }, undefined, source);
  if (!Buffer.from(await readFile(verified)).equals(Buffer.from(bytes)))
    throw new AuthorityError("private artifact bytes changed during verification");
  return verified;
}

export async function readInvocationReceipt(
  root: string,
  grantPath: string,
  grantBytes: Uint8Array,
  source: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const receiptPath = `${resolve(grantPath)}.invocation.json`;
  const receiptBytes = await readFile(receiptPath);
  await verifyPrivateArtifactFile(root, receiptPath, receiptBytes, source);
  const receipt = JSON.parse(receiptBytes.toString("utf8")) as unknown;
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt))
    throw new AuthorityError("invocation receipt must be an object");
  const value = receipt as Record<string, unknown>;
  exactKeys(value, ["version", "purpose", "runId", "authority", "source", "runner", "issuedAt", "expiresAt"], "invocation receipt");
  if (value.version !== 1) throw new AuthorityError("invocation receipt version is unsupported");
  const authority = recordAt(value, "authority", "invocation authority binding");
  exactKeys(authority, ["path", "bytes", "sha256"], "invocation authority binding");
  if (authority.path !== resolve(grantPath) || authority.bytes !== grantBytes.byteLength || authority.sha256 !== sha256(grantBytes))
    throw new AuthorityError("invocation receipt does not bind the exact raw authority bytes");
  for (const field of ["purpose", "runId", "issuedAt", "expiresAt"])
    if (typeof value[field] !== "string" && typeof value[field] !== "number")
      throw new AuthorityError(`invocation receipt ${field} is malformed`);
  return value;
}

export function assertInvocationReceiptGrant(
  receipt: Record<string, unknown>,
  grant: FixtureGrant,
): void {
  const raw = grant.authority;
  const source = recordAt(raw, "source", "authority source");
  const runner = recordAt(raw, "runner", "authority runner");
  const toolset = recordAt(source, "tools", "source tools");
  const node = recordAt(toolset, "node", "Node tool pin");
  const boundSource = recordAt(receipt, "source", "invocation source binding");
  const boundRunner = recordAt(receipt, "runner", "invocation runner binding");
  exactKeys(boundSource, ["commit", "manifestSha256", "schemaManifestSha256"], "invocation source binding");
  exactKeys(boundRunner, ["cwd", "nodePath", "nodeArgv", "mainArgv"], "invocation runner binding");
  const runnerBinding = {
    cwd: runner.cwd,
    nodePath: node.path,
    nodeArgv: runner.nodeArgv,
    mainArgv: runner.mainArgv,
  };
  if (receipt.purpose !== grant.purpose || receipt.runId !== grant.runId ||
    receipt.issuedAt !== raw.issuedAt || receipt.expiresAt !== raw.expiresAt ||
    stableJson(boundSource) !== stableJson({commit: grant.sourceCommit, manifestSha256: source.manifestSha256, schemaManifestSha256: source.schemaManifestSha256}) ||
    stableJson(boundRunner) !== stableJson(runnerBinding))
    throw new AuthorityError("invocation receipt does not bind this grant's exact source and runner phase");
}


export function assertExactTargetIdentity(
  row: Record<string, unknown>,
  grant: Pick<FixtureGrant, "target">,
) {
  const expected = grant.target;
  const values: Record<string, unknown> = {
    database_oid: expected.expectedOid,
    database_name: expected.database,
    database_owner: expected.owner,
    current_role: expected.role,
    session_user: expected.role,
    server_address: expected.observedServerAddress,
    server_port: expected.observedServerPort,
    server_version_num: expected.serverVersionNum,
    server_version: expected.serverVersion.match(/PostgreSQL\)\s+(\d+(?:\.\d+)?)/i)?.[1] ?? expected.serverVersion.match(/PostgreSQL\s+(\d+(?:\.\d+)?)/i)?.[1],
    postmaster_start: expected.postmasterStart,
    system_identifier: expected.systemIdentifier,
  };
  for (const [key, value] of Object.entries(values)) {
    if (String(row[key]) !== String(value))
      throw new AuthorityError(`connected target identity changed at ${key}`);
  }
}

function assertNativeOperation(
  grant: FixtureGrant,
  operationId: string,
  sourcePath: string,
): void {
  if (grant.purpose === "mvp-pilot-test-bootstrap")
    throw new AuthorityError(
      "bootstrap authority cannot execute native application operations",
    );
  const normalized = normalizePinPath(sourcePath);
  const scope = recordAt(grant.authority, "sqlScope", "SQL scope");
  const entries = scope.applicationEntrypoints as Array<
    Record<string, unknown>
  >;
  const approved = entries.find(
    (entry) =>
      normalizePinPath(entry.sourcePath) === normalized &&
      Array.isArray(entry.allowedOperationIds) &&
      entry.allowedOperationIds.includes(operationId),
  );
  if (!approved)
    throw new AuthorityError(
      `native operation is outside the finite Root-approved entrypoint list: ${operationId}`,
    );
}

function assertNativeSemanticProbe(
  grant: FixtureGrant,
  probeId: string,
  sql: string,
): void {
  if (grant.purpose !== "mvp-pilot-native-b1")
    throw new AuthorityError(
      "semantic probes are not authorized in this purpose",
    );
  const scope = recordAt(grant.authority, "sqlScope", "SQL scope");
  const probes = scope.semanticProbes as Array<Record<string, unknown>>;
  const probe = probes.find((entry) => entry.id === probeId);
  if (
    !probe ||
    probe.sqlSha256 !== sha256(sql) ||
    probe.rollbackRequired !== true
  )
    throw new AuthorityError(
      "native semantic SQL is not an exact reviewed rollback-required probe",
    );
}

export async function grantFileSha256(path: string): Promise<string> {
  return sha256(await readFile(path));
}

const execFileAsync = promisify(execFile);

export function fixtureDatabaseUrl(
  grant: Pick<FixtureGrant, "target">,
  password?: string,
): string {
  const user = encodeURIComponent(grant.target.role);
  const credential =
    password === undefined ? "" : `:${encodeURIComponent(password)}`;
  return `postgresql://${user}${credential}@${TARGET.host}:${TARGET.port}/${encodeURIComponent(TARGET.database)}`;
}

export function assertFixtureDatabaseUrl(
  value: string,
  grant: Pick<FixtureGrant, "target">,
  password?: string,
): void {
  if (value !== fixtureDatabaseUrl(grant, password))
    throw new AuthorityError(
      "database URL differs from the canonical generated local fixture URL",
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AuthorityError("generated database URL is invalid");
  }
  if (
    url.protocol !== "postgresql:" ||
    url.hostname !== TARGET.host ||
    url.port !== String(TARGET.port) ||
    url.pathname !== `/${TARGET.database}` ||
    url.username !== grant.target.role ||
    url.password !==
      (password === undefined ? "" : encodeURIComponent(password)) ||
    url.search ||
    url.hash ||
    url.host.includes("%") ||
    url.hostname.includes("%")
  ) {
    throw new AuthorityError(
      "database URL does not round-trip to the fixed local fixture tuple",
    );
  }
}

export function installFixtureDatabaseUrl(
  grant: FixtureGrant,
  env: NodeJS.ProcessEnv = process.env,
): { closeAndRestore(close: () => PromiseLike<unknown>): Promise<void> } {
  if (grant.purpose === "mvp-pilot-test-bootstrap")
    throw new AuthorityError(
      "bootstrap authority cannot derive application DATABASE_URL",
    );
  const derived = (
    recordAt(
      recordAt(grant.authority, "runner", "runner"),
      "environment",
      "environment",
    ).derived as Array<Record<string, unknown>>
  ).find((entry) => entry.name === "DATABASE_URL");
  if (
    !derived ||
    derived.value !== null ||
    derived.derivation !== "exact-reviewed-local-tuple+PGPASSWORD"
  )
    throw new AuthorityError(
      "Root did not authorize canonical DATABASE_URL derivation",
    );
  if (env.DATABASE_URL !== undefined)
    throw new AuthorityError(
      "inherited DATABASE_URL is forbidden before fixture derivation",
    );
  const password = env.PGPASSWORD;
  if (environmentPasswordMode(grant.authority) === "PGPASSWORD" && !password)
    throw new AuthorityError("Root-approved PGPASSWORD is absent");
  if (
    environmentPasswordMode(grant.authority) === "required-none-approved" &&
    password !== undefined
  )
    throw new AuthorityError(
      "PGPASSWORD is present when Root approved no password input",
    );
  const value = fixtureDatabaseUrl(grant, password);
  assertFixtureDatabaseUrl(value, grant, password);
  env.DATABASE_URL = value;
  let finished = false;
  return {
    async closeAndRestore(close) {
      if (finished)
      throw new AuthorityError(
        "derived DATABASE_URL cleanup was requested more than once",
      );
      await close();
      finished = true;
      delete env.DATABASE_URL;
    },
  };
}

function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}

function nativeContextEntry(ctx: VerifiedNativeContext): NativeContextEntry {
  if (!ctx || (typeof ctx !== "object" && typeof ctx !== "function"))
    throw new AuthorityError("native context is not a verified opaque authority");
  const entry = verifiedNativeContexts.get(ctx as object);
  if (!entry) throw new AuthorityError("native context was not created by the Root authority loader");
  return entry;
}

export async function loadNativeContext(
  purpose: NativePurpose,
  options: Readonly<Record<string, never>> = {},
): Promise<VerifiedNativeContext> {
  if (!options || typeof options !== "object" || Array.isArray(options) || Object.keys(options).length !== 0)
    throw new AuthorityError("native authority loader accepts no caller overrides");
  const env = process.env;
  if (env.DATABASE_URL !== undefined || env.DATABASE_URL_UNPOOLED !== undefined)
    throw new AuthorityError("inherited database URLs are forbidden before native authority loading");
  const grantPath = env.MVP_PILOT_TEST_GRANT_FILE;
  if (!grantPath)
    throw new AuthorityError(
      "native test is unrun: Root authority grant path is absent",
    );
  const root = await realpath(resolve(process.cwd(), "../.."));
  const absolute = isAbsolute(grantPath)
    ? resolve(grantPath)
    : resolve(root, grantPath);
  const rel = relative(root, absolute);
  if (
    !rel.startsWith(".work/mvp-pilot-test/authority/") ||
    rel.includes("..") ||
    isAbsolute(rel)
  ) {
    throw new AuthorityError(
      "native grant must be below the private ignored authority directory",
    );
  }
  const resolvedGrant = await realpath(absolute);
  const resolvedRel = relative(root, resolvedGrant);
  if (
    !resolvedRel.startsWith(".work/mvp-pilot-test/authority/") ||
    resolvedRel.startsWith(`..${sep}`) ||
    isAbsolute(resolvedRel)
  ) {
    throw new AuthorityError(
      "native grant path resolves outside the ignored authority directory",
    );
  }
  const info = await lstat(absolute);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0)
    throw new AuthorityError("native grant must be a private regular file");
  const rawGrantBytes = await readFile(absolute);
  const grant = parseGrant(
    JSON.parse(rawGrantBytes.toString("utf8")),
    Date.now(),
  );
  const source = recordAt(grant.authority, "source", "source manifest");
  await verifyToolPins(root, source, recordAt(grant.authority, "host", "host provenance"));
  const ignored = await pinnedGitOutput(root, source, ["check-ignore", "-q", ".work/mvp-pilot-test/authority/fixture.json"])
    .then(() => true, () => false);
  if (!ignored) throw new AuthorityError("native authority directory is not ignored by pinned Git");
  const invocationReceipt = await readInvocationReceipt(root, absolute, rawGrantBytes, source);
  await verifyPrivateArtifactFile(root, absolute, rawGrantBytes, source);
  if (grant.purpose !== purpose)
    throw new AuthorityError(
      `native test requires ${purpose} authority`,
    );
  assertInvocationReceiptGrant(invocationReceipt, grant);
  const artifacts = recordAt(grant.authority, "artifacts", "artifact policy");
  const expectedGrantPath = String(artifacts.authorityPath).replace(
    "<root>",
    root,
  );
  if (resolve(expectedGrantPath) !== absolute)
    throw new AuthorityError(
      "grant file path differs from the separately pinned authority location",
    );
  const processProfile = await assertRunnerExecution(grant, env);
  if (!processProfile)
    throw new AuthorityError("native worker execution did not produce an actual process profile");
  const commit = (await pinnedGitOutput(root, source, ["rev-parse", "HEAD"])).toString("utf8");
  const tree = (await pinnedGitOutput(root, source, ["rev-parse", "HEAD^{tree}"])).toString("utf8");
  const status = (await pinnedGitOutput(root, source, ["status", "--porcelain", "--untracked-files=all"])).toString("utf8");
  if (
    commit.trim() !== grant.sourceCommit ||
    tree.trim() !== source.gitTree ||
    status.trim()
  )
    throw new AuthorityError(
      "native source commit or loaded tree differs from the grant",
    );
  await pinnedGitOutput(root, source, ["merge-base", "--is-ancestor", SOURCE_BASE_COMMIT, grant.sourceCommit]);
  const sourceState = await verifySourceFiles(root, grant.sourceManifest);
  const expectedScope = purpose === "mvp-pilot-native-b1" ? "structural-ratified" : "b1-ratified";
  if (sourceState.acceptedScope !== expectedScope)
    throw new AuthorityError("accepted predecessor scope differs from the requested native purpose");
  const facts: NativeFacts = deepFreeze({
    purpose,
    runId: grant.runId,
    canonicalRoot: root,
    grant,
    acceptedPredecessor: sourceState.acceptedPredecessor,
    processProfile,
  }) as NativeFacts;
  const token = Object.freeze(Object.create(null)) as VerifiedNativeContext;
  verifiedNativeContexts.set(token as object, {
    facts,
    issuedAt: Date.parse(grant.issuedAt),
    expiresAt: Date.parse(grant.expiresAt),
    cleanupExpiresAt: Date.parse(grant.cleanupExpiresAt),
  });
  return token;
}

export async function assertVerifiedNativeContext(
  ctx: VerifiedNativeContext,
  checkpoint: "install" | "before-case" | "terminal",
): Promise<Readonly<NativeFacts>> {
  if (!(checkpoint === "install" || checkpoint === "before-case" || checkpoint === "terminal"))
    throw new AuthorityError("native verification checkpoint is unknown");
  const { facts } = nativeContextEntry(ctx);
  const authority = validateRatifiedGrantShape(facts.grant.authority);
  const expectedScope = facts.purpose === "mvp-pilot-native-b1" ? "structural-ratified" : "b1-ratified";
  if (authority.purpose !== facts.purpose || authority.runId !== facts.runId ||
    stableJson(authority) !== stableJson(facts.grant.authority) ||
    facts.acceptedPredecessor.decision === undefined ||
    facts.acceptedPredecessor.acceptedScope !== expectedScope ||
    facts.acceptedPredecessor.forPurpose !== facts.purpose ||
    recordAt(facts.acceptedPredecessor, "decision", "accepted predecessor decision").accepted !== true)
    throw new AuthorityError("opaque native context metadata no longer matches its immutable Root acceptance");
  return facts;
}

export function assertNativeScope(
  ctx: VerifiedNativeContext,
  kind: "application" | "probe" | "observer",
  id: string,
  sourcePath: string,
  sql?: string,
): void {
  const { facts } = nativeContextEntry(ctx);
  const normalized = normalizePinPath(sourcePath);
  if (!(kind === "application" || kind === "probe" || kind === "observer"))
    throw new AuthorityError("native scope kind is not approved");
  if (!id || !normalized) throw new AuthorityError("native scope identity is empty");
  if (kind === "application") {
    if (sql !== undefined) throw new AuthorityError("application scope does not accept arbitrary SQL");
    assertNativeOperation(facts.grant as FixtureGrant, id, normalized);
    return;
  }
  if (kind === "probe") {
    if (facts.purpose !== "mvp-pilot-native-b1" || typeof sql !== "string")
      throw new AuthorityError("semantic probes require native B1 and exact SQL bytes");
    const scope = recordAt(facts.grant.authority, "sqlScope", "SQL scope");
    const probes = scope.semanticProbes as Array<Record<string, unknown>>;
    const probe = probes.find((entry) => entry.id === id);
    if (!probe || normalizePinPath(probe.sourcePath) !== normalized)
      throw new AuthorityError("semantic probe source is outside the exact Root-approved scope");
    assertNativeSemanticProbe(facts.grant as FixtureGrant, id, sql);
    return;
  }
  if (/^transaction-(?:begin|commit|rollback|backend-identity|savepoint|rollback-to-savepoint)(?:$|:)/.test(id) || id === "reserved-backend-identity")
    throw new AuthorityError("driver controls and reserved-session identity require assertNativeControl, never observer scope");
  if (typeof sql !== "string" || !/^\s*SELECT\b/i.test(sql) || /;\s*\S/.test(sql))
    throw new AuthorityError("observer scope permits only one exact read-only SELECT command");
  const phase = facts.purpose === "mvp-pilot-native-b1" ? "native-b1" : "native-b2";
  const scope = recordAt(facts.grant.authority, "sqlScope", "SQL scope");
  const commands = scope.commands as Array<Record<string, unknown>>;
  const command = commands.find((entry) => entry.id === id);
  if (!command || normalizePinPath(command.sourcePath) !== normalized ||
    command.sqlSha256 !== sha256(sql) || !Array.isArray(command.allowedPhases) ||
    !command.allowedPhases.includes(phase))
    throw new AuthorityError("observer SQL is outside the exact Root-approved phase/source/hash scope");
}

/** Static command-pin check only. The guard must independently prove original client/query ownership. */
export function assertNativeControl(
  ctx: VerifiedNativeContext,
  id: string,
  sourcePath: string,
  sql: string,
): void {
  const entry = nativeContextEntry(ctx);
  const { facts } = entry;
  if (typeof id !== "string" || id.length === 0 || typeof sql !== "string")
    throw new AuthorityError("native control ID/SQL identity is invalid");
  if (!(facts.purpose === "mvp-pilot-native-b1" || facts.purpose === "mvp-pilot-native-b2"))
    throw new AuthorityError("native driver control is unavailable outside B1/B2");
  const guardPath = "apps/web/scripts/recovery/mvp-pilot-test-native-guard.ts";
  if (normalizePinPath(sourcePath) !== guardPath)
    throw new AuthorityError("native driver control source differs from the fixed guard module");
  const fixedIds = new Set([
    "transaction-begin",
    "transaction-commit",
    "transaction-rollback",
    "reserved-backend-identity",
    "transaction-backend-identity",
  ]);
  const savepointMatch = id.match(/^transaction-(savepoint|rollback-to-savepoint):(0|[1-9][0-9]*)$/);
  if (!fixedIds.has(id) && !savepointMatch)
    throw new AuthorityError("native driver control ID is outside the fixed transaction-control family");
  const cleanupControl = id === "transaction-rollback" || savepointMatch?.[1] === "rollback-to-savepoint";
  assertNativeContextLive(ctx, cleanupControl ? "cleanup" : "work", Date.now());
  if (id === "transaction-begin" && sql !== "begin ")
    throw new AuthorityError("outer BEGIN must preserve the postgres-js trailing ASCII space");
  if (id === "transaction-commit" && sql !== "commit")
    throw new AuthorityError("outer COMMIT bytes differ from the original postgres-js control");
  if (id === "transaction-rollback" && sql !== "rollback")
    throw new AuthorityError("outer ROLLBACK bytes differ from the original postgres-js control");
  if ((id === "reserved-backend-identity" || id === "transaction-backend-identity") &&
    (!/^\s*SELECT\b/i.test(sql) || /;\s*\S/.test(sql)))
    throw new AuthorityError("backend identity control must be a single read-only SELECT");
  if (savepointMatch) {
    const ordinal = Number(savepointMatch[2]);
    const kind = savepointMatch[1] === "savepoint" ? "savepoint" : "rollback-to-savepoint";
    const descriptor = nativeSavepointCommandDescriptor(facts.grant.authority as Record<string, unknown>, kind, ordinal);
    if (id !== descriptor.id || sql !== descriptor.sql)
      throw new AuthorityError("savepoint SQL does not preserve the original driver Identifier Query bytes");
  }
  const scope = recordAt(facts.grant.authority, "sqlScope", "SQL scope");
  const command = (scope.commands as Array<Record<string, unknown>>).find((item) => item.id === id);
  const phase = facts.purpose === "mvp-pilot-native-b1" ? "native-b1" : "native-b2";
  if (!command || normalizePinPath(command.sourcePath) !== guardPath || command.sqlSha256 !== sha256(sql) ||
    !Array.isArray(command.allowedPhases) || !command.allowedPhases.includes(phase))
    throw new AuthorityError("native control query differs from the exact Root-pinned phase command");
  if (savepointMatch) {
    const ordinal = Number(savepointMatch[2]);
    const kind = savepointMatch[1] === "savepoint" ? "savepoint" : "rollback-to-savepoint";
    const descriptor = nativeSavepointCommandDescriptor(facts.grant.authority as Record<string, unknown>, kind, ordinal);
    if (command.parameterContractSha256 !== descriptor.parameterContractSha256)
      throw new AuthorityError("savepoint parameter contract differs from the pinned original Identifier Query");
  }
}

export function assertNativeContextLive(
  ctx: VerifiedNativeContext,
  mode: "work" | "cleanup",
  wallNow: number,
): void {
  const entry = nativeContextEntry(ctx);
  if (!Number.isFinite(wallNow) || wallNow < 0)
    throw new AuthorityError("native context wall clock is invalid");
  if (!(mode === "work" || mode === "cleanup"))
    throw new AuthorityError("native context deadline mode is unknown");
  const bound = mode === "work" ? entry.expiresAt : entry.cleanupExpiresAt;
  if (wallNow < entry.issuedAt || wallNow >= bound)
    throw new AuthorityError(`native authority ${mode} window is not live`);
}
