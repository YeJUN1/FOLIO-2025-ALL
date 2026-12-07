// 构建后注入首屏关键资源预加载：
// - Rapier WASM（物理引擎，启动时动态 import）
// - Draco / Basis 解码器（解析首个模型和 KTX 纹理前必须就绪）
// - 主场景大资源提升 fetchpriority
// 这些资源目前在 JS 解析后才被发现，提前到 HTML 阶段可显著缩短入场时间。
import { access, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ROOT = process.argv[2] || 'dist'
const INDEX = join(ROOT, 'index.html')
const MARKER = 'data-folio-critical-preloads'

const exists = async (path) =>
{
    try
    {
        await access(path)
        return true
    }
    catch
    {
        return false
    }
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

let html = await readFile(INDEX, 'utf8')

if(html.includes(MARKER))
{
    console.log('[preload-critical] 已注入，跳过')
    process.exit(0)
}

const assets = await readdir(join(ROOT, 'assets'))
const rapierWasm = assets.find((name) => /^rapier_wasm3d_bg-.*\.wasm$/.test(name))
const rapierChunk = assets.find((name) => /^rapier-.*\.js$/.test(name))

const links = []
const push = (link) => links.push(link.replace('<link ', `<link ${MARKER} `))

if(rapierChunk)
{
    push(`<link rel="modulepreload" crossorigin fetchpriority="high" href="./assets/${rapierChunk}" `)
}

if(rapierWasm)
{
    push(`<link rel="preload" href="./assets/${rapierWasm}" as="fetch" type="application/wasm" crossorigin fetchpriority="high" `)
}

for(const [ href, type ] of [
    [ './draco/draco_wasm_wrapper.js', null ],
    [ './draco/draco_decoder.wasm', 'application/wasm' ],
    [ './basis/basis_transcoder.js', null ],
    [ './basis/basis_transcoder.wasm', 'application/wasm' ],
])
{
    const file = join(ROOT, href.replace(/^\.\//, ''))

    if(await exists(file))
    {
        const typeAttribute = type ? ` type="${type}"` : ''
        push(`<link rel="preload" href="${href}" as="fetch"${typeAttribute} crossorigin fetchpriority="high" `)
    }
}

for(const font of [ 'Pally-Regular.woff2', 'Pally-Medium.woff2', 'Pally-Bold.woff2' ])
{
    const href = `./fonts/${font}`

    if(await exists(join(ROOT, href.replace(/^\.\//, ''))))
    {
        push(`<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin fetchpriority="low" `)
    }
}

// 地形是物理基础，保持高优先级；车辆与场景模型已改为渐进加载
for(const key of [ 'terrain/terrain.ktx' ])
{
    const pattern = new RegExp(`(<link rel="preload" href="[^"]*${escapeRegExp(key)}[^"]*"[^>]*?)>`)

    html = html.replace(pattern, (match, before) =>
    {
        if(before.includes('fetchpriority'))
        {
            return match
        }

        return `${before} fetchpriority="high">`
    })
}

// 主入口模块优先下载
html = html.replace(
    /<script type="module" crossorigin src="([^"]+)"(?! fetchpriority)/g,
    '<script type="module" crossorigin src="$1" fetchpriority="high"'
)

const normalizedLinks = links.map((link) => link.trimEnd() + '>')
const block = `    <!-- folio-critical-preloads -->\n${normalizedLinks.map((link) => `    ${link}`).join('\n')}\n`
const anchor = '    <!-- 首屏资源预加载'

if(html.includes(anchor))
{
    html = html.replace(anchor, `${block}${anchor}`)
}
else
{
    html = html.replace('</head>', `${block}</head>`)
}

await writeFile(INDEX, html)
console.log(`[preload-critical] 注入 ${normalizedLinks.length} 个资源`)
