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

// 最近转账对象（本地记忆，最多 5 个）
const RECENT_TARGETS_KEY = 'folioRecentTargets'

// 审计动作 => 文案 key
const AUDIT_LABELS = {
    mint: 'points.auditMint',
    deduct: 'points.auditDeduct',
    grant: 'points.auditGrant',
    login: 'points.auditLogin',
    loginFail: 'points.auditLoginFail',
    logout: 'points.auditLogout',
    denied: 'points.auditDenied',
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
        this.mintMode = 'add'
        this.mintPending = false
        this.mintStatus = { text: '', type: '' }
        this.audit = []
        this.auditLoaded = false
        this.auditLoading = false
        this.blacklist = []
        this.blacklistLoaded = false
        this.blacklistLoading = false
        this.isAdmin = false
        this.mintTarget = ''
        this.ledgerFilter = 'all'
        this.recentTargets = this.loadRecentTargets()
        this.focusMint = false
        this.refreshTimer = null
        this.syncPromise = null
        this.syncFull = false
        this.lastSyncAt = 0
        this.lastFullSyncAt = 0
        this.visibilityBound = false
        this.syncError = false
        this.syncErrorKey = ''
        this.confirmTarget = ''
        this.confirmAmount = 0
        this.confirmTimer = 0
        this.mintConfirmTarget = ''
        this.mintConfirmAmount = 0
        this.mintConfirmTimer = 0
        this.isOnline = false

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
            this.renderNetStatus()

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
            <button class="points-badge js-points-badge" aria-expanded="false" aria-haspopup="dialog" data-i18n-aria="points.title">
                <span class="points-ring">
                    <svg viewBox="0 0 48 48" aria-hidden="true">
                        <circle class="track" cx="24" cy="24" r="20"></circle>
                        <circle class="fill js-points-ring" cx="24" cy="24" r="20"></circle>
                    </svg>
                    <span class="level js-points-level">1</span>
                </span>
                <span class="points-meta">
                    <span class="tier js-points-tier">Rookie</span>
                    <span class="points-admin js-points-admin"></span>
                    <span class="value js-points-value">0</span>
                </span>
                <span class="points-rank js-points-rank">#1</span>
                <span class="points-net js-points-net" role="img"></span>
                <span class="points-flow js-points-flow"></span>
            </button>

            <span class="points-float js-points-float"></span>

            <div class="points-panel js-points-panel" role="dialog" aria-modal="false" aria-labelledby="points-title">
                <header class="points-head">
                    <div class="titles">
                        <div class="title" id="points-title" data-i18n="points.title">Points</div>
                        <div class="sub js-points-sub">Rookie · 0 / 400</div>
                    </div>
                    <button class="points-close js-points-close" data-i18n-aria="points.close">&#215;</button>
                </header>
                <nav class="points-tabs" role="tablist" aria-label="Points">
                    <button class="js-points-tab is-active" role="tab" aria-selected="true" aria-controls="points-pane-overview" id="points-tab-overview" tabindex="0" data-pane="overview" data-i18n="points.tab.overview">Overview</button>
                    <button class="js-points-tab" role="tab" aria-selected="false" aria-controls="points-pane-rankings" id="points-tab-rankings" tabindex="-1" data-pane="rankings" data-i18n="points.tab.rankings">Rankings</button>
                    <button class="js-points-tab" role="tab" aria-selected="false" aria-controls="points-pane-ledger" id="points-tab-ledger" tabindex="-1" data-pane="ledger" data-i18n="points.tab.ledger">Ledger</button>
                    <button class="js-points-tab" role="tab" aria-selected="false" aria-controls="points-pane-transfer" id="points-tab-transfer" tabindex="-1" data-pane="transfer" data-i18n="points.tab.transfer">Transfer</button>
                    <button class="js-points-tab" role="tab" aria-selected="false" aria-controls="points-pane-rules" id="points-tab-rules" tabindex="-1" data-pane="rules" data-i18n="points.tab.rules">Rules</button>
                </nav>
                <div class="points-body js-points-body">
                    <section class="points-pane js-points-pane" role="tabpanel" id="points-pane-overview" aria-labelledby="points-tab-overview" data-pane="overview"></section>
                    <section class="points-pane js-points-pane" role="tabpanel" id="points-pane-rankings" aria-labelledby="points-tab-rankings" data-pane="rankings" hidden></section>
                    <section class="points-pane js-points-pane" role="tabpanel" id="points-pane-ledger" aria-labelledby="points-tab-ledger" data-pane="ledger" hidden></section>
                    <section class="points-pane js-points-pane" role="tabpanel" id="points-pane-transfer" aria-labelledby="points-tab-transfer" data-pane="transfer" hidden></section>
                    <section class="points-pane js-points-pane" role="tabpanel" id="points-pane-rules" aria-labelledby="points-tab-rules" data-pane="rules" hidden></section>
                </div>
            </div>
        `

        this.game.domElement.append(this.element)
        I18n.apply(this.element)

        this.badgeElement = this.element.querySelector('.js-points-badge')
        this.ringElement = this.element.querySelector('.js-points-ring')
        this.levelElement = this.element.querySelector('.js-points-level')
        this.tierElement = this.element.querySelector('.js-points-tier')
        this.adminElement = this.element.querySelector('.js-points-admin')
        this.valueElement = this.element.querySelector('.js-points-value')
        this.rankElement = this.element.querySelector('.js-points-rank')
        this.netElement = this.element.querySelector('.js-points-net')
        this.flowElement = this.element.querySelector('.js-points-flow')
        this.floatElement = this.element.querySelector('.js-points-float')
        this.panelElement = this.element.querySelector('.js-points-panel')
        this.subElement = this.element.querySelector('.js-points-sub')
        this.bodyElement = this.element.querySelector('.js-points-body')
        this.tabElements = [ ...this.element.querySelectorAll('.js-points-tab') ]
        this.paneElements = [ ...this.element.querySelectorAll('.js-points-pane') ]

        // 环形进度：2πr
        this.ringLength = 2 * Math.PI * 20
        this.ringElement.style.strokeDasharray = `${this.ringLength}`

        // 首屏直接显示缓存余额，避免 HUD 从 0 开始
        this.valueElement.textContent = this.state.balance.toLocaleString('en-US')
        this.renderNetStatus()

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

        for(const tab of this.tabElements)
        {
            tab.addEventListener('click', (event) =>
            {
                event.preventDefault()
                this.setPane(tab.dataset.pane)
            })

            // 方向键在标签之间切换，符合 tablist 的键盘习惯
            tab.addEventListener('keydown', (event) =>
            {
                const keys = [ 'ArrowLeft', 'ArrowRight', 'Home', 'End' ]

                if(!keys.includes(event.key))
                    return

                event.preventDefault()

                const length = this.tabElements.length
                const index = this.tabElements.indexOf(tab)
                let nextIndex = index

                if(event.key === 'ArrowLeft')
                    nextIndex = (index - 1 + length) % length
                else if(event.key === 'ArrowRight')
                    nextIndex = (index + 1) % length
                else if(event.key === 'Home')
                    nextIndex = 0
                else
                    nextIndex = length - 1

                const nextTab = this.tabElements[nextIndex]
                nextTab.focus()
                this.setPane(nextTab.dataset.pane)
            })
        }

        this.panelElement.addEventListener('click', (event) =>
        {
            event.stopPropagation()

            // 点一下积分面板就把它叠到地图等浮层之上
            if(this.panelOpen)
                this.game.bringToFront(this.element)
        })

        // 点击选择器以外的地方就收起玩家菜单
        this.element.addEventListener('pointerdown', (event) =>
        {
            if(this.pickerClose && this.pickerElement && !this.pickerElement.contains(event.target))
                this.pickerClose()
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

        this.setNetwork()
        this.syncState()

        // WS 只在余额变化时推通知；再兜一个低频轮询，防止漏消息。
        // 后台标签页不轮询，切回来时立刻补一次。
        this.refreshTimer = window.setInterval(() =>
        {
            if(!document.hidden)
                this.syncState()
        }, 30000)

        if(!this.visibilityBound)
        {
            this.visibilityBound = true
            document.addEventListener('visibilitychange', () =>
            {
                if(!document.hidden)
                    this.syncState()
            })
        }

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
            this.isOnline = true
            this.renderNetStatus()
            this.sendPresence()
            this.syncState()
        })

        server.events.on('disconnected', () =>
        {
            this.isOnline = false
            this.renderNetStatus()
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
        // 段位/等级/管理员标也放进签名：有人升级或被设为管理员时转让面板里的信息才会更新
        const signature = players.map((player) => `${player.username}:${player.tier}:${player.level}:${player.admin ? 1 : 0}`).sort().join(',')

        // 每秒一次的 presence 广播里大部分内容没变，直接跳过后面的 Set 重建与重绘
        if(signature === this.presenceSignature)
            return

        this.presenceSignature = signature
        this.online.players = players
        this.onlineUsernames = new Set(players.map((player) => player.username))
        this.online.count = this.ranking.length

        if(this.panelOpen)
            this.renderPaneOnly(this.activePane)

        this.renderRankBadge()
    }

    // 账号服务改完账，多人服务广播过来：当事人（和管理员）去刷新
    onPointsUpdated(data)
    {
        const usernames = Array.isArray(data.usernames) ? data.usernames : []

        if(usernames.length && !usernames.includes(this.username) && !this.isAdmin)
            return

        // 自己转账时本地刚同步过，广播又晚一步到：短时间内不重复请求
        if(this.syncPromise || performance.now() - this.lastSyncAt < 1500)
            return

        this.syncState()
    }

    /**
     * 同步余额 / 流水 / 排行榜。
     * 面板关着时只拉 brief（余额 + 自己的名次），打开面板或改账后再拉全量。
     */
    async syncState(full = this.panelOpen)
    {
        if(!this.account)
            return

        if(this.syncPromise)
        {
            // 已经在拉全量就不用重复；正在拉 brief 而这次要全量，就等它结束再补一次
            if(!full || this.syncFull)
                return this.syncPromise

            await this.syncPromise
            return this.syncState(full)
        }

        this.syncFull = full
        this.syncPromise = this.fetchState(full)

        try
        {
            await this.syncPromise
        }
        finally
        {
            this.syncPromise = null
            this.syncFull = false
        }
    }

    async fetchState(full)
    {
        const result = await this.account.request(full ? '/api/points?leaderboard=1' : '/api/points?brief=1')

        if(!result.ok || !result.data)
        {
            // 同步失败要让人看得见，而不是悄悄停在旧数据上
            this.setSyncError(result.error === 'network' ? 'points.reason.network' : 'points.syncFailed')
            return
        }

        this.setSyncError(null)

        const data = result.data

        if(data.user)
        {
            if(typeof data.user.nickname === 'string')
                this.nickname = data.user.nickname

            this.isAdmin = data.user.role === 'admin'
        }

        this.applyBalance(data.balance)
        this.lastSyncAt = performance.now()

        // brief：只有余额和名次，拿到就可以收工
        if(!full)
        {
            if(Number.isFinite(data.rank))
            {
                this.online.rank = data.rank
                this.online.count = Number.isFinite(data.count) ? data.count : this.online.count
                this.renderRankBadge()
            }

            return
        }

        this.lastFullSyncAt = performance.now()
        this.state.publicLedger = Array.isArray(data.ledger) ? data.ledger.slice(0, 100) : []

        if(data.leaderboard)
            this.applyLeaderboard(data.leaderboard)
        else
            await this.fetchLeaderboard()

        // transfer 面板有输入框，别把正在输入的内容清掉
        if(this.panelOpen && this.activePane !== 'transfer')
            this.renderPaneOnly(this.activePane)
    }

    setSyncError(key)
    {
        const changed = this.syncErrorKey !== (key || '')

        this.syncError = !!key
        this.syncErrorKey = key || ''
        this.element.classList.toggle('is-sync-error', this.syncError)

        if(!changed)
            return

        if(this.panelOpen && this.activePane !== 'transfer')
            this.renderPaneOnly(this.activePane)
    }

    // 兼容旧服务端：没返回 leaderboard 时再单独取一次
    async fetchLeaderboard()
    {
        const result = await this.account.request('/api/points/leaderboard')

        if(!result.ok || !result.data)
            return

        this.applyLeaderboard(result.data)
    }

    applyLeaderboard(data)
    {
        const players = Array.isArray(data.players) ? data.players : []
        const previousRank = this.online.rank

        this.ranking = players
        this.online.count = Number.isFinite(data.count) ? data.count : players.length
        this.online.rank = data.me ? data.me.rank : 0

        this.renderRankBadge()
        this.notifyRankChange(previousRank, this.online.rank)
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
            const text = `#${this.online.rank}`

            if(this.rankElement.textContent !== text)
                this.rankElement.textContent = text

            this.rankElement.classList.add('is-visible')
        }
        else
        {
            this.rankElement.classList.remove('is-visible')
        }
    }

    // 多人服务断开时角标上亮一个红点，提示在线状态不是实时的
    renderNetStatus()
    {
        if(!this.netElement)
            return

        const text = I18n.t(this.isOnline ? 'points.online' : 'points.offline')

        this.element.classList.toggle('is-offline', !this.isOnline)
        this.netElement.setAttribute('aria-label', text)
        this.netElement.title = text
    }

    // ---- 转账 ----

    // 转账二次确认：第一次点击只提示，5 秒内再点一次才真正发出
    setTransferConfirm(target, amount)
    {
        this.confirmTarget = target
        this.confirmAmount = amount

        this.setTransferStatus(I18n.t('points.confirmHint', {
            amount: amount.toLocaleString('en-US'),
            name: target,
        }), 'confirm')

        this.updateTransferButton()

        clearTimeout(this.confirmTimer)
        this.confirmTimer = window.setTimeout(() =>
        {
            this.clearTransferConfirm()

            if(this.transferStatus.type === 'confirm')
                this.setTransferStatus('', '')

            this.updateTransferButton()
        }, 15000)
    }

    isTransferConfirmed(target, amount)
    {
        return this.confirmTarget === target && this.confirmAmount === amount
    }

    clearTransferConfirm()
    {
        this.confirmTarget = ''
        this.confirmAmount = 0
        clearTimeout(this.confirmTimer)
    }

    loadRecentTargets()
    {
        try
        {
            const raw = JSON.parse(localStorage.getItem(RECENT_TARGETS_KEY) || '[]')

            return Array.isArray(raw) ? raw.filter((item) => typeof item === 'string' && item).slice(0, 5) : []
        }
        catch
        {
            return []
        }
    }

    rememberTarget(username)
    {
        const name = String(username || '').trim()

        if(!name)
            return

        this.recentTargets = [ name, ...this.recentTargets.filter((item) => item !== name) ].slice(0, 5)

        try
        {
            localStorage.setItem(RECENT_TARGETS_KEY, JSON.stringify(this.recentTargets))
        }
        catch
        {
            // 存不下也不影响转账
        }
    }

    async copyText(text)
    {
        try
        {
            if(navigator.clipboard?.writeText)
            {
                await navigator.clipboard.writeText(text)
                return true
            }
        }
        catch
        {
            // 非安全上下文可能被拒绝，走下面的兜底
        }

        try
        {
            const input = document.createElement('textarea')
            input.value = text
            input.style.position = 'fixed'
            input.style.opacity = '0'
            document.body.append(input)
            input.select()
            const copied = document.execCommand('copy')
            input.remove()

            return copied
        }
        catch
        {
            return false
        }
    }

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

        // 第一次点击只进入确认态，再点一次才真正转出
        if(!this.isTransferConfirmed(target, amount))
        {
            this.setTransferConfirm(target, amount)
            return
        }

        this.clearTransferConfirm()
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

        this.rememberTarget(target)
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

        this.syncState(true)

        if(this.panelOpen)
            this.renderPanel()
    }

    // ---- 管理员加分 ----

    setMintConfirm(target, amount)
    {
        this.mintConfirmTarget = target
        this.mintConfirmAmount = amount

        this.setMintStatus(I18n.t(this.mintMode === 'deduct' ? 'points.confirmHintDeduct' : 'points.confirmHintMint', {
            amount: amount.toLocaleString('en-US'),
            name: target || this.nickname,
        }), 'confirm')

        this.updateMintButton()

        clearTimeout(this.mintConfirmTimer)
        this.mintConfirmTimer = window.setTimeout(() =>
        {
            this.clearMintConfirm()

            if(this.mintStatus.type === 'confirm')
                this.setMintStatus('', '')

            this.updateMintButton()
        }, 15000)
    }

    isMintConfirmed(target, amount)
    {
        return this.mintConfirmTarget === target && this.mintConfirmAmount === amount
    }

    clearMintConfirm()
    {
        this.mintConfirmTarget = ''
        this.mintConfirmAmount = 0
        clearTimeout(this.mintConfirmTimer)
    }

    async sendMint()
    {
        if(this.mintPending || !this.account)
            return

        const amount = Math.round(Number(this.mintAmount))
        const rawAmount = String(this.mintAmount).trim()

        if(rawAmount === '' || !Number.isFinite(amount) || amount < 0)
        {
            this.setMintStatus(I18n.t('points.amountNonNegative'), 'error')
            return
        }

        const target = this.mintTarget.trim()

        // 管理员加分也走二次确认，避免手滑发出
        if(!this.isMintConfirmed(target, amount))
        {
            this.setMintConfirm(target, amount)
            return
        }

        this.clearMintConfirm()
        this.mintPending = true

        const isDeduct = this.mintMode === 'deduct'
        const signedAmount = isDeduct ? -amount : amount

        this.setMintStatus(I18n.t(isDeduct ? 'points.deducting' : 'points.adding', { amount: amount.toLocaleString('en-US') }), 'pending')
        this.updateMintButton()

        const result = await this.account.request('/api/points/mint', {
            body: target ? { to: target, amount: signedAmount } : { amount: signedAmount },
        })

        this.mintPending = false

        if(!result.ok)
        {
            const key = result.error === 'amount' ? 'points.invalidAmount'
                : result.error === 'insufficient' ? 'points.notEnough'
                    : result.error === 'forbidden' ? 'points.forbidden'
                        : result.error === 'notRegistered' ? 'points.reason.notRegistered'
                            : result.error === 'network' ? 'points.reason.network'
                                : 'points.mintFailed'

            this.setMintStatus(I18n.t(key), 'error')
            this.updateMintButton()
            return
        }

        const data = result.data
        const isSelf = !!data.self
        const name = data.target?.name || target || this.nickname
        const didDeduct = data.action === 'deduct'

        this.mintAmount = ''
        this.mintStatus = {
            text: didDeduct
                ? (isSelf
                    ? I18n.t('points.deductedSelf', { amount: amount.toLocaleString('en-US') })
                    : I18n.t('points.deductSent', { amount: amount.toLocaleString('en-US'), name: escapeHtml(name) }))
                : (isSelf
                    ? I18n.t('points.added', { amount: amount.toLocaleString('en-US') })
                    : I18n.t('points.mintSent', { amount: amount.toLocaleString('en-US'), name: escapeHtml(name) })),
            type: 'success',
        }
        this.focusMint = true

        if(isSelf)
        {
            const balance = Number.isFinite(data.balance) ? data.balance : this.state.balance + signedAmount

            if(!didDeduct)
            {
                this.session.received += amount
                this.session.count++
                this.state.stats.received++
                this.state.stats.receivedVolume += amount
            }

            this.applyBalance(balance)
            this.showFloat(`${didDeduct ? '-' : '+'}${amount.toLocaleString('en-US')}`)
            this.showFlow(didDeduct ? -amount : amount)
        }

        this.sounds.gain.play()
        this.syncState(true)

        // 刚操作完，审计列表得刷新
        this.auditLoaded = false

        if(this.panelOpen)
            this.renderPanel()

        this.loadAudit()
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

        const target = this.mintTarget.trim()
        const amount = Math.round(Number(this.mintAmount))
        const rawAmount = String(this.mintAmount).trim()
        const amountValid = rawAmount !== '' && Number.isFinite(amount) && amount >= 0
        const confirming = amountValid && this.isMintConfirmed(target, amount)

        this.mintButtonElement.disabled = this.mintPending || !amountValid
        this.mintButtonElement.classList.toggle('is-confirm', !this.mintPending && confirming)

        this.mintButtonElement.textContent = this.mintPending
            ? I18n.t(this.mintMode === 'deduct' ? 'points.deductingButton' : 'points.addingButton')
            : confirming
                ? I18n.t(this.mintMode === 'deduct' ? 'points.confirmButtonDeduct' : 'points.confirmButtonMint', { amount: amount.toLocaleString('en-US') })
                : I18n.t(this.mintMode === 'deduct' ? 'points.deduct' : 'points.add')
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

        const target = this.targetUsername.trim()
        const amount = Math.round(Number(this.transferAmount))
        const amountValid = Number.isFinite(amount) && amount > 0 && amount <= this.state.balance
        const confirming = amountValid && this.isTransferConfirmed(target, amount)

        // 金额超过余额或没填目标时就直接禁用，不再等点了才报错
        this.buttonElement.disabled = !this.account || !target || !amountValid || this.transferPending
        this.buttonElement.classList.toggle('is-confirm', !this.transferPending && confirming)

        this.buttonElement.textContent = this.transferPending
            ? I18n.t('points.sendingButton')
            : confirming
                ? I18n.t('points.confirmButton', { amount: amount.toLocaleString('en-US') })
                : I18n.t('points.send')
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

        // HUD 管理员标：和段位同一区域，非管理员时保持为空
        if(this.adminElement)
            this.adminElement.innerHTML = this.isAdmin ? adminTagHtml() : ''

        // 当前档位内进度
        const start = tier.at
        const end = next ? next.at : tier.at * 2 || 1
        const within = next ? clamp((this.state.balance - start) / (end - start), 0, 1) : 1

        this.ringElement.style.strokeDashoffset = `${this.ringLength * (1 - within)}`

        const nextText = next
            ? `${this.state.balance.toLocaleString('en-US')} / ${next.at.toLocaleString('en-US')}`
            : `${this.state.balance.toLocaleString('en-US')} · ${I18n.t('points.maxTier')}`

        this.subElement.textContent = `${tierLabel(tier.name)} · ${nextText}`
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

            // 打开面板时拉一次全量，避免看到过期流水/总榜
            this.syncState(true)

            // 键盘用户打开面板后直接落在当前标签上
            const activeTab = this.tabElements.find((tab) => tab.classList.contains('is-active'))
            const focusTarget = activeTab || this.panelElement.querySelector('.js-points-close')
            focusTarget?.focus({ preventScroll: true })
        }
        else
        {
            this.game.unblockNametags('points')

            // 关闭时把焦点还给角标，别丢在已隐藏的面板里
            if(this.element.contains(document.activeElement))
                this.badgeElement.focus({ preventScroll: true })
        }
    }

    setPane(name)
    {
        this.activePane = Points.PANES.includes(name) ? name : 'overview'

        for(const tab of this.tabElements)
        {
            const isActive = tab.dataset.pane === this.activePane

            tab.classList.toggle('is-active', isActive)
            tab.setAttribute('aria-selected', isActive ? 'true' : 'false')
            tab.tabIndex = isActive ? 0 : -1
        }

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
        const name = pane.dataset.pane

        // transfer 页有输入框，必须按当前输入重建；其余页面数据没变就不重绘，
        // 避免 30 秒同步一次把正在看的流水/排行榜滚动位置顶回顶部
        if(name !== 'transfer')
        {
            const signature = this.getPaneSignature(name)

            if(pane.dataset.signature === signature)
                return

            pane.dataset.signature = signature
        }

        if(name === 'overview') this.renderOverview(pane)
        else if(name === 'ledger') this.renderLedger(pane)
        else if(name === 'transfer') this.renderTransfer(pane)
        else if(name === 'rankings') this.renderRankings(pane)
        else if(name === 'rules') this.renderRules(pane)
    }

    // 积分规则（静态内容，只在第一次打开时渲染）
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

    getPaneSignature(name)
    {
        if(name === 'overview')
        {
            const stats = this.state.stats

            return `${this.state.balance}|${stats.sent}|${stats.received}|${stats.sentVolume}|${stats.receivedVolume}|${this.syncErrorKey}|${this.online.rank}|${this.online.count}|${this.isAdmin}`
        }

        if(name === 'ledger')
        {
            const first = this.state.publicLedger[0]
            const last = this.state.publicLedger[this.state.publicLedger.length - 1]

            return `${this.ledgerFilter}|${this.state.publicLedger.length}|${first ? `${first.at}:${first.amount}:${first.balance}` : ''}|${last ? `${last.at}:${last.amount}` : ''}`
        }

        if(name === 'rankings')
        {
            return `${this.online.rank}|${this.online.count}|${this.ranking.map((player) => `${player.username}:${player.role || 'player'}:${player.balance}`).join(',')}|${this.presenceSignature}`
        }

        return ''
    }

    renderOverview(pane)
    {
        const { index, tier, next } = getTier(this.state.balance)
        const remaining = next ? Math.max(0, next.at - this.state.balance) : 0
        const net = this.session.received - this.session.sent
        const netText = `${net >= 0 ? '+' : '-'}${Math.abs(net).toLocaleString('en-US')}`
        const stats = this.state.stats

        pane.innerHTML = /* html */`
            ${this.syncError
                ? `<div class="sync-error"><span>${I18n.t(this.syncErrorKey || 'points.syncFailed')}</span><button class="js-sync-retry">${I18n.t('points.retry')}</button></div>`
                : ''}
            <div class="overview-hero">
                <div class="hero-score">${this.state.balance.toLocaleString('en-US')}</div>
                <div class="hero-tier" style="color: ${tier.color}">${tierIcon(tier.name)}<span>${I18n.t('points.level', { tier: tierLabel(tier.name), level: index + 1 })}</span></div>
                ${this.isAdmin ? `<div class="hero-admin">${adminTagHtml()}</div>` : ''}
                ${next
                    ? `<div class="hero-next">${I18n.t('points.toNext', { amount: remaining.toLocaleString('en-US'), tier: tierLabel(next.name) })}</div>`
                    : `<div class="hero-next">${I18n.t('points.maxTierReached')}</div>`}
            </div>
            ${this.state.balance === 0 && stats.sent + stats.received === 0
                ? /* html */`
                    <div class="overview-newbie">
                        <div class="newbie-title">${I18n.t('points.newbieTitle')}</div>
                        <div class="newbie-text">${I18n.t('points.newbieHint')}</div>
                    </div>
                `
                : ''}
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

        pane.querySelector('.js-sync-retry')?.addEventListener('click', () =>
        {
            this.syncState()
        })
    }

    filteredLedger()
    {
        const username = this.username
        const entries = this.state.publicLedger || []

        return entries.filter((entry) =>
        {
            if(this.ledgerFilter === 'in')
                return entry.kind !== 'deduct' && entry.to?.username === username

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
                    const isDeduct = entry.kind === 'deduct'
                    const from = escapeHtml(entry.from?.name || I18n.t('points.player'))
                    const to = escapeHtml(entry.to?.name || I18n.t('points.player'))
                    const amount = Math.max(0, Math.round(Number(entry.amount) || 0))
                    const mine = entry.from?.username === username || entry.to?.username === username
                    // 自己转出的钱、以及管理员扣分都显示成负数，收入才显示 +
                    const outgoing = isDeduct || (!isMint && entry.from?.username === username)
                    const deltaClass = outgoing ? 'is-negative' : 'is-positive'
                    const delta = `${outgoing ? '-' : '+'}${amount.toLocaleString('en-US')}`
                    const label = isMint
                        ? (entry.from?.username === entry.to?.username
                            ? `${from} · ${I18n.t('points.ledgerAdded')}`
                            : `${from} → ${to} · ${I18n.t('points.ledgerAdded')}`)
                        : isDeduct
                            ? `${from} → ${to} · ${I18n.t('points.ledgerDeducted')}`
                            : `${from} → ${to}`

                    return /* html */`
                        <div class="ledger-row${mine ? ' is-mine' : ''}">
                            <span class="peer">${label}</span>
                            <span class="delta ${deltaClass}">${delta}</span>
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
                entry.kind === 'mint' ? 'Mint' : entry.kind === 'deduct' ? 'Deduct' : 'Transfer',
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

    // 可选择的转账对象：最近转账 → 在线玩家 → 总榜，去重并排除自己
    getTransferCandidates()
    {
        const seen = new Set([ this.username ])
        const candidates = []
        const balanceByUsername = new Map(this.ranking.map((player) => [ player.username, player.balance ]))
        const roleByUsername = new Map(this.ranking.map((player) => [ player.username, player.role ]))
        const onlineByUsername = new Map(this.online.players.map((player) => [ player.username, player ]))

        const push = (username, fallbackName, extra = {}) =>
        {
            const key = String(username || '').trim().toLowerCase()

            if(!key || seen.has(key))
                return

            seen.add(key)

            const online = onlineByUsername.get(key)

            candidates.push({
                username: key,
                name: online?.name || extra.name || fallbackName || key,
                online: !!online,
                admin: !!online?.admin || roleByUsername.get(key) === 'admin',
                balance: balanceByUsername.has(key) ? balanceByUsername.get(key) : extra.balance,
                recent: !!extra.recent,
            })
        }

        for(const username of this.recentTargets)
            push(username, username, { recent: true })

        for(const player of this.online.players)
            push(player.username, player.name)

        for(const player of this.ranking)
            push(player.username, player.name, { balance: player.balance })

        return candidates
    }

    setupTransferPicker(pane)
    {
        const toggle = pane.querySelector('.js-picker-toggle')
        const menu = pane.querySelector('.js-picker-menu')
        const search = pane.querySelector('.js-picker-search')
        const options = pane.querySelector('.js-picker-options')

        if(!toggle || !menu || !search || !options)
            return

        const close = () =>
        {
            menu.hidden = true
            toggle.setAttribute('aria-expanded', 'false')
        }

        const choose = (username) =>
        {
            const name = String(username || '').trim().toLowerCase()

            if(!name)
                return

            this.targetUsername = name
            this.clearTransferConfirm()

            if(this.transferStatus.type === 'error' || this.transferStatus.type === 'confirm')
                this.setTransferStatus('', '')

            const value = pane.querySelector('.js-picker-value')

            if(value)
            {
                value.textContent = `@${name}`
                value.classList.remove('is-empty')
            }

            this.updateTransferButton()
            close()
            this.amountElement?.focus({ preventScroll: true })
        }

        const renderOptions = (query) =>
        {
            const keyword = String(query || '').trim().toLowerCase()
            const candidates = this.getTransferCandidates()
            const matched = candidates.filter((candidate) =>
                !keyword
                || candidate.username.includes(keyword)
                || candidate.name.toLowerCase().includes(keyword)
            )
            const items = matched.map((candidate) => /* html */`
                <button class="picker-option js-picker-option" type="button" role="option" data-username="${escapeHtml(candidate.username)}">
                    <span class="dot${candidate.online ? ' is-online' : ''}" aria-hidden="true"></span>
                    <span class="name">${escapeHtml(candidate.name)}${candidate.admin ? adminTagHtml() : ''}<span class="handle">@${escapeHtml(candidate.username)}</span></span>
                    ${candidate.recent ? `<span class="tag">${I18n.t('points.recentTag')}</span>` : ''}
                    <span class="bal">${Number.isFinite(candidate.balance) ? Math.max(0, candidate.balance).toLocaleString('en-US') : '—'}</span>
                </button>
            `)

            // 没列出的人（离线且不在总榜）也可以直接按用户名转
            if(keyword && !candidates.some((candidate) => candidate.username === keyword))
            {
                items.push(/* html */`
                    <button class="picker-option js-picker-option is-direct" type="button" role="option" data-username="${escapeHtml(keyword)}">
                        <span class="dot" aria-hidden="true"></span>
                        <span class="name">${I18n.t('points.pickerDirect', { name: escapeHtml(keyword) })}</span>
                    </button>
                `)
            }

            options.innerHTML = items.length
                ? items.join('')
                : `<div class="picker-empty">${I18n.t('points.pickerEmpty')}</div>`
        }

        toggle.addEventListener('click', () =>
        {
            if(this.transferPending)
                return

            if(!menu.hidden)
            {
                close()
                return
            }

            search.value = ''
            renderOptions('')
            menu.hidden = false
            toggle.setAttribute('aria-expanded', 'true')
            window.requestAnimationFrame(() => search.focus({ preventScroll: true }))
        })

        search.addEventListener('input', () =>
        {
            renderOptions(search.value)
        })

        search.addEventListener('keydown', (event) =>
        {
            if(event.key === 'Escape')
            {
                close()
                toggle.focus({ preventScroll: true })
            }
            else if(event.key === 'Enter')
            {
                event.preventDefault()

                const first = options.querySelector('.js-picker-option')

                if(first)
                    choose(first.dataset.username)
            }
        })

        options.addEventListener('click', (event) =>
        {
            const option = event.target.closest('.js-picker-option')

            if(option)
                choose(option.dataset.username)
        })

        this.pickerElement = pane.querySelector('.js-transfer-picker')
        this.pickerClose = close
    }

    // 管理员操作审计：只拉最近 8 条，打开面板时顺带刷新
    async loadAudit(force = false)
    {
        if(!this.isAdmin || !this.account || this.auditLoading)
            return

        if(this.auditLoaded && !force)
            return

        this.auditLoading = true
        const result = await this.account.request('/api/admin/audit?limit=8')
        this.auditLoading = false

        if(result.ok && result.data && Array.isArray(result.data.items))
        {
            this.audit = result.data.items
            this.auditLoaded = true

            // 只更新审计列表，别整个面板重绘把输入框内容打断
            const list = this.element.querySelector('.js-audit-list')

            if(list)
                list.innerHTML = this.renderAuditItems()
        }
    }

    formatAuditTime(at)
    {
        const date = new Date(at)

        if(Number.isNaN(date.getTime()))
            return ''

        const pad = (value) => String(value).padStart(2, '0')

        return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    renderAuditItems()
    {
        if(this.audit.length === 0)
            return `<div class="audit-empty">${I18n.t('points.auditEmpty')}</div>`

        return this.audit.map((item) =>
        {
            const labelKey = AUDIT_LABELS[item.action] || 'points.auditOther'
            const isMint = item.action === 'mint'
            const isDeduct = item.action === 'deduct'
            const isDanger = item.action === 'denied' || item.action === 'loginFail'
            const action = I18n.t(labelKey)
            const amount = isMint
                ? `+${Number(item.amount || 0).toLocaleString('en-US')}`
                : isDeduct
                    ? `-${Number(item.amount || 0).toLocaleString('en-US')}`
                    : ''
            const actor = `@${escapeHtml(item.actor)}`
            const target = item.target ? `→ ${escapeHtml(item.action === 'denied' ? item.target : `@${item.target}`)}` : ''
            const title = item.ip ? `IP ${item.ip}` : ''

            return /* html */`
                <div class="audit-item${isDanger ? ' is-danger' : ''}"${title ? ` title="${escapeHtml(title)}"` : ''}>
                    <div class="audit-row">
                        <span class="audit-time">${escapeHtml(this.formatAuditTime(item.at))}</span>
                        <span class="audit-who">${actor} ${target}</span>
                    </div>
                    <div class="audit-row">
                        <span class="audit-action">${escapeHtml(action)}</span>
                        <span class="audit-amount${isMint || isDeduct ? (isDeduct ? ' is-negative' : '') : ' is-muted'}">${escapeHtml(amount)}</span>
                    </div>
                </div>
            `
        }).join('')
    }

    // 登录异常 IP 黑名单（仅管理员）
    async loadBlacklist(force = false)
    {
        if(!this.isAdmin || !this.account || this.blacklistLoading)
            return

        if(this.blacklistLoaded && !force)
            return

        this.blacklistLoading = true
        const result = await this.account.request('/api/admin/blacklist')
        this.blacklistLoading = false

        if(result.ok && result.data && Array.isArray(result.data.items))
        {
            this.blacklist = result.data.items
            this.blacklistLoaded = true

            const list = this.element.querySelector('.js-blacklist-list')

            if(list)
                list.innerHTML = this.renderBlacklistItems()
        }
    }

    async unblockIp(ip)
    {
        if(this.blacklistLoading)
            return

        this.blacklistLoading = true
        await this.account.request('/api/admin/blacklist/remove', { body: { ip } })
        this.blacklistLoading = false
        this.blacklistLoaded = false
        this.loadBlacklist(true)
    }

    renderBlacklistItems()
    {
        if(this.blacklist.length === 0)
            return `<div class="audit-empty">${I18n.t('points.blacklistEmpty')}</div>`

        return this.blacklist.map((item) =>
        {
            const until = this.formatAuditTime(item.until)
            const ip = escapeHtml(item.ip)

            return /* html */`
                <div class="blacklist-item">
                    <div class="audit-row">
                        <span class="blacklist-ip">${ip}</span>
                        <span class="audit-time">${escapeHtml(until)}</span>
                    </div>
                    <div class="audit-row">
                        <span class="audit-action">${escapeHtml(I18n.t('points.blacklistFails', { count: Number(item.failCount) || 0 }))}</span>
                        <button class="blacklist-unblock js-unblock" data-ip="${ip}">${I18n.t('points.blacklistUnblock')}</button>
                    </div>
                </div>
            `
        }).join('')
    }

    renderTransfer(pane)
    {
        const target = this.targetUsername.trim()
        const amount = Math.round(Number(this.transferAmount))
        const amountValid = Number.isFinite(amount) && amount > 0 && amount <= this.state.balance
        const disabled = !target || !amountValid || this.transferPending

        pane.innerHTML = /* html */`
            <div class="transfer-available">
                <span class="label">${I18n.t('points.available')}</span>
                <span class="val">${this.state.balance.toLocaleString('en-US')}</span>
            </div>
            <div class="transfer-self">
                <span class="label">${I18n.t('points.myAccount')}</span>
                <span class="transfer-self-account">
                    <button class="js-copy-username" title="${I18n.t('points.copyUsername')}">@${escapeHtml(this.username)}</button>
                    ${this.isAdmin ? adminTagHtml() : ''}
                </span>
            </div>
            <div class="transfer-section">
                <div class="transfer-label">${I18n.t('points.sendTo')}</div>
                <div class="transfer-picker js-transfer-picker">
                    <button class="js-picker-toggle" type="button" aria-haspopup="listbox" aria-expanded="false" ${this.transferPending ? 'disabled' : ''}>
                        <span class="picker-value js-picker-value${this.targetUsername ? '' : ' is-empty'}">${this.targetUsername ? `@${escapeHtml(this.targetUsername)}` : I18n.t('points.pickerPlaceholder')}</span>
                        <span class="picker-caret" aria-hidden="true"></span>
                    </button>
                    <div class="transfer-menu js-picker-menu" hidden>
                        <input class="js-picker-search" type="text" maxlength="16" placeholder="${I18n.t('points.pickerSearch')}" aria-label="${I18n.t('points.pickerSearch')}" spellcheck="false" autocomplete="off">
                        <div class="picker-options js-picker-options" role="listbox" aria-label="${I18n.t('points.sendTo')}"></div>
                    </div>
                </div>
                <div class="transfer-hint">${I18n.t('points.targetHint')}</div>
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
            <div class="transfer-status js-transfer-status${this.transferStatus.type ? ` is-${this.transferStatus.type}` : ''}" role="status" aria-live="polite">${escapeHtml(this.transferStatus.text)}</div>

            ${this.isAdmin ? /* html */`
                <div class="mint-section">
                    <div class="transfer-label">${I18n.t('points.mintLabel')}</div>
                    <div class="mint-modes" role="group" aria-label="${I18n.t('points.mintLabel')}">
                        <button class="js-mint-mode${this.mintMode === 'add' ? ' is-active' : ''}" data-mode="add">${I18n.t('points.mintModeAdd')}</button>
                        <button class="js-mint-mode${this.mintMode === 'deduct' ? ' is-active' : ''}" data-mode="deduct">${I18n.t('points.mintModeDeduct')}</button>
                    </div>
                    <div class="transfer-target">
                        <input class="js-mint-target" type="text" maxlength="16" value="${escapeHtml(this.mintTarget)}" placeholder="${I18n.t('points.mintTargetPlaceholder')}" aria-label="${I18n.t('points.mintTarget')}" spellcheck="false" autocomplete="off" ${this.mintPending ? 'disabled' : ''}>
                    </div>
                    <div class="transfer-amount">
                        <input class="js-mint-amount" type="number" min="0" step="1" placeholder="0" value="${escapeHtml(this.mintAmount)}" aria-label="${I18n.t('points.mintAria')}" ${this.mintPending ? 'disabled' : ''}>
                        <button class="js-mint-add" ${this.mintPending ? 'disabled' : ''}>${I18n.t(this.mintPending ? (this.mintMode === 'deduct' ? 'points.deductingButton' : 'points.addingButton') : (this.mintMode === 'deduct' ? 'points.deduct' : 'points.add'))}</button>
                    </div>
                    <div class="transfer-quick js-mint-quick">
                        <button data-amount="100">${this.mintMode === 'deduct' ? '-' : '+'}100</button>
                        <button data-amount="500">${this.mintMode === 'deduct' ? '-' : '+'}500</button>
                        <button data-amount="1000">${this.mintMode === 'deduct' ? '-' : '+'}1000</button>
                    </div>
                    <div class="transfer-status js-mint-status${this.mintStatus.type ? ` is-${this.mintStatus.type}` : ''}" role="status" aria-live="polite">${escapeHtml(this.mintStatus.text)}</div>
                    <div class="transfer-note">${I18n.t('points.mintNote')}</div>

                    <div class="transfer-label audit-label">${I18n.t('points.auditLabel')}</div>
                    <div class="audit-list js-audit-list" aria-live="polite">${this.renderAuditItems()}</div>

                    <div class="transfer-label audit-label">${I18n.t('points.blacklistLabel')}</div>
                    <div class="blacklist-list js-blacklist-list" aria-live="polite">${this.renderBlacklistItems()}</div>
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
        this.mintTargetElement = pane.querySelector('.js-mint-target')

        const copyButton = pane.querySelector('.js-copy-username')

        for(const button of pane.querySelectorAll('.js-mint-mode'))
        {
            button.addEventListener('click', () =>
            {
                if(this.mintPending || this.mintMode === button.dataset.mode)
                    return

                this.mintMode = button.dataset.mode
                this.clearMintConfirm()
                this.mintStatus = { text: '', type: '' }
                this.renderPaneOnly('transfer')
            })
        }

        if(copyButton)
        {
            copyButton.addEventListener('click', async () =>
            {
                const copied = await this.copyText(this.username)

                this.setTransferStatus(I18n.t(copied ? 'points.copiedName' : 'points.copyFailed', {
                    name: this.username,
                }), copied ? 'success' : 'error')
            })
        }

        this.setupTransferPicker(pane)
        this.loadAudit()
        this.loadBlacklist()

        const blacklistList = pane.querySelector('.js-blacklist-list')

        if(blacklistList)
        {
            blacklistList.addEventListener('click', (event) =>
            {
                const button = event.target.closest('.js-unblock')

                if(button)
                    this.unblockIp(button.dataset.ip)
            })
        }

        if(this.amountElement)
        {
            this.amountElement.addEventListener('input', () =>
            {
                this.transferAmount = this.amountElement.value
                this.clearTransferConfirm()

                // 金额超过余额时立刻提示，不用等点击发送
                const amount = Math.round(Number(this.transferAmount))

                if(Number.isFinite(amount) && amount > this.state.balance)
                    this.setTransferStatus(I18n.t('points.notEnough'), 'error')
                else if(this.transferStatus.type === 'error' || this.transferStatus.type === 'confirm')
                    this.setTransferStatus('', '')

                this.updateTransferButton()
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
                this.clearTransferConfirm()

                if(this.amountElement)
                    this.amountElement.value = this.transferAmount

                if(this.transferStatus.type === 'error')
                    this.setTransferStatus('', '')

                this.updateTransferButton()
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
                this.clearMintConfirm()

                if(this.mintStatus.type === 'error' || this.mintStatus.type === 'confirm')
                    this.setMintStatus('', '')

                this.updateMintButton()
            })
        }

        if(this.mintInputElement)
        {
            this.mintInputElement.addEventListener('input', () =>
            {
                this.mintAmount = this.mintInputElement.value
                this.clearMintConfirm()

                if(this.mintStatus.type === 'error' || this.mintStatus.type === 'confirm')
                    this.setMintStatus('', '')

                this.updateMintButton()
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
                this.clearMintConfirm()

                if(this.mintInputElement)
                    this.mintInputElement.value = this.mintAmount

                if(this.mintStatus.type === 'error')
                    this.setMintStatus('', '')

                this.updateMintButton()
            })
        }

        if(this.focusMint && this.mintInputElement)
        {
            this.focusMint = false
            this.mintInputElement.focus()
        }

        // 按当前输入初始化按钮状态（含二次确认的文案）
        this.updateTransferButton()
        this.updateMintButton()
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
                        <div class="online-row ${player.username === this.username ? 'is-me' : ''} ${player.rank <= 3 ? 'is-top' : ''}" data-username="${escapeHtml(player.username)}">
                            <span class="rank">${player.rank}</span>
                            <span class="name"><span class="status${online ? ' is-online' : ''}"></span>${player.role === 'admin' ? adminTagHtml() : ''}${escapeHtml(player.name)}</span>
                            <span class="tier" style="color: ${tier.color}">${tierIcon(tier.name)}<span class="tier-text">${I18n.t('points.level', { tier: tierLabel(tier.name), level: index + 1 })}</span></span>
                            <span class="value">${Number(player.balance).toLocaleString('en-US')}</span>
                        </div>
                    `}).join('')}
                </div>
            `
            : /* html */`<div class="online-empty">${I18n.t('points.waitingPlayers')}<span>${I18n.t('points.waitingHint')}</span></div>`

        pane.innerHTML = /* html */`
            <div class="online-head">
                <span class="count">${I18n.t('points.ranked', { count: this.online.count || players.length })}</span>
                <span class="mine">${this.online.rank ? I18n.t('points.myRank', { rank: this.online.rank, count: this.online.count }) : I18n.t('points.syncing')}</span>
            </div>
            ${listHtml}
            <div class="online-note">${I18n.t('points.leaderboardNote')}</div>
        `

        // 点排行榜里的玩家直接跳到转账页并填好用户名
        for(const row of pane.querySelectorAll('.online-row'))
        {
            const username = row.dataset.username

            if(!username || username === this.username)
                continue

            row.classList.add('is-clickable')
            row.setAttribute('role', 'button')
            row.tabIndex = 0

            const openTransfer = () => this.startTransferTo(username)
            row.addEventListener('click', openTransfer)
            row.addEventListener('keydown', (event) =>
            {
                if(event.key === 'Enter' || event.key === ' ')
                {
                    event.preventDefault()
                    openTransfer()
                }
            })
        }
    }

    startTransferTo(username)
    {
        if(!username || username === this.username)
            return

        this.targetUsername = username
        this.transferStatus = { text: '', type: '' }
        this.clearTransferConfirm()
        this.setPane('transfer')
        this.amountElement?.focus({ preventScroll: true })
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

// 管理员标：和段位一样的小胶囊，跟在用户名后面
function adminTagHtml()
{
    return `<span class="admin-tag" title="${escapeHtml(I18n.t('points.adminTag'))}"><svg class="admin-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3l7 3v6c0 4.2-2.8 7.6-7 9-4.2-1.4-7-4.8-7-9V6l7-3z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8.8 11.6l2.2 2.2 4.2-4.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>${escapeHtml(I18n.t('points.adminTag'))}</span>`
}

function transferReason(reason)
{
    if(reason === 'balance') return I18n.t('points.reason.balance')
    if(reason === 'self') return I18n.t('points.reason.self')
    if(reason === 'amount') return I18n.t('points.reason.amount')
    if(reason === 'notRegistered') return I18n.t('points.reason.notRegistered')
    if(reason === 'auth') return I18n.t('points.reason.auth')
    if(reason === 'network') return I18n.t('points.reason.network')
    if(reason === 'rate') return I18n.t('points.reason.rate')

    return I18n.t('points.reason.failed')
}

function tierLabel(name)
{
    const key = `tier.${name}`
    const label = I18n.t(key)

    return label === key ? name : label
}
