import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import msgpack from 'msgpack-lite'
import { WebSocketServer } from 'ws'

/**
 * FOLIO 多人服务（只负责「在线状态」和「通知」，不存余额）
 *
 * 积分账户统一放在账号服务（account-login/server）：
 *   - 余额 / 流水 / 转账 / 加分全部走账号服务的 /api/points*
 *   - 这里只维护谁在线，按账号 username 记人
 *   - 客户端连接后先发 { type: 'hello', token }，服务端拿 token 去账号服务 /api/me 验明正身
 *   - 账号服务改完账会 POST /internal/points，这里再广播 { type: 'pointsUpdated', usernames }
 *
 * 协议：
 *   客户端 → 服务端  { type: 'hello', token }
 *   客户端 → 服务端  { type: 'score', tier, level, speed, position }   在线状态上报（2 秒一次）
 *   客户端 → 服务端  { type: 'pose', p: [x, y, z], q: [x, y, z, w] }   车身位姿上报（50ms 一次，20Hz）
 *   服务端 → 客户端  { type: 'welcome', username, name, players, count }
 *   服务端 → 客户端  { type: 'presence', players: [{ username, name, tier, level, speed, position }], count }
 *   服务端 → 客户端  { type: 'poses', players: [{ username, name, p, q, t }] }
 *                     车身位姿广播（50ms 一次）：只发给 200m 内的人，t=1 表示这次是传送（客户端应直接瞬移）
 *   服务端 → 客户端  { type: 'pointsUpdated', usernames, at }           余额变了，去账号服务刷新
 *
 * 其余规则：
 *   - 60 秒没上报即视为离线（只是从在线表里移除，余额在账号库里不受影响）
 *   - 旧的 balances.json / ledger.json 不再读取（文件留在磁盘上，不删）
 *   - GET /health 返回在线人数
 *   - POST /internal/points 只给账号服务调用，必须带上 x-internal-secret
 */

const DIRECTORY = dirname(fileURLToPath(import.meta.url))

// 跟账号服务一样，手写极简 .env 读取（npm start 时不会自动把根目录 .env 灌进子进程）
function loadDotEnv()
{
    try
    {
        const text = readFileSync(join(DIRECTORY, '..', '.env'), 'utf8')

        for(const line of text.split('\n'))
        {
            const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/)

            if(!match)
                continue

            const value = match[2].replace(/^["']|["']$/g, '')

            if(value && !process.env[match[1]])
                process.env[match[1]] = value
        }
    }
    catch
    {
        // 没有 .env 就用环境变量
    }
}
loadDotEnv()

const PORT = Number(process.env.MULTIPLAYER_PORT || 3200)
const HOST = process.env.MULTIPLAYER_HOST || '127.0.0.1'
const ACCOUNT_URL = process.env.ACCOUNT_URL || 'http://localhost:3000'
const INTERNAL_SECRET = process.env.MULTIPLAYER_INTERNAL_SECRET || ''

const PLAYER_TTL = 60 * 1000
const BROADCAST_INTERVAL = 1000
const POSE_INTERVAL = 50            // 20Hz：跟 Minecraft 的 tick 同量级
const POSE_RATE_LIMIT = 30          // 每个连接每秒最多收 30 条位姿，超了丢弃（正常 20 条）
const POSE_RANGE = 200              // 只把位姿发给 200m 内的人
const TELEPORT_DISTANCE = 15        // 单帧位移超过这个距离就标成传送，让对面直接瞬移
const MAX_BODY_BYTES = 16 * 1024

const players = new Map()   // username -> 在线玩家

const server = createServer((request, response) =>
{
    const send = (status, data) =>
    {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(data))
    }

    if(request.method === 'GET' && request.url === '/health')
        return send(200, { ok: true, players: players.size })

    if(request.method === 'POST' && request.url === '/internal/points')
        return handleInternalPoints(request, response, send)

    send(404, { ok: false, error: 'not-found' })
})

const wss = new WebSocketServer({ server })

