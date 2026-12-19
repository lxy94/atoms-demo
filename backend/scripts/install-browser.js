import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = path.resolve(here, '../node_modules/playwright/cli.js')
const child = spawn(process.execPath, [cli, 'install', 'chromium', '--only-shell'], {
  cwd: path.resolve(here, '..'),
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || '0' },
  stdio: 'inherit',
  windowsHide: true,
})
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('close', code => { process.exitCode = code ?? 1 })
