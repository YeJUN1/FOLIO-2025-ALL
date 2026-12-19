import * as THREE from 'three/webgpu'
import { Account } from './Account.js'
import { Game } from './Game.js'

/**
 * 远端玩家车辆
 *
 * 照 Minecraft 的路子做：每个人只把自己的车身位姿发给服务器，服务器原样转给别人，
 * 收到的人本地画一辆车出来。服务器不模拟任何人的车。
 *
 * 三个回合：
 *   1. 每 50ms（20Hz）上报一次自己的位置 + 四元数
 *   2. 服务端 20Hz 把 200m 内所有人的位姿打包发过来，附带昵称和传送标记
 *   3. 本地把收到的帧存成一个队列，渲染时永远比实时晚 150ms，
 *      在两个快照之间插值 —— 网络抖一下也不会一格一格地跳
 *
 * 余额 / 段位 / 在线名单仍走 Points 的 presence 通道（2 秒一次），
 * 这里只管「别人的车在哪、朝哪、叫什么」。
 */

const SEND_INTERVAL = 50            // 20Hz 上报
const INTERPOLATION_DELAY = 150     // 渲染比实时晚 150ms，用来吃掉网络抖动
const SNAPSHOT_LIFETIME = 1000      // 每辆车最多留 1 秒的帧
const TELEPORT_DISTANCE = 15        // 单帧跳这么远就当作传送，直接瞬移
const REMOVE_AFTER = 3000           // 这么久收不到位姿就当对方下线
const MAX_DISTANCE = 200            // 超过这个距离不显示（服务端也按这个剔除）
const NAMETAG_HEIGHT = 2            // 名牌挂在车身上方多少米

export class RemotePlayers
{
    constructor()
    {
        this.game = Game.getInstance()
        this.players = new Map()        // username -> { object, snapshots, nametag, lastSeen }
        this.vector = new THREE.Vector3()

        const server = this.game.server

        if(server)
            server.events.on('message', (data) => this.onMessage(data))

        // 上报走定时器而不是游戏循环：窗口切到后台时游戏循环会停，定时器还能保持低频同步
        this.sendTimer = setInterval(() => this.sendPose(), SEND_INTERVAL)

        // 9：跟在 VisualVehicle(8) 后面，车先摆好再插值
        this.game.ticker.events.on('tick', () => this.update(), 9)
        // 42：名牌投影放在渲染前的最后一步
        this.game.ticker.events.on('tick', () => this.updateNametags(), 42)
    }

    /**
     * 当前账号的用户名，用来跳过服务端广播回来的自己
     */
    get username()
    {
        return Account.getInstance()?.user?.username ?? ''
    }

    /**
     * Player.getMyId() 会读这个字段（船等模块用它判断是否已登录联机）
     */
    get id()
    {
        return this.username || null
    }

    get remoteCount()
    {
        return this.players.size
    }

    sendPose()
    {
        const server = this.game.server
        const vehicle = this.game.physicalVehicle

        if(!server || !server.connected || !vehicle || !vehicle.position || !vehicle.quaternion)
            return

        server.send({
            type: 'pose',
            p: [ vehicle.position.x, vehicle.position.y, vehicle.position.z ],
            q: [ vehicle.quaternion.x, vehicle.quaternion.y, vehicle.quaternion.z, vehicle.quaternion.w ],
        })
    }

    onMessage(data)
    {
        if(!data || data.type !== 'poses' || !Array.isArray(data.players))
            return

        const now = performance.now()
        const own = this.username
        const seen = new Set()

        for(const item of data.players)
        {
            if(!item || !item.username || item.username === own)
                continue

            if(!Array.isArray(item.p) || item.p.length < 3 || !item.p.every(Number.isFinite))
                continue

            seen.add(item.username)
            this.apply(item, now)
        }

        // 服务端只转发 200m 内的人：一段时间没再出现的就当作离开视野 / 下线
        for(const [ username, player ] of this.players)
            if(!seen.has(username) && now - player.lastSeen > REMOVE_AFTER)
                this.remove(username)
    }

    apply(item, now)
    {
        let player = this.players.get(item.username)

        if(!player)
        {
            player = this.create(item.username, item.name)

            if(!player)
                return
        }

        player.lastSeen = now
        player.name = item.name || item.username

        if(player.nametagName)
            player.nametagName.textContent = player.name

        const position = new THREE.Vector3(item.p[0], item.p[1], item.p[2])
        const quaternion = Array.isArray(item.q) && item.q.length === 4 && item.q.every(Number.isFinite)
            ? new THREE.Quaternion(item.q[0], item.q[1], item.q[2], item.q[3])
            : new THREE.Quaternion()

        // 传送 / 重生：清掉旧帧直接落位，不然车会从世界另一头匀速飞过来。
        // 参照物取「最近收到的那一帧」而不是渲染位置——渲染位置落后 150ms，
        // 高速行驶时距离会偏大，拿它判断容易把正常行驶误认成传送
        const newest = player.snapshots[player.snapshots.length - 1]
        const reference = newest ? newest.position : player.object.position

        if(item.t || reference.distanceTo(position) > TELEPORT_DISTANCE)
        {
            player.snapshots.length = 0
            player.object.position.copy(position)
            player.object.quaternion.copy(quaternion)
        }

        player.snapshots.push({ time: now, position, quaternion })

        while(player.snapshots.length > 2 && now - player.snapshots[0].time > SNAPSHOT_LIFETIME)
            player.snapshots.shift()
    }

