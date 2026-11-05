import { InvitationAcceptance } from "@/modules/identity/client/settings";

export const metadata = {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function AcceptInvitationPage() {
  return (
    <InvitationAcceptance />
  );
}
