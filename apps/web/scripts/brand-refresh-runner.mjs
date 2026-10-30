const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== "--once") {
  process.stderr.write(
    "Usage: brand:refresh-runner --once (set BRAND_REFRESH_RUNNER_URL and INTERNAL_JOB_TOKEN)\n",
  );
  process.exit(2);
}

const endpointValue = process.env.BRAND_REFRESH_RUNNER_URL;
const token = process.env.INTERNAL_JOB_TOKEN;
if (
  !endpointValue ||
  !token ||
  token.length < 32 ||
  token.length > 256 ||
  !/^[\x21-\x7e]+$/.test(token)
) {
  process.stderr.write("Brand refresh runner configuration is incomplete.\n");
  process.exit(2);
}

let endpoint;
try {
  endpoint = new URL(endpointValue);
} catch {
  process.stderr.write("BRAND_REFRESH_RUNNER_URL must be a valid URL.\n");
  process.exit(2);
}

const expectedPath = "/api/internal/brand/refresh-jobs";
const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(
  endpoint.hostname.toLowerCase(),
);
if (
  endpoint.pathname !== expectedPath ||
  endpoint.username ||
  endpoint.password ||
  endpoint.search ||
  endpoint.hash ||
  (endpoint.protocol !== "https:" &&
    !(endpoint.protocol === "http:" && localHost))
) {
  process.stderr.write(
    "Runner URL must be the HTTPS Brand refresh endpoint (HTTP is allowed only for loopback development).\n",
  );
  process.exit(2);
}

try {
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ maxJobs: 1 }),
  });
  if (!response.ok) {
    process.stderr.write(
      `Brand refresh runner returned HTTP ${response.status}.\n`,
    );
    process.exitCode = 1;
  } else {
    // Do not print response bodies, job IDs, URLs, or credentials.
    process.stdout.write("Brand refresh runner invocation completed.\n");
  }
} catch {
  process.stderr.write("Brand refresh runner invocation failed.\n");
  process.exitCode = 1;
}
