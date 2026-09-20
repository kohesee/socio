/**
 * ESLint flat config.
 *
 * eslint-config-next 16 ships flat configs directly, so no `FlatCompat` shim is
 * needed — importing the subpath exports is both simpler and avoids the circular
 * plugin reference the compat layer trips over.
 */

import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const config = [
  ...coreWebVitals,
  ...typescript,
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "data/**",
      // Generated from the live schema; not ours to lint.
      "src/lib/supabase/database.types.ts",
    ],
  },
];

export default config;
