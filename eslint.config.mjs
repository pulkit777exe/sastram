import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import jsxA11y from 'eslint-plugin-jsx-a11y';

// eslint-config-next already registers its own jsx-a11y plugin instance (ESM/CJS
// copies differ by identity, so ESLint rejects a second registration). Strip its
// jsx-a11y plugin + 6 warn rules and register ours once with the full recommended set.
const nextVitalsNoA11y = nextVitals.map((entry) => {
  if (!entry.plugins?.['jsx-a11y']) return entry;
  const { 'jsx-a11y': _stripped, ...plugins } = entry.plugins;
  const rules = Object.fromEntries(
    Object.entries(entry.rules ?? {}).filter(([key]) => !key.startsWith('jsx-a11y/'))
  );
  return { ...entry, plugins, rules };
});

const eslintConfig = defineConfig([
  ...nextVitalsNoA11y,
  ...nextTs,
  {
    files: ['**/*.{js,jsx,mjs,ts,tsx,mts,cts}'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      // Preserve eslint-config-next's alt-text semantics (Next <Image>), escalated to error.
      'jsx-a11y/alt-text': ['error', { elements: ['img'], img: ['Image'] }],
      // Recommended-off rules measured at 0-7 violations and fixed at the call sites:
      // catches placeholder-only inputs (control-has-associated-label) next's 6 warn rules missed.
      'jsx-a11y/anchor-ambiguous-text': 'error',
      'jsx-a11y/control-has-associated-label': 'error',
      'jsx-a11y/no-aria-hidden-on-focusable': 'error',
      'jsx-a11y/lang': 'error',
      // Deprecated alias of label-has-associated-control (assert: htmlFor only); keep off to avoid double-reporting.
      'jsx-a11y/label-has-for': 'off',
      // Opinionated, not bug-class: 21 hits are Radix/shadcn role patterns (dialog, status, listbox);
      // swapping to native tags is a redesign, tracked as follow-up debt.
      'jsx-a11y/prefer-tag-over-role': 'warn',
      // React onChange on <select> is the correct immediate-selection pattern; onBlur advice does not apply.
      'jsx-a11y/no-onchange': 'warn',
      // jsx-a11y has no button-has-type rule; react's catches native <button> only (custom <Button> defaults type="button" itself).
      'react/button-has-type': 'error',
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'react-hooks/set-state-in-effect': 'off',
    },
  },

  {
    files: ['modules/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/components/*', '@/hooks/*'],
              message: 'Domain modules must not import UI-layer components or hooks.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['components/**/*.{ts,tsx}', 'hooks/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/modules/*/repository', '@/modules/*/threads-*/**'],
              message:
                'Presentation layers must consume module actions/services, not direct repositories.',
            },
            {
              group: ['@/lib/infrastructure/*'],
              message: 'Presentation layers must not import infrastructure directly.',
            },
          ],
        },
      ],
    },
  },
  {
    // App layer (routes + pages): consume module actions/services/barrels,
    // never repositories or Prisma directly. Allowlisted exceptions below.
    files: ['app/**/*.{js,jsx,mjs,ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/modules/*/repository', '@/modules/*/repository/**'],
              message:
                'App routes/pages must consume module actions/services/barrels, not direct repositories.',
            },
            {
              group: ['@/lib/infrastructure/prisma'],
              message:
                'App layer must not import Prisma directly; use module seams (allowlisted direct-fetch pages excluded).',
            },
          ],
        },
      ],
    },
  },
  {
    // Allowlist: pages that legitimately fetch directly (canvas, graph,
    // settings, banned, k/[slug], sitemap, dashboard thread pages, admin
    // moderation) + bootstrap route (owned by another wave; migrate via
    // modules/users seam when that lands).
    files: [
      'app/(protected)/dashboard/canvas/page.tsx',
      'app/(protected)/dashboard/graph/page.tsx',
      'app/(protected)/dashboard/settings/page.tsx',
      'app/(protected)/dashboard/threads/page.tsx',
      'app/(protected)/dashboard/threads/\\[slug\\]/page.tsx',
      'app/(protected)/dashboard/admin/moderation/page.tsx',
      'app/(protected)/dashboard/bookmarks/page.tsx',
      'app/banned/page.tsx',
      'app/k/\\[slug\\]/page.tsx',
      'app/sitemap.ts',
      'app/api/bootstrap/route.ts',
    ],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Transitional: existing API routes that read via Prisma directly keep
    // the repository ban (above) but may still import Prisma until migrated
    // to module seams. New routes must not import Prisma into app/**.
    files: [
      'app/api/ai/deep-research/route.ts',
      'app/api/ai/resolution-score/route.ts',
      'app/api/ai/spend/route.ts',
      'app/api/ai/thread-dna/route.ts',
      'app/api/ai/thread-summary/route.ts',
      'app/api/cron/cleanup-blobs/route.ts',
      'app/api/cron/daily-digest/route.ts',
      'app/api/cron/update-threads/route.ts',
      'app/api/health/route.ts',
      'app/api/invitations/accept/route.ts',
      'app/api/threads/\\[threadId\\]/ai-reply/route.ts',
      'app/api/threads/\\[threadId\\]/ai-reply/stream/route.ts',
      'app/api/threads/\\[threadId\\]/challenge/route.ts',
      'app/api/threads/\\[threadId\\]/fork/route.ts',
      'app/api/threads/\\[threadId\\]/fork/tree/route.ts',
      'app/api/threads/similar/route.ts',
      'app/api/user/preferences/route.ts',
      'app/api/v1/moderation/queue/route.ts',
      'app/api/v1/moderation/rules/route.ts',
      'app/api/v1/moderation/stats/route.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/modules/*/repository', '@/modules/*/repository/**'],
              message:
                'App routes/pages must consume module actions/services/barrels, not direct repositories.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['test/**/*.{mts,ts,tsx,js}'],
    rules: {
      '@typescript-eslint/no-unused-expressions': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
  ]),
]);

export default eslintConfig;
