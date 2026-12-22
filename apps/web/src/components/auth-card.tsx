import Link from "next/link";
import type { ReactNode } from "react";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="brand">VEYRA Marketing</div>
        <h1>{title}</h1>
        {children}
      </div>
      <p className="small muted auth-legal">
        <Link href="/legal/terms">Terms of Service</Link> · <Link href="/legal/privacy">Privacy Policy</Link>
      </p>
    </main>
  );
}
