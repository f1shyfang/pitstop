# Pilot provenance repair: source plan for independent review

Status: SOURCE PLAN ONLY, awaiting independent review and Root source GO. This document grants no execution, SQL, native test, target, installation or production authority. Preserve the prior `2a06` SOURCE HOLD, the `1ba24d4` disposition plan's source-only status, all failed evidence and all retained targets. The reviewed support checkpoint is `76f970975fcef9f08d4b0c6aeb2a726081e8f2d1`; subsequent wall-budget/count corrections remain a separate source review. No collector is implemented here.

This amendment resolves three contract defects: recursive terminal/index hashes, a dependency scanner that rejects required framework loaders, and an unverified nullable worker hash. Existing exact grant/source/target/invocation/predecessor/private-file/deadline rules remain. The actual tool profile is Node 24.22.1 and Vitest 4.1.12; actual executable, package, source and resolution bytes must be captured, not inferred from these version strings.

## 1. Nonrecursive terminal and evidence references

Retain the exact `Ref = {path:string, bytes:number, sha256:string}` type and strict private-file checks. The RootAcceptanceBundle remains the independently written final binding. Do not alter or extend any original bootstrap receipt or index.

For `structural-ratified`, the original bootstrap terminal remains an entry in its original bootstrap artifact index because that terminal has no forward reference to the containing index. Validate the exact original source-defined artifact roster and original final ordinal-13 catalog/ACK references. Independent complete-data images and idle-PID captures are separate exact Root-bundle Refs, with the matching predecessor grant pins; they are not retroactively inserted into that immutable index.

For `fresh-empty` and `b1-ratified`, read the terminal directly through the Root bundle's `predecessor.terminalReceipt` Ref and matching grant receipt pin, with exact run-directory containment. Exclude that terminal from its referenced evidence index. Its index may be written first and then referenced by the terminal's existing catalog binding or `artifactsIndex` field. The terminal must never be an entry in that index; neither terminal nor index may contain a forward digest of the Root bundle. Preserve full raw-byte/index/ref validation rather than weakening equality to solve recursion.

The independent `currentCapture` index also excludes its independent Root bundle and any terminal that references that index. Complete-data images and idle-PID captures stay directly bound separate Refs for both prior and current captures. Distinguish original author artifacts from later Root capture artifacts by their exact role and owning run.

Add exact `predecessor.evidenceRoster` and `currentCapture.evidenceRoster` arrays to the Root bundle:

```typescript
type EvidenceMember = { role: string; sourcePath: string; artifact: Ref };
```

Sort by role, sourcePath, artifact.path; reject duplicate roles/paths. The permitted role/path set must equal the finite roster derived from the pinned producer/collector source for that purpose. Bootstrap's existing finite original roster remains unchanged; native/fresh rosters require independent review of their actual producer/capture source. No invented filename, generic extra-artifact role, wildcard path or arbitrary unreferenced index member is admitted. Roster members classified as indexed must equal the index's complete membership; directly bound terminal/data/PID refs must have their source-defined roles and permitted exclusion. Reject all missing/excess membership and any digest cycle. Until the relevant source roster exists, validation remains HOLD.

## 2. Actual package bytes and source-bound loader evidence

Replace the claim that textual import regex traversal proves loaded closure. In particular, `.import(expr)` methods, method declarations, comments and strings are not native import expressions. Do not solve required dynamic framework loading by ignoring nonliteral imports or accepting arbitrary package entrypoints.

Extend existing `source.dependencyClosure` with these strict fields; retain existing actual root, member, link and package-manifest pins:

```typescript
packageInventories: Array<{
  packageRoot: string; name: string; version: string;
  manifest: Ref; files: FilePin[]; links: SymlinkPin[];
  inventorySha256: string;
}>;
dynamicResolvers: Array<{
  id: string; source: FilePin; callsiteSha256: string;
  kind: "node-esm" | "node-cjs" | "vitest" | "vite";
  parameterContractSha256: string;
  targets: Array<{
    importer: string; specifier: string; resolved: string;
    targetKind: "builtin" | "source-file" | "transformed";
    conditions: string[];
  }>;
}>;
```

