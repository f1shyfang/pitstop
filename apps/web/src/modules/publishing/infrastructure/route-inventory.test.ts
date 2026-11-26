import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getSortedRoutes } from "next/dist/shared/lib/router/utils/sorted-routes";
import { describe, expect, it } from "vitest";

const publishingRoutesRoot = fileURLToPath(
  new URL("../../../app/api/publishing", import.meta.url),
);

async function routeFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const children = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return routeFiles(path);
      return entry.name === "route.ts" ? [path] : [];
    }),
  );
  return children.flat();
}

describe("Publishing App Router inventory", () => {
  it("sorts the actual route files with Next's dynamic-segment collision rules", async () => {
    const files = await routeFiles(publishingRoutesRoot);
    const routes = files.map((file) => {
      const segments = relative(publishingRoutesRoot, file)
        .split(sep)
        .slice(0, -1);
      return `/api/publishing/${segments.join("/")}`;
    });
    const sorted = getSortedRoutes(routes);

    expect(sorted).toContain("/api/publishing/oauth/[workspaceId]/[flowId]");
    expect(sorted).toContain(
      "/api/publishing/oauth/[workspaceId]/[flowId]/resume",
    );
    expect(sorted).toContain(
      "/api/publishing/oauth/[workspaceId]/[flowId]/cancel",
    );
    expect(sorted).toContain(
      "/api/publishing/workspaces/[workspaceId]/connection-flows",
    );
    expect(sorted).toContain(
      "/api/publishing/workspaces/[workspaceId]/connection-capacity",
    );
    expect(sorted).toContain(
      "/api/publishing/workspaces/[workspaceId]/drafts/[draftId]",
    );
    expect(sorted).toContain(
      "/api/publishing/workspaces/[workspaceId]/placements/reschedule/review",
    );
    for (const action of ["delivery", "recheck", "resume"])
      expect(sorted).toContain(
        `/api/publishing/workspaces/[workspaceId]/placements/[placementId]/${action}`,
      );
    for (const provider of ["tiktok", "instagram", "youtube", "linkedin"]) {
      expect(sorted).toContain(
        `/api/publishing/connections/${provider}/callback`,
      );
    }
    expect(
      sorted.some((route) =>
        /^\/api\/publishing\/oauth\/\[workspaceId\]\/\[provider\]\/callback$/.test(
          route,
        ),
      ),
    ).toBe(false);
  });

  it("keeps draft detail GET alongside the existing PATCH route", async () => {
    const route = await readFile(
      fileURLToPath(
        new URL(
          "../../../app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route.ts",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    expect(route).toMatch(/export const GET\s*=/);
    expect(route).toMatch(/export const PATCH\s*=/);
  });
});
