import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

/**
 * FOLIO 原创登录服务（零依赖）
 *
 *   GET    /api/auth/health            健康检查
 *   POST   /api/auth/register          { username, password } -> { ok, user, token }
 *   POST   /api/auth/login             { username, password } -> { ok, user, token }
 *   GET    /api/auth/session           Authorization: Bearer <token> -> { ok, user }
 *   POST   /api/auth/logout            Authorization: Bearer <token> -> { ok }
 *
 * 安全约定：
 * - 口令 scrypt + 16 字节随机盐，timingSafeEqual 比对，库里不存明文
 * - 会话令牌 32 字节随机，只存 SHA-256 摘要，7 天过期
 * - 登录失败不区分「账号不存在」与「密码错」
 * - 同一 IP 10 分钟内失败 10 次即限流（429）
 */

const PORT = Number(process.env.AUTH_PORT || 3100)
const HOST = process.env.AUTH_HOST || '127.0.0.1'
const DB_PATH = process.env.AUTH_DB || join(dirname(fileURLToPath(import.meta.url)), 'auth.db')

const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,16}$/
const PASSWORD_MIN = 6
const PASSWORD_MAX = 128
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000
const RATE_WINDOW = 10 * 60 * 1000
const RATE_LIMIT = 10
const BODY_LIMIT = 8 * 1024

const db = new DatabaseSync(DB_PATH)
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id          TEXT PRIMARY KEY,
        username    TEXT NOT NULL UNIQUE COLLATE NOCASE,
        salt        BLOB NOT NULL,
        password    BLOB NOT NULL,
        created_at  INTEGER NOT NULL
    )
`)

db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
        token_hash  TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL,
        expires_at  INTEGER NOT NULL
    )
`)

db.exec('CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions (user_id)')

const queries = {
    insertUser: db.prepare('INSERT INTO users (id, username, salt, password, created_at) VALUES (?, ?, ?, ?, ?)'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT id, username FROM users WHERE id = ?'),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
    sessionByHash: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
}

const failures = new Map()

setInterval(() =>
{
    queries.deleteExpiredSessions.run(Date.now())

    const now = Date.now()
    for(const [ ip, item ] of failures)
    {
        if(now - item.firstAt > RATE_WINDOW)
            failures.delete(ip)
    }
}, 60 * 1000).unref()

function sha256(value)
{
    return createHash('sha256').update(value).digest('hex')
}

function hashPassword(password, salt)
{
    return scryptSync(password, salt, 64)
}

function isRateLimited(ip)
{
    const item = failures.get(ip)

    if(!item)
        return false

    if(Date.now() - item.firstAt > RATE_WINDOW)
    {
        failures.delete(ip)
        return false
    }

    return item.count >= RATE_LIMIT
}

function noteFailure(ip)
{
    const now = Date.now()
    const item = failures.get(ip)

    if(!item || now - item.firstAt > RATE_WINDOW)
        failures.set(ip, { count: 1, firstAt: now })
    else
        item.count++
}

function clearFailures(ip)
{
    failures.delete(ip)
}

function createSession(userId)
{
    const token = randomBytes(32).toString('hex')
    queries.insertSession.run(sha256(token), userId, Date.now() + SESSION_TTL)
    return token
}

function getBearerToken(request)
{
    const header = request.headers.authorization || ''
    const match = header.match(/^Bearer\s+([a-f0-9]{64})$/i)
    return match ? match[1] : null
}

function getSessionUser(request)
{
    const token = getBearerToken(request)

    if(!token)
        return null

    const session = queries.sessionByHash.get(sha256(token))

    if(!session)
        return null

    if(session.expires_at <= Date.now())
    {
        queries.deleteSession.run(session.token_hash)
        return null
    }

    const user = queries.userById.get(session.user_id)

    return user ? { id: user.id, username: user.username } : null
}

function readBody(request)
{
    return new Promise((resolve) =>
    {
        let size = 0
        const chunks = []

        request.on('data', (chunk) =>
        {
            size += chunk.length

            if(size > BODY_LIMIT)
            {
                resolve(null)
                request.destroy()
                return
            }

            chunks.push(chunk)
        })

        request.on('end', () =>
        {
            if(size > BODY_LIMIT)
                return

            try
            {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
            }
            catch
            {
                resolve(null)
            }
        })

        request.on('error', () =>
        {
            resolve(null)
        })
    })
}

function send(response, status, payload)
{
    const body = JSON.stringify(payload)

    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    })
    response.end(body)
}

function getIp(request)
{
    return request.socket.remoteAddress || 'unknown'
}

function validate(username, password)
{
    if(typeof username !== 'string' || !USERNAME_PATTERN.test(username))
        return 'username-invalid'

    if(typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
        return 'password-invalid'

    return null
}

const server = createServer(async (request, response) =>
{
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`)
    const path = url.pathname
    const method = request.method || 'GET'

    if(method === 'OPTIONS')
        return send(response, 204, {})

    try
    {
        if(method === 'GET' && path === '/api/auth/health')
            return send(response, 200, { ok: true })

        if(method === 'POST' && path === '/api/auth/register')
        {
            const body = await readBody(request)

            if(!body)
                return send(response, 400, { ok: false, error: 'invalid-body' })

            const username = typeof body.username === 'string' ? body.username.trim() : body.username
            const password = body.password
            const invalid = validate(username, password)

            if(invalid)
                return send(response, 400, { ok: false, error: invalid })

            if(queries.userByName.get(username))
                return send(response, 409, { ok: false, error: 'username-taken' })

            const id = randomUUID().replace(/-/g, '').slice(0, 24)
            const salt = randomBytes(16)

            queries.insertUser.run(id, username, salt, hashPassword(password, salt), Date.now())

            const user = { id, username }
            return send(response, 200, { ok: true, user, token: createSession(id) })
        }

        if(method === 'POST' && path === '/api/auth/login')
        {
            const ip = getIp(request)

            if(isRateLimited(ip))
                return send(response, 429, { ok: false, error: 'rate-limited' })

            const body = await readBody(request)

            if(!body)
                return send(response, 400, { ok: false, error: 'invalid-body' })

            const username = typeof body.username === 'string' ? body.username.trim() : body.username
            const password = body.password

            if(typeof username !== 'string' || typeof password !== 'string')
                return send(response, 400, { ok: false, error: 'invalid-body' })

            const row = queries.userByName.get(username)
            let valid = false

            if(row && password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX)
            {
                const actual = hashPassword(password, row.salt)
                valid = actual.length === row.password.length && timingSafeEqual(actual, row.password)
            }

            if(!valid)
            {
                noteFailure(ip)
                return send(response, 401, { ok: false, error: 'invalid-credentials' })
            }

            clearFailures(ip)

            const user = { id: row.id, username: row.username }
            return send(response, 200, { ok: true, user, token: createSession(row.id) })
        }

        if(method === 'GET' && path === '/api/auth/session')
        {
            const user = getSessionUser(request)

            if(!user)
                return send(response, 401, { ok: false, error: 'invalid-session' })

            return send(response, 200, { ok: true, user })
        }

        if(method === 'POST' && path === '/api/auth/logout')
        {
            const token = getBearerToken(request)

            if(token)
                queries.deleteSession.run(sha256(token))

            return send(response, 200, { ok: true })
        }

        return send(response, 404, { ok: false, error: 'not-found' })
    }
    catch(error)
    {
        console.error('[auth]', error)
        return send(response, 500, { ok: false, error: 'server' })
    }
})

server.listen(PORT, HOST, () =>
{
    console.log(`🔐 登录服务已启动：http://localhost:${PORT}（数据库 ${DB_PATH}）`)
})
