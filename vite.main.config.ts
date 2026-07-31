import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'node24',
    sourcemap: true,
    rolldownOptions: {
      external: ['electron', /^node:/],
    },
  },
})
