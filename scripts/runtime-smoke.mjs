import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

const outputDirectory = await mkdtemp(path.join(tmpdir(), 'agentos-runtime-bundle-'))

try {
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      target: 'node24',
      outDir: outputDirectory,
      emptyOutDir: true,
      lib: {
        entry: path.resolve('scripts/runtime-smoke.ts'),
        formats: ['es'],
        fileName: () => 'runtime-smoke.mjs',
      },
      rolldownOptions: {
        external: [/^node:/],
      },
    },
  })
  await import(pathToFileURL(path.join(outputDirectory, 'runtime-smoke.mjs')).href)
} finally {
  await rm(outputDirectory, { recursive: true, force: true })
}
