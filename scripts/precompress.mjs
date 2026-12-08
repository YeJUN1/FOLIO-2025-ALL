// 构建后预压缩：为 dist 里的文本类资源生成 .br / .gz
// 配合 nginx 的 brotli_static / gzip_static，2 核小服务器无需运行时压缩
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { brotliCompressSync, gzipSync, constants } from 'node:zlib'

const ROOT = process.argv[2] || 'dist'
const EXTENSIONS = new Set([ '.html', '.js', '.css', '.svg', '.json', '.wasm', '.xml', '.map', '.glb', '.ktx' ])
const MIN_BYTES = 1024

const walk = async (directory) =>
{
    const entries = await readdir(directory, { withFileTypes: true })
    const files = []

    for(const entry of entries)
    {
        const path = join(directory, entry.name)

        if(entry.isDirectory())
            files.push(...await walk(path))
        else
            files.push(path)
    }

    return files
}

;(async () =>
{
    const files = await walk(ROOT)
    let totalOriginal = 0
    let totalBrotli = 0
    let totalGzip = 0
    let count = 0

    for(const path of files)
    {
        if(!EXTENSIONS.has(extname(path)))
            continue

        const buffer = await readFile(path)
        if(buffer.length < MIN_BYTES)
            continue

        const brotli = brotliCompressSync(buffer, {
            params: {
                [ constants.BROTLI_PARAM_QUALITY ]: 10,
                [ constants.BROTLI_PARAM_SIZE_HINT ]: buffer.length,
            }
        })
        const gzip = gzipSync(buffer, { level: 9 })

        // 压缩收益低于 5% 就不生成，避免无意义的文件
        if(brotli.length > buffer.length * 0.95 && gzip.length > buffer.length * 0.95)
            continue

        await writeFile(`${path}.br`, brotli)
        await writeFile(`${path}.gz`, gzip)

        totalOriginal += buffer.length
        totalBrotli += brotli.length
        totalGzip += gzip.length
        count++
    }

    const mb = (value) => (value / 1024 / 1024).toFixed(2)

    console.log(`[precompress] ${count} files`)
    console.log(`[precompress] original ${mb(totalOriginal)} MB -> br ${mb(totalBrotli)} MB / gz ${mb(totalGzip)} MB`)
})()
