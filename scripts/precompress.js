// 构建后预压缩：给 dist 里适合压缩的文件生成同名的 .br / .gz。
// nginx 打开 brotli_static / gzip_static 后，直接下发预压缩版本，
// 服务器不用每次现压，首屏能少传 20%~30% 的字节。
//
// 用法：npm run build 之后自动执行（见 package.json 的 build 脚本）。

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')

const EXTENSIONS = new Set([ '.js', '.css', '.html', '.svg', '.json', '.wasm', '.glb', '.ktx', '.txt', '.webmanifest' ])
const MIN_SIZE = 1024 // 太小的文件压了反而更大

let saved = 0
let count = 0

function walk(dir)
{
    for(const entry of fs.readdirSync(dir, { withFileTypes: true }))
    {
        const full = path.join(dir, entry.name)

        if(entry.isDirectory())
        {
            walk(full)
            continue
        }

        if(!EXTENSIONS.has(path.extname(entry.name).toLowerCase()))
            continue

        const stat = fs.statSync(full)

        if(stat.size < MIN_SIZE)
            continue

        const raw = fs.readFileSync(full)
        const gz = zlib.gzipSync(raw, { level: 9 })
        const br = zlib.brotliCompressSync(raw, {
            params:
            {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length
            }
        })

        if(gz.length < raw.length)
            fs.writeFileSync(`${full}.gz`, gz)

        if(br.length < raw.length)
            fs.writeFileSync(`${full}.br`, br)

        const best = Math.min(gz.length, br.length)

        if(best < raw.length)
        {
            saved += raw.length - best
            count++
        }
    }
}

if(!fs.existsSync(dist))
{
    console.error('precompress: 找不到 dist，先跑一次构建')
    process.exit(1)
}

walk(dist)

console.log(`precompress: ${count} 个文件已生成 .gz/.br，可省约 ${(saved / 1024 / 1024).toFixed(2)} MB（传输时）`)
