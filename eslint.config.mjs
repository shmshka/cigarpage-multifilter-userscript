// Lint the shipped file, not the source files.
//
// The src/ files are fragments: they share one IIFE scope and each may reference
// declarations in another file. Linting them individually reports every such
// reference as `no-undef` — measured at 198 across 59 names — and silencing that
// needs a globals list that must be updated whenever a function moves between
// files. Linting the concatenation has the same rules, one static globals list,
// and no maintenance when a file is added.
//
// The symbols allowed below are deliberately test-only: `tierUnitPrice`,
// `perStickPrice` and `cartProbeIsTrustworthy` are pure arithmetic the unit suite
// pins down, and `WRAPPER_WORDS` is a vocabulary the vitola test asserts against.
// None has a production caller. They are listed by name so a *new* unused
// function still fails.
import globals from 'globals';

const TEST_ONLY = ['tierUnitPrice', 'perStickPrice', 'cartProbeIsTrustworthy', 'WRAPPER_WORDS'];

export default [
  {
    files: ['cigarpage-filter.user.js'],
    languageOptions: {
      ecmaVersion: 2023,
      // A userscript is a classic script, not a module: managers inject it.
      sourceType: 'script',
      globals: Object.assign({}, globals.browser),
    },
    rules: {
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          varsIgnorePattern: '^(' + TEST_ONLY.join('|') + ')$',
        },
      ],
      'no-undef': 'error',
      // A userscript cannot rely on module scope, and an accidental ESM import
      // would make the file unloadable by every manager.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration',
          message: 'the shipped file must stay a classic script',
        },
      ],
    },
  },
  {
    // The dev-side files are CommonJS/ESM for Node and are linted as such.
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: Object.assign({}, globals.node),
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-undef': 'error',
    },
  },
  {
    files: ['tests/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: Object.assign({}, globals.node),
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-undef': 'error',
    },
  },
];
