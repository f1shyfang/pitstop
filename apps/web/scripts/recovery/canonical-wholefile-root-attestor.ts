import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertCanonicalReferenceRelationshipClosure,
  assertIndependentCanonicalReferenceRelationships,
  canonicalReferenceRelationshipSha256,
  captureCanonicalReferenceRelationships,
  type CanonicalReferenceRelationshipInventory,
} from "./canonical-reference-relationships";
import {
  captureSupplementalCatalog,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import {
  type CancelableQuery,
  type CanonicalSession,
} from "./canonical-driver";
import { createCanonicalLedgerReaders } from "./canonical-ledger-reader";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  stableJson,
} from "./canonical-protocol";
import {
  assertCompleteCatalogV2,
  captureCompleteCatalog,
  type CompleteCatalogInventoryV2,
} from "./catalog";
import {
  verifyManifest,
} from "./manifest";
import { canonicalStatementUnits, canonicalUnitInventorySha256 } from "./canonical-reference-fixture";
import {
  installWholefileEgressGuard,
  WHOLEFILE_EXTRA_DEPENDENCY_PATHS,
  WHOLEFILE_INHERITED_INPUTS,
  WHOLEFILE_TARGETS,
  WHOLEFILE_TARGET_PROFILE,
  WHOLEFILE_UNIT_COUNT,
  WHOLEFILE_UNIT_INVENTORY_SHA256,
} from "./canonical-wholefile-fixture";
import { RUNTIME_BINDING_PATHS } from "./canonical-runtime-evidence";

export const ROOT_ATTESTOR_PLAN_SHA256 =
  "5483fc7978b6c480c91cfb6bba5a10e7c9509cc1921b5cacf1f663cdfd8c10d1" as const;
export const ROOT_ATTESTOR_BASE_COMMIT =
  "897464a20c905dfc0eab45fa0d94a053fb195ddd" as const;
export const ROOT_ATTESTOR_PURPOSE =
  "slowlane-metadata-wholefile-root-readonly-attestation" as const;
export const ROOT_ATTESTOR_HOST_SEMANTICS =
  "metadata-wholefile-host-evidence-v1" as const;
const ROOT_HOST_BYTE_PINS = Object.freeze({
  extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
  installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
  binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
});
export const ROOT_ATTESTOR_MAX_QUERY_COUNT = 256;
const ORIGINAL_SHUTDOWN_RESERVE_MS = 1_000;

const ROOT_ATTESTOR_SOURCE_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-wholefile-root-attestor.ts",
  "apps/web/scripts/recovery/canonical-wholefile-root-attestor.test.ts",
]);
const ROOT_ATTESTOR_897_SOURCE_PINS = Object.freeze([
  {
    path: "apps/web/scripts/recovery/canonical-wholefile-fixture.ts",
    sha256: "b1cdd5764eeaa89961212f2313f0e7241ae6d49cd54b6ceb6e0f814ad46a5336",
  },
  {
    path: "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts",
    sha256: "0dd7e63a9ae7d37b6d488047364389ae071b55dc6efa098e04648b2197306daa",
  },
  {
    path: "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
    sha256: "aaa5dd8cb4c320c64d3c63b9489e5f9c69d92c5280a84b9d95b2b1d08d827257",
  },
  {
    path: "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts",
    sha256: "72eabd0350729bf25fe29dbcd120e25fb1d2f1d5ec87cea319719cf62a5dbc60",
  },
]);

const ROOT_ATTESTOR_DEPENDENCY_PINS = Object.freeze([
  { path: "apps/web/scripts/recovery/canonical-catalog-binding.test.ts", sha256: "840fe234c232072ecd3565f77e556bb06096786d3e1f70a197973c33ebd48095" },
  { path: "apps/web/scripts/recovery/canonical-catalog-binding.ts", sha256: "540eb763e44fcb59dcfc752aafe695eaa45f4ffde554e19190e656e5c7b3ae69" },
  { path: "apps/web/scripts/recovery/canonical-driver.ts", sha256: "b96b25d6a6fc160988712efaafc03756f7a05a0acabd1bb0e55b367a3d0b8dfa" },
  { path: "apps/web/scripts/recovery/canonical-installer.ts", sha256: "9304daf03dbc0a03280810c413b7fc9bbf8feab121b8360aafee70f3792ebe5a" },
  { path: "apps/web/scripts/recovery/canonical-ledger-reader.test.ts", sha256: "a1fd755da0dbf6bed7ddcc81ff833b31e34dc4bda0a5a88574837eef3b9f8051" },
  { path: "apps/web/scripts/recovery/canonical-ledger-reader.ts", sha256: "1159355822cb60c3938e7539dba64331d2291ae33364c593485ad8e91e7b2173" },
  { path: "apps/web/scripts/recovery/canonical-protocol.ts", sha256: "29f2619adb5f4e0c5e773cf02e6c9db4ec2e646a0e1186912f5b116e31bd3933" },
  { path: "apps/web/scripts/recovery/canonical-reference-fixture.ts", sha256: "b85af10805f6a52f08551f6cbd0bcb8975e04ca6cb13f2090acfc0d92aabb51c" },
  { path: "apps/web/scripts/recovery/canonical-reference-relationships.ts", sha256: "b1ef1d04d9195c2b41aa4f9eda9fb1cc2f0dd1e1306970d6ea3471d76caf5f8a" },
  { path: "apps/web/scripts/recovery/canonical-runtime-cli.test.ts", sha256: "246cbb5d314e7d084bf08637f748dc6e8ce1c51afa131bcafa41a282208427bc" },
  { path: "apps/web/scripts/recovery/canonical-runtime-cli.ts", sha256: "3da737d80c76c3d346580940b34bb88f6e57a92d6141c64c95b7c1d6328cc53d" },
  { path: "apps/web/scripts/recovery/canonical-runtime-evidence.test.ts", sha256: "c1a0ab88dddbc3225ed73b76ef624c2745d96ebf90c7bdf86b8b13a38036f167" },
  { path: "apps/web/scripts/recovery/canonical-runtime-evidence.ts", sha256: "c5e61fb4607ca09530551a16522920c3c1d1ceed1fd6ff0015b05cce537572d7" },
  { path: "apps/web/scripts/recovery/canonical-runtime.test.ts", sha256: "21abbc5256464337f5102120c2694233e5fae6232aa0774acded4425ee388e77" },
  { path: "apps/web/scripts/recovery/canonical-runtime.ts", sha256: "3c5f62b82ef499474e792b7f1b6683073e18d679e72fb76e83fc4a535913d294" },
  { path: "apps/web/scripts/recovery/catalog.ts", sha256: "ae4e91c614dfd1bd3b94d49ad0f317ca9495b2f7ddd184afa4f09c6e35697a2f" },
  { path: "apps/web/scripts/recovery/manifest.ts", sha256: "f40405c87fa0358f09ecdf1c8c141060b654b1f73810c4d06662d2e38cc1be8b" },
  { path: "apps/web/scripts/recovery/unsupported-semantics.ts", sha256: "6039267d3fe15e29fe913bf1b165ad193c3b9c4383813a06780f672e878dfecd" },
  { path: "apps/web/scripts/recovery/vitest.config.ts", sha256: "44cad753974c51280a60f72cf77b83edd9de51749296a383df58c51037249b91" },
  { path: "pnpm-lock.yaml", sha256: "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd" },
]);

const FIXED_TARGET_ROWS = Object.freeze([
  ...Array.from({ length: 13 }, (_, candidateOrdinal) => ({
    targetId: `candidate-${String(candidateOrdinal).padStart(2, "0")}`,
    kind: "candidate" as const,
    databaseName: `slowlane_metadata_wholefile_20261026_${String(candidateOrdinal).padStart(2, "0")}`,
    candidateOrdinal,
    predecessorThroughOrdinal: candidateOrdinal - 1,
  })),
  {
    targetId: "control-post-file-error-0002",
    kind: "control" as const,
    controlKind: "post-file-error-0002" as const,
    databaseName: "slowlane_metadata_wholefile_error_20261026_02",
    candidateOrdinal: 2,
    predecessorThroughOrdinal: 1,
  },
  {
    targetId: "control-pgcrypto-present-before-0009",
    kind: "control" as const,
    controlKind: "pgcrypto-present-before-0009" as const,
    databaseName: "slowlane_metadata_wholefile_extension_20261026_09",
    candidateOrdinal: 9,
    predecessorThroughOrdinal: 8,
  },
]);

const PINNED_RUNTIME = Object.freeze({
  nodeVersion: "24.22.1",
  pnpmVersion: "12.14.0",
  postgresVersion: "3.4.9",
  drizzleKitVersion: "0.31.11",
  drizzleOrmVersion: "0.44.7",
  lockfileSha256: "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd",
});

const PROFILE_SQL = Object.freeze({
  identity: `
    SELECT d.oid::text AS database_oid, current_database() AS database_name,
           session_user AS session_user, current_user AS role,
           pg_get_userbyid(d.datdba) AS database_owner,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start
      FROM pg_database d WHERE d.datname = current_database()
  `,
  extensionAvailability: `
    SELECT name, default_version, installed_version
      FROM pg_available_extensions WHERE name = 'pgcrypto'
  `,
  extensionPrivilege: `
    SELECT r.rolsuper AS role_is_superuser,
           has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
           v.superuser AS extension_requires_superuser,
           v.trusted AS extension_trusted,
           array_to_json(COALESCE(v.requires::text[], ARRAY[]::text[]))::text AS extension_requires_json
      FROM pg_roles r
      JOIN pg_available_extension_versions v
        ON v.name = 'pgcrypto' AND v.version = $1
     WHERE r.rolname = current_user
     ORDER BY v.schema NULLS FIRST
  `,
  extensions: `
    SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname
  `,
  applicationTables: `
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY n.nspname, c.relname
  `,
  sequences: `
    SELECT n.nspname AS schema, s.relname AS name,
           pg_get_userbyid(s.relowner) AS owner,
           owner_ns.nspname AS owned_table_schema,
           owner_table.relname AS owned_table,
           owner_column.attname AS owned_column,
           dep.deptype AS dependency_type,
           format_type(seq.seqtypid, NULL) AS data_type,
           seq.seqstart AS start_value, seq.seqincrement AS increment_by,
           seq.seqmax AS max_value, seq.seqmin AS min_value,
           seq.seqcache AS cache_size, seq.seqcycle AS cycle
      FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace
      JOIN pg_sequence seq ON seq.seqrelid = s.oid
      LEFT JOIN pg_depend dep ON dep.objid = s.oid AND dep.classid = 'pg_class'::regclass
                           AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a', 'i')
      LEFT JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
      LEFT JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
      LEFT JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
     WHERE s.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY n.nspname, s.relname
  `,
  sequenceDefaults: `
    SELECT n.nspname AS schema, c.relname AS table_name, a.attname AS column_name,
           a.attidentity AS identity_kind, pg_get_expr(d.adbin, d.adrelid) AS default_expr,
           seq_ns.nspname AS sequence_schema, seq.relname AS sequence_name,
           dep.deptype AS dependency_type
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      LEFT JOIN pg_depend dep ON dep.classid = 'pg_attrdef'::regclass
                           AND dep.objid = d.oid AND dep.refclassid = 'pg_class'::regclass
      LEFT JOIN pg_class seq ON seq.oid = dep.refobjid AND seq.relkind = 'S'
      LEFT JOIN pg_namespace seq_ns ON seq_ns.oid = seq.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
       AND (a.attidentity <> '' OR seq.oid IS NOT NULL)
     ORDER BY n.nspname, c.relname, a.attnum
  `,
  otherSessions: `
    SELECT pid::text AS pid, application_name, state, backend_start::text AS backend_start
      FROM pg_stat_activity
     WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND pid <> pg_backend_pid()
     ORDER BY pid
  `,
});

