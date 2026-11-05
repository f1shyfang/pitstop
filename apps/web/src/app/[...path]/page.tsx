import { Suspense } from "react";
import Pitstop from "@/components/fastlane/app";

export default function Page() {
  return (
    <Suspense fallback={<div className="route-loading">Loading Pitstop…</div>}>
      <Pitstop />
    </Suspense>
  );
}
