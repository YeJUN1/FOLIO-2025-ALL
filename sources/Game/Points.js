import gsap from 'gsap'
import { clamp } from 'three/src/math/MathUtils.js'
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
 * 积分系统（交易版）
 *
 * 积分不再由驾驶行为产生，只有一种流转方式：玩家之间点对点转账。
 * - 余额由多人服务端托管（multiplayer/server.js），客户端只做展示与发起请求
 * - 每个 uuid 首次上线由服务端发放 1000 分
 * - 面板四个页签：Overview / Rankings / Ledger / Transfer
 * - 本地只缓存余额快照与流水，用于离线展示
 */
export class Points
{
    static PANES = [ 'overview', 'rankings', 'ledger', 'transfer' ]

    constructor()
    {
        this.game = Game.getInstance()

        this.state = this.loadState()
        this.nickname = this.loadNickname()
        this.online = { players: [], rank: 0, count: 0 }
        this.session = { start: Date.now(), sent: 0, received: 0, count: 0 }
        this.displayedBalance = this.state.balance
        this.tierIndex = getTier(this.state.balance).index
        this.activePane = 'overview'
        this.panelOpen = false
        this.presenceTimer = 0
        this.tickTimer = 0
        this.rankNotifyAt = 0
        this.editingNickname = false
        this.selectedPeer = null
        this.transferAmount = ''
        this.transferPending = false
        this.transferTimeout = null
        this.transferStatus = { text: '', type: '' }
        this.mintAmount = ''
        this.mintPending = false
        this.mintTimeout = null
        this.mintStatus = { text: '', type: '' }
        this.isAdmin = false
        this.mintTarget = 'self'
        this.transferSignature = ''
        this.ledgerFilter = 'all'
        this.focusMint = false
        // 上一次排名广播的签名，用于跳过内容未变化的整页重建
        this.rankingSignature = ''

        this.setSounds()
        this.setElement()
        this.setNetwork()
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

        window.addEventListener('visibilitychange', () =>
        {
            if(document.visibilityState === 'hidden')
                this.save()
        })
    }

    // ---- 存档 ----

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

    loadState()
    {
        const defaults = this.defaultState()

        try
        {
            const raw = localStorage.getItem(STORAGE_KEY)
            const parsed = raw ? JSON.parse(raw) : null

            if(!parsed || typeof parsed !== 'object')
                return defaults

            return {
                ...defaults,
                ...parsed,
                publicLedger: Array.isArray(parsed.publicLedger) ? parsed.publicLedger.slice(0, 100) : [],
                stats: { ...defaults.stats, ...(parsed.stats || {}) },
            }
        }
        catch
        {
            return defaults
        }
    }

