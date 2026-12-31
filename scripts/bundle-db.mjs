// Bundles the database commands (packages/db/scripts/*.ts) into packages/db/dist/*.mjs for
// the droplet release (ADR-028), where tsx and the TypeScript sources aren't installed.
// The migrations stay in packages/db/drizzle: setup.ts finds them at ../drizzle from dist/.
import { build } from 'esbuild';

await build({
  entryPoints: { setup: 'scripts/setup.ts', 'tenant-create': 'scripts/tenant-create.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  define: { 'process.env.KAKI_BUILD': '"production"' },
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  plugins: [
    {
      name: 'externalize-npm',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith('@kaki/') || args.path.startsWith('node:')
            ? undefined
            : { path: args.path, external: true },
        );
      },
    },
  ],
  logLevel: 'info',
});
