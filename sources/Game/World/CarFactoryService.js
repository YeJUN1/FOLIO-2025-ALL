import * as THREE from 'three/webgpu'
import { color } from 'three/tsl'
import { Game } from '../Game.js'
import { Account } from '../Account.js'
import { I18n } from '../I18n.js'
import { InteractivePoints } from '../InteractivePoints.js'
import { MeshDefaultMaterial } from '../Materials/MeshDefaultMaterial.js'
import { CAR_CANCEL_REFUND_RATE, CAR_MODELS } from '../../../shared/carPricing.js'

/**
 * 造车厂服务
 *
 * 厂房南侧沿「厂前广场」排开四个服务台，各自对应一个交互点：
 * - 设计台：选车型与配置、服务端报价、支付下单
 * - 改装工位：换漆实时预览（本地生效）
 * - 交付台：订单倒计时、取消、提车（写入车库）
 * - 展厅：成品车展示（P2 开放）
 */
const DESKS = [
    { key: 'design',  x: - 57, z: - 9, accent: '#ffceca', label: 'Design a car' },
    { key: 'tune',    x: - 63, z: - 9, accent: '#8be9fd', label: 'Tune my car' },
    { key: 'collect', x: - 51, z: - 9, accent: '#ffd166', label: 'Collect / test drive' },
    { key: 'showroom', x: - 57, z: - 4, accent: '#b388ff', label: 'Showroom' },
]

const TABS = [
    { id: 'design', key: 'factory.tab.design' },
    { id: 'tune', key: 'factory.tab.tune' },
    { id: 'collect', key: 'factory.tab.collect' },
    { id: 'showroom', key: 'factory.tab.showroom' },
]

const MODELS = [
    { id: 'compact', nameKey: 'factory.model.compact', tagKey: 'factory.model.compactTag', price: CAR_MODELS.compact.price, build: CAR_MODELS.compact.buildSeconds / 60, speed: '×0.85', accel: '×0.90', handling: '×1.15' },
    { id: 'gt', nameKey: 'factory.model.gt', tagKey: 'factory.model.gtTag', price: CAR_MODELS.gt.price, build: CAR_MODELS.gt.buildSeconds / 60, speed: '×1.00', accel: '×1.00', handling: '×1.00' },
    { id: 'baja', nameKey: 'factory.model.baja', tagKey: 'factory.model.bajaTag', price: CAR_MODELS.baja.price, build: CAR_MODELS.baja.buildSeconds / 60, speed: '×0.90', accel: '×1.10', handling: '×0.85' },
]

const PAINTS = [
    { nameKey: 'factory.color.red',    h: 0.00, s: 0.78, l: 0.52, hsl: 'hsl(0 78% 52%)' },
    { nameKey: 'factory.color.orange', h: 0.07, s: 0.90, l: 0.55, hsl: 'hsl(25 90% 55%)' },
    { nameKey: 'factory.color.yellow', h: 0.13, s: 0.92, l: 0.55, hsl: 'hsl(47 92% 55%)' },
    { nameKey: 'factory.color.green',  h: 0.33, s: 0.62, l: 0.42, hsl: 'hsl(119 62% 42%)' },
    { nameKey: 'factory.color.cyan',   h: 0.50, s: 0.75, l: 0.48, hsl: 'hsl(180 75% 48%)' },
    { nameKey: 'factory.color.blue',   h: 0.61, s: 0.82, l: 0.50, hsl: 'hsl(220 82% 50%)' },
    { nameKey: 'factory.color.purple', h: 0.76, s: 0.62, l: 0.55, hsl: 'hsl(274 62% 55%)' },
    { nameKey: 'factory.color.white',  h: 0.00, s: 0.00, l: 0.92, hsl: 'hsl(0 0% 92%)' },
]

const FINISHES = [
    { id: 'gloss', key: 'factory.finish.gloss', price: 0 },
    { id: 'matte', key: 'factory.finish.matte', price: 0 },
    { id: 'metal', key: 'factory.finish.metal', price: 200 },
]

const DEFAULT_PAINT_INDEX = 5

const ERROR_KEYS = {
    balance: 'factory.error.balance',
    quoteExpired: 'factory.error.quoteExpired',
    quoteInvalid: 'factory.error.quoteInvalid',
    orderLimit: 'factory.error.orderLimit',
    status: 'factory.error.status',
    auth: 'factory.error.auth',
    network: 'factory.error.network',
    notOwner: 'factory.error.status',
    config: 'factory.error.quoteInvalid',
}

function errorText(error)
{
    return I18n.t(ERROR_KEYS[error] || 'factory.error.server')
}