    /**
     * 克隆本地那辆 revuelto 作为远端车辆。
     * 车辆模型是渐进加载的，还没到位时返回 null，等下一次位姿广播再试。
     */
    create(username, name)
    {
        const source = this.game.world?.visualVehicle?.parts?.chassis

        if(!source)
            return null

        const object = source.clone(true)

        object.traverse((child) =>
        {
            if(child.isMesh)
            {
                child.castShadow = true
                child.receiveShadow = true
            }
        })

        this.game.scene.add(object)

        const player = {
            username,
            name: name || username,
            object,
            snapshots: [],
            lastSeen: performance.now(),
            nametag: null,
            nametagName: null,
        }

        this.players.set(username, player)
        this.createNametag(player)

        return player
    }

    /**
     * 别人的车头顶那枚名牌。样式跟 Account 里自己那枚完全一样，
     * 只是多一个 is-remote 换配色，投影逻辑也是同一套。
     */
    createNametag(player)
    {
        const container = document.querySelector('.js-nametags')

        if(!container)
            return

        const tag = document.createElement('div')
        tag.className = 'nametag is-remote'

        const avatar = document.createElement('span')
        avatar.className = 'nametag-avatar'

        const name = document.createElement('span')
        name.className = 'nametag-name'
        name.textContent = player.name

        tag.appendChild(avatar)
        tag.appendChild(name)
        container.appendChild(tag)

        player.nametag = tag
        player.nametagName = name

        requestAnimationFrame(() => tag.classList.add('is-visible'))
    }

    remove(username)
    {
        const player = this.players.get(username)

        if(!player)
            return

        player.object.removeFromParent()
        player.nametag?.remove()
        this.players.delete(username)
    }

    /**
     * 按「现在 - 150ms」在两个快照之间插值。
     * 快照不够（刚出现）或者已经用完（对方停了 / 卡了）就直接贴到最后一帧，不做外推。
     */
    update()
    {
        const renderTime = performance.now() - INTERPOLATION_DELAY

        for(const player of this.players.values())
        {
            const snapshots = player.snapshots

            if(!snapshots.length)
                continue

            let from = snapshots[0]
            let to = snapshots[0]

            for(let i = snapshots.length - 1; i >= 0; i--)
            {
                if(snapshots[i].time <= renderTime)
                {
                    from = snapshots[i]
                    to = snapshots[i + 1] || snapshots[i]
                    break
                }
            }

            if(from === to)
            {
                player.object.position.copy(from.position)
                player.object.quaternion.copy(from.quaternion)
                continue
            }

            const span = to.time - from.time
            const alpha = span > 0 ? Math.min(Math.max((renderTime - from.time) / span, 0), 1) : 1

            player.object.position.lerpVectors(from.position, to.position, alpha)
            player.object.quaternion.slerpQuaternions(from.quaternion, to.quaternion, alpha)
        }
    }

    updateNametags()
    {
        const camera = this.game.view?.camera

        if(!camera)
            return

        const vehicle = this.game.physicalVehicle
        const width = window.innerWidth
        const height = window.innerHeight

        for(const player of this.players.values())
        {
            const tag = player.nametag

            if(!tag)
                continue

            const position = player.object.position

            // 超距的人服务端本来就不再转发，这里顺手把牌子藏掉，省一次投影
            if(vehicle && vehicle.position.distanceTo(position) > MAX_DISTANCE)
            {
                tag.classList.add('is-offscreen')
                continue
            }

            this.vector.set(position.x, position.y + NAMETAG_HEIGHT, position.z)
            this.vector.project(camera)

            const onScreen = this.vector.z < 1 && Math.abs(this.vector.x) < 0.95 && Math.abs(this.vector.y) < 0.9
            tag.classList.toggle('is-offscreen', !onScreen)

            if(!onScreen)
                continue

            const x = (this.vector.x * 0.5 + 0.5) * width
            const y = (-this.vector.y * 0.5 + 0.5) * height

            tag.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%)`
        }
    }

    // 船的状态同步还没接到这套协议上：保留空实现，避免 Player / Boats 里的可选调用变成 TypeError
    sendBoatBoard() {}
    sendBoatLeave() {}
    sendBoatReset() {}
    sendBoatPose() {}
    sendBoatHit() {}
}
