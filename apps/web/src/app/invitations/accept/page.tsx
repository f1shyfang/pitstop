import Link from "next/link";

export const metadata = {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function AcceptInvitationPage() {
  return (
    <main className="main-panel">
      <section className="surface section-space">
        <h1>Invitations are unavailable during the pilot</h1>
        <p>Workspace invitations are unavailable during the pilot.</p>
        <Link href="/settings/workspaces">Go to workspaces</Link>
      </section>
    </main>
  );
}
