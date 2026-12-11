// Minimal flat ESLint config (R5-F2/W51): the recommended set only —
// this task wires the tool, it does not fix lint findings. TypeScript
// files are not linted yet (that needs typescript-eslint, a follow-up
// if Edsiel wants it); `eslint .` covers the JS config files today.
import js from '@eslint/js';

export default [
  js.configs.recommended,
  {
    ignores: ['node_modules/', '.expo/', 'dist/', 'web-build/'],
  },
];
