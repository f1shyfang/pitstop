import { Suspense } from "react";
import Fastlane from "@/components/fastlane/app";

export default function Page() {
  return (
    <Suspense fallback={<div className="route-loading">Loading Fastlane…</div>}>
      <Fastlane />
    </Suspense>
  );
}
