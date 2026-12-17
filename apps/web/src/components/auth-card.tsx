import type { ReactNode } from "react";

export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-page">
      <div className="auth-card">
        <div className="brand">VEYRA Marketing</div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}
