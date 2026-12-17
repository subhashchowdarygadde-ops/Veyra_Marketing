/** ISO 3166-1 alpha-2 codes; names come from the browser's Intl data in the viewer's language. */
const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );

export function countries(locale?: string): { code: string; name: string }[] {
  const names = new Intl.DisplayNames(locale ? [locale] : undefined, { type: "region" });
  return COUNTRY_CODES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
}

export function currencies(locale?: string): { code: string; name: string }[] {
  const names = new Intl.DisplayNames(locale ? [locale] : undefined, { type: "currency" });
  return Intl.supportedValuesOf("currency").map((code) => ({
    code,
    name: `${code} · ${names.of(code) ?? code}`,
  }));
}

/**
 * Some browsers list legacy IANA names (Asia/Calcutta); people look for the current ones
 * (Asia/Kolkata). Both are valid IANA identifiers and the API accepts either.
 */
const CURRENT_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Godthab": "America/Nuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};

export function timeZones(): string[] {
  const zones = new Set(Intl.supportedValuesOf("timeZone").map((z) => CURRENT_NAMES[z] ?? z));
  zones.add(Intl.DateTimeFormat().resolvedOptions().timeZone);
  return [...zones].sort();
}

/** Suggestions from the browser; the user confirms every value (nothing defaults to one country). */
export function browserDefaults() {
  const locale = typeof navigator !== "undefined" ? navigator.language : "en";
  let region: string;
  try {
    region = new Intl.Locale(locale).maximize().region ?? "";
  } catch {
    region = "";
  }
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return { locale, country: region, timeZone: CURRENT_NAMES[zone] ?? zone };
}
