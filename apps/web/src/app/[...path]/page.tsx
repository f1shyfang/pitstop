import { Suspense } from "react";
import Pitstop from "@/components/fastlane/app";
import { GoalDraftScope } from "@/components/fastlane/goal-draft-scope";

export default function Page() {
  return (
    <Suspense fallback={<div className="route-loading">Loading Pitstop…</div>}>
      <GoalDraftScope>
        <Pitstop />
      </GoalDraftScope>
    </Suspense>
  );
}
