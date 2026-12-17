/**
 * Global-first validation of country, locale, currency and time-zone codes (GLOBAL_READINESS.md).
 * Uses the runtime's own ISO and IANA data: no hard-coded lists, no defaults to any country.
 */
export function isCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] })
      .supportedValuesOf("currency")
      .includes(code);
  } catch {
    return true;
  }
}

export function isCountry(code: string): boolean {
  if (!/^[A-Z]{2}$/.test(code)) return false;
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
    return !!name && name !== code;
  } catch {
    return false;
  }
}

export function isLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
}

/** IANA time-zone name the runtime knows (includes legacy aliases such as Asia/Calcutta). */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
