// ———— 人机验证（Human Verify）· 服务端引擎 · 零依赖 ————
//
// 一套可以独立搬走的「人机验证」服务端模块，只依赖 Node 内置模块（crypto / zlib），
// FOLIO 的账号服务（account-login/server/account-server.js）和别的 Node 项目都能直接用。
//
// 三种题型（可在 options.types 里挑，发题时随机选一种）：
//   click   点选文字：按提示顺序依次点击图里的汉字。
//           汉字是用「笔画坐标」画出来的 SVG <path>，不是 <text>，脚本没法直接把字读出来。
//   slider  滑动拼图：把拼图块拖到图里的缺口上。
//           背景图和拼图块都是服务端实时栅格化的 PNG（自带的极简 PNG 编码器），答案只在服务端内存里。
//   pow     工作量证明：客户端暴力算一个 nonce，让 sha256(challenge:nonce) 前 N 位为 0。
//           用户无感，挡住批量脚本，适合给别的接口当“减速带”。
//
// 一次完整的验证流程：
//   1. issueChallenge({ action, ip })     下发题目（答案不下发），返回公开题目数据
//   2. verifyAnswer({ id, ip, answer, behavior })
//         -> 服务端判分（位置 / 轨迹 / 耗时 / 尝试次数），通过后发一张一次性通行证 token
//   3. 业务接口在真正干活前用 peekPass / consumePass（或 usePass）核销通行证
//         -> 通行证绑定动作（如 login / register）、IP、有效期，一次即废
//
// 安全设计：
//   - 题目 2 分钟过期；每题最多试 3 次，答错就扣次数，扣完作废
//   - 答案和坐标只存在服务端内存，客户端拿到的只有题目
//   - 校验客户端上报的行为数据：滑块轨迹要有采样、时长和中间过程；点选间隔不能是瞬间完成
//   - 每个 IP 有发题频率限制（同一出口 IP 的多人共用，默认放宽到 60 次/分钟，可调）
//   - 通行证绑定 action + IP + 过期时间，核销一次就删，重放 / 串用都会被拒
//   - 内存里的过期数据由定时器 + 每次调用顺带清理
//
// 用法（最简）：
//   import { createHumanVerify } from './shared/human-verify/server.js'
//   const humanVerify = createHumanVerify({ types: [ 'click', 'slider' ] })
//   const { challenge } = humanVerify.issueChallenge({ action: 'login', ip })
//   const result = humanVerify.verifyAnswer({ id, ip, answer, behavior })
//   const pass = humanVerify.peekPass(token, { action: 'login', ip })
//   if(!humanVerify.consumePass(pass.record)) { /* 重放 / 过期 */ }

import crypto from 'node:crypto'
import zlib from 'node:zlib'

// ———— 基础随机与小工具 ————

function randInt(min, max)
{
    return crypto.randomInt(min, max + 1)
}

function randFloat()
{
    // randomInt 的上限是 2^48 - 1，这里直接用 6 个随机字节拼出 [0, 1) 的小数
    return crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48
}

function pick(list)
{
    return list[crypto.randomInt(0, list.length)]
}

function shuffle(list)
{
    const copy = list.slice()

    for(let i = copy.length - 1; i > 0; i--)
    {
        const j = crypto.randomInt(0, i + 1)
        const temp = copy[i]
        copy[i] = copy[j]
        copy[j] = temp
    }

    return copy
}

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value))
}

function round1(value)
{
    return Math.round(value * 10) / 10
}

function normalizeAction(action)
{
    return String(action || '').trim().slice(0, 32)
}

// ———— 点选文字：手写笔画字库 ————
//
// 每个字由若干笔画组成，笔画是一串 [x, y] 坐标（0~100 的字框，左上角是原点）。
// 画到 SVG 里就是圆头圆脑的 <path>，带随机抖动、旋转和字号，看起来像手写；
// 关键是不像 <text> 那样把字直接写在 DOM 里给脚本读。