const READ_ONLY_BOUNDARY_SQL = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";
const LOCAL_TIMEOUT_SQL =
  "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)";
const BACKEND_PID_SQL = "SELECT pg_backend_pid() AS pid";
const ROLLBACK_SQL = "ROLLBACK";

const PUBLIC_QUERY_HASHES = Object.freeze([
  "0551bdcc60f2699add24011a192ae2c78eb7e6a3f49b8aea9ca6e0b0d4d9269b",
  "0957ad6e10489dc7070cb0e8acd954121220d13aced26d45161571bc72d5529d",
  "09a4fd99e8e5015f4d99d2aa31fc3df9f21a951d061edeee02db6cd6e38aa686",
  "159c06ff5ab61c6200a29f00632c873b79ba12f45996d8752e325c3325901285",
  "20e14658c69011febad5c7d7bab19cf0aa74ce08ef0a724baa5fd66df4c139ee",
  "2214ed1bc8a9f056dff7c18f7d33f8614e75c50b0b0304b8a66762ef7fcffa63",
  "26dbc4233a19d63f4933ddc3aa4db53e6d7609d99268ac87f63693e3b05cdab4",
  "310f3e0598234b3918ad470f1cbaeb795fe519fc71c79c4cdc2658b08add33e9",
  "32428d648fb15e3d4669dc47d6b20426552a632633773b2ab8db8a4fc1953547",
  "42ad19892c6d000698b21afaec1e31b000e133cd72b810e53bfa54e7cf2464fc",
  "42eaacb71fd6d3ee5e34435db4af1d183e1b990c68bd30087d696d442676ed3f",
  "488e37e870e66e599bbea8b9bbcc0c508ac325e70204877a33332fb5d725bd3b",
  "53881fa022287db4d7037a9b0f140dcc861bb5ee2a039cd8e91ba3ba22679bf6",
  "539b4357173cc62530061ef2a237ec47d96fa3c5c47d79055f076f0fe9feb8c6",
  "5c3fe37c67a5c2b055a529cffcb5a90e2e12303ce7173227c501100d9e414406",
  "6189dc0e1551a39a96593018d16d39ca44acb59c8481b73cb9514907947f800f",
  "62d7f409bf07a8b587d3c49de15e5932785d158d1f92f2e6f55bcc4696aef81f",
  "644b0b93829e2e46bee70fe28860d75aeb31b09a8f8ee492854c6a4eda3b7040",
  "65235312fbcc331d35479e5233c95fa779dc630598ee8951464b4446fc710911",
  "66a404a1301cc49e646fa8a90b3f49afe51573a8ffa8a9f0351f3fddb8a084de",
  "6c685efbbd8694728f7ddc224df656428efc50fcfec4fa64166423dbd811e8c1",
  "74c70a27f5fc4ff137e8976a4b477de74a5c357170fe92e106468f6a76ab8672",
  "7e2f44b75315ab3ee91db670a24c1e0f92f7a6372cae84fecc3fee94337dc35d",
  "81c1a77d6b4519d920bf6f066e524b00f9c8b316b792000cd08c027cad73a2c4",
  "8cadac8735c8d1ac94a006145fe2fb8afd583c5d563860e0c156cd69fc0cf92e",
  "94ca366f1f5c81584fd7f5d09197a0cb60c656a53aa1d9c62b88477c43974a88",
  "9604cde10014e207b073765284c0c4a63e5f47447375fe8cffa7451b26818a98",
  "964bd0e1acd6dfc9004be2ffcdb6978f2273cddd3916f8668902e39c94c13387",
  "98fdff1d21d1d29b2bb337f7723d38c7d771361eb84b3da45fe3d4c1803d819b",
  "9993a39beb1216c45ec15b81b1ff557b05fc9a14103c07223a5d9a48549f01f4",
  "99fe97106a22bf019b631e3061a4d9412392fb2c5b2c2ac17e9fa1d6c3c0ad13",
  "9f832b9dc1218b830fe215f6b7c169e15c8c98c6a54a6f4195ca357cf416904d",
  "9fa885ce63b42f4b5e5c81c72596762c58af3818308272f04c00ac5fec8bf63b",
  "a282390b76929a96ad4b9fdb9615da9558a89f56bfed93ae0093c994eb33273e",
  "a5026bc555fd7ec83a3abfeed07b7ac4594b1c1ea3f3e1cb534d4ef7ff1bea8a",
  "aca81bebe19ad653949d7dc14811fad1990d0e7327e53daa1959a63f510062b4",
  "b01dc0ed188994a1b33d37e5b3786e3bc7bff282f00d5bfd418bff8cc1098733",
  "b7f5c3813389002abe35a36842007484a1cfd3cdafe40d1de785023328770888",
  "ba464920b453347b68b1259b833a4e91f46e0944a092d503dd1a5a6f8bb124e9",
  "cb6698e51081d8d1bac7cd89580977b1d59de04b7ee4be7de3ce9c6118b6ffa7",
  "d0a4583f61a49028e116f0b00c384ad6d119e2bc7c6c2a94b9732de1daeafe61",
  "d1261a4cd8d31d167a44850cd0030fa3bc477f6d0a50ac039aeb77f4bac78515",
  "de84dda7320ef0901ab60a03474c7a9f9ee6ab8ceceb7683dc8a8b6212f8144e",
  "e859d910e25b90cdb5c52428372080cdbddf263637bf6dc3c1c8e1b3c5254cd8",
  "ebcb25e2f521f431c07fa5b7ec1471294b9e5e97a84f341d7769133da27702e7",
  "f0b1f5aba34c2cc68daeccda3fe47e5373744313033d184363cd9ca2991a2e4e",
  "f3d81db1431b404d000bce33f767ffab4d61547fe145438bb91a2c9183ed0f51",
  "f96cb52b336ddfb91d49b286dfe08110bcc103de6d30f496928ca71c196366d0",
]);

