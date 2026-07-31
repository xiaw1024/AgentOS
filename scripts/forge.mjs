// Electron Forge 7 does not recognize Bun's user-agent and otherwise falls back
// to a subprocess-based npm probe that is unreliable in some WSL shells.
import { fileURLToPath } from 'node:url'

process.env.npm_config_user_agent = 'npm/11.0.0'
process.argv[1] = fileURLToPath(
  new URL('../node_modules/@electron-forge/cli/dist/electron-forge.js', import.meta.url),
)

await import('../node_modules/@electron-forge/cli/dist/electron-forge.js')