function formatDuration(seconds)
{
    const total = Math.max(0, Math.round(seconds))
    const minutes = Math.floor(total / 60)
    const rest = total % 60

    return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

function formatTime(timestamp)
{
    const date = new Date(timestamp)
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')

    return `${hours}:${minutes}`
}

function formatDateTime(timestamp)
{
    const date = new Date(timestamp)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hours = String(date.getHours()).padStart(2, '0')
    const minutes = String(date.getMinutes()).padStart(2, '0')

    return `${month}-${day} ${hours}:${minutes}`
}

function modelNameKey(id)
{
    const model = MODELS.find((item) => item.id === id)

    return model ? model.nameKey : 'factory.model.gt'
}

export class CarFactoryService
{
    constructor()
    {
        this.game = Game.getInstance()

        this.panel = new FactoryPanel(this.game)
        this.setDesks()
        this.setPoints()
    }

    getGroundHeight(x, z)
    {
        const ray = new this.game.RAPIER.Ray(
            { x, y: 60, z },
            { x: 0, y: - 1, z: 0 }
        )
        const hit = this.game.physics.world.castRay(ray, 200, true)

        return hit ? 60 - hit.timeOfImpact : 0
    }

    setDesks()
    {
        const bodyGeometry = new THREE.BoxGeometry(1.8, 0.75, 0.9)
        const topGeometry = new THREE.BoxGeometry(1.86, 0.06, 0.96)

        for(const desk of DESKS)
        {
            const groundY = this.getGroundHeight(desk.x, desk.z)

            const group = new THREE.Group()
            group.position.set(desk.x, groundY, desk.z)

            const body = new THREE.Mesh(
                bodyGeometry,
                new MeshDefaultMaterial({ colorNode: color('#2b2433'), hasWater: false })
            )
            body.position.y = 0.375
            group.add(body)

            const top = new THREE.Mesh(
                topGeometry,
                new MeshDefaultMaterial({ colorNode: color(desk.accent), hasWater: false, hasReveal: false })
            )
            top.position.y = 0.78
            group.add(top)

            group.traverse((child) =>
            {
                if(child.isMesh)
                {
                    child.castShadow = true
                    child.receiveShadow = true
                }
            })

            this.game.scene.add(group)

            // 低矮固定碰撞体：挡住玩家和车，避免穿过服务台
            this.game.objects.add(
                null,
                {
                    type: 'fixed',
                    friction: 0.4,
                    position: { x: desk.x, y: groundY + 0.4, z: desk.z },
                    colliders: [
                        { shape: 'cuboid', parameters: [ 0.93, 0.4, 0.48 ] },
                    ],
                }
            )
        }
    }

    setPoints()
    {
        for(const desk of DESKS)
        {
            const groundY = this.getGroundHeight(desk.x, desk.z)

            const point = this.game.interactivePoints.create(
                new THREE.Vector3(desk.x, groundY + 1.35, desk.z),
                desk.label,
                InteractivePoints.ALIGN_RIGHT,
                InteractivePoints.STATE_CONCEALED,
                () =>
                {
                    this.game.inputs.interactiveButtons.clearItems()
                    this.panel.open(desk.key)
                },
                () =>
                {
                    this.game.inputs.interactiveButtons.addItems(['interact'])
                },
                () =>
                {
                    this.game.inputs.interactiveButtons.removeItems(['interact'])
                },
                () =>
                {
                    this.game.inputs.interactiveButtons.removeItems(['interact'])
                }
            )

            point.triggerRadius = 2.8
        }
    }
}

class FactoryPanel
{
    constructor(game)
    {
        this.game = game
        this.account = Account.getInstance()
        this.modal = game.modals.items.get('factory')

        if(!this.modal)
        {
            console.warn('[folio] 造车厂面板未找到：index.html 缺少 .js-modal[data-name="factory"]')
            return
        }

        this.root = this.modal.element.querySelector('.js-factory-root')
        this.state = {
            tab: 'design',
            model: 'gt',
            paintIndex: DEFAULT_PAINT_INDEX,
            finish: 'gloss',
            express: false,
        }

        // 报价
        this.quote = null
        this.quoteLoading = false
        this.quoteError = ''
        this.quoteSeq = 0
        this.quoteConfirm = false
        this.orderPending = false
        this.serverBalance = null

        // 订单 / 车库
        this.orders = []
        this.ordersLoading = false
        this.ordersError = ''
        this.ordersSeq = 0
        this.cars = []
        this.deliverPending = ''
        this.cancelPending = ''
        this.cancelConfirmId = ''

        // 展厅
        this.showroom = []
        this.showroomLoading = false
        this.showroomError = ''
        this.showroomSeq = 0
        this.showroomModel = 'all'
        this.showroomSort = 'latest'
        this.likePending = ''

        this.confirmTimer = 0
        this.cancelTimer = 0

        this.setEvents()
        this.render()

        // 倒计时：只改文本，避免整面板每秒重绘
        this.tickTimer = setInterval(() =>
        {
            this.tick()
        }, 1000)

        I18n.onChange(() =>
        {
            if(this.modal.isOpen)
                this.render()
        })
    }

    setEvents()
    {
        if(!this.root)
            return

        this.root.addEventListener('click', (event) =>
        {
            const tabElement = event.target.closest('[data-factory-tab]')
            if(tabElement)
            {
                this.setTab(tabElement.dataset.factoryTab)
                return
            }

            const modelElement = event.target.closest('[data-factory-model]')
            if(modelElement)
            {
                this.state.model = modelElement.dataset.factoryModel
                this.afterConfigChange()
                return
            }

            const paintElement = event.target.closest('[data-factory-paint]')
            if(paintElement)
            {
                this.state.paintIndex = Number(paintElement.dataset.factoryPaint)
                this.applyPreview()
                this.afterConfigChange()
                return
            }

            const finishElement = event.target.closest('[data-factory-finish]')
            if(finishElement)
            {
                this.state.finish = finishElement.dataset.factoryFinish
                this.applyPreview()
                this.afterConfigChange()
                return
            }

            const expressElement = event.target.closest('[data-factory-express]')
            if(expressElement)
            {
                this.state.express = !this.state.express
                this.afterConfigChange()
                return
            }

            const deliverElement = event.target.closest('[data-factory-deliver]')
            if(deliverElement)
            {
                this.deliverOrder(deliverElement.dataset.factoryDeliver)
                return
            }

            const cancelElement = event.target.closest('[data-factory-cancel]')
            if(cancelElement)
            {
                this.cancelOrder(cancelElement.dataset.factoryCancel)
                return
            }

            const showroomModelElement = event.target.closest('[data-factory-showroom-model]')
            if(showroomModelElement)
            {
                this.showroomModel = showroomModelElement.dataset.factoryShowroomModel
                this.refreshShowroom()
                return
            }

            const showroomSortElement = event.target.closest('[data-factory-showroom-sort]')
            if(showroomSortElement)
            {
                this.showroomSort = showroomSortElement.dataset.factoryShowroomSort
                this.refreshShowroom()
                return
            }

            const likeElement = event.target.closest('[data-factory-like]')
            if(likeElement)
            {
                this.toggleLike(likeElement.dataset.factoryLike)
                return
            }

            const actionElement = event.target.closest('[data-factory-action]')
            if(!actionElement)
                return

            const action = actionElement.dataset.factoryAction

            if(action === 'save-tune')
            {
                this.applyPreview()
                this.notify(I18n.t('factory.tune.saved'))
            }
            else if(action === 'order')
            {
                this.placeOrder()
            }
            else if(action === 'refresh-orders')
            {
                this.refreshOrders()
            }
            else if(action === 'refresh-showroom')
            {
                this.refreshShowroom()
            }
            else if(action === 'go-collect')
            {
                this.setTab('collect')
            }
        })
    }

    // ———— 打开 / 标签 ————

    open(tab)
    {
        if(tab)
            this.state.tab = tab

        // 以积分面板的实时余额为准，报价/下单响应再把服务端余额盖上来
        this.serverBalance = null

        this.render()
        this.game.modals.open('factory')
        this.activateTab(this.state.tab)
    }

    setTab(tab)
    {
        if(!tab || this.state.tab === tab)
            return

        this.state.tab = tab
        this.render()
        this.activateTab(tab)
    }

    activateTab(tab)
    {
        if(tab === 'design')
            this.requestQuote()
        else if(tab === 'collect')
            this.refreshOrders()
        else if(tab === 'showroom')
            this.refreshShowroom()
    }

    // ———— 配置 / 预览 ————

    getPaint()
    {
        return PAINTS[this.state.paintIndex] ?? PAINTS[DEFAULT_PAINT_INDEX]
    }

    buildConfig()
    {
        const paint = this.getPaint()

        return {
            model: this.state.model,
            paint: {
                h: paint.h,
                s: paint.s,
                l: paint.l,
                finish: this.state.finish,
            },
            wheels: 'classic',
            wing: 'none',
            lights: 'stock',
            livery: 'none',
            express: this.state.express,
        }
    }

    applyPreview()
    {
        const paint = this.getPaint()
        const vehicle = this.game.world.visualVehicle

        if(vehicle && typeof vehicle.applyPaint === 'function')
            vehicle.applyPaint(paint.h, paint.s, paint.l, this.state.finish)
    }

    afterConfigChange()
    {
        if(this.state.tab === 'design')
            this.requestQuote()
        else
            this.render()
    }

    getBalance()
    {
        if(Number.isFinite(this.serverBalance))
            return this.serverBalance

        return this.game.points?.state?.balance ?? 0
    }

    // ———— 报价 / 下单 ————

    async requestQuote()
    {
        if(!this.account || !this.account.getToken())
        {
            this.quote = null
            this.quoteError = 'auth'
            this.render()
            return
        }

        const seq = ++this.quoteSeq

        this.quoteLoading = true
        this.quoteError = ''
        this.quoteConfirm = false
        this.render()

        const result = await this.account.request('/api/cars/quote', { body: { config: this.buildConfig() } })

        // 配置又改过：旧响应直接丢弃
        if(seq !== this.quoteSeq)
            return

        this.quoteLoading = false

        if(!result.ok || !result.data || !result.data.quote)
        {
            this.quote = null
            this.quoteError = result.error || 'server'
            this.render()
            return
        }

        this.quote = result.data.quote

        if(Number.isFinite(result.data.balance))
            this.serverBalance = result.data.balance

        this.render()
    }

    async placeOrder()
    {
        if(!this.quote || this.orderPending)
            return

        // 二次确认，避免误触把积分花掉
        if(!this.quoteConfirm)
        {
            this.quoteConfirm = true
            this.render()
            clearTimeout(this.confirmTimer)
            this.confirmTimer = setTimeout(() =>
            {
                this.quoteConfirm = false
                if(this.modal.isOpen)
                    this.render()
            }, 15000)
            return
        }

        clearTimeout(this.confirmTimer)
        this.quoteConfirm = false
        this.orderPending = true
        this.render()

        const result = await this.account.request('/api/cars/orders', { body: { quote_id: this.quote.id } })

        this.orderPending = false

        if(!result.ok || !result.data)
        {
            this.quoteError = result.error || 'server'

            if(result.error === 'quoteExpired' || result.error === 'quoteInvalid')
                this.quote = null

            this.render()
            this.notify(errorText(result.error))
            return
        }

        if(Number.isFinite(result.data.balance))
            this.serverBalance = result.data.balance

        this.quote = null
        this.state.tab = 'collect'
        this.render()
        this.notify(I18n.t('factory.design.orderPlaced'))
        this.game.points?.syncState?.()
        this.refreshOrders()
    }

    // ———— 订单 / 提车 ————

    async refreshOrders()
    {
        if(!this.account || !this.account.getToken())
        {
            this.orders = []
            this.ordersError = 'auth'
            this.render()
            return
        }

        const seq = ++this.ordersSeq

        this.ordersLoading = true
        this.ordersError = ''
        this.render()

        const [ ordersResult, carsResult ] = await Promise.all([
            this.account.request('/api/cars/orders'),
            this.account.request('/api/cars'),
        ])

        if(seq !== this.ordersSeq)
            return

        this.ordersLoading = false

        if(!ordersResult.ok || !ordersResult.data)
        {
            this.ordersError = ordersResult.error || 'server'
            this.render()
            return
        }

        this.orders = Array.isArray(ordersResult.data.orders) ? ordersResult.data.orders : []

        if(carsResult.ok && carsResult.data && Array.isArray(carsResult.data.cars))
            this.cars = carsResult.data.cars

        this.render()
    }

    // ———— 展厅 / 点赞 ————

    async refreshShowroom()
    {
        const seq = ++this.showroomSeq
        const hasToken = Boolean(this.account && this.account.getToken())

        this.showroomLoading = true
        this.showroomError = ''
        this.render()

        const model = this.showroomModel === 'all' ? '' : this.showroomModel
        const query = `?model=${encodeURIComponent(model)}&sort=${encodeURIComponent(this.showroomSort)}`
        const requests = [ this.account.request(`/api/showroom${query}`) ]

        // 顺带拉一次我的订单，展厅顶部要显示生产进度
        if(hasToken)
            requests.push(this.account.request('/api/cars/orders'))

        const [ showroomResult, ordersResult ] = await Promise.all(requests)

        if(seq !== this.showroomSeq)
            return

        this.showroomLoading = false

        if(!showroomResult.ok || !showroomResult.data)
        {
            this.showroomError = showroomResult.error || 'server'
            this.render()
            return
        }

        this.showroom = Array.isArray(showroomResult.data.cars) ? showroomResult.data.cars : []

        if(ordersResult && ordersResult.ok && ordersResult.data && Array.isArray(ordersResult.data.orders))
            this.orders = ordersResult.data.orders

        this.render()
    }

    async toggleLike(id)
    {
        if(!id || this.likePending)
            return

        if(!this.account || !this.account.getToken())
        {
            this.notify(errorText('auth'))
            return
        }

        this.likePending = id
        this.render()

        const result = await this.account.request(`/api/cars/${encodeURIComponent(id)}/like`, { body: {} })

        this.likePending = ''

        if(!result.ok || !result.data)
        {
            this.notify(errorText(result.error))
            this.render()
            return
        }

        const target = this.showroom.find((car) => car.id === id)

        if(target)
        {
            target.likedByMe = Boolean(result.data.liked)
            target.likeCount = Math.max(0, Number(result.data.likeCount) || 0)
        }

        if(Number.isFinite(result.data.balance))
            this.serverBalance = result.data.balance

        this.render()
        this.notify(I18n.t(result.data.liked ? 'factory.showroom.likedNotice' : 'factory.showroom.unlikedNotice'))
    }

    async deliverOrder(id)
    {
        if(!id || this.deliverPending)
            return

        this.deliverPending = id
        this.render()

        const result = await this.account.request(`/api/cars/orders/${encodeURIComponent(id)}/deliver`, { body: {} })

        this.deliverPending = ''

        if(!result.ok || !result.data)
        {
            this.ordersError = result.error || 'server'
            this.render()
            this.notify(errorText(result.error))
            return
        }

        const car = result.data.car

        // 提车后把选好的漆装到当前座驾上：至少让「开走的车」和订单一致
        if(car && car.config && car.config.paint)
        {
            const paint = car.config.paint
            const vehicle = this.game.world.visualVehicle

            if(vehicle && typeof vehicle.applyPaint === 'function')
                vehicle.applyPaint(paint.h, paint.s, paint.l, paint.finish)
        }

        this.notify(I18n.t('factory.collect.deliveredNotice', { model: I18n.t(modelNameKey(car && car.model)) }))
        this.refreshOrders()
    }

    async cancelOrder(id)
    {
        if(!id || this.cancelPending)
            return

        // 二次确认，退款会损失 20%
        if(this.cancelConfirmId !== id)
        {
            this.cancelConfirmId = id
            this.render()
            clearTimeout(this.cancelTimer)
            this.cancelTimer = setTimeout(() =>
            {
                this.cancelConfirmId = ''
                if(this.modal.isOpen)
                    this.render()
            }, 15000)
            return
        }

        clearTimeout(this.cancelTimer)
        this.cancelConfirmId = ''
        this.cancelPending = id
        this.render()

        const result = await this.account.request(`/api/cars/orders/${encodeURIComponent(id)}/cancel`, { body: {} })

        this.cancelPending = ''

        if(!result.ok || !result.data)
        {
            this.ordersError = result.error || 'server'
            this.render()
            this.notify(errorText(result.error))
            return
        }

        if(Number.isFinite(result.data.balance))
            this.serverBalance = result.data.balance

        const refund = Math.round(Number(result.data.refund) || 0)
        this.notify(I18n.t('factory.collect.cancelled', { amount: refund.toLocaleString('en-US') }))
        this.game.points?.syncState?.()
        this.refreshOrders()
    }

    // ———— 倒计时 ————

    tick()
    {
        if(!this.modal.isOpen)
            return

        if(this.state.tab === 'design' && this.quote)
        {
            const remaining = Math.ceil((this.quote.expiresAt - Date.now()) / 1000)
            const element = this.root?.querySelector('[data-quote-remaining]')

            if(element)
                element.textContent = formatDuration(remaining)

            if(remaining <= 0)
            {
                this.quote = null
                this.quoteConfirm = false
                this.render()
            }
        }

        if(this.state.tab === 'collect' || this.state.tab === 'showroom')
        {
            let changed = false
            let becameReady = false

            for(const order of this.orders)
            {
                if(order.status !== 'building')
                    continue

                order.remainingSeconds = Math.max(0, order.remainingSeconds - 1)
                changed = true

                if(order.remainingSeconds === 0)
                    becameReady = true
            }

            if(changed)
                this.updateCountdowns()

            if(becameReady)
            {
                if(this.state.tab === 'showroom')
                    this.refreshShowroom()
                else
                    this.refreshOrders()
            }
        }
    }

    updateCountdowns()
    {
        if(!this.root)
            return

        for(const element of this.root.querySelectorAll('[data-order-countdown]'))
        {
            const order = this.orders.find((item) => item.id === element.dataset.orderCountdown)

            if(order)
                element.textContent = formatDuration(order.remainingSeconds)
        }
    }

    notify(text)
    {
        this.game.notifications.show(/* html */`
            <div class="top"><div class="title">${I18n.t('factory.title')}</div></div>
            <div class="bottom"><div class="description">${text}</div></div>
        `, '', 3.5)
    }

    // ———— 渲染 ————

    render()
    {
        if(!this.root)
            return

        this.root.innerHTML = /* html */`
            <div class="factory-head">
                <div class="factory-title">
                    <span class="factory-kicker">${I18n.t('factory.kicker')}</span>
                    <span class="factory-name">${I18n.t('factory.title')}</span>
                </div>
                <div class="factory-balance">
                    <span>${I18n.t('factory.balance')}</span>
                    <b>${this.getBalance().toLocaleString('en-US')}</b>
                </div>
            </div>
            <div class="factory-tabs" role="tablist">
                ${TABS.map((tab) => `
                    <button type="button" class="factory-tab ${tab.id === this.state.tab ? 'is-active' : ''}" role="tab" aria-selected="${tab.id === this.state.tab}" data-factory-tab="${tab.id}">${I18n.t(tab.key)}</button>
                `).join('')}
            </div>
            <div class="factory-body">
                ${this.renderPane()}
            </div>
        `
    }

    renderPane()
    {
        if(this.state.tab === 'tune')
            return this.renderTune()

        if(this.state.tab === 'collect')
            return this.renderCollect()

        if(this.state.tab === 'showroom')
            return this.renderShowroom()

        return this.renderDesign()
    }

    renderDesign()
    {
        const selected = MODELS.find((model) => model.id === this.state.model) ?? MODELS[1]
        const quote = this.quote
        const balance = this.getBalance()
        const canAfford = !quote || balance >= quote.price
        const price = quote ? quote.price : selected.price
        const remaining = quote ? Math.max(0, Math.ceil((quote.expiresAt - Date.now()) / 1000)) : 0

        let quoteHtml = `<div class="factory-quote">${I18n.t('factory.design.quoteWaiting')}</div>`

        if(this.quoteLoading)
            quoteHtml = `<div class="factory-quote is-loading">${I18n.t('factory.design.quoteLoading')}</div>`
        else if(this.quoteError)
            quoteHtml = `<div class="factory-quote is-error">${errorText(this.quoteError)}</div>`
        else if(quote)
        {
            const extras = [
                quote.breakdown.paint > 0 ? `<div class="factory-quote-row"><span>${I18n.t('factory.design.finishFee')}</span><b>+${quote.breakdown.paint.toLocaleString('en-US')}</b></div>` : '',
                quote.breakdown.express > 0 ? `<div class="factory-quote-row"><span>${I18n.t('factory.design.expressFee')}</span><b>+${quote.breakdown.express.toLocaleString('en-US')}</b></div>` : '',
            ].join('')

            quoteHtml = /* html */`
                <div class="factory-quote">
                    <div class="factory-quote-row"><span>${I18n.t('factory.design.base')}</span><b>${quote.breakdown.base.toLocaleString('en-US')}</b></div>
                    ${extras}
                    <div class="factory-quote-row"><span>${I18n.t('factory.design.build')}</span><b>${formatDuration(quote.buildSeconds)}</b></div>
                    <div class="factory-quote-row is-total"><span>${I18n.t('factory.design.total')}</span><b>${quote.price.toLocaleString('en-US')}</b></div>
                    <div class="factory-quote-expiry">
                        <span>${I18n.t('factory.design.expires')}</span>
                        <b data-quote-remaining>${formatDuration(remaining)}</b>
                    </div>
                </div>
            `
        }

        const orderLabel = this.orderPending
            ? I18n.t('factory.design.ordering')
            : (this.quoteConfirm && quote
                ? I18n.t('factory.design.confirmOrder', { price: quote.price.toLocaleString('en-US') })
                : I18n.t('factory.design.order'))

        const orderDisabled = this.orderPending || !quote || !canAfford

        return /* html */`
            <div class="factory-pane">
                <p class="factory-hint">${I18n.t('factory.design.hint')}</p>
                <div class="factory-models">
                    ${MODELS.map((model) => {
                        const isActive = model.id === this.state.model
                        return /* html */`
                            <button type="button" class="factory-model ${isActive ? 'is-active' : ''}" data-factory-model="${model.id}" aria-pressed="${isActive}">
                                <span class="factory-model-head">
                                    <span class="factory-model-name">${I18n.t(model.nameKey)}</span>
                                    <span class="factory-model-tag">${I18n.t(model.tagKey)}</span>
                                </span>
                                <span class="factory-model-stats">
                                    <span><em>${I18n.t('factory.stat.speed')}</em>${model.speed}</span>
                                    <span><em>${I18n.t('factory.stat.accel')}</em>${model.accel}</span>
                                    <span><em>${I18n.t('factory.stat.handling')}</em>${model.handling}</span>
                                </span>
                                <span class="factory-model-foot">
                                    <span class="factory-price">${model.price.toLocaleString('en-US')}<em>${I18n.t('factory.points')}</em></span>
                                    <span class="factory-build">${I18n.t('factory.minutes', { count: Math.round(model.build) })}</span>
                                </span>
                            </button>
                        `
                    }).join('')}
                </div>
                <div class="factory-config">
                    <span class="factory-config-label">${I18n.t('factory.design.config')}</span>
                    <span class="factory-config-value">${I18n.t(this.getPaint().nameKey)} · ${I18n.t(FINISHES.find((finish) => finish.id === this.state.finish)?.key || 'factory.finish.gloss')}</span>
                    <button type="button" class="factory-segment ${this.state.express ? 'is-active' : ''}" data-factory-express aria-pressed="${this.state.express}">
                        <span>${I18n.t('factory.design.express')}</span>
                        <em>+40%</em>
                    </button>
                </div>
                ${quoteHtml}
                <div class="factory-summary">
                    <div class="factory-summary-info">
                        <span>${I18n.t('factory.design.selected')}</span>
                        <b>${I18n.t(selected.nameKey)}</b>
                    </div>
                    <div class="factory-summary-total">
                        <span>${I18n.t('factory.design.total')}</span>
                        <b>${price.toLocaleString('en-US')}</b>
                    </div>
                    ${!canAfford ? `<span class="factory-summary-note">${I18n.t('factory.design.balanceShort')}</span>` : ''}
                    <button type="button" class="factory-primary" data-factory-action="order" ${orderDisabled ? 'disabled' : ''}>${orderLabel}</button>
                </div>
            </div>
        `
    }

    renderTune()
    {
        const paint = this.getPaint()

        return /* html */`
            <div class="factory-pane">
                <p class="factory-hint">${I18n.t('factory.tune.hint')}</p>
                <div class="factory-section">
                    <div class="factory-section-title">${I18n.t('factory.tune.paint')}<em>${I18n.t(paint.nameKey)}</em></div>
                    <div class="factory-swatches">
                        ${PAINTS.map((item, index) => `
                            <button type="button" class="factory-swatch ${index === this.state.paintIndex ? 'is-active' : ''}" data-factory-paint="${index}" style="--swatch:${item.hsl}" aria-label="${I18n.t(item.nameKey)}" aria-pressed="${index === this.state.paintIndex}"></button>
                        `).join('')}
                    </div>
                </div>
                <div class="factory-section">
                    <div class="factory-section-title">${I18n.t('factory.tune.finish')}</div>
                    <div class="factory-segments">
                        ${FINISHES.map((finish) => `
                            <button type="button" class="factory-segment ${finish.id === this.state.finish ? 'is-active' : ''}" data-factory-finish="${finish.id}" aria-pressed="${finish.id === this.state.finish}">
                                <span>${I18n.t(finish.key)}</span>
                                <em>${finish.price > 0 ? '+' + finish.price : ''}</em>
                            </button>
                        `).join('')}
                    </div>
                </div>
                <div class="factory-section is-locked">
                    <div class="factory-section-title">${I18n.t('factory.tune.parts')}</div>
                    <p class="factory-locked">${I18n.t('factory.tune.partsSoon')}</p>
                </div>
                <div class="factory-actions">
                    <span class="factory-note">${I18n.t('factory.tune.note')}</span>
                    <button type="button" class="factory-primary" data-factory-action="save-tune">${I18n.t('factory.tune.save')}</button>
                </div>
            </div>
        `
    }

    renderCollect()
    {
        let listHtml = `<div class="factory-empty">${I18n.t('factory.collect.empty')}</div>`

        if(this.ordersLoading)
            listHtml = `<p class="factory-hint">${I18n.t('factory.collect.loading')}</p>`
        else if(this.ordersError)
            listHtml = `<p class="factory-hint is-error">${errorText(this.ordersError)}</p>`
        else if(this.orders.length > 0)
            listHtml = this.orders.map((order) => this.renderOrder(order)).join('')

        return /* html */`
            <div class="factory-pane">
                <p class="factory-hint">${I18n.t('factory.collect.hint')}</p>
                <div class="factory-card">
                    <div class="factory-card-row"><span>${I18n.t('factory.collect.current')}</span><b>Revuelto</b></div>
                    <div class="factory-card-row"><span>${I18n.t('factory.collect.garage')}</span><b>${I18n.t('factory.collect.carCount', { count: this.cars.length })}</b></div>
                </div>
                <div class="factory-collect-head">
                    <span class="factory-collect-title">${I18n.t('factory.collect.ordersTitle')}</span>
                    <button type="button" class="factory-secondary" data-factory-action="refresh-orders">${I18n.t('factory.collect.refresh')}</button>
                </div>
                <div class="factory-orders">${listHtml}</div>
            </div>
        `
    }

    renderOrder(order)
    {
        const modelKey = modelNameKey(order.config && order.config.model)
        const statusKey = `factory.collect.status.${order.status}`
        const refund = Math.floor(order.price * CAR_CANCEL_REFUND_RATE)
        const actions = []

        if(order.status === 'building')
        {
            actions.push(`<span class="factory-countdown">${I18n.t('factory.collect.remaining')} <b data-order-countdown="${order.id}">${formatDuration(order.remainingSeconds)}</b></span>`)
        }
        else if(order.status === 'ready')
        {
            actions.push(`<button type="button" class="factory-primary" data-factory-deliver="${order.id}" ${this.deliverPending === order.id ? 'disabled' : ''}>${this.deliverPending === order.id ? I18n.t('factory.collect.delivering') : I18n.t('factory.collect.deliver')}</button>`)
        }

        if(order.status === 'building' || order.status === 'ready')
        {
            const cancelLabel = this.cancelConfirmId === order.id
                ? I18n.t('factory.collect.confirmCancel', { amount: refund.toLocaleString('en-US') })
                : I18n.t('factory.collect.cancel')

            actions.push(`<button type="button" class="factory-secondary" data-factory-cancel="${order.id}" ${this.cancelPending === order.id ? 'disabled' : ''}>${this.cancelPending === order.id ? I18n.t('factory.collect.cancelling') : cancelLabel}</button>`)
        }

        return /* html */`
            <div class="factory-order">
                <div class="factory-order-head">
                    <b>${I18n.t(modelKey)}</b>
                    <span class="factory-status is-${order.status}">${I18n.t(statusKey)}</span>
                </div>
                <div class="factory-order-meta">${I18n.t('factory.collect.orderMeta', { price: order.price.toLocaleString('en-US'), time: formatTime(order.quoteAt) })}</div>
                <div class="factory-order-actions">${actions.join('')}</div>
            </div>
        `
    }

    renderShowroom()
    {
        const activeOrders = this.orders.filter((order) => order.status === 'building' || order.status === 'ready')

        let ordersHtml = ''

        if(activeOrders.length > 0)
        {
            ordersHtml = /* html */`
                <div class="factory-showroom-orders">
                    <span class="factory-showroom-orders-title">${I18n.t('factory.showroom.myOrders', { count: activeOrders.length })}</span>
                    <div class="factory-showroom-orders-list">
                        ${activeOrders.map((order) => {
                            const model = I18n.t(modelNameKey(order.config && order.config.model))
                            const status = I18n.t(`factory.collect.status.${order.status}`)
                            const detail = order.status === 'building'
                                ? `<b data-order-countdown="${order.id}">${formatDuration(order.remainingSeconds)}</b>`
                                : ''

                            return `<span class="factory-showroom-order-chip">${I18n.t('factory.showroom.orderChip', { model, status })} ${detail}</span>`
                        }).join('')}
                    </div>
                    <button type="button" class="factory-secondary" data-factory-action="go-collect">${I18n.t('factory.showroom.viewOrders')}</button>
                </div>
            `
        }

        let listHtml = `<div class="factory-empty">${I18n.t('factory.showroom.empty')}</div>`

        if(this.showroomLoading)
            listHtml = `<p class="factory-hint">${I18n.t('factory.showroom.loading')}</p>`
        else if(this.showroomError)
            listHtml = `<p class="factory-hint is-error">${errorText(this.showroomError)}</p>`
        else if(this.showroom.length > 0)
            listHtml = `<div class="factory-showroom-grid">${this.showroom.map((car) => this.renderShowroomCard(car)).join('')}</div>`

        return /* html */`
            <div class="factory-pane">
                <p class="factory-hint">${I18n.t('factory.showroom.hint')}</p>
                ${ordersHtml}
                <div class="factory-showroom-toolbar">
                    <div class="factory-segments">
                        <button type="button" class="factory-segment ${this.showroomModel === 'all' ? 'is-active' : ''}" data-factory-showroom-model="all" aria-pressed="${this.showroomModel === 'all'}">${I18n.t('factory.showroom.all')}</button>
                        ${MODELS.map((model) => `
                            <button type="button" class="factory-segment ${this.showroomModel === model.id ? 'is-active' : ''}" data-factory-showroom-model="${model.id}" aria-pressed="${this.showroomModel === model.id}">${I18n.t(model.nameKey)}</button>
                        `).join('')}
                    </div>
                    <div class="factory-segments is-sort">
                        <button type="button" class="factory-segment ${this.showroomSort === 'latest' ? 'is-active' : ''}" data-factory-showroom-sort="latest" aria-pressed="${this.showroomSort === 'latest'}">${I18n.t('factory.showroom.sort.latest')}</button>
                        <button type="button" class="factory-segment ${this.showroomSort === 'likes' ? 'is-active' : ''}" data-factory-showroom-sort="likes" aria-pressed="${this.showroomSort === 'likes'}">${I18n.t('factory.showroom.sort.likes')}</button>
                        <button type="button" class="factory-segment ${this.showroomSort === 'price' ? 'is-active' : ''}" data-factory-showroom-sort="price" aria-pressed="${this.showroomSort === 'price'}">${I18n.t('factory.showroom.sort.price')}</button>
                    </div>
                    <button type="button" class="factory-secondary" data-factory-action="refresh-showroom">${I18n.t('factory.showroom.refresh')}</button>
                </div>
                ${listHtml}
            </div>
        `
    }

    renderShowroomCard(car)
    {
        const config = car.config || {}
        const paint = config.paint || {}
        const color = `hsl(${Math.round((paint.h ?? 0.61) * 360)} ${Math.round((paint.s ?? 0.82) * 100)}% ${Math.round((paint.l ?? 0.5) * 100)}%)`
        const finishKey = `factory.finish.${paint.finish || 'gloss'}`
        const liked = Boolean(car.likedByMe)
        const pending = this.likePending === car.id
        const likeLabel = pending
            ? I18n.t('factory.showroom.liking')
            : I18n.t(liked ? 'factory.showroom.liked' : 'factory.showroom.like')

        return /* html */`
            <article class="factory-showroom-card">
                <div class="factory-showroom-thumb" style="--car-paint:${color}">
                    <span class="factory-showroom-model">${I18n.t(modelNameKey(car.model))}</span>
                </div>
                <div class="factory-showroom-body">
                    <div class="factory-showroom-owner">
                        <b>${car.ownerName || car.owner}</b>
                        ${car.ownerAdmin ? `<span class="factory-showroom-badge is-admin">${I18n.t('factory.showroom.admin')}</span>` : ''}
                        ${car.mine ? `<span class="factory-showroom-badge is-mine">${I18n.t('factory.showroom.mine')}</span>` : ''}
                    </div>
                    <div class="factory-showroom-tags">
                        <span class="factory-showroom-tag"><i style="--dot:${color}"></i>${I18n.t(finishKey)}</span>
                        ${config.express ? `<span class="factory-showroom-tag">${I18n.t('factory.design.express')}</span>` : ''}
                        <span class="factory-showroom-tag">${car.price.toLocaleString('en-US')} ${I18n.t('factory.points')}</span>
                    </div>
                    <div class="factory-showroom-meta">${I18n.t('factory.showroom.deliveredAt', { time: formatDateTime(car.createdAt) })}</div>
                    <div class="factory-showroom-foot">
                        <span class="factory-showroom-likes">${I18n.t('factory.showroom.likeCount', { count: car.likeCount })}</span>
                        <button type="button" class="factory-like ${liked ? 'is-active' : ''}" data-factory-like="${car.id}" aria-pressed="${liked}" ${pending ? 'disabled' : ''}>${likeLabel}</button>
                    </div>
                </div>
            </article>
        `
    }
}