const PROFILE_SQL_SOURCE_SECTION_SHA256 = "4242833f1b64d81b420b85c6bf93641f1dd86b00fa86234e1ad0d2e6c0d909c3" as const;
const QUERY_INVENTORY_SHA256 = hash(stableJson([
  ...PUBLIC_QUERY_HASHES,
  ...Object.values(PROFILE_SQL).map(queryHash),
  READ_ONLY_BOUNDARY_SQL,
  LOCAL_TIMEOUT_SQL,
  BACKEND_PID_SQL,
  ROLLBACK_SQL,
].map((value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : queryHash(value)).sort()));

export type WholefileCheckpoint =
  | "fresh-empty"
  | "constructed-predecessor"
  | "post-rollback"
  | "wrong-extension-precontrol"
  | "wrong-extension-postcontrol";

type ShaPath = { path: string; sha256: string };
type ReceiptReference = { path: string; sha256: string };
type RootTarget = {
  targetId: string;
  databaseName: string;
  databaseOid: string;
  host: "127.0.0.1";
  port: 55432;
  role: "slowlane_test";
  databaseOwner: "slowlane_test";
  serverAddress: string;
  serverPort: number;
  serverVersionNum: "180006";
  postmasterStart: string;
  identityAttestationSha256: string;
  checkpointThroughOrdinal: number;
  candidateOrdinal: number;
  predecessorThroughOrdinal: number;
  pgcryptoInstalledVersion: "1.4" | null;
  pgcryptoSchema: "public" | null;
  plpgsqlVersion: "1.0";
};
type WholefileRootGrant = {
  protocol: 1;
  issuedBy: "root";
  purpose: typeof ROOT_ATTESTOR_PURPOSE;
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  planSha256: typeof ROOT_ATTESTOR_PLAN_SHA256;
  source897Commit: typeof ROOT_ATTESTOR_BASE_COMMIT;
  sourceCommit: string;
  sourceTreeSha256: string;
  sourceFiles: ShaPath[];
  source897Files: ShaPath[];
  dependencyFiles: ShaPath[];
  runtime: typeof PINNED_RUNTIME;
  queryInventorySha256: string;
  stageBRootReceiptSha256: string;
  checkpoint: WholefileCheckpoint;
  target: RootTarget;
  extensionProvenance: {
    extensionName: "pgcrypto";
    version: "1.4";
    schema: "public";
    extensionControlFileSha256: string;
    installationScriptSha256: string;
    binaryPackageSha256: string;
    privilegeReviewId: string;
    privilegeProfile: {
      roleIsSuperuser: boolean;
      databaseCreate: boolean;
      extensionRequiresSuperuser: boolean;
      extensionTrusted: boolean;
      extensionRequires: string[];
    };
  };
  receipts: {
    host: ReceiptReference & { semanticsVersion: typeof ROOT_ATTESTOR_HOST_SEMANTICS };
    identity: ReceiptReference;
    stageB: ReceiptReference;
    construction: ReceiptReference | null;
    trial: ReceiptReference | null;
    preparation: ReceiptReference | null;
  };
  outputRoot: string;
  budgets: {
    connectMs: number;
    lockMs: number;
    statementMs: number;
    captureMs: number;
    artifactMs: number;
    overallMs: number;
    cleanupMs: number;
  };
};

type RootBaseline = {
  catalogSha256: string;
  supplementalSha256: string;
  relationshipsSha256: string;
  originalLedgerSha256: string;
  installationLedgerSha256: string;
  tablesSha256: string;
  rowCountsSha256: string;
  sequencesSha256: string;
};
type RootIdentity = {
  databaseOid: string;
  databaseName: string;
  sessionUser: string;
  role: string;
  databaseOwner: string;
  serverAddress: string;
  serverPort: number;
  serverVersionNum: string;
  postmasterStart: string;
  plpgsqlVersion: string;
  pgcryptoAvailableVersion: string;
  roleIsSuperuser: boolean;
  databaseCreate: boolean;
  pgcryptoRequiresSuperuser: boolean;
  pgcryptoTrusted: boolean;
  pgcryptoRequires: string[];
  pgcryptoInstalledVersion: string | null;
  pgcryptoSchema: string | null;
};
type RootSnapshot = {
  profile: {
    identity: Record<string, unknown>;
    extensionAvailability: Array<Record<string, unknown>>;
    extensionPrivileges: Array<Record<string, unknown>>;
    extensions: Array<Record<string, unknown>>;
    otherSessions: Array<Record<string, unknown>>;
    otherSessionsAfterCapture: Array<Record<string, unknown>>;
  };
  identity: RootIdentity;
  catalog: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
  relationships: CanonicalReferenceRelationshipInventory;
  originalLedger: Awaited<ReturnType<ReturnType<typeof createCanonicalLedgerReaders>["readOriginalLedger"]>>;
  installationLedger: unknown;
  tables: Array<{ schema: string; name: string; kind: string }>;
  rowCounts: Array<{ schema: string; name: string; count: string }>;
  sequences: Array<Record<string, unknown>>;
  sequenceDefaults: Array<Record<string, unknown>>;
  hashes: RootBaseline;
};

function fail(message: string): never {
  throw new Error(`Whole-file root attestor HOLD: ${message}`);
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function exactKeys(value: unknown, expected: readonly string[], label: string): asserts value is Record<string, unknown> {
  if (!isObject(value)) fail(`${label} must be an object`);
  if (stableJson(Object.keys(value).sort()) !== stableJson([...expected].sort()))
    fail(`${label} has unknown or missing fields`);
}
function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function isRawServerInet(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const pieces = value.split("/");
  if (pieces.length > 2) return false;
  const family = isIP(pieces[0] ?? "");
  if (!family) return false;
  if (pieces.length === 1) return true;
  if (!/^(0|[1-9][0-9]*)$/.test(pieces[1] ?? "")) return false;
  const prefix = Number(pieces[1]);
  return prefix <= (family === 4 ? 32 : 128);
}
function hash(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}
function within(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep);
}
function assertNoSymlinkPath(path: string): void {
  const parts = resolve(path).split(sep).filter(Boolean);
  let cursor: string = sep;
  for (const part of parts) {
    cursor = resolve(cursor, part);
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) fail(`symlink path component is forbidden: ${cursor}`);
  }
}
function bounded(deadlineAt: number, clock: () => number, label: string): number {
  const remaining = Math.floor(deadlineAt - clock());
  if (remaining <= 0) fail(`${label} deadline expired before dispatch`);
  return remaining;
}
function exactIso(value: unknown, label: string): number {
  if (typeof value !== "string") fail(`${label} must be an ISO timestamp`);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value)
    fail(`${label} must use exact ISO UTC milliseconds`);
  return parsed;
}
function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function rootAttestorTargetMapIsClosed(): boolean {
  return stableJson(FIXED_TARGET_ROWS) === stableJson(WHOLEFILE_TARGETS.map((target) => ({
    targetId: target.targetId,
    kind: target.kind,
    ...(target.kind === "control" ? { controlKind: target.controlKind } : {}),
    databaseName: target.databaseName,
    candidateOrdinal: target.candidateOrdinal,
    predecessorThroughOrdinal: target.predecessorThroughOrdinal,
  })));
}

export function validateRootAttestorGrant(value: unknown, input: {
  now?: number;
  monotonicNow?: number;
  expectedOutputRoot?: string;
  expectedHostReceiptSha256?: string;
  expectedStageBReceiptSha256?: string;
} = {}): WholefileRootGrant {
  exactKeys(value, [
    "protocol", "issuedBy", "purpose", "runId", "issuedAt", "expiresAt", "cleanupExpiresAt",
    "planSha256", "source897Commit", "sourceCommit", "sourceTreeSha256", "sourceFiles",
    "source897Files", "dependencyFiles", "runtime", "queryInventorySha256", "stageBRootReceiptSha256",
    "checkpoint", "target", "extensionProvenance", "receipts", "outputRoot", "budgets",
  ], "root grant");
  const grant = value as unknown as WholefileRootGrant;
  if (grant.protocol !== 1 || grant.issuedBy !== "root" || grant.purpose !== ROOT_ATTESTOR_PURPOSE)
    fail("grant protocol, issuer, or purpose is not the independent root read-only purpose");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(grant.runId)) fail("grant run id is malformed");
  if (grant.planSha256 !== ROOT_ATTESTOR_PLAN_SHA256 || grant.source897Commit !== ROOT_ATTESTOR_BASE_COMMIT)
    fail("grant does not bind the approved plan and exact 897 parent");
  for (const [field, value] of Object.entries({
    sourceTreeSha256: grant.sourceTreeSha256,
    queryInventorySha256: grant.queryInventorySha256,
    stageBRootReceiptSha256: grant.stageBRootReceiptSha256,
  })) if (!isHash(value)) fail(`${field} is malformed`);
  if (input.expectedStageBReceiptSha256 && grant.stageBRootReceiptSha256 !== input.expectedStageBReceiptSha256)
    fail("stage-B closure receipt mismatch");
  const issued = exactIso(grant.issuedAt, "issuedAt");
  const expires = exactIso(grant.expiresAt, "expiresAt");
  const cleanup = exactIso(grant.cleanupExpiresAt, "cleanupExpiresAt");
  const now = input.now ?? Date.now();
  if (!(issued <= now && now < expires && expires < cleanup && cleanup - expires <= 20_000))
    fail("grant is not currently valid or cleanup expiry exceeds the fixed allowance");
  exactKeys(grant.runtime, ["nodeVersion", "pnpmVersion", "postgresVersion", "drizzleKitVersion", "drizzleOrmVersion", "lockfileSha256"], "runtime");
  if (stableJson(grant.runtime) !== stableJson({ ...PINNED_RUNTIME, lockfileSha256: PINNED_RUNTIME.lockfileSha256 }))
    fail("runtime pin mismatch");
  if (!rootAttestorTargetMapIsClosed()) fail("inherited 15-target map no longer matches its reviewed closed map");
  exactKeys(grant.target, [
    "targetId", "databaseName", "databaseOid", "host", "port", "role", "databaseOwner", "serverAddress",
    "serverPort", "serverVersionNum", "postmasterStart", "identityAttestationSha256", "checkpointThroughOrdinal",
    "candidateOrdinal", "predecessorThroughOrdinal", "pgcryptoInstalledVersion", "pgcryptoSchema", "plpgsqlVersion",
  ], "target");
  const targetRow = FIXED_TARGET_ROWS.find((row) => row.targetId === grant.target.targetId);
  if (!targetRow || targetRow.databaseName !== grant.target.databaseName ||
      targetRow.candidateOrdinal !== grant.target.candidateOrdinal ||
      targetRow.predecessorThroughOrdinal !== grant.target.predecessorThroughOrdinal)
    fail("grant target does not match a closed fixed target row");
  if (grant.target.host !== "127.0.0.1" || grant.target.port !== 55432 || grant.target.role !== "slowlane_test" ||
      grant.target.databaseOwner !== WHOLEFILE_TARGET_PROFILE.databaseOwner || grant.target.serverVersionNum !== WHOLEFILE_TARGET_PROFILE.serverVersionNum ||
      grant.target.plpgsqlVersion !== "1.0" || !/^\d+$/.test(grant.target.databaseOid) ||
      !Number.isSafeInteger(Number(grant.target.databaseOid)) || Number(grant.target.databaseOid) <= 0 ||
      !Number.isSafeInteger(grant.target.serverPort) || grant.target.serverPort < 1 || grant.target.serverPort > 65535 ||
      !isRawServerInet(grant.target.serverAddress) || !grant.target.postmasterStart ||
      !isHash(grant.target.identityAttestationSha256)) fail("target identity profile is malformed");
  const checkpointSet: readonly WholefileCheckpoint[] = ["fresh-empty", "constructed-predecessor", "post-rollback", "wrong-extension-precontrol", "wrong-extension-postcontrol"];
  if (!checkpointSet.includes(grant.checkpoint)) fail("unknown checkpoint");
  const expectedThroughOrdinal = grant.checkpoint === "fresh-empty" ? -1 : grant.target.predecessorThroughOrdinal;
  if (grant.target.checkpointThroughOrdinal !== expectedThroughOrdinal)
    fail("checkpoint ordinal does not match the closed checkpoint profile");
  const wrongExt = targetRow.targetId === "control-pgcrypto-present-before-0009";
  const expectedPresent = grant.checkpoint === "wrong-extension-precontrol" || grant.checkpoint === "wrong-extension-postcontrol" ||
    (!wrongExt && grant.target.candidateOrdinal >= 10 && grant.checkpoint !== "fresh-empty");
  if (grant.target.pgcryptoInstalledVersion !== (expectedPresent ? "1.4" : null) ||
      grant.target.pgcryptoSchema !== (expectedPresent ? "public" : null)) fail("pgcrypto checkpoint profile mismatch");
  if (wrongExt !== grant.checkpoint.startsWith("wrong-extension-")) fail("wrong-extension checkpoint routed to the wrong target");
  if (grant.checkpoint === "fresh-empty" && grant.target.checkpointThroughOrdinal !== -1)
    fail("fresh-empty checkpoint must describe an unconstructed target");
  if (grant.checkpoint === "constructed-predecessor" && !grant.receipts.construction) fail("constructed predecessor requires its actual construction receipt");
  if (grant.checkpoint === "post-rollback" && (!grant.receipts.construction || !grant.receipts.trial)) fail("post-rollback requires construction and trial receipt references");
  if (grant.checkpoint === "fresh-empty" && (grant.receipts.construction || grant.receipts.trial || grant.receipts.preparation)) fail("fresh-empty grant cannot claim a later phase receipt");
  if (grant.checkpoint === "constructed-predecessor" && (grant.receipts.trial || grant.receipts.preparation)) fail("constructed predecessor cannot claim a later-phase receipt");
  if (grant.checkpoint === "wrong-extension-precontrol" && (!grant.receipts.construction || !grant.receipts.preparation || grant.receipts.trial)) fail("wrong-extension precontrol requires construction and preparation only");
  if (grant.checkpoint === "wrong-extension-postcontrol" && (!grant.receipts.construction || !grant.receipts.preparation || !grant.receipts.trial)) fail("wrong-extension postcontrol requires construction, preparation, and trial receipts");
  if (grant.target.targetId === "control-post-file-error-0002" && grant.checkpoint !== "fresh-empty" && grant.checkpoint !== "constructed-predecessor" && grant.checkpoint !== "post-rollback") fail("post-file-error target has an invalid checkpoint");
  exactKeys(grant.extensionProvenance, ["extensionName", "version", "schema", "extensionControlFileSha256", "installationScriptSha256", "binaryPackageSha256", "privilegeReviewId", "privilegeProfile"], "extension provenance");
  const ext = grant.extensionProvenance;
  if (ext.extensionName !== "pgcrypto" || ext.version !== "1.4" || ext.schema !== "public" ||
      stableJson({ extensionControlFileSha256: ext.extensionControlFileSha256, installationScriptSha256: ext.installationScriptSha256, binaryPackageSha256: ext.binaryPackageSha256 }) !== stableJson(ROOT_HOST_BYTE_PINS) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(ext.privilegeReviewId)) fail("host/privilege evidence reference is incomplete");
  exactKeys(ext.privilegeProfile, ["roleIsSuperuser", "databaseCreate", "extensionRequiresSuperuser", "extensionTrusted", "extensionRequires"], "privilege profile");
  if (![ext.privilegeProfile.roleIsSuperuser, ext.privilegeProfile.databaseCreate, ext.privilegeProfile.extensionRequiresSuperuser, ext.privilegeProfile.extensionTrusted].every((v) => typeof v === "boolean") ||
      !Array.isArray(ext.privilegeProfile.extensionRequires) || ext.privilegeProfile.extensionRequires.some((v) => typeof v !== "string")) fail("privilege profile is malformed");
  if (stableJson(ext.privilegeProfile.extensionRequires) !== stableJson([...new Set(ext.privilegeProfile.extensionRequires)].sort()))
    fail("privilege extension requirements must be sorted, unique exact names");
  exactKeys(grant.receipts, ["host", "identity", "stageB", "construction", "trial", "preparation"], "receipt references");
  for (const key of ["host", "identity", "stageB"] as const) {
    const receipt = grant.receipts[key];
    exactKeys(receipt, key === "host" ? ["path", "sha256", "semanticsVersion"] : ["path", "sha256"], `${key} receipt`);
    if (typeof receipt.path !== "string" || !receipt.path.startsWith("/") || !isHash(receipt.sha256)) fail(`${key} receipt reference is malformed`);
  }
  if (grant.receipts.host.semanticsVersion !== ROOT_ATTESTOR_HOST_SEMANTICS) fail("host evidence semantics mismatch");
  if (input.expectedHostReceiptSha256 && grant.receipts.host.sha256 !== input.expectedHostReceiptSha256) fail("host receipt digest mismatch");
  if (grant.receipts.stageB.sha256 !== grant.stageBRootReceiptSha256 || grant.receipts.identity.sha256 !== grant.target.identityAttestationSha256)
    fail("receipt bytes do not bind the target identity and Stage B closure pins");
  for (const key of ["construction", "trial", "preparation"] as const) {
    const receipt = grant.receipts[key];
    if (receipt !== null) {
      exactKeys(receipt, ["path", "sha256"], `${key} receipt`);
      if (typeof receipt.path !== "string" || !receipt.path.startsWith("/") || !isHash(receipt.sha256)) fail(`${key} receipt reference is malformed`);
    }
  }
  if (typeof grant.outputRoot !== "string" || !grant.outputRoot.startsWith("/") ||
      input.expectedOutputRoot && resolve(grant.outputRoot) !== resolve(input.expectedOutputRoot)) fail("output root path is not the expected absolute private root");
  exactKeys(grant.budgets, ["connectMs", "lockMs", "statementMs", "captureMs", "artifactMs", "overallMs", "cleanupMs"], "budgets");
  const caps = { connectMs: 10_000, lockMs: 3_000, statementMs: 15_000, captureMs: 30_000, artifactMs: 10_000, overallMs: 90_000, cleanupMs: 20_000 };
  for (const [key, cap] of Object.entries(caps)) {
    const n = grant.budgets[key as keyof typeof caps];
    if (!Number.isSafeInteger(n) || n <= 0 || n > cap) fail(`budget ${key} exceeds reviewed cap`);
  }
  if (expires - issued > grant.budgets.overallMs) fail("grant work expiry exceeds its absolute overall budget");
  if (cleanup - expires > grant.budgets.cleanupMs) fail("grant cleanup expiry exceeds its single cleanup allowance");
  if (!Array.isArray(grant.sourceFiles) || !Array.isArray(grant.dependencyFiles)) fail("source/dependency pins must be arrays");
  exactPinRows(grant.sourceFiles, ROOT_ATTESTOR_SOURCE_PATHS, "owned source files", true);
  exactPinRows(grant.source897Files, ROOT_ATTESTOR_897_SOURCE_PINS.map((row) => row.path), "897 source files", true);
  exactPinRows(grant.dependencyFiles, ROOT_ATTESTOR_DEPENDENCY_PINS.map((row) => row.path), "dependency files", true);
  return grant;
}

