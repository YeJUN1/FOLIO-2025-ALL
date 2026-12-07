import msgpack from 'msgpack-lite'
import { v4 as uuidv4 } from 'uuid'
import { Account } from './Account.js'
import { Events } from './Events.js'
import { Game } from './Game.js'
import { I18n } from './I18n.js'

export class Server
{
    constructor()
    {
        this.game = Game.getInstance()

        // Unique session ID（只给不认账号的老模块当标记用；在线身份以 token 验出来的账号为准）
        this.uuid = localStorage.getItem('uuid')
        if(!this.uuid)
        {
            this.uuid = uuidv4()
            localStorage.setItem('uuid', this.uuid)
        }

        this.connected = false
        this.connecting = false
        this.started = false
        this.initData = null
        this.events = new Events()
        document.documentElement.classList.add('is-server-offline')

        // 右下角联机状态徽章
        this.badge = document.querySelector('.js-online-badge')
        this.badgeText = document.querySelector('.js-online-badge-text')
        this.setOnlineBadge()
    }

    get url()
    {
        // 未显式配置时使用同源 /ws，同一份构建在 IP、域名、HTTP/HTTPS 下都能直接工作
        return import.meta.env.VITE_SERVER_URL || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`
    }

    start()
    {
        if(this.started)
            return

        this.started = true

        if(this.url)
        {
            // First connect attempt
            this.connect()
            
            // Try connect
            // 未登录时 connect() 会直接返回，登录后要靠这个轮询补连。
            // 原来是 2000ms，运气差要白等近 2 秒才提示「服务器已连接」，压到 500ms。
            setInterval(() =>
            {
                if(!this.connected)
                    this.connect()
            }, 500)
        }
    }

    connect()
    {
        if(this.connected || this.connecting)
            return

        // 没登录就先不连：多人服务要拿 token 去账号服务验身份
        const account = Account.getInstance()

        if(!account || !account.getToken())
            return

        this.connecting = true

        let socket

        try
        {
            socket = new WebSocket(this.url)
        }
        catch
        {
            this.connecting = false
            return
        }

        socket.binaryType = 'arraybuffer'
        this.socket = socket

        socket.addEventListener('open', () =>
        {
            this.connecting = false
            this.connected = true
            document.documentElement.classList.remove('is-server-offline')
            document.documentElement.classList.add('is-server-online')
            this.events.trigger('connected')
            this.setOnlineBadge(0)

            // 握手：把 token 交给多人服务，由它去账号服务换 username
            socket.send(this.encode({ type: 'hello', token: account.getToken() }))

            // On message
            socket.addEventListener('message', (message) =>
            {
                this.onReceive(message)
            })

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

        // On close
        socket.addEventListener('close', (event) =>
        {
            this.connecting = false
            this.connected = false
            document.documentElement.classList.add('is-server-offline')
            document.documentElement.classList.remove('is-server-online')

            this.events.trigger('disconnected')
            this.setOnlineBadge()

            // 4001：多人服务明确说不认这个 token。交给 Account 跟 HTTP 再核对一次，
            // 只有 HTTP 也 401 才会真的把人踢下线（避免服务抽风时误杀登录态）
            if(event.code === 4001)
            {
                account.handleAuthFailed()
                return
            }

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
        })

        socket.addEventListener('error', () =>
        {
            // 由 close 统一收尾
        })
    }

    setOnlineBadge(count = null)
    {
        if(!this.badge || !this.badgeText)
            return

        if(this.connected)
        {
            this.badge.classList.remove('is-offline')
            this.badgeText.textContent = typeof count === 'number'
                ? `联机中 · ${count} 人在线`
                : '联机中'
        }
        else
        {
            this.badge.classList.add('is-offline')
            this.badgeText.textContent = '未连接'
        }
    }

    onReceive(message)
    {
        const data = this.decode(message.data)
    
    
        if(this.initData === null)
            this.initData = data

        // welcome / presence 都带在线人数
        if(typeof data.count === 'number')
            this.setOnlineBadge(data.count)

        this.events.trigger('message', [ data ])
    }

    send(message)
    {
        if(!this.connected)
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