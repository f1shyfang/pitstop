export type Span = { start: number; end: number };
export type Box = { x: number; y: number; width: number; height: number };
export type AnnotatedPost = {
  id: string;
  platform: "linkedin" | "x";
  frameId: string;
  box: Box;
  ranges: Span[];
  text: string | null;
  readable: boolean;
};
function union(spans: Span[]) {
  const result: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start < 0 || span.end <= span.start)
      throw new Error("Invalid annotated interval");
    const last = result.at(-1);
    if (last && last.end >= span.start) last.end = Math.max(last.end, span.end);
    else result.push({ ...span });
  }
  return result;
}
export function temporalIoU(a: Span[], b: Span[]) {
  const left = union(a),
    right = union(b);
  let intersection = 0;
  for (const x of left)
    for (const y of right)
      intersection += Math.max(
        0,
        Math.min(x.end, y.end) - Math.max(x.start, y.start),
      );
  const size =
    [...left, ...right].reduce((sum, s) => sum + s.end - s.start, 0) -
    intersection;
  return size ? intersection / size : 0;
}
function boxIoU(a: Box, b: Box) {
  const intersection =
    Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return (
    intersection / (a.width * a.height + b.width * b.height - intersection || 1)
  );
}
export function editDistance(gold: string, prediction: string) {
  const a = Array.from(gold.normalize("NFC").replaceAll("\r\n", "\n")),
    b = Array.from(prediction.normalize("NFC").replaceAll("\r\n", "\n"));
  let row = b.map((_, i) => i + 1);
  row.unshift(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        next[j - 1] + 1,
        row[j] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return { errors: row[b.length], characters: a.length };
}
// Hungarian assignment maximizes total valid temporal IoU. Stable ID sorting
// makes equal-score assignments reproducible. Invalid pairs have zero weight.
export function evaluate(
  goldInput: AnnotatedPost[],
  predictionInput: AnnotatedPost[],
  onReadableBody?: (
    goldId: string,
    score: ReturnType<typeof editDistance>,
  ) => void,
) {
  // Use exact code units. Locale collation can tie distinct IDs and make
  // equal-overlap matches (and transcription scores) depend on input order.
  const byId = (a: AnnotatedPost, b: AnnotatedPost) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  const gold = [...goldInput].sort(byId),
    pred = [...predictionInput].sort(byId);
  const n = Math.max(gold.length, pred.length);
  if (n > 500)
    throw new Error("Evaluate at most 500 occurrences per recording");
  const weights = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      const a = gold[i],
        b = pred[j];
      if (
        !a ||
        !b ||
        a.platform !== b.platform ||
        a.frameId !== b.frameId ||
        boxIoU(a.box, b.box) < 0.5
      )
        return 0;
      const iou = temporalIoU(a.ranges, b.ranges);
      return iou >= 0.5 ? iou : 0;
    }),
  );
  const u = Array(n + 1).fill(0),
    v = Array(n + 1).fill(0),
    p = Array(n + 1).fill(0),
    way = Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const min = Array(n + 1).fill(Infinity),
      used = Array(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = Infinity,
        j1 = 0;
      for (let j = 1; j <= n; j++)
        if (!used[j]) {
          const cur = -weights[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < min[j]) {
            min[j] = cur;
            way[j] = j0;
          }
          if (min[j] < delta) {
            delta = min[j];
            j1 = j;
          }
        }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else min[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }
  const matches = new Map<number, number>();
  for (let j = 1; j <= n; j++)
    if (p[j] && weights[p[j] - 1][j - 1] > 0) matches.set(p[j] - 1, j - 1);
  let errors = 0,
    characters = 0;
  for (let i = 0; i < gold.length; i++)
    if (gold[i].readable && gold[i].text) {
      const matched = matches.get(i);
      const score = editDistance(
        gold[i].text ?? "",
        matched === undefined ? "" : (pred[matched].text ?? ""),
      );
      errors += score.errors;
      characters += score.characters;
      onReadableBody?.(gold[i].id, score);
    }
  return {
    truePositives: matches.size,
    falsePositives: pred.length - matches.size,
    falseNegatives: gold.length - matches.size,
    precision: pred.length ? matches.size / pred.length : null,
    recall: gold.length ? matches.size / gold.length : null,
    characterErrors: errors,
    goldCharacters: characters,
    characterAccuracy: characters ? Math.max(0, 1 - errors / characters) : null,
    unreadableGold: gold.filter((p) => !p.readable).length,
    matches: [...matches].map(([a, b]) => ({
      goldId: gold[a].id,
      predictionId: pred[b].id,
    })),
  };
}
