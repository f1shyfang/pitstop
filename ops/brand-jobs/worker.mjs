const jobs = [
  {
    name: "brand",
    path: "/api/internal/brand/refresh-jobs",
    body: { maxJobs: 1 },
    timeout: 25_000,
  },
  {
    name: "media",
    path: "/api/internal/creative/media-recovery",
    body: {},
    timeout: 95_000,
  },
];

async function invoke(job, token) {
  let response;
  try {
    response = await fetch(`https://slowlane.michaelfeng.me${job.path}`, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(job.timeout),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(job.body),
    });
    try {
      if (!response.ok || !response.body)
        throw new Error("Runner unavailable.");
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 16_384) throw new Error("Runner response exceeds limit.");
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const payload = JSON.parse(new TextDecoder().decode(bytes));
      const result = job.name === "brand" ? payload.data : payload;
      if (!result || !Number.isSafeInteger(result.failed) || result.failed < 0)
        throw new Error("Runner response is invalid.");
      console.info("brand-jobs", {
        runner: job.name,
        status: response.status,
        failed: result.failed,
      });
      if (result.failed > 0) throw new Error("Runner reported failed work.");
    } finally {
      if (!response.body?.locked) await response.body?.cancel();
    }
  } catch (error) {
    console.error("brand-jobs", {
      runner: job.name,
      status: response?.status ?? null,
      errorClass: ["TypeError", "TimeoutError", "AbortError", "Error"].includes(
        error?.name,
      )
        ? error.name
        : "unknown",
    });
    throw new Error("Runner invocation failed.");
  }
}

export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
  async scheduled(_event, env) {
    if (!/^[\x21-\x7e]{32,256}$/.test(env.INTERNAL_JOB_TOKEN ?? ""))
      throw new Error("Job authentication is not configured.");
    const results = await Promise.allSettled(
      jobs.map((job) => invoke(job, env.INTERNAL_JOB_TOKEN)),
    );
    if (results.some((result) => result.status === "rejected"))
      throw new Error("A Brand job invocation failed.");
  },
};
