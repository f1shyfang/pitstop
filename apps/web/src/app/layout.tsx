import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { WorkspaceProvider } from "@/components/providers/workspace-provider";
import "./globals.css";

export const metadata: Metadata = {
  title: "Slowlane — A calmer way to market",
  description:
    "Find your next good idea, shape it into content, and keep your marketing moving with Relay.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <ClerkProvider
          signInUrl="/sign-in"
          signUpUrl="/sign-up"
          signInFallbackRedirectUrl="/home/new"
          signUpFallbackRedirectUrl="/home/new"
        >
          <WorkspaceProvider>{children}</WorkspaceProvider>
        </ClerkProvider>
      </body>
    </html>
  );
}
