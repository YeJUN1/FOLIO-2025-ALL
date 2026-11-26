import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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
 *   - 排名：{ type: 'ranking', players: [{ uuid, name, balance, tier, level, speed, rank }], count }
 *   - 公共流水：{ type: 'ledger', entries: [{ at, kind, from, to, amount, balance }] }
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

const players = new Map()
let balances = loadBalances()
let ledger = loadLedger()
const admins = loadAdmins()
let saveTimer = null
let ledgerSaveTimer = null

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
    if(ledgerSaveTimer)
        return

    ledgerSaveTimer = setTimeout(() =>
    {
        ledgerSaveTimer = null

        try
        {
            writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 2))
        }
        catch
        {
            // 写盘失败不影响进程内流水
        }
    }, 500)
}

function appendLedger(entry)
{
    ledger.unshift(entry)
    ledger = ledger.slice(0, LEDGER_LIMIT)
    scheduleLedgerSave()
    broadcastLedger()
}

function scheduleSave()
{
    if(saveTimer)
        return

    saveTimer = setTimeout(() =>
    {
        saveTimer = null

        try
        {
            writeFileSync(BALANCE_FILE, JSON.stringify(balances, null, 2))
        }
        catch
        {
            // 写盘失败不影响进程内余额
        }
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
            speed: 0,
            position: { x: 0, z: 0 },
        }
    }

    if(typeof message.name === 'string')
        player.name = sanitizeName(message.name, uuid)

    if(typeof message.tier === 'string')
        player.tier = message.tier.slice(0, 16)

    if(Number.isFinite(message.level))
        player.level = Math.max(1, Math.round(message.level))

    if(Number.isFinite(message.speed))
        player.speed = Math.max(0, message.speed)

    if(message.position && Number.isFinite(message.position.x) && Number.isFinite(message.position.z))
        player.position = { x: message.position.x, z: message.position.z }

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

wss.on('connection', (socket) =>
{
    let uuid = null
    let welcomed = false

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

        if(!message || typeof message.uuid !== 'string' || !message.uuid)
            return

        uuid = message.uuid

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
            speed: Math.round(player.speed * 3.6),
            position: player.position,
        })
    }

    list.sort((a, b) => b.balance - a.balance)

    for(let i = 0; i < list.length; i++)
        list[i].rank = i + 1

    return list
}

function broadcast()
{
    const list = snapshot()
    const payload = msgpack.encode({ type: 'ranking', players: list, count: list.length })

    for(const client of wss.clients)
    {
        if(client.readyState === 1)
            client.send(payload)
    }
}

function broadcastLedger()
{
    const payload = msgpack.encode({ type: 'ledger', entries: ledger })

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
            players.delete(uuid)
    }
}, 10 * 1000)

server.listen(PORT, HOST, () =>
{
    console.log(`🏁 多人积分服务已启动：ws://localhost:${PORT}（初始余额 ${INITIAL_BALANCE}，在线人数看 http://localhost:${PORT}/health）`)
})