Use packageRoot plus package name/version as identity so distinct installed versions or copies are not collapsed. Each inventory must cover every actual regular package file and symlink recursively, including binaries, JSON and loader files, without following links outside the pinned roots. Links require exact text and resolved identity; each traversed linked package has its own inventory. Compare actual directory enumeration to the declared sorted inventory; reject omitted/extra files, duplicate normalized identities and unsupported filesystem objects. Hash canonical inventory JSON omitting only `inventorySha256`. Existing complete source-manifest hashing includes these static inventories/resolver contracts.

Every resolver entry has an actual pinned source module and a reviewed exact callsite representation. Its finite parameter contract and target tuples specify actual importer, input specifier, resolved file and active conditions; no regex/wildcard target or package-version-only substitute. Sort tuples by importer/specifier/resolved/conditions and conditions lexically; reject duplicates. Unknown inputs or targets fail before their load/evaluation can execute. A collector must use actual Node/Vitest resolution; it cannot turn a guessed resolution into evidence.

Add `authority.provenance: {version:1, loaderEvidence:Ref} | null` outside `source`. This prevents a source-manifest/evidence digest cycle. The grant-purpose dispatch is exact: bootstrap requires `provenance: null`, `runner.worker.profileReceipt: null` and `sqlScope.nativeCaseRoster: null`; native B1/B2 require nonnull provenance, worker profile and native case roster, with matching native purpose in their evidence. The new `packageInventories` and `dynamicResolvers` fields require empty arrays for bootstrap and actual complete reviewed values for native. Bootstrap retains its existing exact source/dependency/tool/predecessor closure requirements; this native-only evidence contract neither invents a bootstrap worker nor claims that the earlier regex-closure HOLD is repaired for bootstrap. Any unresolved bootstrap closure defect remains HOLD pending its separate source review. `verifyLoaderEvidence` and `verifyWorkerProfile` validate this explicit null branch for bootstrap and never try to parse native-only evidence there. The native evidence body is strict:

```typescript
type LoaderEvidence = {
  version: 1; kind: "mvp-pilot-loader-evidence";
  mode: "calibration" | "live-admission";
  purpose: "mvp-pilot-native-b1" | "mvp-pilot-native-b2";
  runId: string; capturedAt: string;
  source: {commit:string; manifestSha256:string; schemaManifestSha256:string};
  node: FilePin; collector: FilePin; adapter: FilePin;
  invocation: {cwd:string; nodePath:string; nodeArgv:string[]; mainArgv:string[]};
  coverage: Array<{processRole:"launcher"|"worker"; processIdentity:string;
    from:"process-start"; through:"admission-stop"; evidence:Ref}>;
  edges: Array<{processIdentity:string; resolverId:string; importer:string;
    specifier:string; resolved:string; conditions:string[]; loaded:LoadedIdentity}>;
  unresolved: Array<{processIdentity:string; resolverId:string; input:string}>;
};
type LoadedIdentity =
  | {kind:"builtin"; specifier:string; node:FilePin}
  | {kind:"source-file"; source:FilePin}
  | {kind:"transformed"; original:FilePin; result:Ref;
      transformer:FilePin; transformContractSha256:string;
      resolverId:string; resolved:string; conditions:string[]}
  | {kind:"unsupported-virtual"; virtualId:string};
```

All keys are exact, including each discriminated `LoadedIdentity` branch; reject unknown/mixed fields. For `builtin`, require the actual runtime's known builtin, its exact normalized `node:` specifier, equality with the enclosing resolved identity, and the actual pinned Node executable; no filesystem realpath/file pin is invented for builtin bytes. For `source-file`, require the actual regular source/package file identity and its bytes under the existing exact file-pin contract. For `transformed`, `original` pins the actual original file, `result` references the exact raw transformed/evaluated bytes, and `transformer` pins the actual producing module. Its finite reviewed transform contract binds original input, result, original producing/resolution callsite and active conditions. Its resolverId/resolved/conditions must equal the enclosing edge and an exact static target of matching targetKind; verify captured result bytes at the actual pre-evaluation boundary. Generated bytes must never masquerade as an original FilePin. This amendment does not admit successful virtual modules: `unsupported-virtual` records the actual virtual ID and forces unresolved/HOLD before evaluation. A virtual module, transformed module without an original file, or unsupported transform requires a later explicit source-plan amendment, not a guessed producer/bytes mapping.