    save()
    {
        try
        {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state))
        }
        catch
        {
            // 存储不可用时忽略
        }
    }

    requestSave()
    {
        if(this.saveScheduled)
            return

        this.saveScheduled = true

        window.setTimeout(() =>
        {
            this.saveScheduled = false
            this.save()
        }, 500)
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
                    <div class="titles">
                        <div class="title" data-i18n="points.title">Points</div>
                        <div class="sub js-points-sub">Rookie · 0 / 400</div>
                    </div>
                    <button class="points-close js-points-close" data-i18n-aria="points.close">&#215;</button>
                </header>
                <nav class="points-tabs">
                    <button class="js-points-tab is-active" data-pane="overview" data-i18n="points.tab.overview">Overview</button>
                    <button class="js-points-tab" data-pane="rankings" data-i18n="points.tab.rankings">Rankings</button>
                    <button class="js-points-tab" data-pane="ledger" data-i18n="points.tab.ledger">Ledger</button>
                    <button class="js-points-tab" data-pane="transfer" data-i18n="points.tab.transfer">Transfer</button>
                </nav>
                <div class="points-body js-points-body">
                    <section class="points-pane js-points-pane" data-pane="overview"></section>
                    <section class="points-pane js-points-pane" data-pane="rankings" hidden></section>
                    <section class="points-pane js-points-pane" data-pane="ledger" hidden></section>
                    <section class="points-pane js-points-pane" data-pane="transfer" hidden></section>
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
        })

        this.element.addEventListener('keydown', (event) =>
        {
            if(event.code === 'Escape' && this.panelOpen)
                this.togglePanel(false)
        })
    }

    // ---- 多人 ----

    loadNickname()
    {
        let nickname = localStorage.getItem('folioNickname')

        if(!nickname)
        {
            const uuid = this.game.server?.uuid || Math.random().toString(16).slice(2)
            nickname = `Racer-${uuid.slice(0, 4).toUpperCase()}`
            localStorage.setItem('folioNickname', nickname)
        }

        return nickname
    }

    setNetwork()
    {
        const server = this.game.server

        if(!server)
            return

        // 多人连接不依赖开场流程，进游戏即可开始同步
        server.start()

        server.events.on('connected', () =>
        {
            this.sendPresence()
        })

        server.events.on('disconnected', () =>
        {
            this.online.players = []
            this.online.rank = 0
            this.online.count = 0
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
            this.onWelcome(data)
        else if(data.type === 'ledger')
            this.onLedger(data)
        else if(data.type === 'ranking')
            this.onRanking(data)
        else if(data.type === 'transfer')
            this.onTransferResult(data)
        else if(data.type === 'transferIn')
            this.onTransferIn(data)
        else if(data.type === 'mint')
            this.onMintResult(data)
        else if(data.type === 'mintIn')
            this.onMintIn(data)
    }

    onWelcome(data)
    {
        const firstSync = !this.state.synced

        this.isAdmin = !!data.admin
        this.applyBalance(data.balance)

        if(firstSync && typeof data.initial === 'number')
            this.showFloat(I18n.t('points.welcome', { amount: data.initial.toLocaleString('en-US') }))

        this.sendPresence()

        if(this.panelOpen)
            this.renderPanel()
    }

    onLedger(data)
    {
        const incoming = Array.isArray(data.entries) ? data.entries : []

        // 服务端只在连接建立时下发全量流水；之后转账只推送新增的一条（append），
        // 客户端把新条目并到本地缓存头部即可，避免每次转账都整表替换
        this.state.publicLedger = data.append
            ? [ ...incoming, ...this.state.publicLedger ].slice(0, 100)
            : incoming.slice(0, 100)

        this.requestSave()

        // 流水页签实时刷新
        if(this.panelOpen && this.activePane === 'ledger')
            this.renderPaneOnly('ledger')
    }

    sendPresence()
    {
        const server = this.game.server

        if(!server || !server.connected)
            return

        const { index, tier } = getTier(this.state.balance)

        // 只上报排名相关字段：位置与速度没有任何消费者（服务端排名也不再下发），
        // 去掉后每 2 秒少一次车辆状态读取与序列化
        server.send({
            type: 'score',
            name: this.nickname,
            tier: tier.name,
            level: index + 1,
        })
    }

    onRanking(data)
    {
        this.online.players = Array.isArray(data.players) ? data.players : []
        this.online.count = Number.isFinite(data.count) ? data.count : this.online.players.length

        const uuid = this.game.server?.uuid
        const mine = uuid ? this.online.players.find((player) => player.uuid === uuid) : null
        const previousRank = this.online.rank
        this.online.rank = mine ? mine.rank : 0

        // 服务端余额是唯一权威
        if(mine && Number.isFinite(mine.balance))
            this.applyBalance(mine.balance)

        // 服务端按固定频率推送全量排名，绝大多数时候内容与上一次完全相同。
        // 先比对签名，只有真正影响界面的字段变化时才写 DOM / 重建页签，
        // 避免面板打开时每秒把整块 innerHTML 推倒重来（还会重绑所有事件）。
        const signature = `${this.online.count}|${this.online.rank}|` + this.online.players
            .map((player) => `${player.uuid}:${player.name}:${player.balance}:${player.level}`)
            .join('|')

        if(signature === this.rankingSignature)
            return

        this.rankingSignature = signature

        this.renderRankBadge()
        this.notifyRankChange(previousRank, this.online.rank)

        if(this.panelOpen && !this.editingNickname)
        {
            if(this.activePane === 'transfer')
            {
                // 不要打断正在填写/选择的转账或加分表单
                if(!this.transferPending && !this.transferAmount && !this.selectedPeer && !this.mintAmount && !this.mintPending)
                {
                    const signature = this.online.players.map((player) => player.uuid).sort().join(',')

                    if(signature !== this.transferSignature)
                    {
                        this.transferSignature = signature
                        this.renderPaneOnly('transfer')
                    }
                }
            }
            else if(this.activePane === 'overview')
            {
                // Overview 里只有「在线人数」「我的名次」会随他人转账变化，
                // 其余内容（余额、段位、会话统计）由本地事件驱动。
                // 这里只改这两个数字，避免整块 innerHTML 重建造成闪烁。
                const pane = this.paneElements.find((element) => element.dataset.pane === 'overview')
                const count = pane?.querySelector('.js-online-count')
                const rank = pane?.querySelector('.js-online-rank')

                if(count && rank)
                {
                    count.textContent = this.online.count
                    rank.textContent = this.online.rank ? `#${this.online.rank}` : '—'
                }
                else
                {
                    // 页签还没渲染过，退回整块渲染
                    this.renderPaneOnly('overview')
                }
            }
            else if(this.activePane === 'rankings')
            {
                // 排行榜整块变化，直接重建
                this.renderPaneOnly('rankings')
            }
        }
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

    sendTransfer()
    {
        if(this.transferPending)
            return

        const server = this.game.server

        if(!server || !server.connected)
        {
            this.setTransferStatus(I18n.t('points.serverOfflineTransfer'), 'error')
            this.updateTransferButton()
            return
        }

        if(!this.selectedPeer)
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
        this.setTransferStatus(I18n.t('points.sending', { amount: amount.toLocaleString('en-US'), name: this.selectedPeer.name }), 'pending')
        this.updateTransferButton()

        clearTimeout(this.transferTimeout)
        this.transferTimeout = window.setTimeout(() =>
        {
            if(!this.transferPending)
                return

            this.transferPending = false
            this.setTransferStatus(I18n.t('points.noResponse'), 'error')
            this.updateTransferButton()
        }, 6000)

        server.send({
            type: 'transfer',
            to: this.selectedPeer.uuid,
            amount,
            name: this.nickname,
        })
    }

    onTransferResult(data)
    {
        clearTimeout(this.transferTimeout)
        this.transferPending = false

        const amount = Math.max(0, Math.round(Number(data.amount) || 0))

        if(!data.ok)
        {
            this.setTransferStatus(transferReason(data.reason), 'error')
            this.updateTransferButton()
            return
        }

        const peer = data.peer && typeof data.peer.name === 'string' ? data.peer : this.selectedPeer
        const name = peer?.name || I18n.t('points.player')
        const balance = Number.isFinite(data.balance) ? data.balance : this.state.balance

        this.transferAmount = ''
        this.transferStatus = { text: I18n.t('points.sent', { amount: amount.toLocaleString('en-US'), name }), type: 'success' }

        this.session.sent += amount
        this.session.count++
        this.state.stats.sent++
        this.state.stats.sentVolume += amount

        this.applyBalance(balance)

        this.sounds.gain.play()
        this.showFloat(`-${amount.toLocaleString('en-US')} → ${name}`)
        this.showFlow(-amount)

        if(this.panelOpen)
            this.renderPanel()
    }

    onTransferIn(data)
    {
        const amount = Math.max(0, Math.round(Number(data.amount) || 0))

        if(amount <= 0)
            return

        const name = data.from && typeof data.from.name === 'string' ? data.from.name : I18n.t('points.player')
        const balance = Number.isFinite(data.balance) ? data.balance : this.state.balance + amount

        this.session.received += amount
        this.session.count++
        this.state.stats.received++
        this.state.stats.receivedVolume += amount

        this.applyBalance(balance)

        this.sounds.gain.play()
        this.showFloat(I18n.t('points.received', { amount: amount.toLocaleString('en-US'), name }))
        this.showFlow(amount)

        this.game.notifications?.show(/* html */`
            <div class="top"><div class="title">${I18n.t('points.receivedTitle')}</div></div>
            <div class="bottom"><div class="description">${I18n.t('points.received', { amount: amount.toLocaleString('en-US'), name: escapeHtml(name) })}</div></div>
        `, '', 3)

        if(this.panelOpen)
            this.renderPanel()
    }

    sendMint()
    {
        if(this.mintPending)
            return

        const server = this.game.server

        if(!server || !server.connected)
        {
            this.setMintStatus(I18n.t('points.serverOfflineMint'), 'error')
            return
        }

        const amount = Math.round(Number(this.mintAmount))

        if(!Number.isFinite(amount) || amount <= 0)
        {
            this.setMintStatus(I18n.t('points.amountPositive'), 'error')
            return
        }

        this.mintPending = true
        this.setMintStatus(I18n.t('points.adding', { amount: amount.toLocaleString('en-US') }), 'pending')
        this.updateMintButton()

        clearTimeout(this.mintTimeout)
        this.mintTimeout = window.setTimeout(() =>
        {
            if(!this.mintPending)
                return

            this.mintPending = false
            this.setMintStatus(I18n.t('points.noResponse'), 'error')
            this.updateMintButton()
        }, 6000)

        const target = this.mintTarget && this.mintTarget !== 'self' ? this.mintTarget : server.uuid

        server.send({ type: 'mint', amount, to: target, name: this.nickname })
    }

    onMintResult(data)
    {
        clearTimeout(this.mintTimeout)
        this.mintPending = false

        const amount = Math.max(0, Math.round(Number(data.amount) || 0))

        if(!data.ok)
        {
            const key = data.reason === 'amount'
                ? 'points.invalidAmount'
                : data.reason === 'forbidden'
                    ? 'points.forbidden'
                    : data.reason === 'offline'
                        ? 'points.reason.offline'
                        : 'points.mintFailed'

            this.setMintStatus(I18n.t(key), 'error')
            this.updateMintButton()
            return
        }

        const targetUuid = data.target?.uuid
        const isSelf = !targetUuid || targetUuid === this.game.server?.uuid
        const name = data.target?.name || I18n.t('points.player')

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

        if(this.panelOpen)
            this.renderPanel()
    }

    onMintIn(data)
    {
        const amount = Math.max(0, Math.round(Number(data.amount) || 0))

        if(amount <= 0)
            return

        const name = data.from && typeof data.from.name === 'string' ? data.from.name : I18n.t('points.player')
        const balance = Number.isFinite(data.balance) ? data.balance : this.state.balance + amount

        this.session.received += amount
        this.session.count++
        this.state.stats.received++
        this.state.stats.receivedVolume += amount

        this.applyBalance(balance)
        this.sounds.gain.play()
        this.showFloat(I18n.t('points.received', { amount: amount.toLocaleString('en-US'), name }))
        this.showFlow(amount)

        this.game.notifications?.show(/* html */`
            <div class="top"><div class="title">${I18n.t('points.adminGiftTitle')}</div></div>
            <div class="bottom"><div class="description">${I18n.t('points.adminGift', { amount: amount.toLocaleString('en-US'), name: escapeHtml(name) })}</div></div>
        `, '', 3)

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

        const connected = !!this.game.server?.connected
        const disabled = !connected || !this.selectedPeer || this.transferPending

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
        this.requestSave()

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
        // 原来每帧累加两个计时器并各比较一次；现在只累加一个 0.15 秒节拍，
        // 其余帧只有一次加法与一次比较，到点后再统一处理心跳与 HUD
        this.tickTimer += this.game.ticker.delta

        if(this.tickTimer < 0.15)
            return

        const elapsed = this.tickTimer
        this.tickTimer = 0

        // 上报在线状态（每 4 秒）：服务端 60 秒才判离线，排名与流水变化都由服务端即时广播，
        // 心跳只负责维持在线标记，2 秒一次属于纯冗余流量
        this.presenceTimer += elapsed
        if(this.presenceTimer >= 4)
        {
            this.presenceTimer = 0
            this.sendPresence()
        }

        // HUD 只在显示值与真实余额不一致时才平滑，相等时连字符串格式化都不做
        if(this.displayedBalance !== this.state.balance)
            this.renderHud(elapsed)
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
    }

    renderHud(_elapsed = 0.15)
    {
        // 余额平滑滚动
        if(Math.abs(this.state.balance - this.displayedBalance) > 0.5)
        {
            // 系数按实际经过时间换算（0.15 秒对应 0.2），帧率低时一次跨更多，
            // 避免掉帧时 HUD 长时间停在旧数字上
            const ratio = 1 - Math.pow(0.8, _elapsed / 0.15)
            this.displayedBalance += (this.state.balance - this.displayedBalance) * ratio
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
            this.renderPanel()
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

            if(pane && !(this.activePane === 'rankings' && this.editingNickname))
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
                <div class="cell"><span class="label">${I18n.t('points.online')}</span><span class="val js-online-count">${this.online.count}</span></div>
                <div class="cell"><span class="label">${I18n.t('points.yourRank')}</span><span class="val js-online-rank">${this.online.rank ? `#${this.online.rank}` : '—'}</span></div>
            </div>
            <div class="transfer-note">${I18n.t('points.overviewNote')}</div>
        `
    }

    filteredLedger()
    {
        const uuid = this.game.server?.uuid
        const entries = this.state.publicLedger || []

        return entries.filter((entry) =>
        {
            if(this.ledgerFilter === 'in')
                return entry.to?.uuid === uuid

            if(this.ledgerFilter === 'out')
                return entry.kind !== 'mint' && entry.from?.uuid === uuid

            return true
        })
    }

    renderLedger(pane)
    {
        const all = this.state.publicLedger || []
        const ledger = this.filteredLedger()
        const uuid = this.game.server?.uuid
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
                    const mine = entry.from?.uuid === uuid || entry.to?.uuid === uuid
                    const label = isMint
                        ? (entry.from?.uuid === entry.to?.uuid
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
        const server = this.game.server
        const connected = !!server?.connected
        const uuid = server?.uuid
        const others = connected
            ? this.online.players.filter((player) => player.uuid !== uuid)
            : []

        if(!connected)
        {
            pane.innerHTML = /* html */`
                <div class="online-empty">
                    ${I18n.t('points.multiplayerOffline')}
                    <span>${I18n.t('points.transferOfflineHint')}</span>
                </div>
            `
            this.statusElement = null
            this.buttonElement = null
            return
        }

        const selectedUuid = this.selectedPeer?.uuid || null

        if(selectedUuid && !others.some((player) => player.uuid === selectedUuid))
            this.selectedPeer = null

        if(this.mintTarget !== 'self' && !others.some((player) => player.uuid === this.mintTarget))
            this.mintTarget = 'self'

        const rowsHtml = others.length
            ? others.map((player) => /* html */`
                <div class="transfer-player ${player.uuid === selectedUuid ? 'is-selected' : ''}" data-uuid="${escapeHtml(player.uuid)}" data-name="${escapeHtml(player.name)}">
                    <span class="name">${escapeHtml(player.name)}</span>
                    <span class="tier" style="color: ${tierColor(player.tier)}">${tierIcon(player.tier)}<span class="tier-text">${I18n.t('points.level', { tier: tierLabel(player.tier), level: player.level })}</span></span>
                    <span class="balance">${Number(player.balance).toLocaleString('en-US')}</span>
                    <span class="pick"></span>
                </div>
            `).join('')
            : /* html */`<div class="online-empty">${I18n.t('points.noPlayers')}<span>${I18n.t('points.noPlayersHint')}</span></div>`

        const disabled = !this.selectedPeer || this.transferPending

        pane.innerHTML = /* html */`
            <div class="transfer-available">
                <span class="label">${I18n.t('points.available')}</span>
                <span class="val">${this.state.balance.toLocaleString('en-US')}</span>
            </div>
            <div class="transfer-section">
                <div class="transfer-label">${I18n.t('points.sendTo')}</div>
                <div class="transfer-players js-transfer-players">
                    ${rowsHtml}
                </div>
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
                    <select class="js-mint-target mint-target" aria-label="${I18n.t('points.mintTarget')}">
                        <option value="self"${this.mintTarget === 'self' ? ' selected' : ''}>${I18n.t('points.mintTargetSelf')}</option>
                        ${others.map((player) => /* html */`
                            <option value="${escapeHtml(player.uuid)}"${this.mintTarget === player.uuid ? ' selected' : ''}>${escapeHtml(player.name)}</option>
                        `).join('')}
                    </select>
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
        this.mintTargetElement = pane.querySelector('.js-mint-target')

        for(const row of pane.querySelectorAll('.transfer-player'))
        {
            row.addEventListener('click', () =>
            {
                if(this.transferPending)
                    return

                this.selectedPeer = { uuid: row.dataset.uuid, name: row.dataset.name }

                for(const other of pane.querySelectorAll('.transfer-player'))
                    other.classList.toggle('is-selected', other === row)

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
                if(event.key !== 'Enter' || this.transferPending || !this.selectedPeer)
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
            this.mintTargetElement.addEventListener('change', () =>
            {
                this.mintTarget = this.mintTargetElement.value || 'self'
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
        const server = this.game.server
        const connected = !!server?.connected
        const players = this.online.players

        if(!connected)
        {
            pane.innerHTML = /* html */`
                <div class="online-empty">
                    ${I18n.t('points.multiplayerOffline')}
                    <span>${I18n.t('points.rankingsOfflineHint')}</span>
                </div>
            `
            return
        }

        const uuid = server.uuid
        const listHtml = players.length
            ? /* html */`
                <div class="online-list">
                    ${players.map((player) => /* html */`
                        <div class="online-row ${player.uuid === uuid ? 'is-me' : ''} ${player.rank <= 3 ? 'is-top' : ''}">
                            <span class="rank">${player.rank}</span>
                            <span class="name">${escapeHtml(player.name)}</span>
                            <span class="tier" style="color: ${tierColor(player.tier)}">${tierIcon(player.tier)}<span class="tier-text">${I18n.t('points.level', { tier: tierLabel(player.tier), level: player.level })}</span></span>
                            <span class="value">${Number(player.balance).toLocaleString('en-US')}</span>
                        </div>
                    `).join('')}
                </div>
            `
            : /* html */`<div class="online-empty">${I18n.t('points.waitingPlayers')}<span>${I18n.t('points.waitingHint')}</span></div>`

        pane.innerHTML = /* html */`
            <div class="online-head">
                <span class="count">${I18n.t('points.ranked', { count: players.length })}</span>
                <span class="mine">${this.online.rank ? I18n.t('points.myRank', { rank: this.online.rank, count: this.online.count }) : I18n.t('points.syncing')}</span>
            </div>
            <div class="online-edit">
                <input class="js-rankings-nickname" type="text" maxlength="16" value="${escapeHtml(this.nickname)}" aria-label="${I18n.t('points.nickname')}" spellcheck="false">
                <button class="js-rankings-save">${I18n.t('points.save')}</button>
            </div>
            ${listHtml}
            <div class="online-note">${I18n.t('points.leaderboardNote')}</div>
        `

        const input = pane.querySelector('.js-rankings-nickname')
        const button = pane.querySelector('.js-rankings-save')

        const save = () =>
        {
            const value = input.value.replace(/[<>&"']/g, '').trim().slice(0, 16)

            if(value.length < 2)
            {
                input.classList.add('is-invalid')

                window.setTimeout(() => input.classList.remove('is-invalid'), 600)
                return
            }

            this.nickname = value
            localStorage.setItem('folioNickname', value)
            this.editingNickname = false
            input.blur()
            this.sendPresence()
            this.renderRankings(pane)
        }

        input.addEventListener('focus', () =>
        {
            this.editingNickname = true
        })
        input.addEventListener('blur', () =>
        {
            this.editingNickname = false
        })
        input.addEventListener('keydown', (event) =>
        {
            if(event.code === 'Enter')
            {
                event.preventDefault()
                save()
            }
        })
        button.addEventListener('click', save)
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
    if(reason === 'offline') return I18n.t('points.reason.offline')
    if(reason === 'self') return I18n.t('points.reason.self')
    if(reason === 'amount') return I18n.t('points.reason.amount')

    return I18n.t('points.reason.failed')
}

function tierLabel(name)
{
    const key = `tier.${name}`
    const label = I18n.t(key)

    return label === key ? name : label
}
