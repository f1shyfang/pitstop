import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { WorkspaceProvider } from "@/components/providers/workspace-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Home · Slowlane",
  description:
    "Your marketing, with Relay. Strategy, content and your next move in one workspace.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <ClerkProvider>
          <WorkspaceProvider>{children}</WorkspaceProvider>
        </ClerkProvider>
      </body>
    </html>
  );
}
