import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const outDir = path.resolve('dist-electron')
mkdirSync(outDir, { recursive: true })
writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'commonjs' }, null, 2))
console.log('Configured dist-electron/ CommonJS module marker')
