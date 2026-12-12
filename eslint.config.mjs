// Minimal flat ESLint config (R5-F2/W51, R6-W10): the recommended set
// only — this task wires the tool, it does not fix lint findings.
// TypeScript files are linted via typescript-eslint `recommended`
// (not `strict`); `eslint .` covers the whole app. React Hooks rules
// are wired explicitly (rules-of-hooks + exhaustive-deps) so the
// disable comment in SplashScreen.tsx refers to a real rule.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    ignores: ['node_modules/', '.expo/', 'dist/', 'web-build/'],
  },
];
