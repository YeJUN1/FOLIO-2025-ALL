import gsap from 'gsap'
import { clamp } from 'three/src/math/MathUtils.js'
import { Account } from './Account.js'
import { Game } from './Game.js'
import { STORAGE_KEY, TIERS, getTier } from './PointsConfig.js'
import { I18n } from './I18n.js'

// 段位图标：内联 SVG，颜色由 currentColor 继承段位色
const TIER_ICONS = {
    Rookie: '<circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2"/>',
    Rover: '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>',
    Drifter: '<path d="M3 16c4.5 0 5.5-6 9-6s4.5 4 9 4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
    Ace: '<path d="M12 3.2l2.6 5.4 5.9.9-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.9z" fill="currentColor"/>',
    Legend: '<path d="M3.5 18h17l-1.8-8.6-4.7 3.2L12 6.2l-2 6.4-4.7-3.2z" fill="currentColor"/>',
    Mythic: '<path d="M12 2.8l7.2 6.1L12 21.2 4.8 8.9z" fill="currentColor"/>',
}

/**
 * 积分系统（账号统一版）
 *
 * 账号就是积分账户：余额、流水、排行榜全部存在账号服务（account-login/server）的 SQLite 里。
 * - 必须登录后才能用；新账号 0 分起步，只有管理员能加分
 * - 玩家之间按用户名转账，对方不在线也能收
 * - 多人服务（multiplayer/server.js）只同步在线状态，余额变化时推一条 pointsUpdated
 * - 旧的 localStorage 积分（folioPoints / folioNickname）不再读取，进游戏时清掉
 */
export class Points
{
    static PANES = [ 'overview', 'rankings', 'ledger', 'transfer', 'rules' ]

    constructor()
    {
        this.game = Game.getInstance()

        // 余额 / 流水 / 排行榜都从账号服务拉，本地只留本次会话的统计
        this.state = this.defaultState()
        this.nickname = ''
        this.username = ''
        this.account = null
        this.pointsReady = false
        this.ranking = []
        this.onlineUsernames = new Set()
        this.presenceSignature = ''
        this.online = { players: [], rank: 0, count: 0 }
        this.session = { start: Date.now(), sent: 0, received: 0, count: 0 }
        this.displayedBalance = this.state.balance
        this.tierIndex = getTier(this.state.balance).index
        this.activePane = 'overview'
        this.panelOpen = false
        this.presenceTimer = 0
        this.hudTimer = 0
        this.rankNotifyAt = 0
        this.targetUsername = ''
        this.transferAmount = ''
        this.transferPending = false
        this.transferStatus = { text: '', type: '' }
        this.mintAmount = ''
        this.mintPending = false
        this.mintStatus = { text: '', type: '' }
        this.isAdmin = false
        this.mintTarget = ''
        this.ledgerFilter = 'all'
        this.focusMint = false
        this.refreshTimer = null

        // 旧版本的本地积分作废，不再读取
        try
        {
            localStorage.removeItem(STORAGE_KEY)
            localStorage.removeItem('folioNickname')
        }
        catch
        {
            // 清不掉也不影响
        }

        this.setSounds()
        this.setElement()
        this.refreshStatus()
        this.renderPanel()

        I18n.onChange(() =>
        {
            I18n.apply(this.element)
            this.renderStatus()

            if(this.panelOpen)
                this.renderPanel()
        })

        this.game.ticker.events.on('tick', () =>
        {
            this.update()
        }, 11)

        // 游戏比登录先建起来，这里等账号就绪后再连服务
        this.waitForLogin()
    }

    // ---- 存档（只留本次会话统计，余额不落本地） ----

    defaultState()
    {
        return {
            balance: 0,
            synced: false,
            publicLedger: [],
            stats: {
                sent: 0,
                received: 0,
                sentVolume: 0,
                receivedVolume: 0,
            },
        }
    }

    // ---- 音效 ----

    setSounds()
    {
        this.sounds = {}

        this.sounds.gain = this.game.audio.register({
            path: 'sounds/achievements/Money Reward 2.mp3',
            autoplay: false,
            loop: false,
            volume: 0.22,
            antiSpam: 0.12,
        })

        this.sounds.level = this.game.audio.register({
            path: 'sounds/swoosh/Swoosh 02.mp3',
            autoplay: false,
            loop: false,
            volume: 0.3,
            antiSpam: 0.5,
        })
    }

    // ---- DOM ----