const STROKE_GLYPHS = {
    '一': [ [ [ 14, 52 ], [ 86, 50 ] ] ],
    '二': [ [ [ 24, 32 ], [ 76, 31 ] ], [ [ 10, 68 ], [ 90, 69 ] ] ],
    '三': [ [ [ 20, 24 ], [ 80, 24 ] ], [ [ 26, 50 ], [ 74, 49 ] ], [ [ 10, 78 ], [ 90, 78 ] ] ],
    '十': [ [ [ 12, 48 ], [ 88, 49 ] ], [ [ 50, 8 ], [ 50, 94 ] ] ],
    '土': [ [ [ 22, 42 ], [ 78, 42 ] ], [ [ 50, 10 ], [ 50, 82 ] ], [ [ 10, 82 ], [ 92, 82 ] ] ],
    '王': [ [ [ 20, 20 ], [ 80, 20 ] ], [ [ 26, 50 ], [ 74, 50 ] ], [ [ 10, 82 ], [ 90, 82 ] ], [ [ 50, 14 ], [ 50, 82 ] ] ],
    '工': [ [ [ 18, 20 ], [ 82, 20 ] ], [ [ 50, 20 ], [ 50, 82 ] ], [ [ 10, 82 ], [ 90, 82 ] ] ],
    '山': [ [ [ 50, 12 ], [ 50, 82 ] ], [ [ 16, 38 ], [ 16, 82 ] ], [ [ 16, 82 ], [ 86, 82 ] ], [ [ 86, 38 ], [ 86, 84 ] ] ],
    '口': [ [ [ 22, 18 ], [ 78, 18 ], [ 80, 82 ], [ 20, 82 ], [ 22, 18 ] ] ],
    '日': [ [ [ 26, 10 ], [ 74, 10 ], [ 74, 90 ], [ 26, 90 ], [ 26, 10 ] ], [ [ 26, 50 ], [ 74, 50 ] ] ],
    '田': [ [ [ 18, 14 ], [ 82, 14 ], [ 82, 86 ], [ 18, 86 ], [ 18, 14 ] ], [ [ 50, 14 ], [ 50, 86 ] ], [ [ 18, 50 ], [ 82, 50 ] ] ],
    '中': [ [ [ 20, 30 ], [ 80, 30 ], [ 80, 72 ], [ 20, 72 ], [ 20, 30 ] ], [ [ 50, 8 ], [ 50, 94 ] ] ],
    '木': [ [ [ 12, 34 ], [ 88, 34 ] ], [ [ 50, 8 ], [ 50, 94 ] ], [ [ 48, 36 ], [ 34, 62 ], [ 16, 86 ] ], [ [ 52, 36 ], [ 66, 62 ], [ 84, 86 ] ] ],
    '大': [ [ [ 12, 34 ], [ 88, 34 ] ], [ [ 50, 12 ], [ 47, 40 ], [ 34, 66 ], [ 14, 92 ] ], [ [ 48, 34 ], [ 60, 58 ], [ 74, 78 ], [ 90, 92 ] ] ],
    '人': [ [ [ 48, 10 ], [ 43, 28 ], [ 33, 52 ], [ 12, 92 ] ], [ [ 52, 12 ], [ 60, 34 ], [ 71, 62 ], [ 90, 92 ] ] ],
    '火': [ [ [ 18, 24 ], [ 28, 42 ] ], [ [ 82, 22 ], [ 72, 42 ] ], [ [ 50, 12 ], [ 47, 38 ], [ 34, 66 ], [ 14, 90 ] ], [ [ 50, 42 ], [ 62, 64 ], [ 74, 80 ], [ 88, 92 ] ] ],
    '上': [ [ [ 50, 12 ], [ 50, 82 ] ], [ [ 50, 46 ], [ 82, 46 ] ], [ [ 12, 84 ], [ 90, 84 ] ] ],
    '下': [ [ [ 10, 18 ], [ 90, 18 ] ], [ [ 50, 18 ], [ 50, 92 ] ], [ [ 52, 40 ], [ 78, 56 ] ] ],
    '目': [ [ [ 26, 10 ], [ 74, 10 ], [ 74, 90 ], [ 26, 90 ], [ 26, 10 ] ], [ [ 26, 36 ], [ 74, 36 ] ], [ [ 26, 63 ], [ 74, 63 ] ] ]
}

const GLYPH_CHARS = Object.keys(STROKE_GLYPHS)

const CLICK_COLORS = [
    '#ffd7d1', '#ffe8a3', '#b8e6ff', '#c9ffcf',
    '#e6cbff', '#ffc49a', '#a5f0e6', '#ffffff'
]

function placeCenters(count, width, height, minGap)
{
    const marginX = Math.max(42, Math.round(width * 0.13))
    const marginY = Math.max(40, Math.round(height * 0.21))
    const centers = []
    let attempts = 0

    while(centers.length < count && attempts < count * 600)
    {
        attempts++

        const x = randInt(marginX, width - marginX)
        const y = randInt(marginY, height - marginY)

        if(centers.every((point) => (point.x - x) ** 2 + (point.y - y) ** 2 >= minGap * minGap))
            centers.push({ x, y })
    }

    // 兜底：实在放不下就退回均匀网格（几乎走不到）
    while(centers.length < count)
    {
        const index = centers.length

        centers.push({
            x: Math.round(marginX + ((index % 3) + 0.5) * (width - marginX * 2) / 3),
            y: Math.round(marginY + (Math.floor(index / 3) + 0.5) * (height - marginY * 2) / 2)
        })
    }

    return centers
}

