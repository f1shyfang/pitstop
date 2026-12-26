import { pathToFileURL } from "node:url";

function options(args) {
  const result = { batches: 1, limit: 10 };
  const seen = new Set();
  if (args[0] === "--") args = args.slice(1);
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const raw = args[i + 1];
    if (
      !["--batches", "--limit"].includes(flag) ||
      seen.has(flag) ||
      (flag === "--limit" && raw === "1") ||
      !/^(?:[1-9]|1[0-9]|20)$/.test(raw ?? "")
    )
      throw new Error("Invalid runner arguments.");
    seen.add(flag);
    result[flag.slice(2)] = Number(raw);
  }
  return result;
}

export async function run(args, env, send = fetch) {
  let url, settings;
  const token = env.INTERNAL_JOB_TOKEN;
  try {
    settings = options(args);
    url = new URL(env.CREATIVE_RUNNER_URL);
    if (
      !/^[\x21-\x7e]{32,256}$/.test(token ?? "") ||
      url.pathname !== "/api/internal/creative/runner" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      return 2;
  } catch {
    return 2;
  }
  try {
    for (let batch = 0; batch < settings.batches; batch++) {
      const response = await send(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(135000),
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ limit: settings.limit }),
      });
      if (!response.ok) return 1;
      const { data } = await response.json();
      if (
        !Number.isSafeInteger(data?.claimed) ||
        !Number.isSafeInteger(data.completed) ||
        data.claimed < 0 ||
        data.claimed > settings.limit ||
        data.completed < 0 ||
        data.completed > data.claimed
      )
        return 1;
    }
    return 0;
  } catch {
    return 1;
  }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const status = await run(process.argv.slice(2), process.env);
  if (status === 2)
    process.stderr.write(
      "Set CREATIVE_RUNNER_URL and INTERNAL_JOB_TOKEN. Usage: creative:runner --batches 1..20 --limit 2..20\n",
    );
  if (status === 1)
    process.stderr.write("Creative runner invocation failed.\n");
  if (status === 0)
    process.stdout.write("Creative runner batches completed.\n");
  process.exitCode = status;
}
