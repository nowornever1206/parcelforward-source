// Deeper audit lint (not part of `npm run lint`): SonarJS rules (the open-source rule set behind SonarQube's
// JavaScript/TypeScript analysis) + eslint-plugin-security. Run: npm run lint:audit
import sonarjs from "eslint-plugin-sonarjs";
import security from "eslint-plugin-security";
import base from "./eslint.config.mjs";

export default [
  ...base,
  sonarjs.configs.recommended,
  security.configs.recommended,
  { ignores: [".data/**", "rea-captures/**", ".claude/**", "public/**", "node_modules/**", "**/*.py"] },
];