function exactPinRows(rows: ShaPath[], paths: readonly string[], label: string, requireHash: boolean): void {
  if (rows.length !== paths.length) fail(`${label} count mismatch`);
  rows.forEach((row, index) => {
    exactKeys(row, ["path", "sha256"], `${label}[${index}]`);
    if (row.path !== paths[index] || (requireHash && !isHash(row.sha256))) fail(`${label}[${index}] order/path/hash mismatch`);
  });
}

export async function observeRootAttestorSource(input: {
  repoRoot: string;
  expectedCommit: string;
  deadlineAt: number;
  clock?: () => number;
}): Promise<{ commit: string; treeSha256: string; sourceFiles: ShaPath[]; source897Files: ShaPath[]; dependencyFiles: ShaPath[]; queryInventorySha256: string }> {
  const clock = input.clock ?? (() => performance.now());
  const repo = resolve(input.repoRoot);
  const git = (args: string[]) => {
    bounded(input.deadlineAt, clock, `source observer git ${args[0]}`);
    const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: bounded(input.deadlineAt, clock, "git timeout"), maxBuffer: 2_000_000 });
    if (result.status !== 0) fail(`source observer git ${args[0]} failed`);
    return result.stdout.trimEnd();
  };
  const head = git(["rev-parse", "HEAD"]);
  if (head !== input.expectedCommit || !/^[a-f0-9]{40}$/.test(head)) fail("source observer HEAD is not the reviewed grant commit");
  const mergeBase = git(["merge-base", ROOT_ATTESTOR_BASE_COMMIT, head]);
  if (mergeBase !== ROOT_ATTESTOR_BASE_COMMIT) fail("attestor branch does not descend from exact 897 base");
  const status = git(["status", "--porcelain", "--untracked-files=all"]);
  if (status !== "") fail("attestor checkout is not clean");
  const changed = git(["diff", "--name-only", `${ROOT_ATTESTOR_BASE_COMMIT}...${head}`]).split("\n").filter(Boolean).sort();
  if (stableJson(changed) !== stableJson([...ROOT_ATTESTOR_SOURCE_PATHS].sort())) fail("branch delta is not exactly the two owned new files");
  const sourceFiles = ROOT_ATTESTOR_SOURCE_PATHS.map((path) => ({ path, sha256: hash(readFileSync(join(repo, path))) }));
  const committed = ROOT_ATTESTOR_SOURCE_PATHS.map((path) => hash(Buffer.from(git(["show", `${head}:${path}`]))));
  if (sourceFiles.some((row, index) => row.sha256 !== committed[index])) fail("working source bytes differ from reviewed commit");
  const source897Files = ROOT_ATTESTOR_897_SOURCE_PINS.map((pin) => {
    const actual = hash(readFileSync(join(repo, pin.path)));
    if (actual !== pin.sha256) fail(`inherited 897 source pin mismatch: ${pin.path}`);
    return { path: pin.path, sha256: actual };
  });
  const dependencyFiles = [...ROOT_ATTESTOR_DEPENDENCY_PINS].sort((a, b) => a.path.localeCompare(b.path)).map((pin) => {
    bounded(input.deadlineAt, clock, "dependency read");
    const bytes = readFileSync(join(repo, pin.path));
    const actual = hash(bytes);
    if (actual !== pin.sha256) fail(`dependency pin mismatch: ${pin.path}`);
    return { path: pin.path, sha256: actual };
  });
  const exportedDependencies = [...new Set([...RUNTIME_BINDING_PATHS, ...WHOLEFILE_EXTRA_DEPENDENCY_PATHS])].sort();
  if (stableJson(exportedDependencies) !== stableJson(dependencyFiles.map((row) => row.path)))
    fail("reviewed dependency pin inventory differs from the runtime and whole-file dependency exports");
  const canonical = await verifyManifest(join(repo, "apps/web"));
  const expectedFilePins = CANONICAL_FILE_MANIFEST.map((file) => ({ path: `drizzle/${file.filename}`, sha256: file.sha256 }));
  if (stableJson(canonical.slice(0, expectedFilePins.length)) !== stableJson(expectedFilePins))
    fail("canonical SQL source manifest differs from its reviewed exact inventory");
  if (CANONICAL_MANIFEST_SHA256 !== hash(stableJson({ protocol: 1, source: "5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98", files: CANONICAL_FILE_MANIFEST })))
    fail("canonical manifest digest does not bind its full original file bytes");
  const canonicalBytes = CANONICAL_FILE_MANIFEST.map((file) => ({
    ...file,
    path: `apps/web/drizzle/${file.filename}`,
    sql: readFileSync(join(repo, "apps/web/drizzle", file.filename), "utf8"),
  }));
  const unitRows = canonicalStatementUnits(canonicalBytes);
  if (unitRows.length !== WHOLEFILE_UNIT_COUNT || canonicalUnitInventorySha256(unitRows) !== WHOLEFILE_UNIT_INVENTORY_SHA256)
    fail("fixed canonical unit provenance inventory is stale");
  for (const row of WHOLEFILE_INHERITED_INPUTS) {
    const actual = hash(readFileSync(join(repo, row.path)));
    if (actual !== row.sha256) fail(`inherited snapshot/journal pin mismatch: ${row.path}`);
  }
  const sourceTreeSha256 = hash(stableJson(sourceFiles));
  const profileStart = readFileSync(join(repo, ROOT_ATTESTOR_SOURCE_PATHS[0]), "utf8").indexOf("const PROFILE_SQL = Object.freeze({");
  const profileEnd = readFileSync(join(repo, ROOT_ATTESTOR_SOURCE_PATHS[0]), "utf8").indexOf("const READ_ONLY_BOUNDARY_SQL", profileStart);
  const profileBytes = readFileSync(join(repo, ROOT_ATTESTOR_SOURCE_PATHS[0]), "utf8").slice(profileStart, profileEnd);
  if (profileStart < 0 || profileEnd <= profileStart || hash(profileBytes) !== PROFILE_SQL_SOURCE_SECTION_SHA256)
    fail("copied read-only PROFILE_SQL source section hash changed");
  return { commit: head, treeSha256: sourceTreeSha256, sourceFiles, source897Files, dependencyFiles, queryInventorySha256: QUERY_INVENTORY_SHA256 };
}

