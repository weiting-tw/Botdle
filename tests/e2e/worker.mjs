// One process is one person or bot. One JSON command per line in, one JSON reply per line out.
import { createInterface } from 'node:readline'
import { createOps } from './ops.mjs'

const run = createOps()
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { op, args } = JSON.parse(line)
  process.stdout.write(JSON.stringify(await run(op, args)) + '\n')
}
