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
const territories = [
    { name: '舒雯',   color: '#d81e1e', rect: { x0: -96,   x1: -37.2, z0: -96,   z1: -16.2 }, note: '西北·石栏' },
    { name: '须翊恒', color: '#1f8a3b', rect: { x0: -13.5, x1: 95.1,  z0: 28.7,  z1: 94.4 }, note: '右下·木栏' },
    { name: '唐一琳', color: '#f5811f', rect: { x0: 16,    x1: 86,    z0: -37,   z1: 27.4 }, note: '中部·竹篱' },
    { name: '丁浩宸', color: '#1f9bb5', rect: { x0: -6.5,  x1: 46.5,  z0: -73.3, z1: -40.3 }, note: '水塘·木栅+门' },
    { name: '龚浩翔', color: '#4b3fd6', rect: { x0: -96,   x1: -13.5, z0: 23,    z1: 80 },   note: '西南·围栏' },
    { name: '陈艾琳', color: '#d81b8f', rect: { x0: -96,   x1: -12,   z0: -6,    z1: 46 },   note: '西部+中部·木栏' },
    { name: '黄骁',   color: '#d9c51f', rect: { x0: -94,   x1: -74,   z0: 81,    z1: 95 },   note: '西南角小岛·未落地' },
    { name: '中西部', color: '#8a8a8a', rect: { x0: -42,   x1: 10,    z0: -8,    z1: 22 },   note: '无署名·未落地', dashed: true },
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
