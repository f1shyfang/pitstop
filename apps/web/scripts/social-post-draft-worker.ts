import { getDb } from "@/lib/db";
import { createSocialPostJobRunner } from "@/modules/creative/social-posts/infrastructure/runner";

const runner = createSocialPostJobRunner({ db: getDb() });
await runner.runOnce();
