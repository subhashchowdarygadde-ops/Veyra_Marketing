import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Lint rules double as architecture checks (docs/architecture/ARCHITECTURE.md §4, ADR-0011):
 * - a module imports another module only through its index.ts;
 * - nothing imports VEYRA Sales (or any other VEYRA app) code;
 * - AWS regions are configuration, never literals in application code.
 * Table ownership and import cycles are checked by scripts/check-boundaries.mjs.
 */
const REGION_LITERAL =
  "Literal[value=/^(af|ap|ca|eu|il|me|mx|sa|us)-(central|north|south|east|west|northeast|southeast|northwest|southwest)-[1-9]$/]";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/coverage/**", "**/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.node } } },
  { files: ["apps/web/src/**/*.{ts,tsx}"], languageOptions: { globals: { ...globals.browser } } },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@veyra-sales/*", "@veyra-desk/*", "**/veyra-sales/**", "**/veyra-desk/**"],
              message:
                "VEYRA Marketing must stay independently deployable: no imports from other VEYRA apps.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/**/src/**/*.ts", "apps/**/src/**/*.tsx", "packages/**/src/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: REGION_LITERAL,
          message: "AWS regions come from configuration (CELL_ID / AWS_REGION), never from code (ADR-0011).",
        },
      ],
    },
  },
  {
    files: ["**/test/**/*.ts", "**/tests/**/*.ts", "apps/api/load/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off", "no-restricted-syntax": "off" },
  },
  {
    files: ["apps/api/src/modules/*/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../../*/domain/*",
                "../../*/infrastructure/*",
                "../../*/application/*",
                "../../*/presentation/*",
              ],
              message: "Import other modules via their index.ts public API.",
            },
            {
              group: ["@veyra-sales/*", "@veyra-desk/*", "**/veyra-sales/**", "**/veyra-desk/**"],
              message:
                "VEYRA Marketing must stay independently deployable: no imports from other VEYRA apps.",
            },
          ],
        },
      ],
    },
  },
);