export function rootAttestorQueryInventorySha256(): string {
  return QUERY_INVENTORY_SHA256;
}

function queryHash(sql: string): string { return hash(sql); }
const ALLOWED_QUERY_HASHES = new Set([...PUBLIC_QUERY_HASHES, ...Object.values(PROFILE_SQL).map(queryHash), ...[
  READ_ONLY_BOUNDARY_SQL, LOCAL_TIMEOUT_SQL, BACKEND_PID_SQL, ROLLBACK_SQL,
].map(queryHash)]);

type RootOperationRecord = { operation: string; sqlSha256?: string; status: "attempted" | "acknowledged" | "failed" | "unsettled"; monotonicMs: number };
type RootExecutionState = {
  operations: RootOperationRecord[];
  transactionBeginAttempted: boolean;
  transactionBeginAcknowledged: boolean;
  rollbackAttempted: boolean;
  rollbackAcknowledged: boolean;
  sessionShutdownAttempted: boolean;
  sessionShutdownAcknowledged: boolean;
  lastQuerySettled: boolean;
  cancellationAttempted: boolean;
  networkGuard: { targetConnectCalls: number; socketAttempts: number; fetchAttempts: number } | null;
};
class RootAttestorExecutionError extends Error {
  constructor(message: string, readonly state: RootExecutionState, options?: ErrorOptions) {
    super(message, options);
    this.name = "RootAttestorExecutionError";
  }
}

function recordOperation(state: RootExecutionState, clock: () => number, operation: string, status: RootOperationRecord["status"], sql?: string): void {
  state.operations.push({ operation, ...(sql ? { sqlSha256: queryHash(sql) } : {}), status, monotonicMs: Math.floor(clock()) });
  if (state.operations.length > ROOT_ATTESTOR_MAX_QUERY_COUNT + 16) fail("operation transcript exceeds its finite bound");
}

function createBoundQuery(session: CanonicalSession, input: { deadlineAt: number; captureDeadlineAt: number; cleanupDeadlineAt: number; clock: () => number; queryCount: { value: number }; tableCountQueries: Set<string>; state: RootExecutionState }) {
  return async (sql: string, parameters: readonly unknown[] = []): Promise<Array<Record<string, unknown>>> => {
    bounded(Math.min(input.deadlineAt, input.captureDeadlineAt), input.clock, "query/capture");
    input.queryCount.value++;
    const digest = queryHash(sql);
    if (input.queryCount.value > ROOT_ATTESTOR_MAX_QUERY_COUNT || (!ALLOWED_QUERY_HASHES.has(digest) && !input.tableCountQueries.has(digest)))
      fail("SQL is outside the finite public collector/profile inventory");
    return boundedDispatch(session, sql, parameters, Math.min(input.deadlineAt, input.captureDeadlineAt), input.cleanupDeadlineAt, input.clock, "catalog query", input.state);
  };
}

async function queryRows(query: (sql: string, parameters?: readonly unknown[]) => Promise<Array<Record<string, unknown>>>, sql: string, parameters: readonly unknown[] = []) {
  return query(sql, parameters);
}

function hashSemantic(value: unknown): string { return hash(stableJson(value)); }

function validateIdentity(row: Record<string, unknown>, grant: WholefileRootGrant): RootIdentity {
  exactKeys(row, ["database_oid", "database_name", "session_user", "role", "database_owner", "server_address", "server_port", "server_version_num", "postmaster_start"], "identity row");
  const identity: RootIdentity = {
    databaseOid: String(row.database_oid), databaseName: String(row.database_name), sessionUser: String(row.session_user),
    role: String(row.role), databaseOwner: String(row.database_owner), serverAddress: String(row.server_address),
    serverPort: Number(row.server_port), serverVersionNum: String(row.server_version_num), postmasterStart: String(row.postmaster_start),
    plpgsqlVersion: "", pgcryptoAvailableVersion: "", roleIsSuperuser: false, databaseCreate: false,
    pgcryptoRequiresSuperuser: false, pgcryptoTrusted: false, pgcryptoRequires: [], pgcryptoInstalledVersion: null, pgcryptoSchema: null,
  };
  const target = grant.target;
  if (identity.databaseOid !== target.databaseOid || identity.databaseName !== target.databaseName || identity.sessionUser !== target.role ||
      identity.role !== target.role || identity.databaseOwner !== target.databaseOwner || identity.serverAddress !== target.serverAddress ||
      identity.serverPort !== target.serverPort || identity.serverVersionNum !== target.serverVersionNum || identity.postmasterStart !== target.postmasterStart)
    fail("live target identity differs from root grant raw identity");
  return identity;
}

