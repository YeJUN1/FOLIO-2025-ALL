import { createServer } from 'node:http'
import { readFileSync, writeFile } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import msgpack from 'msgpack-lite'
import { WebSocketServer } from 'ws'

/**
 * FOLIO 多人积分服务（服务端托管余额）
 *
 * 积分不再由驾驶行为产生，只能由玩家之间点对点转账流转：
 *   - 每个 uuid 第一次上线时发放 INITIAL_BALANCE
 *   - 余额只存在服务端，客户端传入的 total 一律忽略
 *   - 转账：{ uuid, type: 'transfer', to, amount, name }
 *   - 回执：{ type: 'transfer', ok, amount, peer, balance, reason }
 *   - 入账：{ type: 'transferIn', from, amount, balance }
 *   - 排名：{ type: 'ranking', players: [{ uuid, name, balance, tier, level, rank }], count }
 *   - 公共流水：{ type: 'ledger', entries: [{ at, kind, from, to, amount, balance }] }
 *   - 账号：
 *       { type: 'register', name, password, balance } → { type: 'auth', ok, token, account }
 *       { type: 'login', name, password }             → { type: 'auth', ok, token, account }
 *       { type: 'hello', token }                       → 恢复会话（断线重连用）
 *     登录后该连接的身份改为账号 id，余额与流水跟账号走
 *
 * 其余规则：
 * - 60 秒没上报即视为离线（余额保留，重连继续用）
 * - 余额落盘到 multiplayer/balances.json，重启不丢
 * - 公共流水落盘到 multiplayer/ledger.json，所有玩家可见
 * - 只有管理员能给玩家加分：ADMIN_UUIDS 环境变量 + multiplayer/admins.json 白名单
 * - GET /health 返回在线人数，便于探活
 */

const PORT = Number(process.env.MULTIPLAYER_PORT || 3200)
const HOST = process.env.MULTIPLAYER_HOST || '127.0.0.1'
const PLAYER_TTL = 60 * 1000
const BROADCAST_INTERVAL = 1000
const NAME_MAX = 16
const INITIAL_BALANCE = 1000
const MAX_TRANSFER = 1000000
const MAX_MINT = 1000000
const LEDGER_LIMIT = 100

const DIRECTORY = dirname(fileURLToPath(import.meta.url))
const BALANCE_FILE = join(DIRECTORY, 'balances.json')
const LEDGER_FILE = join(DIRECTORY, 'ledger.json')
const ADMIN_FILE = join(DIRECTORY, 'admins.json')
const ACCOUNTS_FILE = join(DIRECTORY, 'accounts.json')

const players = new Map()
let balances = loadBalances()
let ledger = loadLedger()
const admins = loadAdmins()
let accounts = loadAccounts()
// 会话 token → accountId。进程内有效，服务端重启后需要重新登录
const sessions = new Map()
let accountsSaveTimer = null
let accountsDirty = false
let accountsSaving = false
let saveTimer = null
let ledgerSaveTimer = null
// 写盘状态：异步写盘期间若有新变更，写完后补写一次，避免并发写同一文件
let balanceDirty = false
let balanceSaving = false
let ledgerDirty = false
let ledgerSaving = false
// 排名是否需要重算并广播：只有会影响排名的字段（玩家集合、昵称、余额、段位、等级）变化时才置位。
// 位置与速度每 2 秒上报一次，但不影响排名，因此不再触发每秒的快照排序。
let rankingDirty = true

const server = createServer((request, response) =>
{
    if(request.method === 'GET' && request.url === '/health')
    {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ ok: true, players: players.size, initial: INITIAL_BALANCE }))
        return
    }

    response.writeHead(404, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ ok: false, error: 'not-found' }))
})

const wss = new WebSocketServer({ server })

function loadBalances()
{
    try
    {
        const parsed = JSON.parse(readFileSync(BALANCE_FILE, 'utf8'))

        if(parsed && typeof parsed === 'object' && !Array.isArray(parsed))
            return parsed
    }
    catch
    {
        // 首次启动或文件损坏：从空账本开始
    }

    return {}
}

function loadAdmins()
{
    const list = new Set()

    for(const uuid of String(process.env.ADMIN_UUIDS || '').split(','))
    {
        if(uuid.trim())
            list.add(uuid.trim())
    }

    try
    {
        const parsed = JSON.parse(readFileSync(ADMIN_FILE, 'utf8'))

        if(Array.isArray(parsed))
        {
            for(const uuid of parsed)
            {
                if(typeof uuid === 'string' && uuid)
                    list.add(uuid)
            }
        }
    }
    catch
    {
        // 没有白名单文件时只使用环境变量
    }

    return list
}

