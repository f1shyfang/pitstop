import {
  captureFixturePartInput,
  registerFixturePartUrl,
} from "./fixture-r2-state.mjs";

/** The caller supplies the resolved ACTUAL SDK exports in its isolated alias. */
export function fixtureR2GetSignedUrl(
  actualGetSignedUrl,
  ActualUploadPartCommand,
) {
  if (
    typeof actualGetSignedUrl !== "function" ||
    typeof ActualUploadPartCommand !== "function"
  )
    throw Error("Actual SDK presigner exports required.");
  return async (client, command, options) => {
    const original =
      command instanceof ActualUploadPartCommand
        ? captureFixturePartInput(command)
        : null;
    const result = await actualGetSignedUrl(client, command, options);
    if (original) await registerFixturePartUrl(original, result);
    return result;
  };
}