async function captureRootSnapshot(query: ReturnType<typeof createBoundQuery>, grant: WholefileRootGrant, captureDeadlineAt: number, clock: () => number, tableCountQueries: Set<string>): Promise<RootSnapshot> {
  const otherSessions = await queryRows(query, PROFILE_SQL.otherSessions);
  if (otherSessions.length !== 0) fail("target has other database sessions; root observation requires exclusive use");
  const identityRows = await queryRows(query, PROFILE_SQL.identity);
  if (identityRows.length !== 1) fail("live identity query must return exactly one row");
  const identity = validateIdentity(identityRows[0]!, grant);
  const availability = await queryRows(query, PROFILE_SQL.extensionAvailability);
  if (availability.length !== 1 || String(availability[0]?.default_version) !== "1.4" ||
      (availability[0]?.installed_version ?? null) !== grant.target.pgcryptoInstalledVersion) fail("pgcrypto availability profile is missing or unexpected");
  const privileges = await queryRows(query, PROFILE_SQL.extensionPrivilege, [grant.extensionProvenance.version]);
  const expectedPrivilege = grant.extensionProvenance.privilegeProfile;
  const matched = privileges.find((row) => stableJson({
    roleIsSuperuser: row.role_is_superuser, databaseCreate: row.database_create,
    extensionRequiresSuperuser: row.extension_requires_superuser, extensionTrusted: row.extension_trusted,
    extensionRequires: Array.isArray(row.extension_requires_json) ? row.extension_requires_json : JSON.parse(String(row.extension_requires_json ?? "[]")),
  }) === stableJson(expectedPrivilege));
  if (!matched) fail("live role and pgcrypto privilege facts differ from root host review");
  if (![matched.role_is_superuser, matched.database_create, matched.extension_requires_superuser, matched.extension_trusted].every((value) => typeof value === "boolean"))
    fail("live extension privilege query returned nonboolean role facts");
  identity.roleIsSuperuser = matched.role_is_superuser as boolean;
  identity.databaseCreate = matched.database_create as boolean;
  identity.pgcryptoRequiresSuperuser = matched.extension_requires_superuser as boolean;
  identity.pgcryptoTrusted = matched.extension_trusted as boolean;
  identity.pgcryptoRequires = expectedPrivilege.extensionRequires;
  identity.pgcryptoAvailableVersion = String(availability[0]?.default_version);
  const extensionRows = await queryRows(query, PROFILE_SQL.extensions);
  const pgcrypto = extensionRows.filter((row) => row.name === "pgcrypto");
  const plpgsql = extensionRows.filter((row) => row.name === "plpgsql");
  if (plpgsql.length !== 1 || String(plpgsql[0]?.version) !== "1.0" || String(plpgsql[0]?.schema) !== "pg_catalog" ||
      extensionRows.length !== (grant.target.pgcryptoInstalledVersion ? 2 : 1)) fail("installed extension closure is not exact for the fixed checkpoint");
  if (pgcrypto.length !== (grant.target.pgcryptoInstalledVersion ? 1 : 0)) fail("installed pgcrypto presence differs from grant checkpoint");
  if (pgcrypto.length && (String(pgcrypto[0]?.version) !== grant.target.pgcryptoInstalledVersion || String(pgcrypto[0]?.schema) !== grant.target.pgcryptoSchema)) fail("installed pgcrypto version/schema differs from grant");
  identity.pgcryptoInstalledVersion = pgcrypto.length ? String(pgcrypto[0]?.version) : null;
  identity.pgcryptoSchema = pgcrypto.length ? String(pgcrypto[0]?.schema) : null;

  const catalog = await captureCompleteCatalog(query);
  assertCompleteCatalogV2(catalog);
  const supplemental = await captureSupplementalCatalog(query);
  const supplementalTarget = supplemental.target;
  if (supplementalTarget.databaseOid !== identity.databaseOid || supplementalTarget.databaseName !== identity.databaseName ||
      supplementalTarget.sessionUser !== identity.sessionUser || supplementalTarget.role !== identity.role ||
      supplementalTarget.databaseOwner !== identity.databaseOwner || supplementalTarget.serverAddress !== identity.serverAddress ||
      supplementalTarget.serverPort !== identity.serverPort || supplementalTarget.serverVersionNum !== identity.serverVersionNum)
    fail("supplemental target identity differs from fixed profile SQL identity");
  if (supplemental.namespaces.some((row) => row.name === "drizzle" || row.name === "slowlane_install"))
    fail("original Drizzle or installer namespace exists even if its ledger is empty");
  if (catalog.sections.schemas.some((row) => row.name !== "public") || supplemental.namespaces.some((row) => row.name !== "public"))
    fail("catalog contains an unsupported nonpublic application namespace");
  const expectedExtensions = new Set(["plpgsql", ...(grant.target.pgcryptoInstalledVersion ? ["pgcrypto"] : [])]);
  if (catalog.sections.extensions.some((row) => !expectedExtensions.has(String(row.name))) ||
      catalog.sections.extensions.length !== expectedExtensions.size ||
      catalog.sections.extensionMembership.some((row) => !expectedExtensions.has(row.extension_name)))
    fail("captured extension/membership closure contains an ungranted extension object");
  const extensionRoutineOids = new Set(catalog.sections.extensionMembership
    .filter((row) => row.object_class === "pg_proc")
    .map((row) => String(row.object_oid)));
  if (catalog.sections.routines.some((row) => !extensionRoutineOids.has(String(row.routine_oid))))
    fail("captured routine inventory contains a routine outside the exact installed-extension membership closure");
  if (!catalog.sections.schemas.some((row) => row.name === "public") || !supplemental.namespaces.some((row) => row.name === "public"))
    fail("default public namespace is absent from the independently captured catalog");
  if (grant.checkpoint === "fresh-empty") {
    const allowedCatalogSections = new Set(["schemas", "extensions", "routines", "extensionMembership"]);
    for (const [name, rows] of Object.entries(catalog.sections))
      if (!allowedCatalogSections.has(name) && rows.length !== 0) fail(`fresh-empty checkpoint contains unsupported ${name} objects`);
    if (catalog.sections.schemas.length !== 1 || catalog.sections.schemas[0]?.name !== "public" ||
        catalog.sections.extensionMembership.some((row) => row.extension_name !== "plpgsql"))
      fail("fresh-empty catalog is not the exact plpgsql-only default closure");
    for (const [name, rows] of Object.entries(supplemental))
      if (Array.isArray(rows) && name !== "namespaces" && rows.length !== 0)
        fail(`fresh-empty supplemental profile contains unsupported ${name} objects`);
    if (supplemental.namespaces.length !== 1 || supplemental.namespaces[0]?.name !== "public")
      fail("fresh-empty supplemental namespace inventory is not the exact public default");
  }
  const relationships = await captureCanonicalReferenceRelationships(query);
  assertCanonicalReferenceRelationshipClosure(relationships, catalog, supplemental);
  await assertIndependentCanonicalReferenceRelationships(query, relationships);
  const readers = createCanonicalLedgerReaders({ expectedOwner: grant.target.databaseOwner });
  const originalLedger = await readers.readOriginalLedger(query);
  const installationLedger = await readers.readInstallationLedger(query);
  if (installationLedger !== null) fail("installer namespace/ledger must be absent on root baseline targets");

  const tableRows = await queryRows(query, PROFILE_SQL.applicationTables);
  if (tableRows.some((row) => typeof row.schema !== "string" || typeof row.name !== "string" || typeof row.kind !== "string" || !row.schema || !row.name))
    fail("ordinary table inventory contains malformed names or kinds");
  const tables = tableRows.map((row) => ({ schema: String(row.schema), name: String(row.name), kind: String(row.kind) }));
  if (tables.some((row) => row.schema === "drizzle" || row.schema === "slowlane_install")) fail("reserved installer/original-ledger table namespace is present");
  if (grant.checkpoint === "fresh-empty" && (tables.length !== 0 || catalog.sections.tablesAndColumns.length !== 0 || supplemental.relations.length !== 0))
    fail("fresh-empty checkpoint contains application relation objects");
  const rowCounts: RootSnapshot["rowCounts"] = [];
  for (const table of tables) {
    bounded(captureDeadlineAt, clock, "complete table census");
    const sql = `SELECT count(*)::text AS count FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
    tableCountQueries.add(queryHash(sql));
    const rows = await queryRows(query, sql);
    if (rows.length !== 1 || !/^\d+$/.test(String(rows[0]?.count))) fail("table row count is not a decimal value");
    const count = String(rows[0]?.count);
    if (count !== "0") fail(`ordinary application table ${table.schema}.${table.name} is not empty`);
    rowCounts.push({ schema: table.schema, name: table.name, count });
  }
  const sequences = await queryRows(query, PROFILE_SQL.sequences);
  const sequenceDefaults = await queryRows(query, PROFILE_SQL.sequenceDefaults);
  if (sequences.length || sequenceDefaults.length) fail("sequence or identity/default inventory must be empty");
  const otherSessionsAfterCapture = await queryRows(query, PROFILE_SQL.otherSessions);
  if (otherSessionsAfterCapture.length !== 0) fail("another target session appeared during root catalog capture");
  const hashes: RootBaseline = {
    catalogSha256: hashSemantic(catalog), supplementalSha256: hashSemantic(supplemental),
    relationshipsSha256: canonicalReferenceRelationshipSha256(relationships),
    originalLedgerSha256: hashSemantic(originalLedger), installationLedgerSha256: hashSemantic(installationLedger),
    tablesSha256: hashSemantic(tables), rowCountsSha256: hashSemantic(rowCounts),
    sequencesSha256: hashSemantic({ sequences, defaults: sequenceDefaults }),
  };
  return {
    profile: {
      identity: identityRows[0]!, extensionAvailability: availability,
      extensionPrivileges: privileges, extensions: extensionRows, otherSessions, otherSessionsAfterCapture,
    },
    identity, catalog, supplemental, relationships, originalLedger, installationLedger, tables, rowCounts, sequences, sequenceDefaults, hashes,
  };
}

export type RootAttestorSessionFactory = (url: string, options: { max: 1; connect_timeout: number }) => {
  reserve(): Promise<{ unsafe(sql: string, parameters?: readonly unknown[]): CancelableQuery; release(): Promise<void> | void }>;
  end(options?: { timeout?: number }): Promise<void>;
};

async function boundedDispatch(session: CanonicalSession, sql: string, parameters: readonly unknown[], deadlineAt: number, cleanupDeadlineAt: number, clock: () => number, label: string, state?: RootExecutionState): Promise<Array<Record<string, unknown>>> {
  const remaining = bounded(deadlineAt, clock, label);
  if (state) {
    if (sql === READ_ONLY_BOUNDARY_SQL) state.transactionBeginAttempted = true;
    if (sql === ROLLBACK_SQL) state.rollbackAttempted = true;
    recordOperation(state, clock, label, "attempted", sql);
  }
  const pending = session.query(sql, parameters);
  void pending.catch(() => undefined);
  let settled = false;
  void pending.then(() => { settled = true; }, () => { settled = true; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      pending,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} deadline expired`)), remaining); }),
    ]);
    if (clock() >= deadlineAt) throw new Error(`${label} acknowledgement arrived after its absolute deadline`);
    settled = true;
    if (state) { state.lastQuerySettled = true; recordOperation(state, clock, label, "acknowledged", sql); }
    return result;
  } catch (error) {
    if (state) state.cancellationAttempted = true;
    try { session.cancelCurrent(); } catch { /* cancellation uncertainty remains a HOLD */ }
    const drainMs = Math.max(0, Math.floor(cleanupDeadlineAt - clock() - ORIGINAL_SHUTDOWN_RESERVE_MS));
    if (drainMs > 0) {
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pending.then(() => undefined, () => undefined),
          new Promise<void>((resolve) => { drainTimer = setTimeout(resolve, drainMs); }),
        ]);
      } finally { if (drainTimer) clearTimeout(drainTimer); }
    }
    state && (state.lastQuerySettled = settled);
    if (state) recordOperation(state, clock, label, settled ? "failed" : "unsettled", sql);
    throw new Error(`${label} failed or exceeded its absolute deadline`, { cause: error });
  } finally { if (timer) clearTimeout(timer); }
}