function loadLedger()
{
    try
    {
        const parsed = JSON.parse(readFileSync(LEDGER_FILE, 'utf8'))

        if(Array.isArray(parsed))
            return parsed.slice(0, LEDGER_LIMIT)
    }
    catch
    {
        // 首次启动或文件损坏：从空流水开始
    }

    return []
}

function scheduleLedgerSave()
{
    ledgerDirty = true

    if(ledgerSaveTimer || ledgerSaving)
        return

    ledgerSaveTimer = setTimeout(() =>
    {
        ledgerSaveTimer = null

        if(!ledgerDirty || ledgerSaving)
            return

        ledgerDirty = false
        ledgerSaving = true

        // 异步写盘：同步写在大流水时会阻塞 WebSocket 事件循环
        writeFile(LEDGER_FILE, JSON.stringify(ledger, null, 2), (error) =>
        {
            ledgerSaving = false

            // 写盘失败不影响进程内流水；写盘期间又有变更则补写一次
            if(ledgerDirty && !error)
                scheduleLedgerSave()
        })
    }, 500)
}

function appendLedger(entry)
{
    ledger.unshift(entry)
    ledger = ledger.slice(0, LEDGER_LIMIT)
    scheduleLedgerSave()
    broadcastLedger(entry)
}

function scheduleSave()
{
    balanceDirty = true

    if(saveTimer || balanceSaving)
        return

    saveTimer = setTimeout(() =>
    {
        saveTimer = null

        if(!balanceDirty || balanceSaving)
            return

        balanceDirty = false
        balanceSaving = true

        // 异步写盘：同步写在大账本时会阻塞 WebSocket 事件循环
        writeFile(BALANCE_FILE, JSON.stringify(balances, null, 2), (error) =>
        {
            balanceSaving = false

            // 写盘失败不影响进程内余额；写盘期间又有变更则补写一次
            if(balanceDirty && !error)
                scheduleSave()
        })
    }, 500)
}

function getBalance(uuid)
{
    if(!Number.isFinite(balances[uuid]))
    {
        balances[uuid] = INITIAL_BALANCE
        scheduleSave()
    }

    return Math.max(0, balances[uuid])
}

function setBalance(uuid, value)
{
    balances[uuid] = Math.max(0, Math.round(value))

    const player = players.get(uuid)

    if(player)
        player.balance = balances[uuid]

    rankingDirty = true
    scheduleSave()

    return balances[uuid]
}

