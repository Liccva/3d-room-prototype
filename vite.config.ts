import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'

export default defineConfig({
  plugins: [
    react(),
    viteStaticCopy({
      targets: [
        { src: 'node_modules/three/examples/jsm/libs/draco/gltf/*', dest: 'decoders/draco' },
        { src: 'node_modules/three/examples/jsm/libs/basis/*', dest: 'decoders/basis' },
      ],
    }),
  ],
  server: {
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
})
