/**
 * 「划地盘」登记册 —— 入游戏地图的领地矩形
 *
 * 数据与 docs/划地盘.md 的登记册保持一致；坐标为世界坐标（x/z ∈ [-96, 96]），
 * Map.js 用 worldToMap() 换算成百分比后渲染。
 *
 * 顺序即叠放顺序：后画的在上层（陈艾琳与龚浩翔/须翊恒有交叠，放最后便于看清楚）。
 */
export const territories = [
    { name: '舒雯',   minX: -96,   maxX: -37.2, minZ: -96,   maxZ: -16.2, color: '#b71c1c' },
    { name: '丁浩宸', minX: -6.5,  maxX: 46.5,  minZ: -73.3, maxZ: -40.3, color: '#00838f' },
    { name: '唐一琳', minX: 16,    maxX: 86,    minZ: -37,   maxZ: 27.4,  color: '#ef6c00' },
    { name: '须翊恒', minX: -13.5, maxX: 95.1,  minZ: 28.7,  maxZ: 94.4,  color: '#2e7d32' },
    { name: '龚浩翔', minX: -96,   maxX: -13.5, minZ: 23,    maxZ: 80,    color: '#3949ab' },
    { name: '陈艾琳', minX: -96,   maxX: -12,   minZ: -6,    maxZ: 46,    color: '#00695c' },
]
