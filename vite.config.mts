import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { defineConfig, type Plugin } from 'vite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const EXAMPLE_DIR = path.resolve(__dirname, 'example')
const APPS_PUBLIC_DIR = path.resolve(EXAMPLE_DIR, 'public', 'apps')

/**
 * Middleware plugin for sandbox demo sub-apps:
 * 1. Adds permissive CORS & no-store headers on /apps/** for live disk reloads.
 * 2. Provides SPA sub-route fallback (e.g. /apps/isolation/detail -> /apps/isolation/index.html).
 * 3. Silences /favicon.ico with 204 to prevent 404 console noise.
 */
function sandboxExampleAppsPlugin(): Plugin {
  return {
    name: 'render-box-example-apps',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url || '/'
        const pathname = rawUrl.split('?')[0]

        if (pathname === '/favicon.ico') {
          res.statusCode = 204
          res.end()
          return
        }

        if (pathname.startsWith('/apps/')) {
          res.setHeader('Access-Control-Allow-Origin', '*')
          res.setHeader('Cache-Control', 'no-store')

          const rel = pathname.slice('/apps/'.length)
          const candidate = path.resolve(APPS_PUBLIC_DIR, rel)
          if (
            candidate.startsWith(APPS_PUBLIC_DIR + path.sep) &&
            !(fs.existsSync(candidate) && fs.statSync(candidate).isFile())
          ) {
            const appName = rel.split('/')[0]
            if (appName && !path.extname(rel)) {
              const fallback = path.resolve(APPS_PUBLIC_DIR, appName, 'index.html')
              if (fallback.startsWith(APPS_PUBLIC_DIR + path.sep) && fs.existsSync(fallback)) {
                req.url = `/apps/${appName}/index.html`
              }
            }
          }
        }

        next()
      })
    },
  }
}

export default defineConfig({
  root: EXAMPLE_DIR,
  publicDir: path.resolve(EXAMPLE_DIR, 'public'),
  plugins: [sandboxExampleAppsPlugin()],
  server: {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 3456),
    strictPort: false,
    fs: {
      allow: [__dirname],
    },
  },
  build: {
    outDir: path.resolve(__dirname, 'dist', 'example'),
    emptyOutDir: true,
    sourcemap: true,
    target: 'es2020',
  },
})
