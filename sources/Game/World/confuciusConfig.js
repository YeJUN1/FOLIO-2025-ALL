/**
 * 孔子私塾的共享摆放配置（单一事实来源）
 *
 * World.js 读它来「清空私塾周围的树」，Confucius.js 读它来「摆放私塾与孔子」，
 * 两边用同一组坐标，避免改了一处忘了另一处。
 *
 * - position：私塾在世界里的落点（标定自地图截图的蓝框）
 * - clearRadius：以落点为圆心，剔除这个半径内的实例化树木引用（草是程序化散布，不受影响）
 */
export const CONFUCIUS_CONFIG = {
    position: { x: 78.6, z: 41.5 },
    clearRadius: 16,
}
