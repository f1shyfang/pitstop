import { Suspense } from "react";
import Slowlane from "@/components/fastlane/app";

export default function Page() {
  return (
    <Suspense fallback={<div className="route-loading">Loading Slowlane…</div>}>
      <Slowlane />
    </Suspense>
  );
}
