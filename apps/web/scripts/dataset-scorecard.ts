import { readFile } from "node:fs/promises";
import { datasetScorecard } from "@repo/datasets/scorecard";

try {
  const [filename] = process.argv.slice(2);
  const input = JSON.parse(await readFile(filename, "utf8"));
  console.log(JSON.stringify(datasetScorecard(input), null, 2));
} catch {
  // Parsing errors can include private source text, paths and annotation IDs.
  console.error(
    "Cannot score this local manifest. Check its path and the format in docs/dataset-acceptance.md.",
  );
  process.exitCode = 1;
}
