/** Turns a display name into a URL slug: lowercase ASCII letters, digits and hyphens. */
export function slugify(name: string, maxLength = 48): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return base.length >= 3 ? base : `${base || "org"}-${Math.random().toString(36).slice(2, 7)}`;
}

export { isCountry, isCurrency, isLocale } from "../../../shared/geo.js";
