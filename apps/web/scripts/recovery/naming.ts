export function migrationTagParts(filename: string): {
  tag: string;
  suffix: string;
  index: number;
} {
  const match = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(filename);
  if (!match)
    throw new Error(`Canonical migration filename is malformed: ${filename}`);
  return {
    tag: `${match[1]}_${match[2]}`,
    suffix: match[2],
    index: Number(match[1]),
  };
}
