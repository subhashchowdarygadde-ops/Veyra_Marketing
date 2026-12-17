import type { ReactNode } from "react";

/** Frame for pages that contacts see (hosted form, confirmation, preferences): the brand, not VEYRA. */
export function PublicCard({
  brand,
  title,
  children,
}: {
  brand?: string | null;
  title?: string | null;
  children: ReactNode;
}) {
  return (
    <main className="auth-page">
      <div className="auth-card public-card">
        {brand && <div className="brand">{brand}</div>}
        {title && <h1>{title}</h1>}
        {children}
      </div>
    </main>
  );
}
