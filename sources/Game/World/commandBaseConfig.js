/**
 * 指挥基地的共享摆放配置（单一事实来源）
 *
 * World.js 读它来「清空基地周围的树」，CommandBase.js 读它来「摆放基地」，
 * 两边用同一组坐标，避免改了一处忘了另一处。
 *
 * - position：基地在世界里的落点（沿用原私塾标定位置）
 * - clearRadius：以落点为圆心，剔除这个半径内的实例化树木引用（草是程序化散布，不受影响）
 */
export const COMMAND_BASE_CONFIG = {
    position: { x: 78.6, z: 41.5 },
    clearRadius: 16,

    // 基地按 Q 后整屏内嵌的 DeepTutor 聊天页（combo 模式锁在其原生 UI 里）。
    // 默认连本机 `deeptutor start` 起的 3782；换机器/换端口在 .env 里设 VITE_DEEPTUTOR_URL。
    // 进入模态时 CommandBase.js 把 iframe.src 设成这里，关闭时清空。
    deeptutor: { url: import.meta.env.VITE_DEEPTUTOR_URL || 'http://localhost:3782/chat?embed=combo' },
}
