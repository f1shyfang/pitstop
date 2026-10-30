import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import DatasetWorkspace from "@/components/datasets/workspace";

export default async function DatasetPage() {
  if (!(await auth()).userId) redirect("/sign-in");
  return <DatasetWorkspace />;
}