Pin edge/coverage evidence as private raw bytes. `processIdentity` is the exact observed process start identity defined in section 3, not a guessed PID. Conditions and module identities are actual observed values. A successful live-admission receipt has no unresolved entries or unsupported virtual identities and complete coverage for the actual launcher and worker. Every edge matches the static resolver contract and the appropriate pinned builtin/file/transformed representation. Static source inspection supplies reviewed branch dispositions; absence from one observed trace never proves an optional branch disabled. Any load path without a supported collector/enforcement hook remains HOLD.

The concrete mechanism for the later collector task is a pinned ESM preloader loaded at process start, before tsx/Vitest/application imports. On Node 24.22.1 it registers actual synchronous `node:module` `registerHooks` resolve/load hooks, delegates to the original next hook, records actual inputs/results/loaded bytes, and enforces finite permitted identities before returning the load. Before registration this preloader may import only Node builtins covered by the exact Node executable; no external package or unobserved earlier user preloader is permitted. Capture that bootstrap boundary through exact executable/preloader bytes, invocation order, permitted environment and registration evidence; do not falsely claim a hook observed its own earlier initialization. Each worker must preload the same collector before worker imports; do not assume propagation without observed startup evidence.

Node hooks alone do not cover Vite's transformed/in-process evaluator. A separate pinned adapter must source-inspect and instrument the actual Vitest/Vite resolver, external-import and evaluation boundaries before application evaluation, preserving original receiver, arguments, results and errors. Inspected Vitest examples include `nativeModuleRunner.BIakptoF.js`'s real dynamic import and the original module-runner paths in `cli-api.B0Pz1_R7.js`; exact installed realpaths/bytes/callsites must be resolved and reviewed rather than hardcoding a chunk-name pattern. Capture original source and actual transformed/evaluated bytes separately when the framework transforms a module. If original-method access or an evaluation path cannot be covered before it runs, stop for a narrow reviewed allocation. Do not patch installed package files or invent a successful trace.

Calibration uses its own finite, pinned no-database test/config, imports the real framework, and exercises only the reviewed loader paths. It must not import business fixture setup or construct/query a database client. Root may later separately authorize this read-only, no-DB calibration before a native grant. This document does not authorize running it. Calibration establishes collector behavior, actual framework resolution facts and process-profile examples; it does not establish completeness for unexecuted B1/B2 source or prove a future worker's identity. Actual B1/B2 source is currently unavailable, so its resolver targets/branches and native source readiness remain HOLD.

## 3. Actual Root worker profile and launcher relationship

Replace unused `runner.worker.profileReceiptSha256` with `profileReceipt: Ref | null`. Bootstrap requires null; native requires a separately Root-written private receipt. Do not allow the native null branch. Receipt body:

```typescript
type ProcessObservation = {
  pid: number; parentPid: number; bootId: string; startTicks: string;
  executable: FilePin; cwd: string; argv: string[]; execArgv: string[];
};
type WorkerProfile = {
  version:1; kind:"mvp-pilot-root-worker-profile";
  purpose:"mvp-pilot-native-b1"|"mvp-pilot-native-b2";
  runId:string; capturedAt:string;
  source:{commit:string; manifestSha256:string; schemaManifestSha256:string};
  launcher:{cwd:string; nodePath:string; nodeArgv:string[]; mainArgv:string[]};
  worker:{entrypoint:string; argv:string[]; execArgv:string[];
    poolId:number; workerId:number};
  node:FilePin; loaderEvidence:Ref; relationshipEvidence:Ref;
};
type WorkerRelationship = {
  version:1; kind:"mvp-pilot-root-launcher-worker-relationship";
  purpose:"mvp-pilot-native-b1"|"mvp-pilot-native-b2";
  runId:string; capturedAt:string;
  source:{commit:string; manifestSha256:string; schemaManifestSha256:string};
  collector:FilePin; processes:ProcessObservation[];
  launcherIdentity:string; workerIdentity:string;
  workerEnvironment:{VITEST:string; VITEST_POOL_ID:string;
    VITEST_WORKER_ID:string; NODE_ENV:string};
};
```

