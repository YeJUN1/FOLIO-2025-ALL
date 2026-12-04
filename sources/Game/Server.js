import msgpack from 'msgpack-lite'
import { Events } from './Events.js'
import { Game } from './Game.js'
import { I18n } from './I18n.js'

// 浏览器原生 UUID：避免把 uuid 包和它的 crypto 兼容层打进首屏
const createUuid = () =>
{
    if(crypto.randomUUID)
        return crypto.randomUUID()

    // 非 HTTPS 环境下 randomUUID 不可用，用 getRandomValues 兜底
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [ ...bytes ].map((value) => value.toString(16).padStart(2, '0')).join('')

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export class Server
{
    constructor()
    {
        this.game = Game.getInstance()

        // Unique session ID
        this.uuid = localStorage.getItem('uuid')
        if(!this.uuid)
        {
            this.uuid = createUuid()
            localStorage.setItem('uuid', this.uuid)
        }

        this.connected = false
        this.started = false
        this.initData = null
        this.events = new Events()
        document.documentElement.classList.add('is-server-offline')
    }

    start()
    {
        if(this.started)
            return

        this.started = true

        // 连接地址在 connect() 里决定：VITE_SERVER_URL 优先，否则走同源 /ws。
        // 这里不再用环境变量决定是否启动，否则生产环境留空时会直接不连服务器
        this.retryDelay = 2000
        this.retryDelayMax = 30000
        this.reconnectTimer = null

        this.connect()
    }

    connect()
    {
        // 避免在已有连接处于 CONNECTING / OPEN 时重复建连：
        // 否则旧 socket 的 open 回调会把 connected 置真，但 this.socket 已指向新连接，
        // 进而触发 "Still in CONNECTING state" 错误
        if(this.socket && (this.socket.readyState === WebSocket.CONNECTING || this.socket.readyState === WebSocket.OPEN))
            return

        // 部署时优先用 VITE_SERVER_URL；未配置则走同源 /ws（由 nginx 反代到 3200），
        // 这样 HTTPS 页面可以直接得到 wss://domain/ws
        const defaultUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
        const socket = new WebSocket(import.meta.env.VITE_SERVER_URL || defaultUrl)
        this.socket = socket
        socket.binaryType = 'arraybuffer'

        // 每个回调都校验事件源仍是当前 socket：
        // 旧连接延迟到达的 close 不能把新连接的 connected 状态改掉
        socket.addEventListener('open', () =>
        {
            if(this.socket !== socket)
                return

            this.connected = true
            this.retryDelay = 2000
            document.documentElement.classList.remove('is-server-offline')
            document.documentElement.classList.add('is-server-online')
            this.events.trigger('connected')

            // Notification (only if been running for a while)
            if(this.game.ticker.elapsed > 10)
            {
                const html = /* html */`
                    <div class="top">
                        <div class="title">${I18n.t('server.connected')}</div>
                    </div>
                `

                this.game.notifications.show(
                    html,
                    'server-connected',
                    8,
                    null,
                    'server-connected'
                )
            }
        })

        socket.addEventListener('message', (message) =>
        {
            if(this.socket !== socket)
                return

            this.onReceive(message)
        })

        socket.addEventListener('close', () =>
        {
            if(this.socket !== socket)
                return

            document.documentElement.classList.add('is-server-offline')
            document.documentElement.classList.remove('is-server-online')
            this.connected = false

            // Notification
            const html = /* html */`
                <div class="top">
                    <div class="title">${I18n.t('server.disconnected')}</div>
                </div>
            `

            this.game.notifications.show(
                html,
                'server-disconnected',
                8,
                null,
                'server-disconnected'
            )

            this.events.trigger('disconnected')
            this.scheduleReconnect()
        })
    }

    scheduleReconnect()
    {
        if(this.reconnectTimer)
            return

        const delay = this.retryDelay
        this.retryDelay = Math.min(this.retryDelay * 2, this.retryDelayMax)

        this.reconnectTimer = window.setTimeout(() =>
        {
            this.reconnectTimer = null
            this.connect()
        }, delay)
    }

    onReceive(message)
    {
        const data = this.decode(message.data)
    
    
        if(this.initData === null)
            this.initData = data

        this.events.trigger('message', [ data ])
    }

    send(message)
    {
        // 以 socket 实际状态为准，connected 标记可能与当前 socket 不同步
        if(!this.socket || this.socket.readyState !== WebSocket.OPEN)
            return false

        this.socket.send(this.encode({ uuid: this.uuid, ...message }))
    }

    decode(data)
    {
        return msgpack.decode(new Uint8Array(data))
    }

    encode(data)
    {
        return msgpack.encode(data)
    }
}