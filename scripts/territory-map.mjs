/**
 * 全员地盘分布图：把 docs/划地盘.md「地盘登记册」里每块地画到 map-night 底图上
 * 坐标口径：世界 x/z ∈ [-96,96]，线性映射 u = x/192+0.5、v = z/192+0.5（v 向下=南）
 * 用法: node scripts/territory-map.mjs
 * 产物: docs/地盘分布图.png
 */
import sharp from 'sharp'
import fs from 'node:fs'

const SIZE = 192          // terrain.size
const IMG = 1024          // 底图分辨率

// —— 登记册（与 docs/划地盘.md 表格一致；改这里同步图）——
// rect = { x0, x1, z0, z1 }（世界坐标，x0<x1、z0<z1）
// 2026-11-28：按用户手绘地图截图（M 键地图 + 彩色框）重新标定全员 9 块地；
// 标定基准：须翊恒黄框与既有登记吻合，全图误差约 ±3 米，个别框要挪直接改这里的数字。
// 旧登记（舒雯/丁浩宸/黄骁）本次截图未画出，暂移出图，记录保留在 docs/划地盘.md。
const territories = [
    { name: '龚浩翔', color: '#3b82f6', rect: { x0: -95,   x1: -27.5, z0: -86,   z1: -30 },   note: '西北·手绘' },
    { name: '陈艾琳', color: '#60a5fa', rect: { x0: -93,   x1: -35,   z0: -20,   z1: 16 },    note: '西部·木栏' },
    { name: '中西部', color: '#22c55e', rect: { x0: -87.5, x1: 0,     z0: -7.5,  z1: 28.5 },  note: '中西部大片' },
    { name: '唐一琳', color: '#ef4444', rect: { x0: -31,   x1: 23.5,  z0: -29.5, z1: -6 },    note: '中部' },
    { name: '孙同省', color: '#eab308', rect: { x0: -33,   x1: 23.5,  z0: -7.5,  z1: 16 },    note: '中部' },
    { name: '朱柏宇', color: '#facc15', rect: { x0: 48.5,  x1: 77.5,  z0: -9.5,  z1: 16 },    note: '东部' },
    { name: '洪玉婷', color: '#4ade80', rect: { x0: 12,    x1: 34,    z0: 16.5,  z1: 28.5 },  note: '须翊恒北界外' },
    { name: '蔡濠佑', color: '#f87171', rect: { x0: 27,    x1: 48.5,  z0: 16.5,  z1: 28.5 },  note: '须翊恒北界外' },
    { name: '须翊恒', color: '#d9c51f', rect: { x0: -13.5, x1: 95.1,  z0: 28.7,  z1: 94.4 },  note: '右下·木栏+门' },
]

const toPx = (x) => (x / SIZE + 0.5) * IMG
const toPy = (z) => (z / SIZE + 0.5) * IMG

// —— 生成 SVG 叠加层 ——
let svg = `<svg width="${IMG}" height="${IMG}" viewBox="0 0 ${IMG} ${IMG}" xmlns="http://www.w3.org/2000/svg">`
for (const t of territories) {
    const x = toPx(t.rect.x0), y = toPy(t.rect.z0)
    const w = toPx(t.rect.x1) - x, h = toPy(t.rect.z1) - y
    const dash = t.dashed ? 'stroke-dasharray="10 7"' : ''
    svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${t.color}" fill-opacity="0.22" stroke="${t.color}" stroke-width="4" ${dash}/>`
    const cx = x + w / 2, cy = y + h / 2
    // 标签横向/纵向收拢，避免贴边时文字被图裁掉
    const lx = Math.max(96, Math.min(cx, IMG - 96))
    const ly = Math.max(34, Math.min(cy, IMG - 66))
    svg += `<text x="${lx}" y="${ly}" font-family="sans-serif" font-size="34" font-weight="bold" fill="${t.color}" stroke="#000" stroke-width="6" paint-order="stroke" text-anchor="middle">${t.name}</text>`
    svg += `<text x="${lx}" y="${ly + 34}" font-family="sans-serif" font-size="20" fill="#ffffff" stroke="#000" stroke-width="4" paint-order="stroke" text-anchor="middle">${t.note}</text>`
    svg += `<text x="${lx}" y="${ly + 60}" font-family="sans-serif" font-size="16" fill="#eeeeee" stroke="#000" stroke-width="3" paint-order="stroke" text-anchor="middle">x[${t.rect.x0}, ${t.rect.x1}] z[${t.rect.z0}, ${t.rect.z1}]</text>`
}
svg += `</svg>`

const base = fs.readFileSync('static/ui/map/map-night.webp')
await sharp(base)
    .resize(IMG, IMG)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toFile('docs/地盘分布图.png')

console.log('已生成 docs/地盘分布图.png')
console.log('未画出：叶老师（登记册坐标为 XXX，无法判定）')
