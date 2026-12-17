"use strict";
const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  { ignores: ["dist/**", "node_modules/**"] },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: { ecmaVersion: 2022, sourceType: "commonjs", globals: { ...globals.node } },
    rules: { "no-unused-vars": ["error", { argsIgnorePattern: "^_" }], eqeqeq: ["error", "smart"], "no-console": "off" },
  },
  // the app page and the code it shares with Node run in the browser too
  { files: ["pages/**/*.js", "lib/markdown.js", "lib/view.js", "lib/logo.js", "lib/approval.js", "lib/diff.js"], languageOptions: { sourceType: "script", globals: { ...globals.browser, ...globals.node } } },
];