function readBody(request)
{
    return new Promise((resolve) =>
    {
        let size = 0
        const chunks = []
        let done = false

        const finish = (value) =>
        {
            if(done)
                return

            done = true
            resolve(value)
        }

        request.on('data', (chunk) =>
        {
            size += chunk.length

            if(size > MAX_BODY_BYTES)
            {
                finish(null)
                request.destroy()
                return
            }

            chunks.push(chunk)
        })

        request.on('end', () =>
        {
            try
            {
                finish(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
            }
            catch
            {
                finish(null)
            }
        })

        request.on('error', () => finish(null))
    })
}

async function handleInternalPoints(request, response, send)
{
    if(!INTERNAL_SECRET)
        return send(403, { ok: false, error: 'disabled' })

    if(request.headers['x-internal-secret'] !== INTERNAL_SECRET)
        return send(403, { ok: false, error: 'forbidden' })

    const body = await readBody(request)

    if(!body || !Array.isArray(body.usernames))
        return send(400, { ok: false, error: 'badRequest' })

    const usernames = body.usernames
        .filter((name) => typeof name === 'string' && name)
        .slice(0, 20)

    broadcastPointsUpdated(usernames, Number(body.at) || Date.now())

    send(200, { ok: true })
}

// 拿 token 去账号服务问「这是谁」。token 只在这里用一次，不进内存表
async function authenticate(token)
{
    if(typeof token !== 'string' || token.length < 16)
        return { error: 'auth' }

    try
    {
        const response = await fetch(`${ACCOUNT_URL}/api/me`, {
            headers: { 'Authorization': `Bearer ${token}` },
            signal: AbortSignal.timeout(3000),
        })

        if(response.status === 401)
            return { error: 'auth' }

        if(!response.ok)
            return { error: 'unreachable' }

        const data = await response.json()

        if(!data || !data.ok || !data.user)
            return { error: 'auth' }

        return { user: data.user }
    }
    catch
    {
        // 账号服务没起来 / 超时：让客户端过几秒重连，别当成 token 失效
        return { error: 'unreachable' }
    }
}

function sendTo(socket, message)
{
    if(socket && socket.readyState === 1)
    {
        socket.send(msgpack.encode(message))
        return true
    }

    return false
}

function presenceList()
{
    return [ ...players.values() ].map((player) => ({
        username: player.username,
        name: player.name,
        tier: player.tier,
        level: player.level,
        admin: !!player.admin,
        speed: Math.round(player.speed * 3.6),
        position: player.position,
    }))
}

function broadcast()
{
    const list = presenceList()
    const payload = msgpack.encode({ type: 'presence', players: list, count: list.length })

    for(const client of wss.clients)
        if(client.readyState === 1 && client.__authenticated)
            client.send(payload)
}

function broadcastPointsUpdated(usernames, at)
{
    const payload = msgpack.encode({ type: 'pointsUpdated', usernames, at })

    for(const client of wss.clients)
        if(client.readyState === 1 && client.__authenticated)
            client.send(payload)
}

// 车身位姿：每个人只收到 200m 内其他人的车，人多时不会互相拖带宽
function broadcastPoses()
{
    const sources = []

    for(const player of players.values())
        if(player.pose)
            sources.push(player)

    if(!sources.length)
        return

    const rangeSquared = POSE_RANGE * POSE_RANGE

    for(const client of wss.clients)
    {
        if(client.readyState !== 1 || !client.__authenticated)
            continue

        const viewer = players.get(client.__username)

        if(!viewer)
            continue

        const origin = viewer.pose ? viewer.pose.p : null
        const list = []

        for(const player of sources)
        {
            if(player === viewer)
                continue

            if(origin)
            {
                const dx = player.pose.p[0] - origin[0]
                const dy = player.pose.p[1] - origin[1]
                const dz = player.pose.p[2] - origin[2]

                if(dx * dx + dy * dy + dz * dz > rangeSquared)
                    continue
            }

            list.push({
                username: player.username,
                name: player.name,
                p: player.pose.p,
                q: player.pose.q,
                t: player.pose.teleport ? 1 : 0,
            })
        }

        if(!list.length)
            continue

        client.send(msgpack.encode({ type: 'poses', players: list }))
    }

    // 传送只标一帧：下一次广播就恢复成普通的连续位姿
    for(const player of sources)
        player.pose.teleport = false
}

wss.on('connection', (socket) =>
{
    let player = null
    let authenticating = false

    socket.on('message', async (data) =>
    {
        let message = null

        try
        {
            message = msgpack.decode(new Uint8Array(data))
        }
        catch
        {
            return
        }

        if(!message || typeof message !== 'object')
            return

        // 还没验身：第一条必须是 hello + token
        if(!player)
        {
            if(message.type !== 'hello' || authenticating)
                return

            authenticating = true
            const result = await authenticate(message.token)
            authenticating = false

            if(!result.user)
            {
                // 4001：token 不认；1011：账号服务暂时连不上（客户端保留 token 稍后重试）
                try
                {
                    socket.close(result.error === 'auth' ? 4001 : 1011, result.error)
                }
                catch
                {
                    // 连接已经断了就算了
                }

                return
            }

            const user = result.user
            const previous = players.get(user.username)

            if(previous && previous.socket !== socket && previous.socket.readyState === 1)
            {
                try
                {
                    previous.socket.close(4002, 'replaced')
                }
                catch
                {
                    // 旧连接自己会走 close
                }
            }

            player = {
                username: user.username,
                name: user.nickname || user.username,
                tier: 'Rookie',
                level: 1,
                admin: user.role === 'admin',
                speed: 0,
                position: { x: 0, z: 0 },
                pose: null,
                poseRateStart: Date.now(),
                poseRateCount: 0,
                socket,
                updatedAt: Date.now(),
            }

            players.set(player.username, player)
            socket.__authenticated = true
            socket.__username = player.username

            sendTo(socket, {
                type: 'welcome',
                username: player.username,
                name: player.name,
                players: presenceList(),
                count: players.size,
            })

            broadcast()
            return
        }

        // 车身位姿：高频、只用于让其他人看见你的车（位置 + 朝向）
        if(message.type === 'pose')
        {
            const now = Date.now()

            // 限频：正常是 20 条/秒，给到 30 的余量；刷包的直接丢，不占广播
            if(now - player.poseRateStart >= 1000)
            {
                player.poseRateStart = now
                player.poseRateCount = 0
            }

            if(++player.poseRateCount > POSE_RATE_LIMIT)
                return

            const p = message.p
            const q = message.q

            if(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))
            {
                // 跟上一条比一下：跨了半个地图说明是重生 / 传送，让对面别滑过去
                let teleport = false

                if(player.pose)
                {
                    const previous = player.pose.p
                    const dx = p[0] - previous[0]
                    const dy = p[1] - previous[1]
                    const dz = p[2] - previous[2]

                    if(dx * dx + dy * dy + dz * dz > TELEPORT_DISTANCE * TELEPORT_DISTANCE)
                        teleport = true
                }

                player.pose = {
                    p: [ p[0], p[1], p[2] ],
                    q: Array.isArray(q) && q.length === 4 && q.every(Number.isFinite)
                        ? [ q[0], q[1], q[2], q[3] ]
                        : null,
                    teleport,
                }
            }

            player.updatedAt = now
            return
        }

        // 验过身之后的在线状态上报（名字只认账号库里的，客户端传的 name 一律忽略）
        if(typeof message.tier === 'string')
            player.tier = message.tier.slice(0, 16)

        if(Number.isFinite(message.level))
            player.level = Math.max(1, Math.round(message.level))

        if(Number.isFinite(message.speed))
            player.speed = Math.max(0, message.speed)

        if(message.position && Number.isFinite(message.position.x) && Number.isFinite(message.position.z))
            player.position = { x: message.position.x, z: message.position.z }

        player.updatedAt = Date.now()
    })

    socket.on('close', () =>
    {
        if(player && players.get(player.username) === player)
        {
            players.delete(player.username)
            broadcast()
        }
    })

    socket.on('error', () =>
    {
        // 忽略单连接错误，等待 close
    })
})

setInterval(broadcast, BROADCAST_INTERVAL)
setInterval(broadcastPoses, POSE_INTERVAL)

setInterval(() =>
{
    const now = Date.now()

    for(const [ username, player ] of players)
        if(now - player.updatedAt > PLAYER_TTL)
            players.delete(username)
}, 10 * 1000)

server.listen(PORT, HOST, () =>
{
    console.log(`🏁 多人服务已启动：ws://localhost:${PORT}（只同步在线状态，余额在账号服务；人数看 http://localhost:${PORT}/health）`)
})
