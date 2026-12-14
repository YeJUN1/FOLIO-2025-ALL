// 构建后给 Service Worker 写入当次版本号：
// CACHE 名一变，sw.js 的 activate 阶段就会删掉所有旧缓存。
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = process.argv[2] || 'dist'
const SW = join(ROOT, 'sw.js')
const PLACEHOLDER = '__FOLIO_BUILD__'

let code

try
{
    code = await readFile(SW, 'utf8')
}
catch
{
    console.log('[stamp-sw] 未找到 sw.js，跳过')
    process.exit(0)
}

if(!code.includes(PLACEHOLDER))
{
    console.log('[stamp-sw] 已标记，跳过')
    process.exit(0)
}

const version = Date.now().toString(36)

await writeFile(SW, code.replaceAll(PLACEHOLDER, version))
console.log(`[stamp-sw] sw 缓存版本 ${version}`)
