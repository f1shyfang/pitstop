import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Home · Fastlane",
  description:
    "Your marketing, with Senna. Strategy, content and your next move in one workspace.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
