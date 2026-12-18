import { Liquid } from "liquidjs";
import { ALLOWED_FILTERS, ALLOWED_TAGS, VARIABLES } from "../variables.js";

/**
 * Personalization with LiquidJS (ADR-0009). Templates are data, never code: only the tags and
 * filters in variables.ts exist in these engines, nothing reads files, only own properties of the
 * context are visible, and parsing and rendering have size and time limits. Values are HTML-escaped
 * in HTML output.
 */
const LIMITS = { parse: 200_000, renderMs: 2_000, memory: 10_000_000 };

function engine(escape: boolean): Liquid {
  const e = new Liquid({
    strictFilters: true,
    strictVariables: false,
    ownPropertyOnly: true,
    lenientIf: true,
    cache: false,
    parseLimit: LIMITS.parse,
    renderLimit: LIMITS.renderMs,
    memoryLimit: LIMITS.memory,
    ...(escape ? { outputEscape: "escape" as const } : {}),
  });
  const filters = new Set(ALLOWED_FILTERS);
  for (const name of Object.keys(e.filters)) if (!filters.has(name)) delete e.filters[name];
  const tags = new Set(ALLOWED_TAGS);
  for (const name of Object.keys(e.tags)) if (!tags.has(name)) delete e.tags[name];
  return e;
}

const html = engine(true);
const plain = engine(false);

export interface LiquidIssue {
  message: string;
}

/**
 * Checks one author string: it must parse on its own (tags balanced), and read only allowed
 * variables. `extra` adds the organization's custom fields (contact.attributes.<key>).
 */
export function checkLiquid(source: string, extra: readonly string[] = []): LiquidIssue[] {
  if (!source.includes("{{") && !source.includes("{%")) return [];
  const allowed = new Set([...VARIABLES.map((v) => v.path), ...extra]);
  try {
    html.parse(source);
  } catch (err) {
    return [{ message: `Personalization error: ${cleanMessage(err)}` }];
  }
  const issues: LiquidIssue[] = [];
  let paths: string[];
  try {
    paths = html.globalFullVariablesSync(source);
  } catch (err) {
    return [{ message: `Personalization error: ${cleanMessage(err)}` }];
  }
  for (const path of new Set(paths)) {
    const base = path.replace(/\.(size|first|last)$/, "");
    if (!allowed.has(base) && !allowed.has(path))
      issues.push({ message: `Unknown variable "${path}". Choose one from Insert variable.` });
  }
  return issues;
}

/** True when a string is exactly one link variable, such as {{ unsubscribe_url }}. */
export function isLinkVariable(source: string): boolean {
  const m = /^\{\{\s*([a-z_]+)\s*\}\}$/.exec(source.trim());
  return !!m && VARIABLES.some((v) => v.kind === "url" && v.path === m[1]);
}

export async function renderLiquid(source: string, context: object, opts: { escape: boolean }) {
  if (!source.includes("{{") && !source.includes("{%")) return source;
  return (opts.escape ? html : plain).parseAndRender(source, context);
}

function cleanMessage(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  return m.replace(/, file:[^,]*/g, "").slice(0, 300);
}
