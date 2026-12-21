import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ErrorMonitoring } from "@/components/error-monitoring";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "VEYRA Marketing", template: "%s · VEYRA Marketing" },
  description: "Marketing and customer engagement for growing businesses.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" dir="ltr">
      <body>
        <ErrorMonitoring />
        {children}
      </body>
    </html>
  );
}
