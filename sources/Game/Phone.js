import { Game } from './Game.js'
import { I18n } from './I18n.js'

// 角标数字压缩：12000 => 12k，120000 => 120k
const formatCompact = (value) =>
{
    if(!Number.isFinite(value))
        return ''

    if(Math.abs(value) < 10000)
        return String(Math.round(value))

    return `${Math.round(value / 1000)}k`
}

/**
 * 游戏手机
 *
 * - Tab 开关（输入框内不抢占 Tab 的焦点切换）
 * - 方向键在应用之间移动焦点，Enter 打开
 * - 分组排列：出行与车辆 / 账户与资产 / 更多
 * - 状态栏显示在线人数与本机时间，图标角标显示余额、车库车辆数、排名与成就数
 */
export class Phone
{
    constructor()
    {
        this.game = Game.getInstance()
        this.modal = this.game.modals.items.get('phone')

        if(!this.modal)
        {
            console.warn('[folio] 游戏手机未找到：index.html 缺少 .js-modal[data-name="phone"]')
            return
        }

        this.element = this.modal.element
        this.timeElement = this.element.querySelector('.js-phone-time')
        this.onlineElement = this.element.querySelector('.js-phone-online')
        this.appElements = []
        this.badgeElements = new Map()

        this.setApps()
        this.setKeyboard()
        this.updateStatus()

        this.modal.events.on('opened', () =>
        {
            this.updateStatus()
        })

        // 每 30 秒刷新一次时间与角标；手机没开也无所谓，开销极小
        this.clockTimer = setInterval(() =>
        {
            this.updateStatus()
        }, 30 * 1000)
    }

    setApps()
    {
        this.appElements = Array.from(this.element.querySelectorAll('[data-phone-app]'))

        this.appElements.forEach((button, index) =>
        {
            // 错峰出现动画的序号
            button.style.setProperty('--phone-app-index', index)

            button.addEventListener('click', () =>
            {
                this.openApp(button.dataset.phoneApp)
            })
        })

        for(const badge of this.element.querySelectorAll('[data-phone-badge]'))
            this.badgeElements.set(badge.dataset.phoneBadge, badge)
    }

    setKeyboard()
    {
        window.addEventListener('keydown', (event) =>
        {
            if(event.code !== 'Tab')
                return

            if(event.repeat || event.ctrlKey || event.altKey || event.metaKey)
                return

            // 正在输入框 / 可编辑区域里：保留浏览器的 Tab 行为
            const active = document.activeElement
            const tagName = active ? active.tagName : ''

            if(tagName === 'INPUT' || tagName === 'TEXTAREA' || (active && active.isContentEditable))
                return

            event.preventDefault()
            this.toggle()
        }, { capture: true })

        window.addEventListener('keydown', (event) =>
        {
            this.onArrowKey(event)
        })
    }

    // 方向键在应用宫格内移动焦点（按几何位置找最接近的一个）
    onArrowKey(event)
    {
        if(!this.modal.isOpen)
            return

        const keys = [ 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End' ]

        if(!keys.includes(event.key))
            return

        // 只在焦点位于手机内部时接管，避免影响其它面板
        if(!this.element.contains(document.activeElement))
            return

        const count = this.appElements.length

        if(count === 0)
            return

        if(event.key === 'Home')
        {
            event.preventDefault()
            this.appElements[0].focus()
            return
        }

        if(event.key === 'End')
        {
            event.preventDefault()
            this.appElements[count - 1].focus()
            return
        }

        const current = document.activeElement
        const currentRect = current.getBoundingClientRect()

        let best = null
        let bestScore = Infinity

        for(const item of this.appElements)
        {
            if(item === current)
                continue

            const rect = item.getBoundingClientRect()
            const dx = rect.left - currentRect.left
            const dy = rect.top - currentRect.top

            let primary = 0
            let secondary = 0

            if(event.key === 'ArrowRight')
            {
                if(dx <= 1)
                    continue

                primary = dx
                secondary = Math.abs(dy)
            }
            else if(event.key === 'ArrowLeft')
            {
                if(dx >= -1)
                    continue

                primary = -dx
                secondary = Math.abs(dy)
            }
            else if(event.key === 'ArrowDown')
            {
                if(dy <= 1)
                    continue

                primary = dy
                secondary = Math.abs(dx)
            }
            else
            {
                if(dy >= -1)
                    continue

                primary = -dy
                secondary = Math.abs(dx)
            }

            const score = primary + secondary * 2

            if(score < bestScore)
            {
                bestScore = score
                best = item
            }
        }

        event.preventDefault()

        if(best)
            best.focus()
    }

    updateStatus()
    {
        this.updateClock()
        this.updateOnline()
        this.updateBadges()
    }

    updateClock()
    {
        if(!this.timeElement)
            return

        const date = new Date()
        const hours = String(date.getHours()).padStart(2, '0')
        const minutes = String(date.getMinutes()).padStart(2, '0')

        this.timeElement.textContent = `${hours}:${minutes}`
    }

    updateOnline()
    {
        if(!this.onlineElement)
            return

        const points = this.game.points
        const players = points && points.online ? points.online.players : null
        const count = Array.isArray(players) ? players.length : 0

        this.onlineElement.textContent = count > 0 ? String(count) : '–'
    }

    updateBadges()
    {
        const points = this.game.points
        const factory = this.game.world.carFactoryService
        const achievements = this.game.achievements
        const progress = achievements ? achievements.globalProgress : null

        // 积分余额（不高亮 0 分，避免噪音）
        const balance = points && points.pointsReady ? points.state.balance : 0
        this.setBadge('points', balance > 0 ? formatCompact(balance) : '')

        // 车库已交付车辆数
        const carCount = factory && Array.isArray(factory.cars) ? factory.cars.length : 0
        this.setBadge('collect', carCount > 0 ? String(carCount) : '')

        // 排行榜名次
        const rank = points && points.online ? points.online.rank : 0
        this.setBadge('rankings', rank > 0 ? `#${rank}` : '')

        // 已达成的成就数
        const achieved = progress ? progress.achievedCount : 0
        this.setBadge('achievements', achieved > 0 ? String(achieved) : '')
    }

    setBadge(name, text)
    {
        const element = this.badgeElements.get(name)

        if(!element)
            return

        element.textContent = text

        if(text)
            element.removeAttribute('hidden')
        else
            element.setAttribute('hidden', '')
    }

    toggle()
    {
        if(this.modal.isOpen)
            this.game.modals.close()
        else
            this.game.modals.open('phone')
    }

    openApp(app)
    {
        this.game.modals.close()

        if(app === 'map')
        {
            this.game.modals.open('map')
        }
        else if(app === 'points' || app === 'rankings' || app === 'ledger' || app === 'transfer')
        {
            this.game.points.setPane(app === 'points' ? 'overview' : app)
            this.game.points.togglePanel(true)
        }
        else if(app === 'factory' || app === 'tune' || app === 'collect' || app === 'showroom')
        {
            if(this.game.world.carFactoryService)
                this.game.world.carFactoryService.panel.open(app)
            else
                this.game.notifications.show(I18n.t('phone.factoryLoading'))
        }
        else if(app === 'achievements' || app === 'controls')
        {
            this.game.menu.open(app)
        }
        else if(app === 'account')
        {
            this.game.modals.open('account')
        }
        else if(app === 'settings')
        {
            this.game.menu.open('options')
        }
    }
}