async function boundedAwait<T>(promise: Promise<T>, deadlineAt: number, clock: () => number, label: string): Promise<T> {
  const remaining = bounded(deadlineAt, clock, label);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} deadline expired`)), remaining); }),
    ]);
    if (clock() >= deadlineAt) throw new Error(`${label} acknowledgement arrived after its absolute deadline`);
    return value;
  } finally { if (timer) clearTimeout(timer); }
}

async function closeOwnedSession(session: CanonicalSession, state: RootExecutionState, deadlineAt: number, clock: () => number, label: string): Promise<void> {
  bounded(deadlineAt, clock, label);
  state.sessionShutdownAttempted = true;
  recordOperation(state, clock, label, "attempted");
  await boundedAwait(session.discard(), deadlineAt, clock, label);
  state.sessionShutdownAcknowledged = true;
  recordOperation(state, clock, label, "acknowledged");
}

async function acquireOwnedSession(factory: RootAttestorSessionFactory, url: string, deadlineAt: number, cleanupDeadlineAt: number, clock: () => number, state: RootExecutionState): Promise<{ session: CanonicalSession; pid: number }> {
  bounded(deadlineAt, clock, "connection acquisition");
  recordOperation(state, clock, "reserved client construction", "attempted");
  const root = factory(url, { max: 1, connect_timeout: Math.max(1, Math.ceil((deadlineAt - clock()) / 1000)) });
  recordOperation(state, clock, "reserved client construction", "acknowledged");
  const pendingReserve = root.reserve();
  void pendingReserve.catch(() => undefined);
  let reserveTimer: ReturnType<typeof setTimeout> | undefined;
  let reserved;
  try {
    reserved = await Promise.race([
      pendingReserve,
      new Promise<never>((_, reject) => { reserveTimer = setTimeout(() => reject(new Error("reserve timeout")), Math.max(1, deadlineAt - clock())); }),
    ]);
    bounded(deadlineAt, clock, "reserved session acquisition acknowledgement");
    recordOperation(state, clock, "reserved handle acquisition", "acknowledged");
  } catch (error) {
    const shutdownMs = Math.max(0, Math.floor(cleanupDeadlineAt - clock()));
    if (shutdownMs < ORIGINAL_SHUTDOWN_RESERVE_MS) fail("acquisition failure left no original shutdown reserve");
    const shutdown = root.end({ timeout: Math.max(1, Math.floor(shutdownMs / 1000)) });
    void shutdown.catch(() => undefined);
    if (shutdownMs > 0) await boundedAwait(shutdown, cleanupDeadlineAt, clock, "failed acquisition shutdown");
    throw error;
  } finally { if (reserveTimer) clearTimeout(reserveTimer); }
  let closed = false;
  let discardPromise: Promise<void> | null = null;
  let current: CancelableQuery | null = null;
  const endPromise = () => {
    if (!discardPromise) {
      discardPromise = (async () => {
        closed = true;
        await reserved.release();
        const shutdownMs = Math.max(0, Math.floor(cleanupDeadlineAt - clock()));
        if (shutdownMs < ORIGINAL_SHUTDOWN_RESERVE_MS) throw new Error("original cleanup deadline expired before client shutdown reserve");
        await root.end({ timeout: Math.max(1, Math.floor(shutdownMs / 1000)) });
      })();
      void discardPromise.catch(() => undefined);
    }
    return discardPromise;
  };
  const session: CanonicalSession = {
    query(sql, parameters = []) {
      if (closed) throw new Error("root attestor session is closed");
      const pending = reserved.unsafe(sql, parameters);
      current = pending;
      void pending.finally(() => { if (current === pending) current = null; }).catch(() => undefined);
      return pending;
    },
    release: endPromise,
    discard: endPromise,
    cancelCurrent() { current?.cancel?.(); },
  };
  const pidRows = await boundedDispatch(session, BACKEND_PID_SQL, [], deadlineAt, cleanupDeadlineAt, clock, "initial backend PID query", state);
  const pid = Number(pidRows[0]?.pid);
  if (!Number.isSafeInteger(pid) || pid < 1) { await session.discard(); fail("backend PID is invalid"); }
  return { session, pid };
}

export async function runRootReadOnlyAttestation(input: {
  grant: WholefileRootGrant;
  connectionString: string;
  factory: RootAttestorSessionFactory;
  clock?: () => number;
  now?: () => number;
  entryStartedAt?: number;
  requireSocketUse?: boolean;
  onSnapshot?: (snapshot: RootSnapshot) => Promise<void>;
}): Promise<{ status: "observed-unreviewed"; metadataAdmission: false; rootRatified: false; pid: number; snapshot: RootSnapshot; state: RootExecutionState }> {
  const clock = input.clock ?? (() => performance.now());
  const wallNow = input.now ?? (() => Date.now());
  const grant = validateRootAttestorGrant(input.grant, { now: wallNow() });
  const workStart = input.entryStartedAt ?? clock();
  const grantWorkRemaining = Math.max(0, exactIso(grant.expiresAt, "expiresAt") - wallNow());
  const grantCleanupRemaining = Math.max(0, exactIso(grant.cleanupExpiresAt, "cleanupExpiresAt") - wallNow());
  if (grantWorkRemaining <= 0 || grantCleanupRemaining <= 0) fail("grant expired before source preflight/connection");
  const workDeadlineAt = Math.min(workStart + grant.budgets.overallMs, clock() + grantWorkRemaining);
  const captureDeadlineAt = Math.min(workDeadlineAt, workStart + input.grant.budgets.captureMs);
  const cleanupDeadlineAt = Math.min(workDeadlineAt + grant.budgets.cleanupMs, clock() + grantCleanupRemaining);
  if (!rootAttestorIsLoopbackSelector(input.connectionString, grant.target.databaseName)) fail("connection selector must be the exact fixed localhost endpoint");
  if (grant.target.host !== WHOLEFILE_TARGET_PROFILE.clientHost || grant.target.port !== WHOLEFILE_TARGET_PROFILE.clientPort) fail("grant cannot change the connection endpoint");
  const snapshotHolder = { value: null as RootSnapshot | null };
  let session: CanonicalSession | null = null;
  let pid = 0;
  let queryCount = { value: 0 };
  const tableCountQueries = new Set<string>();
  const state: RootExecutionState = {
    operations: [], transactionBeginAttempted: false, transactionBeginAcknowledged: false,
    rollbackAttempted: false, rollbackAcknowledged: false, sessionShutdownAttempted: false,
    sessionShutdownAcknowledged: false, lastQuerySettled: true, cancellationAttempted: false, networkGuard: null,
  };
  let rollbackAck = false;
  let closeAck = false;
  const guard = installWholefileEgressGuard();
  try {
    const acquired = await acquireOwnedSession(input.factory, input.connectionString, Math.min(workDeadlineAt, clock() + grant.budgets.connectMs), cleanupDeadlineAt, clock, state);
    session = acquired.session;
    pid = acquired.pid;
    const query = createBoundQuery(session, { deadlineAt: workDeadlineAt, captureDeadlineAt, cleanupDeadlineAt, clock, queryCount, tableCountQueries, state });
    bounded(Math.min(workDeadlineAt, captureDeadlineAt), clock, "read-only begin");
    await boundedDispatch(session, READ_ONLY_BOUNDARY_SQL, [], Math.min(workDeadlineAt, captureDeadlineAt), cleanupDeadlineAt, clock, "read-only BEGIN", state);
    state.transactionBeginAcknowledged = true;
    await boundedDispatch(session, LOCAL_TIMEOUT_SQL, [`${grant.budgets.statementMs}ms`, `${grant.budgets.lockMs}ms`], Math.min(workDeadlineAt, captureDeadlineAt), cleanupDeadlineAt, clock, "transaction-local timeouts", state);
    const snapshot = await captureRootSnapshot(query, grant, captureDeadlineAt, clock, tableCountQueries);
    snapshotHolder.value = snapshot;
    if (input.onSnapshot) await input.onSnapshot(snapshot);
    bounded(cleanupDeadlineAt, clock, "read-only rollback");
    await boundedDispatch(session, ROLLBACK_SQL, [], cleanupDeadlineAt, cleanupDeadlineAt, clock, "read-only ROLLBACK", state);
    rollbackAck = true;
    state.rollbackAcknowledged = true;
    const pidAfter = Number((await boundedDispatch(session, BACKEND_PID_SQL, [], cleanupDeadlineAt, cleanupDeadlineAt, clock, "post-rollback PID query"))[0]?.pid);
    if (pidAfter !== pid) fail("backend PID changed during root capture");
    bounded(cleanupDeadlineAt, clock, "reserved session close");
    await closeOwnedSession(session, state, cleanupDeadlineAt, clock, "original session shutdown");
    closeAck = true;
  } catch (error) {
    if (session && !closeAck) {
      try {
        if (!rollbackAck && state.transactionBeginAttempted && state.lastQuerySettled) {
          await boundedDispatch(session, ROLLBACK_SQL, [], cleanupDeadlineAt, cleanupDeadlineAt, clock, "cleanup ROLLBACK", state);
          rollbackAck = true;
          state.rollbackAcknowledged = true;
        }
      } catch { /* preserve uncertain rollback as HOLD */ }
      try {
        if (!state.sessionShutdownAttempted) await closeOwnedSession(session, state, cleanupDeadlineAt, clock, "cleanup original session shutdown");
        closeAck = state.sessionShutdownAcknowledged;
      } catch { /* preserve uncertain shutdown as HOLD */ }
    }
    state.networkGuard = { targetConnectCalls: guard.targetConnectCalls(), socketAttempts: guard.socketAttempts(), fetchAttempts: guard.fetchAttempts() };
    throw new RootAttestorExecutionError(error instanceof Error ? error.message : "root attestation failed", state, { cause: error });
  } finally {
    state.networkGuard ??= { targetConnectCalls: guard.targetConnectCalls(), socketAttempts: guard.socketAttempts(), fetchAttempts: guard.fetchAttempts() };
    guard.restore();
  }
  if (!rollbackAck || !closeAck || !snapshotHolder.value || !state.transactionBeginAcknowledged || state.networkGuard.fetchAttempts !== 0 ||
      (input.requireSocketUse && (state.networkGuard.socketAttempts === 0 || state.networkGuard.socketAttempts !== state.networkGuard.targetConnectCalls)))
    throw new RootAttestorExecutionError("read-only boundary, network guard, or original session shutdown was not acknowledged", state);
  return { status: "observed-unreviewed", metadataAdmission: false, rootRatified: false, pid, snapshot: snapshotHolder.value, state };
}

export function rootBaselineForArtifact(snapshot: RootSnapshot): RootBaseline {
  return { ...snapshot.hashes };
}

export function rootAttestorSourcePinRows(): readonly ShaPath[] {
  return ROOT_ATTESTOR_DEPENDENCY_PINS;
}

export function rootAttestorStableJson(value: unknown): string { return stableJson(value); }

export function rootAttestorIsLoopbackSelector(url: string, databaseName: string): boolean {
  return url === `postgres://slowlane_test@127.0.0.1:55432/${databaseName}`;
}

export function rootAttestorAbsoluteArtifactPath(root: string, runId: string, name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(runId) || !/^[a-z0-9][a-z0-9.-]{0,63}\.json$/.test(name)) fail("artifact name/run id invalid");
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, runId, name);
  if (!within(resolvedRoot, target)) fail("artifact path escapes the private root");
  return target;
}

export function writeRootAttestorArtifactOnce(path: string, value: unknown): string {
  const parent = dirname(path);
  const parentStat = lstatSync(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || (parentStat.mode & 0o777) !== 0o700) fail("private artifact directory must be a nonsymlink 0700 directory");
  const bytes = `${stableJson(value)}\n`;
  const fd = openSync(path, "wx", 0o600);
  try { writeFileSync(fd, bytes, { encoding: "utf8" }); fsyncSync(fd); } finally { closeSync(fd); }
  if ((lstatSync(path).mode & 0o777) !== 0o600) fail("artifact mode must be 0600");
  return hash(bytes);
}

function ensurePrivateRunDirectory(outputRoot: string, runId: string, repoRoot: string): string {
  const expectedRoot = resolve(repoRoot, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestations");
  if (resolve(outputRoot) !== expectedRoot) fail("outputRoot is not the dedicated attestor evidence root");
  const rootRelative = relative(resolve(repoRoot), expectedRoot);
  if (rootRelative.startsWith("..") || rootRelative.includes(`..${sep}`)) fail("attestor evidence root escapes checkout");
  assertNoSymlinkPath(repoRoot);
  let ancestor = resolve(repoRoot);
  for (const component of rootRelative.split(sep)) {
    ancestor = resolve(ancestor, component);
    if (existsSync(ancestor)) assertNoSymlinkPath(ancestor);
  }
  mkdirSync(expectedRoot, { recursive: true, mode: 0o700 });
  const rootStat = lstatSync(expectedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (rootStat.mode & 0o777) !== 0o700) fail("evidence root must be nonsymlink mode 0700");
  const runDirectory = resolve(expectedRoot, runId);
  if (!within(expectedRoot, runDirectory)) fail("run evidence directory escapes root");
  mkdirSync(runDirectory, { recursive: false, mode: 0o700 });
  const runStat = lstatSync(runDirectory);
  if (!runStat.isDirectory() || runStat.isSymbolicLink() || (runStat.mode & 0o777) !== 0o700) fail("run evidence directory must be a new nonsymlink mode 0700 directory");
  if (realpathSync(runDirectory) !== runDirectory) fail("run evidence directory is not physically rooted at its granted path");
  return runDirectory;
}

function verifyReceiptFiles(grant: WholefileRootGrant, deadlineAt: number, clock: () => number): Array<{ label: string; path: string; sha256: string; bytes: number }> {
  const references = [
    ["host", grant.receipts.host], ["identity", grant.receipts.identity], ["stageB", grant.receipts.stageB],
    ["construction", grant.receipts.construction], ["trial", grant.receipts.trial], ["preparation", grant.receipts.preparation],
  ] as const;
  const verified: Array<{ label: string; path: string; sha256: string; bytes: number }> = [];
  for (const [label, reference] of references) {
    if (!reference) continue;
    bounded(deadlineAt, clock, `${label} receipt validation`);
    assertNoSymlinkPath(reference.path);
    const stat = lstatSync(reference.path);
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) fail(`${label} receipt must be a private nonsymlink regular file`);
    const bytes = readFileSync(reference.path);
    const digest = hash(bytes);
    if (digest !== reference.sha256) fail(`${label} receipt bytes do not match their root-granted digest`);
    verified.push({ label, path: realpathSync(reference.path), sha256: digest, bytes: bytes.byteLength });
  }
  return verified;
}

