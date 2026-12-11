import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const cert = process.env.PRONOUNCEDFISH_TLS_CERT
const key = process.env.PRONOUNCEDFISH_TLS_KEY
if (Boolean(cert) !== Boolean(key)) throw Error('Set both PRONOUNCEDFISH_TLS_CERT and PRONOUNCEDFISH_TLS_KEY.')

export default defineConfig({
  plugins: [react()],
  server: {
    https: cert ? { cert: readFileSync(cert), key: readFileSync(key) } : undefined,
    proxy: { '/api': { target: process.env.PRONOUNCEDFISH_API || 'http://127.0.0.1:8000', xfwd: true } },
  },
})
