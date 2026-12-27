import "server-only";
import { execFile } from "node:child_process";
import { IdentityError } from "@/lib/api/errors";
import { pdfCandidates, pdfLimit } from "../domain/pdf-kit";

// Linux development pilot. No shell, inherited secrets, host home, application
// files, network, writable mounts or fallback to an unconfined PDF reader.
const args = [
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--new-session",
  "--die-with-parent",
  "--cap-drop",
  "ALL",
  "--clearenv",
  "--ro-bind",
  "/usr/lib",
  "/usr/lib",
  "--ro-bind",
  "/usr/lib64",
  "/usr/lib64",
  "--symlink",
  "usr/lib",
  "/lib",
  "--symlink",
  "usr/lib64",
  "/lib64",
  "--ro-bind",
  "/usr/bin/prlimit",
  "/usr/bin/prlimit",
  "--ro-bind",
  "/usr/bin/pdftotext",
  "/usr/bin/pdftotext",
  "--ro-bind",
  "/usr/share/poppler",
  "/usr/share/poppler",
  "--remount-ro",
  "/",
  "--",
  "/usr/bin/prlimit",
  "--cpu=3",
  "--as=268435456",
  "--fsize=0",
  "--core=0",
  "--nofile=64",
  "--nproc=1",
  "--",
  "/usr/bin/pdftotext",
  "-enc",
  "UTF-8",
  "-eol",
  "unix",
  "-",
  "-",
];
const unsupported = () =>
  new IdentityError(
    "VALIDATION_ERROR",
    "Use a readable PDF with labelled, selectable text.",
    422,
  );
let running = false;
export async function extractPdf(bytes: Uint8Array, signal: AbortSignal) {
  if (
    bytes.length > pdfLimit ||
    !/^%PDF-(1\.[0-7]|2\.0)[\r\n]/u.test(
      Buffer.from(bytes.subarray(0, 10)).toString("latin1"),
    ) ||
    !/%%EOF\s*$/u.test(Buffer.from(bytes.slice(-128)).toString("latin1"))
  )
    throw unsupported();
  if (running)
    throw new IdentityError(
      "RATE_LIMITED",
      "A PDF is already being reviewed.",
      429,
    );
  running = true;
  try {
    const output = await new Promise<Buffer>((resolve, reject) => {
      const worker = execFile(
        "/usr/bin/bwrap",
        args,
        {
          cwd: "/",
          env: { NODE_ENV: "development" },
          signal,
          encoding: "buffer",
          timeout: 5000,
          killSignal: "SIGKILL",
          maxBuffer: 64 * 1024,
        },
        (error, stdout, stderr) => {
          if (error || stderr.length) {
            // Never return parser diagnostics or include source bytes in errors.
            if (
              stderr.toString("utf8").startsWith("bwrap:") ||
              error?.code === "ENOENT"
            )
              reject(
                new IdentityError(
                  "PROVIDER_UNAVAILABLE",
                  "Isolated PDF processing unavailable.",
                  503,
                ),
              );
            else reject(unsupported());
            return;
          }
          resolve(stdout);
        },
      );
      // An early parser exit can close stdin before the write completes.
      worker.stdin?.on("error", () => worker.kill("SIGKILL"));
      worker.stdin?.end(bytes);
    });
    return pdfCandidates(
      new TextDecoder("utf-8", { fatal: true }).decode(output),
    );
  } catch (error) {
    if (error instanceof IdentityError) throw error;
    throw unsupported();
  } finally {
    running = false;
  }
}
