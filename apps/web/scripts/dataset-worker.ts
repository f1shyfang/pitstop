import { setTimeout as pause } from "node:timers/promises";
import { DatasetWorker, mediaTools } from "@repo/datasets-infrastructure";
import { datasetService } from "../src/lib/dataset-composition";

const cleanupOnly = process.argv.includes("--cleanup-only");
const service = datasetService(true, { cleanupOnly });
const worker = new DatasetWorker(service, mediaTools(service.storage), {
  cleanupOnly,
});
let stopping = false;
process.on("SIGTERM", () => {
  stopping = true;
});
process.on("SIGINT", () => {
  stopping = true;
});
let lastMaintenance = 0;
while (!stopping) {
  try {
    if (!(await worker.tick())) await pause(2000);
    if (Date.now() - lastMaintenance > 3600000) {
      await worker.maintenance();
      lastMaintenance = Date.now();
    }
  } catch {
    console.error("Dataset worker could not claim work; retrying.");
    await pause(5000);
  }
}
process.exit(0);