function persistSnapshotArtifacts(runDirectory: string, snapshot: RootSnapshot): Array<{ path: string; sha256: string; bytes: number }> {
  const records: Array<{ path: string; sha256: string; bytes: number }> = [];
  const write = (name: string, value: unknown) => {
    const path = join(runDirectory, name);
    const digest = writeRootAttestorArtifactOnce(path, value);
    records.push({ path: name, sha256: digest, bytes: readFileSync(path).byteLength });
  };
  write("identity.json", snapshot.profile);
  write("catalog.json", snapshot.catalog);
  write("supplemental.json", snapshot.supplemental);
  write("relationships.json", snapshot.relationships);
  write("original-ledger.json", snapshot.originalLedger);
  write("installation-ledger.json", snapshot.installationLedger);
  write("table-row-coverage.json", { tables: snapshot.tables, rowCounts: snapshot.rowCounts });
  write("sequence-coverage.json", { sequences: snapshot.sequences, defaults: snapshot.sequenceDefaults });
  write("hashes.json", snapshot.hashes);
  return records;
}

export function rootAttestorBuildIndex(artifactRows: Array<{ path: string; sha256: string; bytes: number }>, terminal: { path: string; sha256: string; bytes: number }): Record<string, unknown> {
  const all = [...artifactRows, terminal];
  const names = all.map((row) => row.path);
  if (new Set(names).size !== names.length || names.includes("index.json")) fail("evidence artifact paths must be unique and index cannot self-hash");
  return { protocol: 1, artifacts: all, terminalSha256: terminal.sha256 };
}

export function rootAttestorProfileSqlForTests(): Readonly<typeof PROFILE_SQL> { return PROFILE_SQL; }

export function rootAttestorHashForTests(value: unknown): string { return hashSemantic(value); }

export function rootAttestorIsSafeControlSql(sql: string): boolean {
  return [READ_ONLY_BOUNDARY_SQL, LOCAL_TIMEOUT_SQL, BACKEND_PID_SQL, ROLLBACK_SQL].some((candidate) => queryHash(candidate) === queryHash(sql)) && ALLOWED_QUERY_HASHES.has(queryHash(sql));
}

export function rootAttestorProgramIsExplicit(argv: string[]): boolean {
  return argv.length === 5 && argv[2] === "attest-readonly";
}

function verifyInstalledPackage(requireFromWeb: NodeRequire, packageName: string, expectedVersion: string): void {
  let cursor = dirname(realpathSync(requireFromWeb.resolve(packageName)));
  for (let depth = 0; depth < 12; depth += 1) {
    const manifestPath = join(cursor, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: unknown; version?: unknown };
      if (manifest.name === packageName) {
        if (manifest.version !== expectedVersion) fail(`loaded package ${packageName} is not the pinned version`);
        return;
      }
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  fail(`loaded package ${packageName} has no verifiable owning package manifest`);
}

function verifyPinnedPnpm(): void {
  const pnpm = "/workspace/slowlane-toolchain/node_modules/.bin/pnpm";
  const remaining = 2_000;
  const result = spawnSync(pnpm, ["--version"], { encoding: "utf8", timeout: remaining, maxBuffer: 1024 });
  if (result.status !== 0 || result.stdout.trim() !== PINNED_RUNTIME.pnpmVersion)
    fail("pnpm tool version differs from the pinned managed toolchain");
}

async function main(): Promise<void> {
  if (!rootAttestorProgramIsExplicit(process.argv)) fail("explicit attest-readonly mode is required");
  const [grantPath, connectionString] = process.argv.slice(3);
  if (!grantPath || !connectionString) fail("grant path and fixed local connection URL are required");
  const entryStartedAt = performance.now();
  const bytes = readFileSync(grantPath);
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString("utf8")); } catch { fail("grant JSON is malformed"); }
  const grant = validateRootAttestorGrant(parsed);
  const repoRoot = resolve(dirname(grantPath), "../../../..");
  const expectedGrantDirectory = resolve(repoRoot, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestor-grants");
  assertNoSymlinkPath(grantPath);
  if (resolve(dirname(grantPath)) !== expectedGrantDirectory || (lstatSync(grantPath).mode & 0o777) !== 0o600)
    fail("root grant must be a private 0600 file in the dedicated attestor grant directory");
  if (bytes.toString("utf8") !== `${stableJson(grant)}\n`) fail("root grant bytes are not the exact stable write-once serialization");
  if (basename(grantPath) !== `${grant.runId}.json`) fail("grant filename does not match run id");
  const webRoot = resolve(repoRoot, "apps/web");
  const source = await observeRootAttestorSource({ repoRoot, expectedCommit: grant.sourceCommit, deadlineAt: entryStartedAt + grant.budgets.overallMs });
  if (source.treeSha256 !== grant.sourceTreeSha256 || source.queryInventorySha256 !== grant.queryInventorySha256 ||
      stableJson(source.sourceFiles) !== stableJson(grant.sourceFiles) || stableJson(source.source897Files) !== stableJson(grant.source897Files) ||
      stableJson(source.dependencyFiles) !== stableJson(grant.dependencyFiles))
    fail("source/query/dependency inventory does not match the root grant");
  const verifiedReceipts = verifyReceiptFiles(grant, entryStartedAt + grant.budgets.overallMs, () => performance.now());
  const forbiddenEnvironmentKeys = new Set(["DATABASE_URL", "DATABASE_URL_UNPOOLED", "NEON_BRANCH", "PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGPASSWORD", "PGSERVICE", "PGOPTIONS"]);
  if (Object.keys(process.env).some((name) => forbiddenEnvironmentKeys.has(name))) fail("inherited database/provider environment is present; explicit root attestation is unavailable");
  if (process.version !== `v${PINNED_RUNTIME.nodeVersion}`) fail("Node runtime version differs from the pinned toolchain");
  verifyPinnedPnpm();
  const runDirectory = ensurePrivateRunDirectory(grant.outputRoot, grant.runId, repoRoot);
  const artifactRows: Array<{ path: string; sha256: string; bytes: number }> = [];
  const write = (name: string, value: unknown) => {
    const path = join(runDirectory, name);
    const digest = writeRootAttestorArtifactOnce(path, value);
    artifactRows.push({ path: name, sha256: digest, bytes: readFileSync(path).byteLength });
  };
  write("inputs.json", { grantSha256: hash(bytes), grant, verifiedReceipts, source });
  const req = createRequire(join(webRoot, "package.json"));
  verifyInstalledPackage(req, "postgres", PINNED_RUNTIME.postgresVersion);
  verifyInstalledPackage(req, "drizzle-kit", PINNED_RUNTIME.drizzleKitVersion);
  verifyInstalledPackage(req, "drizzle-orm", PINNED_RUNTIME.drizzleOrmVersion);
  const postgresModule = req("postgres") as unknown as RootAttestorSessionFactory;
  let output: Awaited<ReturnType<typeof runRootReadOnlyAttestation>>;
  try {
    output = await runRootReadOnlyAttestation({
      grant, connectionString, factory: postgresModule, entryStartedAt,
      onSnapshot: async (snapshot) => { artifactRows.push(...persistSnapshotArtifacts(runDirectory, snapshot)); },
    });
  } catch (error) {
    try {
      write("failure.json", {
        status: "HOLD",
        error: error instanceof Error ? error.message : "unknown failure",
        executionState: error instanceof RootAttestorExecutionError ? error.state : null,
        artifactRows,
      });
    } catch { /* terminal artifact failure remains surfaced by the original exception */ }
    throw error;
  }
  const terminal = {
    status: output.status,
    metadataAdmission: false,
    rootRatified: false,
    checkpoint: grant.checkpoint,
    target: grant.target,
    backendPid: output.pid,
    rollbackAttempted: output.state.rollbackAttempted,
    rollbackAcknowledged: output.state.rollbackAcknowledged,
    originalSessionShutdownAttempted: output.state.sessionShutdownAttempted,
    originalSessionShutdownAcknowledged: output.state.sessionShutdownAcknowledged,
    operationTranscript: output.state.operations,
    networkGuard: output.state.networkGuard,
    hashes: output.snapshot.hashes,
    artifacts: [...artifactRows],
    indexPath: "index.json",
  };
  const terminalPath = join(runDirectory, "terminal.json");
  const terminalSha256 = writeRootAttestorArtifactOnce(terminalPath, terminal);
  const terminalRow = { path: "terminal.json", sha256: terminalSha256, bytes: readFileSync(terminalPath).byteLength };
  artifactRows.push(terminalRow);
  const index = rootAttestorBuildIndex(artifactRows.slice(0, -1), terminalRow);
  const indexPath = join(runDirectory, "index.json");
  const indexSha256 = writeRootAttestorArtifactOnce(indexPath, index);
  if (hash(readFileSync(terminalPath)) !== terminalSha256 || hash(readFileSync(indexPath)) !== indexSha256) fail("persisted terminal/index bytes failed their own digest checks");
  process.stdout.write(`${stableJson({ status: output.status, hashes: output.snapshot.hashes, rollbackAcknowledged: output.state.rollbackAcknowledged, originalSessionShutdownAcknowledged: output.state.sessionShutdownAcknowledged, metadataAdmission: false, rootRatified: false, terminalSha256, indexSha256 })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : "root attestor failed"}\n`); process.exitCode = 1; });
}