    setElement()
    {
        this.element = document.createElement('div')
        this.element.classList.add('points-ui')
        this.element.innerHTML = /* html */`
            <button class="points-badge js-points-badge" aria-expanded="false" data-i18n-aria="points.title">
                <span class="points-ring">
                    <svg viewBox="0 0 48 48" aria-hidden="true">
                        <circle class="track" cx="24" cy="24" r="20"></circle>
                        <circle class="fill js-points-ring" cx="24" cy="24" r="20"></circle>
                    </svg>
                    <span class="level js-points-level">1</span>
                </span>
                <span class="points-meta">
                    <span class="tier js-points-tier">Rookie</span>
                    <span class="value js-points-value">0</span>
                </span>
                <span class="points-rank js-points-rank">#1</span>
                <span class="points-flow js-points-flow"></span>
            </button>

            <span class="points-float js-points-float"></span>

            <div class="points-panel js-points-panel">
                <header class="points-head">
                    <span class="profile-avatar js-profile-avatar">P</span>
                    <div class="titles">
                        <div class="title-row">
                            <span class="title js-profile-name">Player</span>
                            <button class="profile-rename js-profile-rename" title="改名">&#9998;</button>
                            <button class="profile-rename profile-del js-profile-del" title="删除账号">&#128465;</button>
                        </div>
                        <div class="sub js-points-sub">Rookie · 0 / 400</div>
                    </div>
                    <div class="profile-level">
                        <span class="profile-level-num js-profile-level">1</span>
                        <span class="profile-level-label">LV</span>
                    </div>
                    <button class="points-close js-points-close" data-i18n-aria="points.close">&#215;</button>
                </header>
                <div class="profile-track"><span class="profile-fill js-profile-fill"></span></div>
                <form class="profile-form js-profile-form" hidden>
                    <input class="js-profile-input" maxlength="16" autocomplete="off" spellcheck="false" placeholder="2~16 位，中文/字母/数字/_/-">
                    <button type="submit">保存</button>
                    <button type="button" class="js-profile-cancel">取消</button>
                </form>
                <nav class="points-tabs">
                    <button class="js-points-tab is-active" data-pane="overview" data-i18n="points.tab.overview">Overview</button>
                    <button class="js-points-tab" data-pane="rankings" data-i18n="points.tab.rankings">Rankings</button>
                    <button class="js-points-tab" data-pane="ledger" data-i18n="points.tab.ledger">Ledger</button>
                    <button class="js-points-tab" data-pane="transfer" data-i18n="points.tab.transfer">Transfer</button>
                    <button class="js-points-tab" data-pane="rules" data-i18n="points.tab.rules">Rules</button>
                </nav>
                <div class="points-body js-points-body">
                    <section class="points-pane js-points-pane" data-pane="overview"></section>
                    <section class="points-pane js-points-pane" data-pane="rankings" hidden></section>
                    <section class="points-pane js-points-pane" data-pane="ledger" hidden></section>
                    <section class="points-pane js-points-pane" data-pane="transfer" hidden></section>
                    <section class="points-pane js-points-pane" data-pane="rules" hidden></section>
                </div>
            </div>
        `

        this.game.domElement.append(this.element)
        I18n.apply(this.element)

        this.badgeElement = this.element.querySelector('.js-points-badge')
        this.ringElement = this.element.querySelector('.js-points-ring')
        this.levelElement = this.element.querySelector('.js-points-level')
        this.tierElement = this.element.querySelector('.js-points-tier')
        this.valueElement = this.element.querySelector('.js-points-value')
        this.rankElement = this.element.querySelector('.js-points-rank')
        this.flowElement = this.element.querySelector('.js-points-flow')
        this.floatElement = this.element.querySelector('.js-points-float')
        this.panelElement = this.element.querySelector('.js-points-panel')
        this.subElement = this.element.querySelector('.js-points-sub')
        this.profileNameElement = this.element.querySelector('.js-profile-name')
        this.profileAvatarElement = this.element.querySelector('.js-profile-avatar')
        this.profileLevelElement = this.element.querySelector('.js-profile-level')
        this.profileFillElement = this.element.querySelector('.js-profile-fill')
        this.profileRenameElement = this.element.querySelector('.js-profile-rename')
        this.profileFormElement = this.element.querySelector('.js-profile-form')
        this.profileInputElement = this.element.querySelector('.js-profile-input')
        this.profileDelElement = this.element.querySelector('.js-profile-del')
        this.bodyElement = this.element.querySelector('.js-points-body')
        this.tabElements = [ ...this.element.querySelectorAll('.js-points-tab') ]
        this.paneElements = [ ...this.element.querySelectorAll('.js-points-pane') ]

        // 环形进度：2πr
        this.ringLength = 2 * Math.PI * 20
        this.ringElement.style.strokeDasharray = `${this.ringLength}`

        // 首屏直接显示缓存余额，避免 HUD 从 0 开始
        this.valueElement.textContent = this.state.balance.toLocaleString('en-US')

        this.badgeElement.addEventListener('click', (event) =>
        {
            event.preventDefault()
            event.stopPropagation()
            this.togglePanel()
        })

        this.element.querySelector('.js-points-close').addEventListener('click', (event) =>
        {
            event.preventDefault()
            this.togglePanel(false)
        })

        this.profileRenameElement.addEventListener('click', (event) =>
        {
            event.preventDefault()
            this.profileFormElement.hidden = false
            this.profileInputElement.value = this.nickname || this.username
            this.profileInputElement.focus()
            this.profileInputElement.select()
        })

        this.profileFormElement.querySelector('.js-profile-cancel').addEventListener('click', () =>
        {
            this.profileFormElement.hidden = true
        })

        this.profileFormElement.addEventListener('submit', (event) =>
        {
            event.preventDefault()
            this.submitRename()
        })

        // 删除账号：连问两次，第二次还点确定才真的删；删完头像位置炸一下再回登录
        this.profileDelElement.addEventListener('click', async (event) =>
        {
            event.preventDefault()

            const confirmText = '你确定吗，这是删除账号！！！'

            // 连问两次：删除不可逆，避免手滑
            if(!await this.confirmDelete(confirmText))
                return

            if(!await this.confirmDelete(confirmText))
                return

            try
            {
                const response = await fetch('/api/account/delete', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${this.account.getToken()}` },
                })

                const data = await response.json().catch(() => ({}))

                if(!response.ok)
                {
                    this.toast?.('删除失败')
                    return
                }

                this.playAvatarEaster()

                this.toast?.(data.adminNameKept
                    ? '账号已删除；这个名字还在管理员名单里，重新注册可恢复权限'
                    : '账号已删除')

                window.setTimeout(() => this.account.logout(), 2600)
            }
            catch
            {
                this.toast?.('网络错误，删除失败')
            }
        })

        for(const tab of this.tabElements)
        {
            tab.addEventListener('click', (event) =>
            {
                event.preventDefault()
                this.setPane(tab.dataset.pane)
            })
        }

        this.panelElement.addEventListener('click', (event) =>
        {
            event.stopPropagation()

            // 点一下积分面板就把它叠到地图等浮层之上
            if(this.panelOpen)
                this.game.bringToFront(this.element)
        })

        this.element.addEventListener('keydown', (event) =>
        {
            if(event.code === 'Escape' && this.panelOpen)
                this.togglePanel(false)
        })
    }

    // ---- 账号与网络 ----

    // 游戏比登录先建起来：等 Account 拿到 token 和 user 再开始同步
    waitForLogin()
    {
        const account = Account.getInstance()

        if(!account || !account.getToken() || !account.user)
        {
            window.setTimeout(() => this.waitForLogin(), 300)
            return
        }

        this.startSession(account)
    }

    startSession(account)
    {
        this.account = account
        this.username = account.user.username
        this.nickname = account.user.nickname || account.user.username
        this.isAdmin = account.user.role === 'admin'
        this.pointsReady = true
        this.renderProfile()

        this.setNetwork()
        this.refreshPoints()
        this.refreshLeaderboard()

        // WS 只在余额变化时推通知；再兜一个低频轮询，防止漏消息
        this.refreshTimer = window.setInterval(() =>
        {
            this.refreshPoints()
            this.refreshLeaderboard()
        }, 15000)

        if(this.panelOpen)
            this.renderPanel()
    }

    setNetwork()
    {
        const server = this.game.server

        if(!server)
            return

        server.start()

        server.events.on('connected', () =>
        {
            this.sendPresence()
            this.refreshPoints()
            this.refreshLeaderboard()
        })

        server.events.on('disconnected', () =>
        {
            this.onlineUsernames.clear()
            this.online.players = []
            this.online.count = this.ranking.length
            this.presenceSignature = ''
            this.renderRankBadge()

            if(this.panelOpen)
                this.renderPanel()
        })

        server.events.on('message', (data) =>
        {
            this.onMessage(data)
        })
    }

    onMessage(data)
    {
        if(!data || typeof data.type !== 'string')
            return

        if(data.type === 'welcome')
            this.onPresence({ players: data.players, count: data.count })
        else if(data.type === 'presence')
            this.onPresence(data)
        else if(data.type === 'pointsUpdated')
            this.onPointsUpdated(data)
    }

    // 在线状态：只更新「谁在线」，余额与排名仍以账号库为准
    onPresence(data)
    {
        const players = Array.isArray(data.players) ? data.players : []
        const signature = players.map((player) => player.username).sort().join(',')

        this.online.players = players
        this.onlineUsernames = new Set(players.map((player) => player.username))
        this.online.count = this.ranking.length

        if(signature !== this.presenceSignature)
        {
            this.presenceSignature = signature

            if(this.panelOpen)
                this.renderPaneOnly(this.activePane)
        }

        this.renderRankBadge()
    }

    // 账号服务改完账，多人服务广播过来：当事人（和管理员）去刷新
    onPointsUpdated(data)
    {
        const usernames = Array.isArray(data.usernames) ? data.usernames : []

        if(usernames.length && !usernames.includes(this.username) && !this.isAdmin)
            return

        this.refreshPoints()
        this.refreshLeaderboard()
    }

    async refreshPoints()
    {
        if(!this.account)
            return

        const result = await this.account.request('/api/points')

        if(!result.ok || !result.data)
            return

        const data = result.data

        if(data.user)
        {
            if(typeof data.user.nickname === 'string')
                this.nickname = data.user.nickname

            this.isAdmin = data.user.role === 'admin'
        }

        this.state.publicLedger = Array.isArray(data.ledger) ? data.ledger.slice(0, 100) : []
        this.applyBalance(data.balance)

        if(this.panelOpen)
            this.renderPaneOnly(this.activePane)
    }

    async refreshLeaderboard()
    {
        if(!this.account)
            return

        const result = await this.account.request('/api/points/leaderboard')

        if(!result.ok || !result.data)
            return

        const players = Array.isArray(result.data.players) ? result.data.players : []
        const previousRank = this.online.rank

        this.ranking = players
        this.online.count = Number.isFinite(result.data.count) ? result.data.count : players.length
        this.online.rank = result.data.me ? result.data.me.rank : 0

        this.renderRankBadge()
        this.notifyRankChange(previousRank, this.online.rank)

        if(this.panelOpen && this.activePane !== 'transfer')
            this.renderPaneOnly(this.activePane)
    }

    sendPresence()
    {
        const server = this.game.server

        if(!server || !server.connected)
            return

        const { index, tier } = getTier(this.state.balance)
        const vehicle = this.game.physicalVehicle

        server.send({
            type: 'score',
            tier: tier.name,
            level: index + 1,
            speed: vehicle ? vehicle.xzSpeed : 0,
            position: vehicle ? { x: vehicle.position.x, z: vehicle.position.z } : { x: 0, z: 0 },
        })
    }

    notifyRankChange(previous, current)
    {
        if(!previous || !current || previous === current || this.online.count < 2)
            return

        const now = performance.now()

        if(now - this.rankNotifyAt < 3000)
            return

        this.rankNotifyAt = now

        this.game.notifications?.show(/* html */`
            <div class="top"><div class="title">${I18n.t(current < previous ? 'points.rankUp' : 'points.rankDown')}</div></div>
            <div class="bottom"><div class="description">${I18n.t('points.rankNow', { rank: current, count: this.online.count })}</div></div>
        `, '', 2.5)
    }

    renderRankBadge()
    {
        if(this.online.rank > 0 && this.online.count > 1)
        {
            this.rankElement.textContent = `#${this.online.rank}`
            this.rankElement.classList.add('is-visible')
        }
        else
        {
            this.rankElement.classList.remove('is-visible')
        }
    }

    // ---- 转账 ----

    async sendTransfer()
    {
        if(this.transferPending || !this.account)
            return

        const target = this.targetUsername.trim()

        if(!target)
        {
            this.setTransferStatus(I18n.t('points.pickPlayer'), 'error')
            return
        }

        const amount = Math.round(Number(this.transferAmount))

        if(!Number.isFinite(amount) || amount <= 0)
        {
            this.setTransferStatus(I18n.t('points.amountPositive'), 'error')
            return
        }

        if(amount > this.state.balance)
        {
            this.setTransferStatus(I18n.t('points.notEnough'), 'error')
            return
        }

        this.transferPending = true
        this.setTransferStatus(I18n.t('points.sending', { amount: amount.toLocaleString('en-US'), name: target }), 'pending')
        this.updateTransferButton()

        const result = await this.account.request('/api/points/transfer', { body: { to: target, amount } })

        this.transferPending = false

        if(!result.ok)
        {
            this.setTransferStatus(transferReason(result.error), 'error')
            this.updateTransferButton()
            return
        }

        const peerName = result.data.peer?.name || target
        const balance = Number.isFinite(result.data.balance) ? result.data.balance : this.state.balance

        this.transferAmount = ''
        this.targetUsername = ''
        this.transferStatus = {
            text: I18n.t('points.sent', { amount: amount.toLocaleString('en-US'), name: peerName }),
            type: 'success',
        }

        this.session.sent += amount
        this.session.count++
        this.state.stats.sent++
        this.state.stats.sentVolume += amount

        this.applyBalance(balance)

        this.sounds.gain.play()
        this.showFloat(`-${amount.toLocaleString('en-US')} → ${peerName}`)
        this.showFlow(-amount)

        this.refreshPoints()
        this.refreshLeaderboard()

        if(this.panelOpen)
            this.renderPanel()
    }

    // ---- 管理员加分 ----

    async sendMint()
    {
        if(this.mintPending || !this.account)
            return

        const amount = Math.round(Number(this.mintAmount))

        if(!Number.isFinite(amount) || amount <= 0)
        {
            this.setMintStatus(I18n.t('points.amountPositive'), 'error')
            return
        }

        this.mintPending = true
        this.setMintStatus(I18n.t('points.adding', { amount: amount.toLocaleString('en-US') }), 'pending')
        this.updateMintButton()

        const target = this.mintTarget.trim()
        const result = await this.account.request('/api/points/mint', {
            body: target ? { to: target, amount } : { amount },
        })

        this.mintPending = false

        if(!result.ok)
        {
            const key = result.error === 'amount' ? 'points.invalidAmount'
                : result.error === 'forbidden' ? 'points.forbidden'
                    : result.error === 'notRegistered' ? 'points.reason.notRegistered'
                        : 'points.mintFailed'

            this.setMintStatus(I18n.t(key), 'error')
            this.updateMintButton()
            return
        }

        const data = result.data
        const isSelf = !!data.self
        const name = data.target?.name || target || this.nickname

        this.mintAmount = ''
        this.mintStatus = {
            text: isSelf
                ? I18n.t('points.added', { amount: amount.toLocaleString('en-US') })
                : I18n.t('points.mintSent', { amount: amount.toLocaleString('en-US'), name: escapeHtml(name) }),
            type: 'success',
        }
        this.focusMint = true

        if(isSelf)
        {
            const balance = Number.isFinite(data.balance) ? data.balance : this.state.balance + amount

            this.session.received += amount
            this.session.count++
            this.state.stats.received++
            this.state.stats.receivedVolume += amount

            this.applyBalance(balance)
            this.showFloat(`+${amount.toLocaleString('en-US')}`)
            this.showFlow(amount)
        }

        this.sounds.gain.play()
        this.refreshPoints()
        this.refreshLeaderboard()

        if(this.panelOpen)
            this.renderPanel()
    }

    setMintStatus(text, type)
    {
        this.mintStatus = { text, type }

        if(!this.mintStatusElement?.isConnected)
            return

        this.mintStatusElement.textContent = text
        this.mintStatusElement.className = `transfer-status js-mint-status${type ? ` is-${type}` : ''}`
    }

    updateMintButton()
    {
        if(!this.mintButtonElement?.isConnected)
            return

        this.mintButtonElement.disabled = this.mintPending
        this.mintButtonElement.textContent = I18n.t(this.mintPending ? 'points.addingButton' : 'points.add')
    }

    setTransferStatus(text, type)
    {
        this.transferStatus = { text, type }

        if(this.statusElement?.isConnected)
        {
            this.statusElement.textContent = text
            this.statusElement.className = `transfer-status js-transfer-status${type ? ` is-${type}` : ''}`
        }
    }

    updateTransferButton()
    {
        if(!this.buttonElement?.isConnected)
            return

        const disabled = !this.account || !this.targetUsername.trim() || this.transferPending

        this.buttonElement.disabled = disabled
        this.buttonElement.textContent = I18n.t(this.transferPending ? 'points.sendingButton' : 'points.send')
    }

    // ---- 余额 ----

    applyBalance(value)
    {
        if(!Number.isFinite(value))
            return

        const next = Math.max(0, Math.round(value))

        if(next === this.state.balance)
        {
            this.state.synced = true
            return
        }

        this.state.balance = next
        this.state.synced = true

        const { index } = getTier(next)

        if(index > this.tierIndex)
        {
            this.tierIndex = index
            this.sounds.level.play()

            this.element.classList.add('is-levelup')
            window.setTimeout(() => this.element.classList.remove('is-levelup'), 1800)

            this.game.notifications?.show(/* html */`
                <div class="top"><div class="title">${I18n.t('points.newTier')}</div></div>
                <div class="bottom"><div class="description">${I18n.t('points.level', { tier: tierLabel(TIERS[index].name), level: index + 1 })}</div></div>
            `, '', 3.5)
        }
        else if(index < this.tierIndex)
        {
            this.tierIndex = index
        }

        this.renderStatus()
    }

    // ---- 每帧 ----

    update()
    {
        const delta = this.game.ticker.delta

        // 上报在线状态（每 2 秒）
        this.presenceTimer += delta
        if(this.presenceTimer > 2)
        {
            this.presenceTimer = 0
            this.sendPresence()
        }

        // HUD（每 0.15 秒）
        this.hudTimer += delta
        if(this.hudTimer > 0.15)
        {
            this.hudTimer = 0
            this.renderHud()
        }
    }

    // ---- 段位与 HUD ----

    refreshStatus()
    {
        this.tierIndex = getTier(this.state.balance).index
        this.renderStatus()
    }

    renderStatus()
    {
        const { index, tier, next } = getTier(this.state.balance)
        const color = tier.color

        this.element.style.setProperty('--tier-color', color)

        this.levelElement.textContent = index + 1
        this.tierElement.textContent = tierLabel(tier.name)

        // 当前档位内进度
        const start = tier.at
        const end = next ? next.at : tier.at * 2 || 1
        const within = next ? clamp((this.state.balance - start) / (end - start), 0, 1) : 1

        this.ringElement.style.strokeDashoffset = `${this.ringLength * (1 - within)}`

        const nextText = next
            ? `${this.state.balance.toLocaleString('en-US')} / ${next.at.toLocaleString('en-US')}`
            : `${this.state.balance.toLocaleString('en-US')} · ${I18n.t('points.maxTier')}`

        this.subElement.textContent = `${tierLabel(tier.name)} · ${nextText}`

        // 主页头部：等级、进度条、头像配色
        this.profileLevelElement.textContent = index + 1
        this.profileFillElement.style.width = `${(within * 100).toFixed(1)}%`
        this.profileAvatarElement.style.setProperty('--tier-color', color)
    }

    // 刷新主页头部的昵称与首字母头像（彩蛋播完也回到这里）
    renderProfile()
    {
        const name = this.nickname || this.username || 'Player'
        this.profileNameElement.textContent = name
        this.profileAvatarElement.textContent = name.slice(0, 1).toUpperCase()
    }

    // 游戏内确认弹窗：返回 Promise<boolean>
    confirmDelete(text)
    {
        return new Promise((resolve) =>
        {
            const mask = document.createElement('div')
            mask.className = 'points-confirm'
            mask.innerHTML = `
                <div class="points-confirm-box">
                    <p class="points-confirm-text">${text}</p>
                    <div class="points-confirm-actions">
                        <button type="button" class="points-confirm-cancel">取消</button>
                        <button type="button" class="points-confirm-ok">确定</button>
                    </div>
                </div>`

            const close = (result) =>
            {
                mask.remove()
                resolve(result)
            }

            mask.addEventListener('click', (event) => event.stopPropagation())
            mask.querySelector('.points-confirm-cancel').addEventListener('click', () => close(false))
            mask.querySelector('.points-confirm-ok').addEventListener('click', () => close(true))

            this.panelElement.appendChild(mask)
        })
    }

    // 彩蛋：头像位置播放一次维什戴尔动图，播完换回首字母
    playAvatarEaster()
    {
        if(this.easterTimer)
            window.clearTimeout(this.easterTimer)

        // 加上时间戳，保证每次点击都从头重播，而不是停在缓存里的最后一帧
        this.profileAvatarElement.innerHTML = `<img src="/easter/vishel.gif?t=${Date.now()}" alt="" draggable="false">`

        // 83 帧 × 30ms ≈ 2.5 秒，播完把首字母头像换回来
        this.easterTimer = window.setTimeout(() =>
        {
            this.easterTimer = null
            this.renderProfile()
        }, 2600)
    }

    async submitRename()
    {
        const next = this.profileInputElement.value.trim()

        if(!/^[\u4e00-\u9fa5A-Za-z0-9_-]{2,16}$/.test(next))
        {
            this.toast?.('2~16 位，只能中文、字母、数字、_ 或 -')
            return
        }

        if(next.toLowerCase() === this.username)
        {
            this.profileFormElement.hidden = true
            return
        }

        try
        {
            const response = await fetch('/api/rename', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.account.getToken()}`,
                },
                body: JSON.stringify({ name: next }),
            })

            const data = await response.json().catch(() => ({}))

            if(!response.ok)
            {
                this.toast?.(data.error === 'registered' ? '这个名字已经被占用了' : '改名失败')
                return
            }

            this.username = data.user.username
            this.nickname = data.user.nickname || next
            this.profileFormElement.hidden = true
            this.renderProfile()
        }
        catch
        {
            this.toast?.('网络错误，改名失败')
        }
    }

    renderHud()
    {
        // 余额平滑滚动
        if(Math.abs(this.state.balance - this.displayedBalance) > 0.5)
        {
            this.displayedBalance += (this.state.balance - this.displayedBalance) * 0.2
            this.valueElement.textContent = Math.round(this.displayedBalance).toLocaleString('en-US')
        }
        else if(this.displayedBalance !== this.state.balance)
        {
            this.displayedBalance = this.state.balance
            this.valueElement.textContent = this.state.balance.toLocaleString('en-US')
        }
    }

    showFloat(text)
    {
        this.floatElement.textContent = text
        this.floatElement.classList.remove('is-showing')
        void this.floatElement.offsetWidth
        this.floatElement.classList.add('is-showing')

        gsap.fromTo(this.badgeElement, { scale: 1.08 }, { scale: 1, duration: 0.45, ease: 'back.out(3)', overwrite: true })
    }

    showFlow(delta)
    {
        const positive = delta >= 0

        this.flowElement.textContent = `${positive ? '+' : '-'}${Math.abs(delta).toLocaleString('en-US')}`
        this.flowElement.classList.toggle('is-positive', positive)
        this.flowElement.classList.toggle('is-negative', !positive)
        this.flowElement.classList.add('is-visible')

        clearTimeout(this.flowTimer)
        this.flowTimer = window.setTimeout(() =>
        {
            this.flowElement.classList.remove('is-visible')
        }, 4000)
    }

    // ---- 面板 ----

    togglePanel(force)
    {
        this.panelOpen = typeof force === 'boolean' ? force : !this.panelOpen

        this.element.classList.toggle('is-open', this.panelOpen)
        this.badgeElement.setAttribute('aria-expanded', this.panelOpen ? 'true' : 'false')

        if(this.panelOpen)
        {
            // 后展开的浮层在上；期间隐藏头顶名牌（与模态共用来源计数）
            this.game.bringToFront(this.element)
            this.game.blockNametags('points')
            this.renderPanel()
        }
        else
        {
            this.game.unblockNametags('points')
        }
    }

    setPane(name)
    {
        this.activePane = Points.PANES.includes(name) ? name : 'overview'

        for(const tab of this.tabElements)
            tab.classList.toggle('is-active', tab.dataset.pane === this.activePane)

        for(const pane of this.paneElements)
            pane.hidden = pane.dataset.pane !== this.activePane

        if(this.panelOpen)
        {
            const pane = this.paneElements.find((element) => element.dataset.pane === this.activePane)

            if(pane)
                this.renderPane(pane)
        }
    }

    renderPanel()
    {
        this.renderStatus()
        this.setPane(this.activePane)
    }

    renderPaneOnly(name)
    {
        const pane = this.paneElements.find((element) => element.dataset.pane === name)

        if(pane)
            this.renderPane(pane)
    }

    renderPane(pane)
    {
        if(pane.dataset.pane === 'overview') this.renderOverview(pane)
        else if(pane.dataset.pane === 'ledger') this.renderLedger(pane)
        else if(pane.dataset.pane === 'transfer') this.renderTransfer(pane)
        else if(pane.dataset.pane === 'rankings') this.renderRankings(pane)
        else if(pane.dataset.pane === 'rules') this.renderRules(pane)
    }

    renderRules(pane)
    {
        pane.innerHTML = /* html */`
            <div class="rules-list">
                <div class="rule-row">
                    <div class="rule-info">
                        <div class="rule-title" data-i18n="points.rules.showcase">Showcase</div>
                        <div class="rule-hint" data-i18n="points.rules.showcaseHint">Any level of polish counts</div>
                    </div>
                    <div class="rule-value" data-i18n="points.rules.showcaseValue">+300</div>
                </div>
                <div class="rule-row">
                    <div class="rule-info">
                        <div class="rule-title" data-i18n="points.rules.feature">New feature</div>
                        <div class="rule-hint" data-i18n="points.rules.featureHint">Starting reward</div>
                    </div>
                    <div class="rule-value" data-i18n="points.rules.featureValue">+500</div>
                </div>
                <div class="rule-row">
                    <div class="rule-info">
                        <div class="rule-title" data-i18n="points.rules.bugfix">Bug fix</div>
                        <div class="rule-hint" data-i18n="points.rules.bugfixHint">From 250, depending on difficulty</div>
                    </div>
                    <div class="rule-value" data-i18n="points.rules.bugfixValue">+250</div>
                </div>
            </div>
            <div class="rules-note" data-i18n="points.rules.note">Points are granted after review.</div>
        `

        I18n.apply(pane)
    }

    renderOverview(pane)
    {
        const { index, tier, next } = getTier(this.state.balance)
        const remaining = next ? Math.max(0, next.at - this.state.balance) : 0
        const net = this.session.received - this.session.sent
        const netText = `${net >= 0 ? '+' : '-'}${Math.abs(net).toLocaleString('en-US')}`
        const stats = this.state.stats

        pane.innerHTML = /* html */`
            <div class="overview-hero">
                <div class="hero-score">${this.state.balance.toLocaleString('en-US')}</div>
                <div class="hero-tier" style="color: ${tier.color}">${tierIcon(tier.name)}<span>${I18n.t('points.level', { tier: tierLabel(tier.name), level: index + 1 })}</span></div>
                ${next
                    ? `<div class="hero-next">${I18n.t('points.toNext', { amount: remaining.toLocaleString('en-US'), tier: tierLabel(next.name) })}</div>`
                    : `<div class="hero-next">${I18n.t('points.maxTierReached')}</div>`}
            </div>
            <div class="overview-grid">
                <div class="cell"><span class="label">${I18n.t('points.sessionNet')}</span><span class="val ${net >= 0 ? 'is-positive' : 'is-negative'}">${netText}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.transfers')}</span><span class="val">${stats.sent + stats.received}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.sentLabel')}</span><span class="val">${stats.sentVolume.toLocaleString('en-US')}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.receivedLabel')}</span><span class="val">${stats.receivedVolume.toLocaleString('en-US')}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.online')}</span><span class="val">${this.onlineUsernames.size}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.yourRank')}</span><span class="val">${this.online.rank ? `#${this.online.rank}` : '—'}</span></div>
            </div>
            <div class="transfer-note">${I18n.t('points.overviewNote')}</div>
        `
    }

    filteredLedger()
    {
        const username = this.username
        const entries = this.state.publicLedger || []

        return entries.filter((entry) =>
        {
            if(this.ledgerFilter === 'in')
                return entry.to?.username === username

            if(this.ledgerFilter === 'out')
                return entry.kind !== 'mint' && entry.from?.username === username

            return true
        })
    }

    renderLedger(pane)
    {
        const all = this.state.publicLedger || []
        const ledger = this.filteredLedger()
        const username = this.username
        const filtersHtml = /* html */`
            <div class="ledger-filters">
                ${[ 'all', 'in', 'out' ].map((key) => /* html */`
                    <button class="js-ledger-filter${this.ledgerFilter === key ? ' is-active' : ''}" data-filter="${key}">${I18n.t(`points.filter.${key}`)}</button>
                `).join('')}
            </div>
        `

        if(!ledger.length)
        {
            const message = !all.length
                ? I18n.t('points.emptyNone')
                : this.ledgerFilter === 'in' ? I18n.t('points.emptyIn') : I18n.t('points.emptyOut')

            pane.innerHTML = /* html */`
                ${filtersHtml}
                <div class="ledger-empty">
                    ${message}
                    <span>${!all.length ? I18n.t('points.emptyHintNone') : I18n.t('points.emptyHintFilter')}</span>
                </div>
            `

            this.bindLedgerFilters(pane)
            return
        }

        pane.innerHTML = /* html */`
            <div class="ledger-head">
                <span class="ledger-title">${I18n.t('points.recent')}</span>
                <button class="ledger-export js-ledger-export">${I18n.t('points.export')}</button>
            </div>
            ${filtersHtml}
            <div class="ledger-list">
                ${ledger.map((entry) => {
                    const isMint = entry.kind === 'mint'
                    const from = escapeHtml(entry.from?.name || I18n.t('points.player'))
                    const to = escapeHtml(entry.to?.name || I18n.t('points.player'))
                    const amount = Math.max(0, Math.round(Number(entry.amount) || 0))
                    const mine = entry.from?.username === username || entry.to?.username === username
                    const label = isMint
                        ? (entry.from?.username === entry.to?.username
                            ? `${from} · ${I18n.t('points.ledgerAdded')}`
                            : `${from} → ${to} · ${I18n.t('points.ledgerAdded')}`)
                        : `${from} → ${to}`

                    return /* html */`
                        <div class="ledger-row${mine ? ' is-mine' : ''}">
                            <span class="peer">${label}</span>
                            <span class="delta is-positive">+${amount.toLocaleString('en-US')}</span>
                            <span class="after" title="${I18n.t('points.ledgerBalance')}">${(Number(entry.balance) || 0).toLocaleString('en-US')}</span>
                            <span class="time">${formatTime(entry.at)}</span>
                        </div>
                    `
                }).join('')}
            </div>
            <div class="transfer-note">${I18n.t('points.ledgerCount', { shown: ledger.length, total: all.length })}</div>
        `

        this.bindLedgerFilters(pane)

        const exportButton = pane.querySelector('.js-ledger-export')

        if(exportButton)
        {
            exportButton.addEventListener('click', () =>
            {
                if(!this.exportLedger())
                    return

                exportButton.textContent = I18n.t('points.exported')
                exportButton.classList.add('is-done')

                window.setTimeout(() =>
                {
                    if(!exportButton.isConnected)
                        return

                    exportButton.textContent = I18n.t('points.export')
                    exportButton.classList.remove('is-done')
                }, 1400)
            })
        }
    }

    bindLedgerFilters(pane)
    {
        for(const button of pane.querySelectorAll('.js-ledger-filter'))
        {
            button.addEventListener('click', () =>
            {
                if(this.ledgerFilter === button.dataset.filter)
                    return

                this.ledgerFilter = button.dataset.filter
                this.renderPaneOnly('ledger')
            })
        }
    }

    exportLedger()
    {
        const ledger = this.filteredLedger()

        if(!ledger.length)
            return false

        const rows = [ [ 'Time', 'Type', 'From', 'To', 'Amount', 'Balance after' ] ]

        for(const entry of ledger)
        {
            rows.push([
                formatDateTime(entry.at),
                entry.kind === 'mint' ? 'Mint' : 'Transfer',
                entry.from?.name || 'player',
                entry.to?.name || 'player',
                String(Math.round(Number(entry.amount) || 0)),
                String(Number(entry.balance) || 0),
            ])
        }

        const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`
        const blob = new Blob([ csv ], { type: 'text/csv;charset=utf-8;' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')

        link.href = url
        link.download = `folio-transfers-${dateKey()}.csv`
        link.style.display = 'none'
        document.body.append(link)
        link.click()
        link.remove()

        window.setTimeout(() => URL.revokeObjectURL(url), 1000)

        return true
    }

    renderTransfer(pane)
    {
        const others = this.online.players.filter((player) => player.username !== this.username)

        const rowsHtml = others.map((player) => /* html */`
                <div class="transfer-player" data-username="${escapeHtml(player.username)}" data-name="${escapeHtml(player.name)}">
                    <span class="name">${escapeHtml(player.name)}</span>
                    <span class="tier" style="color: ${tierColor(player.tier)}">${tierIcon(player.tier)}<span class="tier-text">${I18n.t('points.level', { tier: tierLabel(player.tier), level: player.level })}</span></span>
                    <span class="balance">${I18n.t('points.online')}</span>
                    <span class="pick"></span>
                </div>
            `).join('')

        const disabled = !this.targetUsername.trim() || this.transferPending

        pane.innerHTML = /* html */`
            <div class="transfer-available">
                <span class="label">${I18n.t('points.available')}</span>
                <span class="val">${this.state.balance.toLocaleString('en-US')}</span>
            </div>
            <div class="transfer-section">
                <div class="transfer-label">${I18n.t('points.sendTo')}</div>
                <div class="transfer-target">
                    <input class="js-transfer-target" type="text" maxlength="16" value="${escapeHtml(this.targetUsername)}" placeholder="${I18n.t('points.targetPlaceholder')}" aria-label="${I18n.t('points.target')}" spellcheck="false" autocomplete="off" ${this.transferPending ? 'disabled' : ''}>
                    <div class="transfer-hint">${I18n.t('points.targetHint')}</div>
                </div>
                ${others.length ? /* html */`<div class="transfer-players js-transfer-players">${rowsHtml}</div>` : ''}
            </div>
            <div class="transfer-section">
                <div class="transfer-label">${I18n.t('points.amount')}</div>
                <div class="transfer-amount">
                    <input class="js-transfer-amount" type="number" min="1" step="1" placeholder="0" value="${escapeHtml(this.transferAmount)}" aria-label="${I18n.t('points.amount')}" ${this.transferPending ? 'disabled' : ''}>
                    <button class="js-transfer-send" ${disabled ? 'disabled' : ''}>${I18n.t(this.transferPending ? 'points.sendingButton' : 'points.send')}</button>
                </div>
                <div class="transfer-quick">
                    <button data-amount="25">25</button>
                    <button data-amount="100">100</button>
                    <button data-amount="500">500</button>
                    <button data-amount="max">${I18n.t('points.max')}</button>
                </div>
            </div>
            <div class="transfer-status js-transfer-status${this.transferStatus.type ? ` is-${this.transferStatus.type}` : ''}">${escapeHtml(this.transferStatus.text)}</div>

            ${this.isAdmin ? /* html */`
                <div class="mint-section">
                    <div class="transfer-label">${I18n.t('points.mintLabel')}</div>
                    <div class="transfer-target">
                        <input class="js-mint-target" type="text" maxlength="16" value="${escapeHtml(this.mintTarget)}" placeholder="${I18n.t('points.mintTargetPlaceholder')}" aria-label="${I18n.t('points.mintTarget')}" spellcheck="false" autocomplete="off" ${this.mintPending ? 'disabled' : ''}>
                    </div>
                    <div class="transfer-amount">
                        <input class="js-mint-amount" type="number" min="1" step="1" placeholder="0" value="${escapeHtml(this.mintAmount)}" aria-label="${I18n.t('points.mintAria')}" ${this.mintPending ? 'disabled' : ''}>
                        <button class="js-mint-add" ${this.mintPending ? 'disabled' : ''}>${I18n.t(this.mintPending ? 'points.addingButton' : 'points.add')}</button>
                    </div>
                    <div class="transfer-quick js-mint-quick">
                        <button data-amount="100">+100</button>
                        <button data-amount="500">+500</button>
                        <button data-amount="1000">+1000</button>
                    </div>
                    <div class="transfer-status js-mint-status${this.mintStatus.type ? ` is-${this.mintStatus.type}` : ''}">${escapeHtml(this.mintStatus.text)}</div>
                    <div class="transfer-note">${I18n.t('points.mintNote')}</div>
                </div>
            ` : ''}

            <div class="transfer-note">${I18n.t('points.balanceNote')}</div>
        `

        this.statusElement = pane.querySelector('.js-transfer-status')
        this.buttonElement = pane.querySelector('.js-transfer-send')
        this.amountElement = pane.querySelector('.js-transfer-amount')
        this.mintStatusElement = pane.querySelector('.js-mint-status')
        this.mintButtonElement = pane.querySelector('.js-mint-add')
        this.mintInputElement = pane.querySelector('.js-mint-amount')
        this.targetElement = pane.querySelector('.js-transfer-target')
        this.mintTargetElement = pane.querySelector('.js-mint-target')

        if(this.targetElement)
        {
            this.targetElement.addEventListener('input', () =>
            {
                this.targetUsername = this.targetElement.value
                this.updateTransferButton()
            })

            this.targetElement.addEventListener('keydown', (event) =>
            {
                if(event.key !== 'Enter' || this.transferPending)
                    return

                event.preventDefault()
                this.sendTransfer()
            })
        }

        // 在线玩家只是快捷填充，真正的目标以输入的用户名为准（离线账号也能转）
        for(const row of pane.querySelectorAll('.transfer-player'))
        {
            row.addEventListener('click', () =>
            {
                if(this.transferPending)
                    return

                this.targetUsername = row.dataset.username || ''

                if(this.targetElement)
                    this.targetElement.value = this.targetUsername

                this.updateTransferButton()
            })
        }

        if(this.amountElement)
        {
            this.amountElement.addEventListener('input', () =>
            {
                this.transferAmount = this.amountElement.value
            })

            this.amountElement.addEventListener('keydown', (event) =>
            {
                if(event.key !== 'Enter' || this.transferPending || !this.targetUsername.trim())
                    return

                event.preventDefault()
                this.sendTransfer()
            })
        }

        for(const button of pane.querySelectorAll('.transfer-quick button'))
        {
            button.addEventListener('click', () =>
            {
                if(this.transferPending)
                    return

                const amount = button.dataset.amount === 'max'
                    ? this.state.balance
                    : Number(button.dataset.amount)

                this.transferAmount = String(Math.max(0, Math.floor(amount)))

                if(this.amountElement)
                    this.amountElement.value = this.transferAmount
            })
        }

        if(this.buttonElement)
        {
            this.buttonElement.addEventListener('click', () =>
            {
                this.sendTransfer()
            })
        }

        if(this.mintButtonElement)
        {
            this.mintButtonElement.addEventListener('click', () =>
            {
                this.sendMint()
            })
        }

        if(this.mintTargetElement)
        {
            this.mintTargetElement.addEventListener('input', () =>
            {
                this.mintTarget = this.mintTargetElement.value
            })
        }

        if(this.mintInputElement)
        {
            this.mintInputElement.addEventListener('input', () =>
            {
                this.mintAmount = this.mintInputElement.value
            })

            this.mintInputElement.addEventListener('keydown', (event) =>
            {
                if(event.key !== 'Enter' || this.mintPending)
                    return

                event.preventDefault()
                this.sendMint()
            })
        }

        for(const button of pane.querySelectorAll('.js-mint-quick button'))
        {
            button.addEventListener('click', () =>
            {
                if(this.mintPending)
                    return

                this.mintAmount = button.dataset.amount
                this.sendMint()
            })
        }

        if(this.focusMint && this.mintInputElement)
        {
            this.focusMint = false
            this.mintInputElement.focus()
        }
    }

    renderRankings(pane)
    {
        // 总榜来自账号库（含离线账号）；在线只用一个绿点表示
        const players = this.ranking

        const listHtml = players.length
            ? /* html */`
                <div class="online-list">
                    ${players.map((player) => {
                        const online = this.onlineUsernames.has(player.username)
                        const { index, tier } = getTier(player.balance)

                        return /* html */`
                        <div class="online-row ${player.username === this.username ? 'is-me' : ''} ${player.rank <= 3 ? 'is-top' : ''}">
                            <span class="rank">${player.rank}</span>
                            <span class="name"><span class="status${online ? ' is-online' : ''}"></span>${escapeHtml(player.name)}</span>
                            <span class="tier" style="color: ${tier.color}">${tierIcon(tier.name)}<span class="tier-text">${I18n.t('points.level', { tier: tierLabel(tier.name), level: index + 1 })}</span></span>
                            <span class="value">${Number(player.balance).toLocaleString('en-US')}</span>
                        </div>
                    `}).join('')}
                </div>
            `
            : /* html */`<div class="online-empty">${I18n.t('points.waitingPlayers')}<span>${I18n.t('points.waitingHint')}</span></div>`

        pane.innerHTML = /* html */`
            <div class="online-head">
                <span class="count">${I18n.t('points.ranked', { count: players.length })}</span>
                <span class="mine">${this.online.rank ? I18n.t('points.myRank', { rank: this.online.rank, count: this.online.count }) : I18n.t('points.syncing')}</span>
            </div>
            ${listHtml}
            <div class="online-note">${I18n.t('points.leaderboardNote')}</div>
        `
    }
}

function escapeHtml(value)
{
    return String(value ?? '').replace(/[&<>"']/g, (character) =>
    {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]
    })
}

function formatTime(timestamp)
{
    const date = new Date(Number(timestamp) || Date.now())
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')

    return `${hours}:${minutes}`
}

function formatDateTime(timestamp)
{
    const date = new Date(Number(timestamp) || Date.now())
    const pad = (value) => String(value).padStart(2, '0')

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function dateKey()
{
    const date = new Date()
    const pad = (value) => String(value).padStart(2, '0')

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function csvCell(value)
{
    const text = String(value ?? '')

    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function tierColor(name)
{
    return TIERS.find((tier) => tier.name === name)?.color || TIERS[0].color
}

function tierIcon(name)
{
    const content = TIER_ICONS[name] || TIER_ICONS.Rookie

    return `<svg class="tier-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${content}</svg>`
}

function transferReason(reason)
{
    if(reason === 'balance') return I18n.t('points.reason.balance')
    if(reason === 'self') return I18n.t('points.reason.self')
    if(reason === 'amount') return I18n.t('points.reason.amount')
    if(reason === 'notRegistered') return I18n.t('points.reason.notRegistered')
    if(reason === 'auth') return I18n.t('points.reason.auth')

    return I18n.t('points.reason.failed')
}

function tierLabel(name)
{
    const key = `tier.${name}`
    const label = I18n.t(key)

    return label === key ? name : label
}