function buildClickChallenge(config)
{
    const { width, height, glyphCount, targetCount, hitRadius, minGap } = config.click
    const count = Math.min(glyphCount, GLYPH_CHARS.length)
    const display = shuffle(GLYPH_CHARS).slice(0, count)
    const centers = placeCenters(count, width, height, minGap)

    const glyphs = display.map((char, index) => ({
        char,
        x: centers[index].x,
        y: centers[index].y
    }))

    // 要按顺序点的字从展示的字里挑，顺序单独打乱
    const order = shuffle(display.slice()).slice(0, Math.min(targetCount, count))
    const targets = order.map((char) =>
    {
        const glyph = glyphs.find((item) => item.char === char)

        return { char, x: glyph.x, y: glyph.y }
    })

    const parts = []

    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" aria-hidden="true">`)

    // 干扰点（画在字后面）
    for(let i = 0; i < 18; i++)
    {
        const radius = round1(0.8 + randFloat() * 1.8)
        const alpha = round1(0.12 + randFloat() * 0.18)

        parts.push(`<circle cx="${randInt(6, width - 6)}" cy="${randInt(6, height - 6)}" r="${radius}" fill="rgba(255,255,255,${alpha})"/>`)
    }

    // 字：每个字一组 <g>，随机旋转 / 缩放 / 抖动
    const glyphMarkup = glyphs.map((glyph) =>
    {
        const color = pick(CLICK_COLORS)
        const angle = randInt(-20, 20)
        const scale = (37 + randInt(0, 8)) / 100
        const strokeWidth = round1(11.5 + randFloat() * 3)
        const jitter = 4.2
        const paths = STROKE_GLYPHS[glyph.char].map((stroke) =>
        {
            const points = stroke.map(([ px, py ]) => [
                round1(clamp(px + (randFloat() * 2 - 1) * jitter, 2, 98)),
                round1(clamp(py + (randFloat() * 2 - 1) * jitter, 2, 98))
            ])
            const d = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point[0]} ${point[1]}`).join(' ')

            return `<path d="${d}"/>`
        })

        return `<g transform="translate(${glyph.x} ${glyph.y}) rotate(${angle}) scale(${scale}) translate(-50 -50)" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${paths.join('')}</g>`
    })

    // 打乱绘制顺序，别让 DOM 顺序泄露信息
    parts.push(...shuffle(glyphMarkup))

    // 干扰线（压在字上面一点，增加机器识别难度）
    for(let i = 0; i < 3; i++)
    {
        const y1 = randInt(24, height - 24)
        const y2 = randInt(24, height - 24)
        const cy1 = randInt(10, height - 10)
        const cy2 = randInt(10, height - 10)
        const strokeWidth = round1(1 + randFloat() * 1.4)

        parts.push(`<path d="M -8 ${y1} C ${Math.round(width * 0.3)} ${cy1}, ${Math.round(width * 0.62)} ${cy2}, ${width + 8} ${y2}" fill="none" stroke="rgba(255,255,255,0.15)" stroke-width="${strokeWidth}"/>`)
    }

    parts.push('</svg>')

    return {
        public: {
            width,
            height,
            svg: parts.join(''),
            order,
            count: order.length
        },
        secret: {
            targets,
            width,
            height,
            hitRadius
        }
    }
}

function verifyClick(record, answer, config)
{
    const { targets, width, height, hitRadius } = record.secret
    const points = answer && Array.isArray(answer.points) ? answer.points : null

    if(!points || points.length !== targets.length)
        return false

    let firstT = Infinity
    let lastT = -Infinity

    for(let i = 0; i < points.length; i++)
    {
        const point = points[i]
        const x = Number(point && point.x)
        const y = Number(point && point.y)
        const t = Number(point && point.t)

        if(!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t))
            return false

        if(x < 0 || x > width || y < 0 || y > height || t < 0)
            return false

        if(t < lastT)
            return false

        firstT = Math.min(firstT, t)
        lastT = t

        const dx = x - targets[i].x
        const dy = y - targets[i].y

        if(dx * dx + dy * dy > hitRadius * hitRadius)
            return false
    }

    // 三个字瞬点完（几十毫秒）不像人：要求点击跨度不能太短
    if(lastT - firstT < config.click.minClickSpreadMs)
        return false

    return true
}

// ———— 滑动拼图：纯 Node 栅格化 + PNG 编码 ————

const CRC_TABLE = new Uint32Array(256)

for(let n = 0; n < 256; n++)
{
    let c = n

    for(let k = 0; k < 8; k++)
        c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1

    CRC_TABLE[n] = c >>> 0
}

function crc32(buffer)
{
    let crc = 0xFFFFFFFF

    for(let i = 0; i < buffer.length; i++)
        crc = CRC_TABLE[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8)

    return (crc ^ 0xFFFFFFFF) >>> 0
}

function pngChunk(type, data)
{
    const typeBuffer = Buffer.from(type, 'ascii')
    const lengthBuffer = Buffer.alloc(4)
    const crcBuffer = Buffer.alloc(4)

    lengthBuffer.writeUInt32BE(data.length, 0)
    crcBuffer.writeUInt32BE(crc32(Buffer.concat([ typeBuffer, data ])), 0)

    return Buffer.concat([ lengthBuffer, typeBuffer, data, crcBuffer ])
}

function encodePng(width, height, pixels)
{
    const signature = Buffer.from([ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ])
    const ihdr = Buffer.alloc(13)

    ihdr.writeUInt32BE(width, 0)
    ihdr.writeUInt32BE(height, 4)
    ihdr[8] = 8          // bit depth
    ihdr[9] = 6          // color type: RGBA
    ihdr[10] = 0         // compression
    ihdr[11] = 0         // filter
    ihdr[12] = 0         // interlace

    const stride = width * 4
    const raw = Buffer.alloc((stride + 1) * height)
    const source = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.length)

    for(let y = 0; y < height; y++)
    {
        raw[y * (stride + 1)] = 0 // filter type: none
        source.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
    }

    const idat = zlib.deflateSync(raw, { level: 6 })

    return Buffer.concat([
        signature,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0))
    ])
}

function pngDataUrl(width, height, pixels)
{
    return `data:image/png;base64,${encodePng(width, height, pixels).toString('base64')}`
}

function hslToRgb(hue, saturation, lightness)
{
    const h = ((hue % 360) + 360) % 360 / 360
    const s = clamp(saturation, 0, 1)
    const l = clamp(lightness, 0, 1)

    if(s === 0)
    {
        const gray = Math.round(l * 255)

        return [ gray, gray, gray ]
    }

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q

    const channel = (t) =>
    {
        let value = t

        if(value < 0) value += 1
        if(value > 1) value -= 1
        if(value < 1 / 6) return Math.round((p + (q - p) * 6 * value) * 255)
        if(value < 1 / 2) return Math.round(q * 255)
        if(value < 2 / 3) return Math.round((p + (q - p) * (2 / 3 - value) * 6) * 255)

        return Math.round(p * 255)
    }

    return [ channel(h + 1 / 3), channel(h), channel(h - 1 / 3) ]
}

function blendPixel(pixels, index, color, alpha)
{
    if(alpha <= 0)
        return

    const inv = 1 - alpha

    pixels[index] = pixels[index] * inv + color[0] * alpha
    pixels[index + 1] = pixels[index + 1] * inv + color[1] * alpha
    pixels[index + 2] = pixels[index + 2] * inv + color[2] * alpha
}

function paintSoftCircle(pixels, width, height, centerX, centerY, radius, color, alpha, falloff)
{
    const x0 = Math.max(0, Math.floor(centerX - radius))
    const x1 = Math.min(width - 1, Math.ceil(centerX + radius))
    const y0 = Math.max(0, Math.floor(centerY - radius))
    const y1 = Math.min(height - 1, Math.ceil(centerY + radius))

    for(let y = y0; y <= y1; y++)
    {
        for(let x = x0; x <= x1; x++)
        {
            const dx = x - centerX
            const dy = y - centerY
            const distance = Math.sqrt(dx * dx + dy * dy) / radius

            if(distance >= 1)
                continue

            const strength = alpha * Math.pow(1 - distance, falloff)

            blendPixel(pixels, (y * width + x) * 4, color, strength)
        }
    }
}

// 画一张“抽象风景”当滑块背景：渐变天空 + 光斑 + 两座山 + 星点 + 斜线纹理
function paintSliderScene(pixels, width, height)
{
    const hue = randInt(0, 359)
    const hue2 = hue + randInt(40, 130)
    const top = hslToRgb(hue, 0.55, 0.26)
    const bottom = hslToRgb(hue2, 0.66, 0.55)

    // 对角线渐变
    const tilt = 0.12 + randFloat() * 0.2

    for(let y = 0; y < height; y++)
    {
        for(let x = 0; x < width; x++)
        {
            const t = (y / (height - 1)) * (1 - tilt) + (x / (width - 1)) * tilt
            const index = (y * width + x) * 4

            pixels[index] = top[0] + (bottom[0] - top[0]) * t
            pixels[index + 1] = top[1] + (bottom[1] - top[1]) * t
            pixels[index + 2] = top[2] + (bottom[2] - top[2]) * t
            pixels[index + 3] = 255
        }
    }

    // 日月 + 光晕
    const sunX = randInt(Math.round(width * 0.14), Math.round(width * 0.86))
    const sunY = randInt(Math.round(height * 0.12), Math.round(height * 0.42))
    const sunRadius = randInt(13, 22)
    const sunColor = hslToRgb((hue + 180 + randInt(-25, 25)) % 360, 0.85, 0.8)

    paintSoftCircle(pixels, width, height, sunX, sunY, sunRadius * 2.7, sunColor, 0.42, 2.2)
    paintSoftCircle(pixels, width, height, sunX, sunY, sunRadius, sunColor, 0.95, 0.35)

    // 星点
    for(let i = 0; i < 26; i++)
    {
        const x = randInt(2, width - 3)
        const y = randInt(2, Math.round(height * 0.56))
        const index = (y * width + x) * 4
        const alpha = 0.25 + randFloat() * 0.45

        blendPixel(pixels, index, [ 255, 255, 255 ], alpha)
    }

    // 斜线纹理
    for(let i = 0; i < 3; i++)
    {
        const startX = randInt(-30, width)
        const slope = 0.35 + randFloat() * 0.5
        const alpha = 0.06 + randFloat() * 0.06

        for(let x = Math.max(0, startX); x < width; x++)
        {
            for(let thickness = 0; thickness < 2; thickness++)
            {
                const y = Math.round((x - startX) * slope) + thickness

                if(y >= 0 && y < height)
                    blendPixel(pixels, (y * width + x) * 4, [ 255, 255, 255 ], alpha)
            }
        }
    }

    // 远近两座山
    const hills = [
        {
            base: height * (0.6 + randFloat() * 0.08),
            amp: randInt(8, 18),
            frequency: 0.7 + randFloat() * 1.1,
            phase: randFloat() * Math.PI * 2,
            color: hslToRgb(hue + 205, 0.5, 0.15),
            alpha: 0.78
        },
        {
            base: height * (0.76 + randFloat() * 0.07),
            amp: randInt(6, 14),
            frequency: 0.8 + randFloat() * 1.3,
            phase: randFloat() * Math.PI * 2,
            color: hslToRgb(hue + 235, 0.45, 0.09),
            alpha: 0.94
        }
    ]

    for(const hill of hills)
    {
        for(let x = 0; x < width; x++)
        {
            const wave = Math.sin((x / width) * Math.PI * 2 * hill.frequency + hill.phase)
            const startY = Math.max(0, Math.round(hill.base + wave * hill.amp))

            for(let y = startY; y < height; y++)
                blendPixel(pixels, (y * width + x) * 4, hill.color, hill.alpha)
        }
    }

    // 稀疏颗粒（只撒 90 个像素，不拖垮 PNG 压缩）
    for(let i = 0; i < 90; i++)
    {
        const index = (randInt(0, height - 1) * width + randInt(0, width - 1)) * 4
        const bright = randFloat() > 0.5

        blendPixel(pixels, index, bright ? [ 255, 255, 255 ] : [ 0, 0, 0 ], 0.08)
    }
}

// 拼图块形状：主体是正方形，右边凸一个圆钮，左边凹一个圆槽
function insidePiece(x, y, originX, originY, size, socketRadius, knobRadius)
{
    const midY = originY + size / 2

    const knobDx = x - (originX + size)
    const knobDy = y - midY

    if(knobDx * knobDx + knobDy * knobDy <= knobRadius * knobRadius)
        return true

    if(x < originX || x > originX + size || y < originY || y > originY + size)
        return false

    const socketDx = x - originX
    const socketDy = y - midY

    if(socketDx * socketDx + socketDy * socketDy <= socketRadius * socketRadius)
        return false

    return true
}

function isPieceEdge(x, y, originX, originY, size, socketRadius, knobRadius)
{
    return !insidePiece(x - 1, y, originX, originY, size, socketRadius, knobRadius)
        || !insidePiece(x + 1, y, originX, originY, size, socketRadius, knobRadius)
        || !insidePiece(x, y - 1, originX, originY, size, socketRadius, knobRadius)
        || !insidePiece(x, y + 1, originX, originY, size, socketRadius, knobRadius)
}

function buildSliderChallenge(config)
{
    const { width, height, pieceSize, tolerance, minDragMs, minSamples } = config.slider
    const socketRadius = Math.round(pieceSize * 0.2)
    const knobRadius = Math.round(pieceSize * 0.22)
    const maxX = width - (pieceSize + knobRadius) - 1
    const holeX = randInt(Math.max(60, Math.round(width * 0.28)), maxX - 12)
    const holeY = randInt(14, height - pieceSize - 14)

    const pixels = new Uint8ClampedArray(width * height * 4)

    paintSliderScene(pixels, width, height)

    const original = pixels.slice()

    // 在背景上挖出缺口：深色阴影 + 浅色描边
    const pieceX0 = Math.max(0, holeX - socketRadius - 2)
    const pieceX1 = Math.min(width - 1, holeX + pieceSize + knobRadius + 2)
    const pieceY0 = Math.max(0, holeY - 2)
    const pieceY1 = Math.min(height - 1, holeY + pieceSize + 2)

    for(let y = pieceY0; y <= pieceY1; y++)
    {
        for(let x = pieceX0; x <= pieceX1; x++)
        {
            if(!insidePiece(x, y, holeX, holeY, pieceSize, socketRadius, knobRadius))
                continue

            const index = (y * width + x) * 4

            if(isPieceEdge(x, y, holeX, holeY, pieceSize, socketRadius, knobRadius))
            {
                blendPixel(pixels, index, [ 255, 255, 255 ], 0.5)
            }
            else
            {
                pixels[index] = pixels[index] * 0.16 + 5
                pixels[index + 1] = pixels[index + 1] * 0.16 + 6
                pixels[index + 2] = pixels[index + 2] * 0.18 + 12
            }
        }
    }

    // 抠出拼图块（内容取原始背景，形状以外透明）
    const pieceWidth = pieceX1 - pieceX0 + 1
    const pieceHeight = pieceY1 - pieceY0 + 1
    const piecePixels = new Uint8ClampedArray(pieceWidth * pieceHeight * 4)

    for(let y = 0; y < pieceHeight; y++)
    {
        for(let x = 0; x < pieceWidth; x++)
        {
            const sourceX = pieceX0 + x
            const sourceY = pieceY0 + y

            if(!insidePiece(sourceX, sourceY, holeX, holeY, pieceSize, socketRadius, knobRadius))
                continue

            const sourceIndex = (sourceY * width + sourceX) * 4
            const targetIndex = (y * pieceWidth + x) * 4

            piecePixels[targetIndex] = original[sourceIndex]
            piecePixels[targetIndex + 1] = original[sourceIndex + 1]
            piecePixels[targetIndex + 2] = original[sourceIndex + 2]
            piecePixels[targetIndex + 3] = 255

            if(isPieceEdge(sourceX, sourceY, holeX, holeY, pieceSize, socketRadius, knobRadius))
                blendPixel(piecePixels, targetIndex, [ 255, 255, 255 ], 0.32)
        }
    }

    return {
        public: {
            width,
            height,
            background: pngDataUrl(width, height, pixels),
            piece: {
                image: pngDataUrl(pieceWidth, pieceHeight, piecePixels),
                width: pieceWidth,
                height: pieceHeight,
                padLeft: holeX - pieceX0,
                padTop: holeY - pieceY0
            },
            holeY,
            maxX
        },
        secret: {
            holeX,
            holeY,
            maxX,
            tolerance,
            minDragMs,
            minSamples
        }
    }
}

function checkSliderMoves(behavior, finalX, config)
{
    const raw = behavior && behavior.moves

    if(!Array.isArray(raw) || raw.length < config.slider.minSamples || raw.length > 2000)
        return false

    const samples = []

    for(const item of raw)
    {
        const t = Array.isArray(item) ? Number(item[0]) : Number(item && item.t)
        const x = Array.isArray(item) ? Number(item[1]) : Number(item && item.x)

        if(!Number.isFinite(t) || !Number.isFinite(x))
            return false

        samples.push({ t, x })
    }

    for(let i = 1; i < samples.length; i++)
    {
        if(samples[i].t < samples[i - 1].t)
            return false
    }

    const first = samples[0]
    const last = samples[samples.length - 1]
    const duration = last.t - first.t

    // 拖动太短（瞬移）或起点不在最左边：不像人拖的
    if(duration < config.slider.minDragMs)
        return false

    if(first.x < -1 || first.x > 30)
        return false

    if(Math.abs(last.x - finalX) > 5)
        return false

    // 至少经过 3 个不同位置，避免只发“起点 + 终点”凑数
    const distinct = new Set(samples.map((sample) => Math.round(sample.x / 2))).size

    if(distinct < 3)
        return false

    // 必须真的经过中间路段
    if(finalX > 40 && !samples.some((sample) => sample.x > 8 && sample.x < finalX - 8))
        return false

    return true
}

function verifySlider(record, answer, behavior, config)
{
    const x = Number(answer && answer.x)

    if(!Number.isFinite(x))
        return false

    if(Math.abs(x - record.secret.holeX) > record.secret.tolerance)
        return false

    return checkSliderMoves(behavior, x, config)
}

// ———— 工作量证明（PoW）————

function hasLeadingZeroBits(buffer, bits)
{
    if(bits <= 0)
        return true

    const fullBytes = Math.floor(bits / 8)
    const restBits = bits % 8

    for(let i = 0; i < fullBytes; i++)
    {
        if(buffer[i] !== 0)
            return false
    }

    if(restBits)
    {
        const mask = (0xFF << (8 - restBits)) & 0xFF

        if((buffer[fullBytes] & mask) !== 0)
            return false
    }

    return true
}

function powDigest(challenge, nonce)
{
    return crypto.createHash('sha256').update(`${challenge}:${nonce}`).digest()
}

function buildPowChallenge(config)
{
    const challenge = crypto.randomBytes(16).toString('hex')
    const difficulty = Math.max(0, Math.min(32, Math.floor(config.pow.difficulty)))

    return {
        public: {
            challenge,
            difficulty
        },
        secret: {
            challenge,
            difficulty
        }
    }
}

function verifyPow(record, answer)
{
    const raw = answer && answer.nonce
    const nonce = typeof raw === 'string' ? raw : (typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '')

    if(!nonce || nonce.length > 64)
        return false

    return hasLeadingZeroBits(powDigest(record.secret.challenge, nonce), record.secret.difficulty)
}

// 只为测试模式服务：找一枚能通过当前难度的 nonce
function findPowNonce(challenge, difficulty)
{
    for(let nonce = 0; nonce < 50000000; nonce++)
    {
        if(hasLeadingZeroBits(powDigest(challenge, nonce), difficulty))
            return String(nonce)
    }

    return ''
}

// ———— 配置默认值 ————

const DEFAULT_OPTIONS = {
    // 可选题型：'click' 点选文字 / 'slider' 滑动拼图 / 'pow' 工作量证明
    types: [ 'click', 'slider' ],
    // 题目有效期：2 分钟
    challengeTtlMs: 2 * 60 * 1000,
    // 通行证有效期：5 分钟（发下来之后去登录 / 注册用）
    passTtlMs: 5 * 60 * 1000,
    // 每题最多试几次
    maxAttempts: 3,
    // 题目 / 通行证是否绑定 IP（防题、防通行证在机器之间转卖）
    bindIp: true,
    // 是否把测试答案随题目一起下发（仅限自动化测试）
    debugAnswers: false,
    // 每个 IP 的发题频率限制（同一出口 IP 可能有很多人，别卡太死）
    challengeRateLimit: { windowMs: 60 * 1000, max: 60 },
    // 从发题到交卷的最短耗时（毫秒），挡“拿到题瞬间就答完”的脚本
    minSolveMs: { click: 350, slider: 250, pow: 0 },
    click: {
        width: 360,
        height: 200,
        glyphCount: 5,
        targetCount: 3,
        hitRadius: 32,
        minGap: 64,
        minClickSpreadMs: 70
    },
    slider: {
        width: 320,
        height: 160,
        pieceSize: 46,
        tolerance: 5,
        minDragMs: 120,
        minSamples: 4
    },
    pow: {
        difficulty: 16
    },
    clock: () => Date.now()
}

function normalizeOptions(options)
{
    const merged = { ...DEFAULT_OPTIONS, ...(options || {}) }

    merged.minSolveMs = { ...DEFAULT_OPTIONS.minSolveMs, ...((options && options.minSolveMs) || {}) }
    merged.click = { ...DEFAULT_OPTIONS.click, ...((options && options.click) || {}) }
    merged.slider = { ...DEFAULT_OPTIONS.slider, ...((options && options.slider) || {}) }
    merged.pow = { ...DEFAULT_OPTIONS.pow, ...((options && options.pow) || {}) }
    merged.challengeRateLimit = { ...DEFAULT_OPTIONS.challengeRateLimit, ...((options && options.challengeRateLimit) || {}) }

    if(!Array.isArray(merged.types))
        merged.types = DEFAULT_OPTIONS.types.slice()

    merged.types = [ ...new Set(merged.types.filter((type) => [ 'click', 'slider', 'pow' ].includes(type))) ]

    if(merged.types.length === 0)
        merged.types = [ 'click' ]

    if(typeof options?.clock !== 'function')
        merged.clock = DEFAULT_OPTIONS.clock

    merged.maxAttempts = Math.max(1, Math.floor(Number(merged.maxAttempts) || DEFAULT_OPTIONS.maxAttempts))
    merged.challengeTtlMs = Math.max(1000, Number(merged.challengeTtlMs) || DEFAULT_OPTIONS.challengeTtlMs)
    merged.passTtlMs = Math.max(1000, Number(merged.passTtlMs) || DEFAULT_OPTIONS.passTtlMs)

    return merged
}

// ———— 主体：createHumanVerify ————

export function createHumanVerify(userOptions = {})
{
    const options = normalizeOptions(userOptions)
    const instanceSalt = crypto.randomBytes(16).toString('hex')

    // challenge id -> 题目记录（含答案）
    const challenges = new Map()
    // 通行证 token -> 通行证记录
    const passes = new Map()
    // 每个 IP 的发题时间戳
    const issueLog = new Map()

    let warnedTestMode = false

    function hashIp(ip)
    {
        return crypto.createHmac('sha256', instanceSalt).update(String(ip || '')).digest('hex')
    }

    function prune(now)
    {
        for(const [ id, record ] of challenges)
        {
            if(now > record.expiresAt)
                challenges.delete(id)
        }

        for(const [ token, record ] of passes)
        {
            if(now > record.expiresAt)
                passes.delete(token)
        }

        const { windowMs } = options.challengeRateLimit

        for(const [ key, list ] of issueLog)
        {
            const fresh = list.filter((time) => now - time < windowMs)

            if(fresh.length)
                issueLog.set(key, fresh)
            else
                issueLog.delete(key)
        }
    }

    // —— 下发题目 ——

    function issueChallenge({ action = '', ip = '' } = {})
    {
        const now = options.clock()

        prune(now)

        const ipKey = hashIp(ip)
        const { windowMs, max } = options.challengeRateLimit
        const recent = (issueLog.get(ipKey) || []).filter((time) => now - time < windowMs)

        if(recent.length >= max)
        {
            issueLog.set(ipKey, recent)

            return { ok: false, error: 'rate' }
        }

        recent.push(now)
        issueLog.set(ipKey, recent)

        const type = pick(options.types)
        const id = crypto.randomBytes(12).toString('hex')
        let built

        if(type === 'click')
            built = buildClickChallenge(options)
        else if(type === 'slider')
            built = buildSliderChallenge(options)
        else
            built = buildPowChallenge(options)

        const record = {
            id,
            type,
            action: normalizeAction(action),
            ipKey,
            createdAt: now,
            expiresAt: now + options.challengeTtlMs,
            attemptsLeft: options.maxAttempts,
            secret: built.secret
        }

        challenges.set(id, record)

        const challenge = {
            id,
            type,
            action: record.action,
            expiresIn: Math.round(options.challengeTtlMs / 1000),
            ...built.public
        }

        if(options.debugAnswers)
        {
            if(!warnedTestMode)
            {
                warnedTestMode = true
                console.warn('⚠️  人机验证处于测试模式（答案随题目一起下发），仅限自动化测试，线上环境请勿开启')
            }

            challenge.testAnswer = buildTestAnswer(record)
        }

        return { ok: true, challenge }
    }

    // 只给 debugAnswers / 单测用：构造一份能通过校验的答案
    function buildTestAnswer(record)
    {
        if(record.type === 'click')
        {
            return {
                answer: {
                    points: record.secret.targets.map((target, index) => ({
                        x: target.x,
                        y: target.y,
                        t: 100 + index * 120
                    }))
                },
                behavior: { interaction: 'test' }
            }
        }

        if(record.type === 'slider')
        {
            const holeX = record.secret.holeX

            return {
                answer: { x: holeX },
                behavior: {
                    moves: [
                        [ 0, 0 ],
                        [ 60, Math.round(holeX * 0.25) ],
                        [ 120, Math.round(holeX * 0.55) ],
                        [ Math.max(120, options.slider.minDragMs), holeX ]
                    ]
                }
            }
        }

        return {
            answer: { nonce: findPowNonce(record.secret.challenge, record.secret.difficulty) },
            behavior: {}
        }
    }

    // —— 判分 ——

    function fail(record)
    {
        record.attemptsLeft -= 1

        if(record.attemptsLeft <= 0)
        {
            challenges.delete(record.id)

            return { ok: false, error: 'failed', attemptsLeft: 0 }
        }

        return { ok: false, error: 'failed', attemptsLeft: record.attemptsLeft }
    }

    function verifyAnswer({ id, ip = '', answer = null, behavior = null } = {})
    {
        const now = options.clock()
        const record = typeof id === 'string' ? challenges.get(id) : null

        if(!record)
            return { ok: false, error: 'expired' }

        if(now > record.expiresAt)
        {
            challenges.delete(record.id)

            return { ok: false, error: 'expired' }
        }

        if(options.bindIp && record.ipKey !== hashIp(ip))
            return fail(record)

        // 交卷太快：脚本拿到题立刻就算出来了
        const minSolveMs = Number(options.minSolveMs[record.type]) || 0

        if(now - record.createdAt < minSolveMs)
            return fail(record)

        let passed = false

        if(record.type === 'click')
            passed = verifyClick(record, answer, options)
        else if(record.type === 'slider')
            passed = verifySlider(record, answer, behavior, options)
        else
            passed = verifyPow(record, answer)

        if(!passed)
            return fail(record)

        // 通过：删题，发一张一次性通行证
        challenges.delete(record.id)

        const token = crypto.randomBytes(24).toString('base64url')
        const expiresAt = now + options.passTtlMs

        passes.set(token, {
            token,
            action: record.action,
            ipKey: record.ipKey,
            createdAt: now,
            expiresAt
        })

        return { ok: true, token, expiresIn: Math.round(options.passTtlMs / 1000) }
    }

    // —— 通行证 ——

    // 只核对不核销：适合“先看通行证对不对，等业务校验都过了再真正消耗它”
    function peekPass(token, { action = '', ip = '' } = {})
    {
        const record = typeof token === 'string' && token ? passes.get(token) : null

        if(!record)
            return { ok: false, error: 'missing' }

        const now = options.clock()

        if(now > record.expiresAt)
        {
            passes.delete(token)

            return { ok: false, error: 'expired' }
        }

        const wantedAction = normalizeAction(action)

        if(wantedAction && record.action !== wantedAction)
            return { ok: false, error: 'action' }

        if(options.bindIp && record.ipKey !== hashIp(ip))
            return { ok: false, error: 'ip' }

        return { ok: true, record }
    }

    // 核销：从 map 里删掉，同一张票只能成功用一次
    function consumePass(recordOrToken)
    {
        const token = typeof recordOrToken === 'string'
            ? recordOrToken
            : (recordOrToken && recordOrToken.token)

        if(!token || !passes.has(token))
            return false

        passes.delete(token)

        return true
    }

    // 核对 + 核销一步到位
    function usePass(token, { action = '', ip = '' } = {})
    {
        const peeked = peekPass(token, { action, ip })

        if(!peeked.ok)
            return peeked

        if(!consumePass(peeked.record))
            return { ok: false, error: 'missing' }

        return { ok: true }
    }

    const pruneTimer = setInterval(() =>
    {
        try
        {
            prune(options.clock())
        }
        catch
        {
            // 清理失败不影响使用
        }
    }, 60 * 1000)

    pruneTimer.unref?.()

    function dispose()
    {
        clearInterval(pruneTimer)
        challenges.clear()
        passes.clear()
        issueLog.clear()
    }

    return {
        // 当前配置（只读快照）
        options,
        issueChallenge,
        verifyAnswer,
        peekPass,
        consumePass,
        usePass,
        prune: () => prune(options.clock()),
        dispose,
        // 给测试 / 诊断看的内存占用
        size: () => ({ challenges: challenges.size, passes: passes.size, issueLog: issueLog.size })
    }
}

// 单独导出几个纯函数，方便别的项目直接复用
export {
    STROKE_GLYPHS,
    encodePng,
    hasLeadingZeroBits,
    powDigest,
    checkSliderMoves
}
