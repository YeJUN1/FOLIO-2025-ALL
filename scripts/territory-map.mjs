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
// 配色：8 个色相尽量互隔（2026-11-29 按用户反馈重配，避免蓝/紫、红/粉、黄/橙/绿相近）
const territories = [
    { name: '舒雯',   color: '#ff80ab', rect: { x0: -96,   x1: -37.2, z0: -96,   z1: -16.2 } },
    { name: '须翊恒', color: '#ffd600', rect: { x0: -13.5, x1: 95.1,  z0: 28.7,  z1: 94.4 } },
    { name: '唐一琳', color: '#00e5ff', rect: { x0: 16,    x1: 86,    z0: -37,   z1: 27.4 } },
    { name: '丁浩宸', color: '#00c853', rect: { x0: -6.5,  x1: 46.5,  z0: -73.3, z1: -40.3 } },
    { name: '龚浩翔', color: '#2979ff', rect: { x0: -96,   x1: -13.5, z0: 23,    z1: 80 } },
    { name: '陈艾琳', color: '#d500f9', rect: { x0: -96,   x1: -12,   z0: -6,    z1: 46 } },
    { name: '黄骁',   color: '#b0bec5', rect: { x0: -94,   x1: -74,   z0: 81,    z1: 95 } },
    { name: '叶俊',   color: '#ff1744', rect: { x0: -42,   x1: 10,    z0: -8,    z1: 22 } },
]

const toPx = (x) => (x / SIZE + 0.5) * IMG
const toPy = (z) => (z / SIZE + 0.5) * IMG

// —— 生成 SVG 叠加层：半透明填充方框（无边框），中心只写人名 ——
let svg = `<svg width="${IMG}" height="${IMG}" viewBox="0 0 ${IMG} ${IMG}" xmlns="http://www.w3.org/2000/svg">`
for (const t of territories) {
    const x = toPx(t.rect.x0), y = toPy(t.rect.z0)
    const w = toPx(t.rect.x1) - x, h = toPy(t.rect.z1) - y
    svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${t.color}" fill-opacity="0.35"/>`
    const cx = x + w / 2, cy = y + h / 2
    svg += `<text x="${cx}" y="${cy}" font-family="sans-serif" font-size="40" font-weight="bold" fill="#ffffff" stroke="#000" stroke-width="7" paint-order="stroke" text-anchor="middle" dominant-baseline="central">${t.name}</text>`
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