function sanitizeName(name, uuid)
{
    if(typeof name === 'string')
    {
        const trimmed = name.replace(/[<>&"']/g, '').trim().slice(0, NAME_MAX)

        if(trimmed)
            return trimmed
    }

    return `Racer-${String(uuid).slice(0, 4).toUpperCase()}`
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

function upsert(uuid, message, socket)
{
    let player = players.get(uuid)

    if(!player)
    {
        player = {
            uuid,
            name: sanitizeName(null, uuid),
            balance: getBalance(uuid),
            tier: 'Rookie',
            level: 1,
        }

        rankingDirty = true
    }

    if(typeof message.name === 'string')
    {
        const name = sanitizeName(message.name, uuid)

        if(name !== player.name)
        {
            player.name = name
            rankingDirty = true
        }
    }

    if(typeof message.tier === 'string')
    {
        const tier = message.tier.slice(0, 16)

        if(tier !== player.tier)
        {
            player.tier = tier
            rankingDirty = true
        }
    }

    if(Number.isFinite(message.level))
    {
        const level = Math.max(1, Math.round(message.level))

        if(level !== player.level)
        {
            player.level = level
            rankingDirty = true
        }
    }

    player.balance = getBalance(uuid)
    player.updatedAt = Date.now()
    player.socket = socket

    players.set(uuid, player)

    return player
}

function isOnline(uuid)
{
    const player = players.get(uuid)

    return !!player && Date.now() - player.updatedAt <= PLAYER_TTL
}

function handleTransfer(fromUuid, message)
{
    const from = players.get(fromUuid)

    if(!from)
        return

    const amount = Math.round(Number(message.amount))
    const targetUuid = typeof message.to === 'string' ? message.to : null

    const fail = (reason) =>
    {
        sendTo(from.socket, { type: 'transfer', ok: false, reason, amount })
    }

    if(!targetUuid || targetUuid === fromUuid)
        return fail('self')

    if(!Number.isFinite(amount) || amount <= 0 || amount > MAX_TRANSFER)
        return fail('amount')

    if(!isOnline(targetUuid))
        return fail('offline')

    if(from.balance < amount)
        return fail('balance')

    const target = players.get(targetUuid)
    const balance = setBalance(fromUuid, from.balance - amount)

    setBalance(targetUuid, target.balance + amount)

    sendTo(from.socket, {
        type: 'transfer',
        ok: true,
        amount,
        peer: { uuid: target.uuid, name: target.name },
        balance,
    })

    sendTo(target.socket, {
        type: 'transferIn',
        from: { uuid: from.uuid, name: from.name },
        amount,
        balance: balances[targetUuid],
    })

    console.log(`💸 ${from.name} → ${target.name}  ${amount}（余额 ${balances[fromUuid]} / ${balances[targetUuid]}）`)

    appendLedger({
        at: Date.now(),
        kind: 'transfer',
        from: { uuid: from.uuid, name: from.name },
        to: { uuid: target.uuid, name: target.name },
        amount,
        balance: balances[targetUuid],
    })

    broadcast()
}

function handleMint(uuid, message)
{
    const player = players.get(uuid)

    if(!player)
        return

    const fail = (reason) =>
    {
        sendTo(player.socket, { type: 'mint', ok: false, reason, amount: Math.round(Number(message.amount)) || 0 })
    }

    // 只有白名单里的 uuid 才能加分
    if(!admins.has(uuid))
        return fail('forbidden')

    const amount = Math.round(Number(message.amount))

    if(!Number.isFinite(amount) || amount <= 0 || amount > MAX_MINT)
        return fail('amount')

    const targetUuid = typeof message.to === 'string' && message.to ? message.to : uuid

    if(targetUuid !== uuid && !isOnline(targetUuid))
        return fail('offline')

    const target = players.get(targetUuid)

    if(!target)
        return fail('offline')

    const balance = setBalance(targetUuid, target.balance + amount)

    sendTo(player.socket, {
        type: 'mint',
        ok: true,
        amount,
        balance,
        target: { uuid: target.uuid, name: target.name },
    })

    if(targetUuid !== uuid)
    {
        sendTo(target.socket, {
            type: 'mintIn',
            from: { uuid: player.uuid, name: player.name },
            amount,
            balance,
        })
    }

    console.log(`✨ [admin] ${player.name} → ${target.name} +${amount}（余额 ${balance}）`)

    appendLedger({
        at: Date.now(),
        kind: 'mint',
        from: { uuid: player.uuid, name: player.name },
        to: { uuid: target.uuid, name: target.name },
        amount,
        balance,
    })

    broadcast()
}

function loadAccounts()
{
    try
    {
        return JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8'))
    }
    catch
    {
        return {}
    }
}

function scheduleAccountsSave()
{
    accountsDirty = true

    if(accountsSaveTimer || accountsSaving)
        return

    accountsSaveTimer = setTimeout(() =>
    {
        accountsSaveTimer = null

        if(!accountsDirty || accountsSaving)
            return

        accountsDirty = false
        accountsSaving = true

        writeFile(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2), (error) =>
        {
            accountsSaving = false

            if(accountsDirty && !error)
                scheduleAccountsSave()
        })
    }, 500)
}

// 注册 / 登录：密码用 scrypt + 随机盐哈希，不保存明文
function handleAuth(socket, message)
{
    const isRegister = message.type === 'register'
    const name = typeof message.name === 'string' ? message.name.trim().slice(0, NAME_MAX) : ''
    const password = typeof message.password === 'string' ? message.password : ''
    const nameLower = name.toLowerCase()

    const fail = (reason) => sendTo(socket, { type: 'auth', ok: false, reason })

    if(name.length < 2 || password.length < 6)
        return fail('invalid')

    let account = Object.values(accounts).find((item) => item.nameLower === nameLower) || null

    if(isRegister)
    {
        if(account)
            return fail('taken')

        const salt = randomBytes(16).toString('hex')
        const hash = scryptSync(password, salt, 64).toString('hex')
        const id = randomUUID()

        // 账号初始余额：沿用注册前的匿名余额（限制范围），避免注册后余额清零
        const carried = Math.max(0, Math.min(MAX_TRANSFER, Math.round(Number(message.balance)) || INITIAL_BALANCE))

        account = { id, name, nameLower, salt, hash, createdAt: Date.now() }
        accounts[id] = account
        balances[id] = carried

        scheduleAccountsSave()
        scheduleSave()
    }
    else
    {
        if(!account)
            return fail('credentials')

        const hash = scryptSync(password, account.salt, 64)
        const expected = Buffer.from(account.hash, 'hex')

        if(hash.length !== expected.length || !timingSafeEqual(hash, expected))
            return fail('credentials')
    }

    const token = randomBytes(32).toString('hex')
    sessions.set(token, account.id)

    bindAccount(socket, account.id, token)
}

// 把连接的身份切换为账号 id：余额、流水、排名都跟着账号走
function bindAccount(socket, accountId, token)
{
    const account = accounts[accountId]

    if(!account)
        return

    // 登录前这个连接可能已经以匿名 uuid 上线过：必须把那条记录移除，
    // 否则排名里会多出一个站在线玩家，在线人数也会虚高（60 秒后才自然过期）
    if(socket.uuid && socket.uuid !== accountId)
        players.delete(socket.uuid)

    // 换绑（同一连接重新登录其它账号）时，旧账号身份也要从在线列表移除
    if(socket.identity && socket.identity !== accountId)
        players.delete(socket.identity)

    socket.identity = accountId
    socket.uuid = accountId
    rankingDirty = true

    const player = upsert(accountId, { name: account.name }, socket)

    sendTo(socket, {
        type: 'auth',
        ok: true,
        token,
        account: { id: accountId, name: account.name, balance: player.balance },
    })

    broadcast()
}

wss.on('connection', (socket) =>
{
    let uuid = null
    let welcomed = false
    socket.identity = null

    // 新连接加入后强制下一次广播重发全量排名
    rankingDirty = true

    socket.on('message', (data) =>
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

        // 账号：注册 / 登录 / 恢复会话（这三类消息不要求 uuid）
        if(message.type === 'register' || message.type === 'login')
        {
            handleAuth(socket, message)
            return
        }

        if(message.type === 'hello')
        {
            const accountId = typeof message.token === 'string' ? sessions.get(message.token) : null

            if(accountId)
                bindAccount(socket, accountId, message.token)

            return
        }

        if(typeof message.uuid !== 'string' || !message.uuid)
            return

        // 账号 id 只能由已登录的连接使用。
        // 排名广播会下发所有在线玩家的 uuid（也就是账号 id），
        // 如果不校验归属，任何人拿到 uuid 就能绕过登录直接花掉别人的余额
        if(!socket.identity && accounts[message.uuid])
            return

        // 已登录的连接始终使用账号身份，忽略客户端自带的匿名 uuid
        uuid = socket.identity || message.uuid
        // 记录这条连接上一次使用的身份，登录换绑时用来清理匿名在线记录
        socket.uuid = uuid

        const player = upsert(uuid, message, socket)

        if(!welcomed)
        {
            welcomed = true
            sendTo(socket, { type: 'welcome', uuid, name: player.name, balance: player.balance, initial: INITIAL_BALANCE, admin: admins.has(uuid) })
            sendTo(socket, { type: 'ledger', entries: ledger })
        }

        if(message.type === 'transfer')
            handleTransfer(uuid, message)
        else if(message.type === 'mint')
            handleMint(uuid, message)
    })

    socket.on('close', () =>
    {
        const player = uuid ? players.get(uuid) : null

        if(player && player.socket === socket)
            player.updatedAt = Date.now() - PLAYER_TTL + 5000
    })

    socket.on('error', () =>
    {
        // 忽略单连接错误，等待 close
    })
})

function snapshot()
{
    const now = Date.now()
    const list = []

    for(const [ uuid, player ] of players)
    {
        if(now - player.updatedAt > PLAYER_TTL)
        {
            players.delete(uuid)
            continue
        }

        list.push({
            uuid,
            name: player.name,
            balance: getBalance(uuid),
            tier: player.tier,
            level: player.level,
        })
    }

    list.sort((a, b) => b.balance - a.balance)

    for(let i = 0; i < list.length; i++)
        list[i].rank = i + 1

    return list
}

function broadcast()
{
    // 没有客户端时不必计算快照与编码
    if(wss.clients.size === 0)
        return

    // 排名相关字段没有变化：连快照与排序都不做
    if(!rankingDirty)
        return

    rankingDirty = false

    const list = snapshot()
    const payload = msgpack.encode({ type: 'ranking', players: list, count: list.length })

    for(const client of wss.clients)
    {
        if(client.readyState === 1)
            client.send(payload)
    }
}

function broadcastLedger(entry)
{
    // 全量流水只在连接建立时下发一次；之后每次转账只推送新增的这一条。
    // 原来每笔转账都要把最多 100 条流水重新编码发给所有人，单次下行约 4 KB × 在线人数，
    // 现在单条约 100 B，也不再重复编码整份历史
    const payload = msgpack.encode({ type: 'ledger', append: true, entries: [ entry ] })

    for(const client of wss.clients)
    {
        if(client.readyState === 1)
            client.send(payload)
    }
}

setInterval(broadcast, BROADCAST_INTERVAL)

setInterval(() =>
{
    const now = Date.now()

    for(const [ uuid, player ] of players)
    {
        if(now - player.updatedAt > PLAYER_TTL)
        {
            players.delete(uuid)
            // 掉线的玩家要从排名里消失，必须触发一次广播
            rankingDirty = true
        }
    }
}, 10 * 1000)

server.listen(PORT, HOST, () =>
{
    console.log(`🏁 多人积分服务已启动：ws://localhost:${PORT}（初始余额 ${INITIAL_BALANCE}，在线人数看 http://localhost:${PORT}/health）`)
})
