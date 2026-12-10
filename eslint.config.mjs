// Lint for `pnpm lint` (part of `pnpm check`): typescript-eslint's recommended type-checked
// rules on the TypeScript `tsconfig.json` covers, its recommended untyped rules on the rest.
// The renderer draws without React, so there is no react-hooks plugin.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "release/**",
      "node_modules/**",
      // The template each prototype starts from: its own package, with Vite and React
      // installed only in a prototype's folder, never here.
      "src/prototype-template/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Each fired more than 20 times on the code lint arrived to (#102), mostly in fakes and
      // stand-ins that keep a real interface's async shape or read untyped JSON.
      // Turning them back on is #103.
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
    },
  },
  {
    files: ["**/*.{js,mjs,mts}"],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // The mic's AudioWorklet runs in the renderer's audio thread.
    files: ["src/renderer/mic-worklet.js"],
    languageOptions: { globals: { ...globals.audioWorklet } },
  },
  {
    files: [".claude/skills/**/*.mjs"],
    languageOptions: { globals: { ...globals.browser } },
  },
);
