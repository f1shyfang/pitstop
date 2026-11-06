import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import DatasetWorkspace from "@/components/datasets/workspace";

export default async function DatasetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await auth()).userId) redirect("/sign-in");
  const params = await searchParams;
  return (
    <DatasetWorkspace
      initialView={
        params.view === "relay"
          ? "relay"
          : params.view === "search"
            ? "search"
            : "library"
      }
      preferredWorkspace={
        typeof params.workspace === "string" ? params.workspace : undefined
      }
    />
  );
}