The process identity is the exact tuple `bootId`, positive PID and decimal kernel startTicks, encoded canonically; PID reuse denies. Root's collector uses actual process metadata and records the complete ordered ancestor chain from actual worker to the admitted launcher, including intermediate processes. Validate each parent edge and start identity against live metadata at admission; match worker entrypoint/argv/execArgv/cwd/executable/actual IDs and actual permitted environment fields. Unknown/unavailable metadata denies. Match launcher invocation values against the grant and adjacent invocation receipt, and source/tool values against their full pins. Never assume worker ID 1, infer parentage from a process name or reuse a prior calibration run's PID evidence.

There is no grant/receipt digest cycle: worker/relationship/loader evidence may bind the complete source manifest and shared exact invocation values; they must not contain a digest of the future grant, adjacent invocation receipt, Root acceptance bundle, or another evidence artifact that points back to them. Write leaf process/edge observations first, then relationship/loader evidence in an acyclic order, then worker profile, grant and adjacent invocation receipt. The Root bundle/grant supplies final external bindings.

An actual live worker profile before grant issuance needs a source-reviewed no-DB admission stop in the actual launcher/worker, before any business import/evaluation that can issue SQL. Root can inspect that still-live paused process and then write authority. Its continuation must verify the newly issued grant and unchanged process/source/tool identities before installing the actual native guard and performing work. A prior calibration is not this live stop. The exact B1/B2 gate placement and framework startup coverage must be reviewed when those sources exist; no polling, resume mechanism, timeout or scope is implicitly authorized here. If such a stop cannot be established, native authority stays unavailable rather than fabricating the profile.

## 4. Required native case roster and implementation allocation

Add strict `sqlScope.nativeCaseRoster: {source:FilePin, export:string, cases:Array<{id:string, operationId:string, sourcePath:string}>} | null`. Bootstrap requires null; native requires a nonempty lexically sorted unique case-ID set matching actual reviewed fixture declarations and existing application/probe scopes. Deriving this roster requires actual B1/B2 source and an explicitly reviewed declaration mechanism; no regex extractor or guessed case IDs are authorized. Missing source remains HOLD. Accepted B1 terminal case results must cover this independently bound roster exactly, with four strict nonnegative integer counts, no skipped/unrun/failed cases and passed count equal to roster/result length. This preserves the separately ratified strict-count correction's scope.

Minimal proposed B0 exports, subject to independent plan review:

```typescript
verifyLoaderEvidence(root: string, grant: FixtureGrant): Promise<void>;
verifyWorkerProfile(root: string, grant: FixtureGrant): Promise<void>;
assertNativeCaseRoster(ctx: VerifiedNativeContext, caseIds: readonly string[]): void;
```

These are validators, not receipt issuers or success callbacks. Existing `loadNativeContext` invokes the first two before creating the opaque token. Existing exact source/invocation checks remain; guards independently prove actual query/client/case/backend ownership. No caller may supply replacement resolver results, process success or opaque authority.

Proposed finite NEW collector allocation for a later separate Luna task, not implementation authority now:

- `apps/web/scripts/recovery/mvp-pilot-provenance-collector.mjs`: original Node startup hooks, immutable raw observations and finite load enforcement.
- `apps/web/scripts/recovery/mvp-pilot-provenance-framework-adapter.mjs`: exact source-pinned Vitest/Vite resolver/evaluator integration.
- `apps/web/scripts/recovery/mvp-pilot-provenance-calibration.test.ts`: finite no-DB calibration cases.
- `apps/web/scripts/recovery/vitest.mvp-pilot-provenance-calibration.config.ts`: isolated exact calibration invocation/configuration.

B0's existing five-file owner alone integrates strict schema/validator changes after plan review and source GO. The guard owner retains its separate two-file allocation. Additional live-admission integration in actual B1/B2 files requires their existing owners and explicit source review. Do not edit production source, dependencies, installed framework files or targets. Collector design, coverage proof, actual finite native rosters and all unresolved contracts must pass independent review before any provenance or native SOURCE PASS claim.
