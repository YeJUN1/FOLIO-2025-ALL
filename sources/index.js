import './threejs-override.js'
import './Game/I18n.js'
import gsap from 'gsap'
import { Account } from './Game/Account.js'
import { Game } from './Game/Game.js'
import consoleLog from './data/consoleLog.js'

// gsap 默认的 lagSmoothing 会在单帧超过 500ms 时只按 33ms 计这一帧。
// 低帧率的机器（Safari 开场编译 shader 时可能只有 1~2 fps）会因此把 5 秒的
// 开场动画拖成一分多钟，看起来就是卡在紫色网格上。关掉它，动画按真实时间走完。
gsap.ticker.lagSmoothing(0)

// 线上没有控制台：一旦出错，直接把原因显示在屏幕上，并顺手打到服务器日志里。
// 玩家截个图就能定位；以前只会静默停在紫色网格上，什么线索都没有。
const reportFatal = (() =>
{
    let lastMessage = ''

    return (message) =>
    {
        message = String(message || 'unknown error')

        if(message === lastMessage)
            return

        lastMessage = message

        let element = document.querySelector('.js-fatal')

        if(!element)
        {
            element = document.createElement('div')
            element.className = 'js-fatal'
            element.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:99999;padding:12px 14px;border-radius:10px;background:rgba(42,10,14,.94);color:#ffd9dd;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;max-height:42vh;overflow:auto;box-shadow:0 10px 30px rgba(0,0,0,.45)'
            document.body.appendChild(element)
        }

        element.textContent = '出错了，请把这张截图发给我：\n' + message

        try
        {
            const beacon = new Image()
            beacon.src = '/api/client-error?m=' + encodeURIComponent(message.slice(0, 400))
        }
        catch
        {}
    }
})()

window.addEventListener('error', (event) =>
{
    reportFatal(`${event.message} @ ${event.filename || '?'}:${event.lineno || 0}`)
})

window.addEventListener('unhandledrejection', (event) =>
{
    const reason = event.reason
    reportFatal(reason && reason.stack ? reason.stack : String(reason))
})

if(import.meta.env.VITE_LOG)
    console.log(
        ...consoleLog
    )

// 登录门禁：游戏先建起来，给登录界面当实景（世界在渲染、昼夜在走），
// 但操作权被 Account 扣着，注册 / 登录成功、进度跟服务器合并完才交给玩家。
// 门禁期间进度字段的 localStorage 写入会被丢弃，免得本地旧进度反过来覆盖服务器那一份。
const account = new Account()
account.guardProgressWrites()

const game = new Game()
account.attach(game)

// 开发模式下留一个调试把手：控制台里能看门禁状态（window.account.gated、
// window.account.game.inputs.locked、--account-tint 这一类），不进生产包
if(import.meta.env.DEV)
    window.account = account

await account.ready()

if(import.meta.env.VITE_GAME_PUBLIC)
    window.game = game
