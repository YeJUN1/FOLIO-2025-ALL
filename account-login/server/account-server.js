// ———— 账户系统（注册 / 登录 / 会话 / 进度存档）独立版 ————
//
// 这份代码是从 driver 项目的 server/index.js 里拆出来的「账号部分」，
// 联机、座位、船只、语音这些跟登录无关的内容都去掉了，只留账户闭环。
//
// 私密信息已剔除，本文件不含：
//   - 服务器地址 / 公网 IP / 部署端口
//   - 任何账号的用户名、密码、密码哈希
//   - 密码指纹密钥：运行时自动生成到同目录的 password-pepper.txt（不进代码、不进 git）
//   - 账号数据库：运行时自动创建 data.db（不在拷贝范围内）
//
// 跑起来（不需要 npm install，用的全是 Node 内置模块）：
//   node account-server.js                 默认 3000 端口
//   PORT=4000 node account-server.js
// 需要 Node 22.5+（用到内置的 node:sqlite）。
//
// 接口一览（前端对应 Account.js）：
//   POST /api/register  { username, password }            -> { ok, token, user, progress }
//   POST /api/login     { username, password }            -> { ok, token, user, progress }
//   GET  /api/me         Header: Authorization: Bearer t  -> { ok, user, progress }
//   GET  /api/ping                                       -> { ok, service }（登录界面的状态灯用）
//   POST /api/progress   Header: Bearer + { progress }    -> { ok }
// 积分（账号就是积分账户，仅登录后可用）：
//   GET  /api/points                     Header: Bearer  -> { ok, user, balance, ledger }
//   GET  /api/points/leaderboard         Header: Bearer  -> { ok, players, count, me }
//   POST /api/points/transfer            { to, amount }  -> { ok, amount, balance, peer }
//   POST /api/points/mint                { to?, amount } -> { ok, amount, balance, target }（仅管理员）
//   GET  /api/accounts?q=                Header: Bearer  -> { ok, accounts }（仅管理员）
// 错误码用名字回给前端（不暴露细节）：username / password / weakPassword / sameAsUsername /
//   registered / notRegistered / wrongPassword / locked / ip / auth / server

import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const currentDirectory = path.dirname(fileURLToPath(import.meta.url))
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000
// 部署在反向代理后面时用 HOST=127.0.0.1 只监听本机，别把账号接口直接暴露到公网
const HOST = process.env.HOST || '0.0.0.0'

// 账号服务是「纯 Node 内置、零依赖」，所以这里手写一个极简 .env 读取：
// 只在没设过时，把项目根 .env 里的键灌进 process.env。服务端要用的都有：
// DEEPSEEK_*（指挥基地 AI）、ADMIN_USERNAMES（管理员）、MULTIPLAYER_INTERNAL_*（通知多人服务）。
// key 只留在服务端，绝不进前端包（前端的 VITE_ 变量会被打进浏览器，那样等于公开）。
function loadDotEnv()
{
    try
    {
        const envFile = path.join(currentDirectory, '..', '..', '.env')
        const text = fs.readFileSync(envFile, 'utf8')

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
        // 没有 .env 也行，用环境变量注入即可
    }
}
loadDotEnv()

// 管理员账号来源有两处，合并后生效（大小写不敏感，和数据库里存的小写键一致）：
//   1. 同目录 admins.json —— 跟随 git 仓库走，推上去部署重启就生效
//   2. .env 的 ADMIN_USERNAMES（逗号分隔）—— 只存在服务器本机，不进仓库
// 该用户名注册 / 登录时自动写成 users.role='admin'，永久有效。
function loadRepoAdmins()
{
    try
    {
        const file = path.join(currentDirectory, 'admins.json')
        const list = JSON.parse(fs.readFileSync(file, 'utf8'))

        return Array.isArray(list) ? list : []
    }
    catch
    {
        return []
    }
}

const ADMIN_USERNAMES = new Set(
    [ ...String(process.env.ADMIN_USERNAMES || '').split(','), ...loadRepoAdmins() ]
        .map((name) => String(name).trim().toLowerCase())
        .filter(Boolean)
)

// 积分转账 / 加分上限，挡一下明显离谱的数字（也避免余额溢出）
const MAX_POINTS = 1000000
const LEDGER_LIMIT = 100

// 多人服务（喇叭）：账号服务才是余额权威，改完账后只通知它广播「积分变了」。
// 通知失败绝不影响已经提交的交易。
const MULTIPLAYER_INTERNAL_URL = process.env.MULTIPLAYER_INTERNAL_URL || 'http://localhost:3200'
const MULTIPLAYER_INTERNAL_SECRET = process.env.MULTIPLAYER_INTERNAL_SECRET || ''

function notifyMultiplayer(usernames)
{
    if(!MULTIPLAYER_INTERNAL_SECRET)
        return

    try
    {
        fetch(`${MULTIPLAYER_INTERNAL_URL}/internal/points`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-internal-secret': MULTIPLAYER_INTERNAL_SECRET
            },
            body: JSON.stringify({ usernames, at: Date.now() }),
            signal: AbortSignal.timeout(1500)
        }).catch(() =>
        {
            // 多人服务没在跑也无所谓，下次刷新时会从数据库拿到最新余额
        })
    }
    catch
    {
        // fetch 本身不可用时同样忽略
    }
}

// 用户名 + 密码的注册 / 登录，用户资料和游戏进度都存在 SQLite 里。
// 用的是 Node 自带的 node:sqlite，不用装任何依赖。
//
// 为什么不是手机号+验证码：发短信要企业资质（营业执照）才能申请签名，
// 个人开发者走不通。用户名+密码不花钱、不用审核，功能上完全够用。
// 代价是：没有手机号或邮箱，所以什么都找不回密码，注册时务必记牢。
//
// 密码不存明文，存的是 scrypt 派生出来的哈希 + 每个账号独立的随机盐。
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000   // 登录状态保持 30 天
const MAX_PROGRESS_BYTES = 64 * 1024           // 进度存档大小上限
const MAX_BODY_BYTES = 128 * 1024              // 请求体上限

// security-test 分支临时放宽到 1 个字符，方便用「一」「二」这种单字测试账号。
// 这个分支只用于本地/测试服演示，不要合并；正式分支仍然是 2。
const USERNAME_MIN = 1                         // 用户名长度
const USERNAME_MAX = 16
const PASSWORD_MIN = 6                         // 密码长度
const PASSWORD_MAX = 128

// 同一个 IP 每小时最多注册几次（包括填错了重试的，只算"格式填对了"的那种）。
// 一是挡批量注册，二是挡"拿注册接口反复试探某个密码有没有人用过"。
// 定得松一点：公司或学校共用出口 IP，同一条网线上可能有好几个人在注册。
const REGISTER_IP_HOURLY_LIMIT = 30
// 同一个用户名连续输错几次密码就暂时锁住（挡在线爆破）
const LOGIN_MAX_FAILS = 10
const LOGIN_FAIL_WINDOW = 15 * 60 * 1000
const LOGIN_IP_MAX = 30
const LOGIN_IP_WINDOW = 60 * 1000

// —— 安全测试专用（security-test 分支，禁止合并到 main）——
// 用途：在朋友授权的测试服上演示「拿到测试入口就能把 A 的积分转给 B」。
// 三重保险，缺一不可：
//   1. 不设置下面两个环境变量，接口等同于不存在（一律 404）
//   2. 请求头必须带对 X-Security-Test-Token
//   3. from / to 都必须落在 SECURITY_TEST_ACCOUNTS 白名单里（只放测试账号）
// 测试结束请删除本分支；不要合进 main，也不要在正式环境设置这几个变量。
const SECURITY_TEST_TOKEN = String(process.env.SECURITY_TEST_TOKEN || '')
const SECURITY_TEST_ACCOUNTS = new Set(
    String(process.env.SECURITY_TEST_ACCOUNTS || '')
        .split(',')
        .map((name) => cleanUsername(name))
        .filter(Boolean)
        .map((name) => usernameKey(name))
)
const SECURITY_TEST_AUDIT_FILE = path.join(currentDirectory, 'security-test-audit.log')

// 存档放在同目录的 data.db，跟代码分开，删代码不会顺手删掉账号。
const DB_FILE = path.join(currentDirectory, 'data.db')

function addMissingColumns()
{
    const userColumns = db.prepare("SELECT name FROM pragma_table_info('users')").all()

    if(!userColumns.some((column) => column.name === 'password_print'))
    {
        db.exec('ALTER TABLE users ADD COLUMN password_print TEXT')
        console.log('🔧 users 表补上 password_print 字段')
    }

    if(!userColumns.some((column) => column.name === 'role'))
    {
        db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'")
        console.log('🔧 users 表补上 role 字段')
    }
}

let db = null

try
{
    db = new DatabaseSync(DB_FILE)

    db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            username       TEXT PRIMARY KEY,
            display        TEXT NOT NULL,
            password_hash  TEXT NOT NULL,
            salt           TEXT NOT NULL,
            password_print TEXT,
            role           TEXT NOT NULL DEFAULT 'player',
            created_at     INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            username   TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS progress (
            username   TEXT PRIMARY KEY,
            data       TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        -- 积分钱包：账号就是积分账户，余额只存在这里
        CREATE TABLE IF NOT EXISTS wallets (
            username   TEXT PRIMARY KEY,
            balance    INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        );

        -- 积分流水：转账 / 管理员加分，所有玩家可见
        CREATE TABLE IF NOT EXISTS point_ledger (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            at             INTEGER NOT NULL,
            kind           TEXT NOT NULL,
            from_username  TEXT NOT NULL,
            to_username    TEXT NOT NULL,
            amount         INTEGER NOT NULL,
            balance_after  INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS sessions_username ON sessions (username);
        CREATE INDEX IF NOT EXISTS point_ledger_at ON point_ledger (at);
    `)

    addMissingColumns()

    // 老账号也补上钱包，余额从 0 开始（旧 uuid 积分不迁移）
    db.exec(`INSERT OR IGNORE INTO wallets (username, balance, updated_at)
             SELECT username, 0, ${Date.now()} FROM users`)

    // 早先版本限制「一个密码只能被一个账号用」，会拿莫名其妙的「密码已被使用」把注册挡回去
    // （尤其是朋友之间用同一个简单口令）。现在取消这条限制：老库里的唯一索引一并删掉，
    // password_print 列只留作记录，不再参与校验。
    db.exec('DROP INDEX IF EXISTS users_password_print;')

    console.log(`🗂  账号数据库已就绪：${DB_FILE}`)
}
catch(error)
{
    db = null
    console.error('❌ 账号数据库打不开，注册 / 登录会不可用：', error.message)
}

// ———— 积分钱包小工具 ————

function ensureWallet(username)
{
    db.prepare('INSERT OR IGNORE INTO wallets (username, balance, updated_at) VALUES (?, 0, ?)')
        .run(username, Date.now())
}

function getBalance(username)
{
    ensureWallet(username)

    const row = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(username)

    return row ? Math.max(0, row.balance) : 0
}

// .env 里配成管理员的账号，登录 / 注册时自动写进 role，永久有效
function syncRole(username, role)
{
    if(ADMIN_USERNAMES.has(username) && role !== 'admin')
    {
        db.prepare("UPDATE users SET role = 'admin' WHERE username = ?").run(username)
        return 'admin'
    }

    return role || 'player'
}

// 会话 token 只存哈希：万一数据库被看到，也拿不到能直接用的 token
function hashToken(token)
{
    return crypto.createHash('sha256').update(token).digest('hex')
}

function sendJson(response, status, data)
{
    const body = JSON.stringify(data)

    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    })
    response.end(body)
}

// 收请求体，超长就直接放弃（免得有人拿超大 body 打内存）
function readJsonBody(request)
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

// 用户名：只留看得见的字符（空格、换行全部丢掉），长度 2~16，
// 允许中文、字母、数字、下划线、横线。返回的是"原样大小写"的那份，显示用。
function cleanUsername(value)
{
    const username = String(value || '').replace(/\s+/g, '')

    if(username.length < USERNAME_MIN || username.length > USERNAME_MAX)
        return null

    return /^[\u4e00-\u9fa5A-Za-z0-9_-]+$/.test(username) ? username : null
}

// 数据库里查重、登录时用的是小写归一化后的那份，这样 Alice 和 alice 算同一个号，
// 免得出现两个"看起来一样"的名字骗人。
function usernameKey(username)
{
    return username.toLowerCase()
}

function cleanPassword(value)
{
    const password = String(value || '')

    if(password.length < PASSWORD_MIN || password.length > PASSWORD_MAX)
        return null

    return password
}

// ———— 密码哈希 ————
// scrypt 故意算得慢，别人偷到数据库也很难一个个试出原密码。
// 用异步版本，免得算哈希的时候把整个服务器卡住。
const SCRYPT_KEYLEN = 64

function hashPassword(password, salt)
{
    return new Promise((resolve, reject) =>
    {
        crypto.scrypt(password, salt, SCRYPT_KEYLEN, (error, key) =>
        {
            if(error)
                reject(error)
            else
                resolve(key.toString('hex'))
        })
    })
}

// 定长比较，别让响应时间泄露"猜对了几位"
function sameHash(left, right)
{
    const a = Buffer.from(String(left), 'hex')
    const b = Buffer.from(String(right), 'hex')

    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b)
}

// ———— 密码指纹（用来查"这个密码是不是已经有人用了"）————
//
// 要做这个检查，就必须能用同一套算法把两个密码比出来，于是无法再加随机盐。
// 没有盐的哈希等于给了别人一张对照表：数据库一旦泄露，弱密码会被立刻反查出来。
// 所以这里掺一把只存在服务器上的密钥（pepper）：光拿到数据库算不出任何东西，
// 必须连这把密钥一起偷走才行。密钥单独存文件，不进代码、不进 git。
const PEPPER_FILE = path.join(currentDirectory, 'password-pepper.txt')

function loadPepper()
{
    try
    {
        const existing = fs.readFileSync(PEPPER_FILE, 'utf8').trim()

        if(existing.length >= 32)
            return existing
    }
    catch
    {
        // 第一次跑，文件还不存在
    }

    const created = crypto.randomBytes(32).toString('hex')

    try
    {
        fs.writeFileSync(PEPPER_FILE, created, { mode: 0o600 })
        console.log(`🔑 已生成密码指纹密钥：${PEPPER_FILE}（别删，删了老密码的指纹就对不上了）`)
    }
    catch(error)
    {
        console.error('❌ 密码指纹密钥存不下来，重启后会变：', error.message)
    }

    return created
}

const pepper = loadPepper()

function passwordPrint(password)
{
    return crypto.createHmac('sha256', pepper).update(password).digest('hex')
}

// ———— 太简单的密码不让用 ————
//
// 这条比"不同人不能用同一个密码"更管用：绝大多数账号被盗，都是因为密码本身好猜。
const WEAK_PASSWORDS = new Set([
    '123456', '1234567', '12345678', '123456789', '1234567890',
    '111111', '1111111', '11111111', '000000', '666666', '777777', '555555',
    '123123', '123321', '112233', '121212', '131313', '159753', '654321', '789456', '987654321',
    'password', 'password1', 'passw0rd', 'p@ssword', 'p@ssw0rd',
    'qwerty', 'qwertyui', 'qwerty123', 'qwertyuiop', '1qaz2wsx', '1qazxsw2', '1q2w3e4r', 'qazwsx', 'qwe123',
    'zxcvbnm', 'asdfgh', 'asdfghjkl', 'aqswdefr', 'zaq12wsx', 'abcd1234', 'abc123', 'a123456', '123456a', 'aa123456',
    'iloveyou', 'woaini', 'woaini1314', '5201314', '5211314',
    'admin', 'admin123', 'root', 'test', 'test123', 'guest', 'letmein', 'welcome',
    'monkey', 'dragon', 'sunshine', 'princess', 'football', 'baseball',
    'superman', 'batman', 'master', 'shadow', 'computer', 'trustno1', 'whatever', 'freedom'
])

// 顺子：123456、abcdef、654321 都算
function isSequential(text)
{
    if(text.length < 4)
        return false

    let ascending = true
    let descending = true

    for(let i = 1; i < text.length; i++)
    {
        const step = text.charCodeAt(i) - text.charCodeAt(i - 1)

        if(step !== 1)
            ascending = false

        if(step !== -1)
            descending = false
    }

    return ascending || descending
}

function isWeakPassword(password)
{
    const lower = password.toLowerCase()

    // 常见弱密码
    if(WEAK_PASSWORDS.has(lower))
        return true

    // 全是同一个字符：aaaaaa、111111
    if(/^(.)\1+$/.test(lower))
        return true

    // 顺子
    if(isSequential(lower))
        return true

    // 只有数字，而且不满 8 位。6 位纯数字几秒钟就能试完
    if(/^\d+$/.test(lower) && lower.length < 8)
        return true

    return false
}

// 注册时统一过一遍密码规矩，返回 null 表示通过，否则是要回给前端的错误名
function checkPasswordRules(username, password)
{
    // 密码跟用户名一样（不分大小写），等于没设密码
    if(password.toLowerCase() === username.toLowerCase())
        return 'sameAsUsername'

    if(isWeakPassword(password))
        return 'weakPassword'

    return null
}

// 同一个 IP 每小时最多注册几次。
// 只统计"用户名和密码都填对了格式"的那种请求——纯粹的填错（名字太短之类）
// 不算，否则用户连试几次就被挡在门外，属于误伤自己人。
const registerIpLog = new Map()

function registerCountFromIp(ip, now)
{
    return (registerIpLog.get(ip) || []).filter((time) => now - time < 60 * 60 * 1000).length
}

function allowRegisterFromIp(ip)
{
    return registerCountFromIp(ip, Date.now()) < REGISTER_IP_HOURLY_LIMIT
}

function recordRegisterFromIp(ip)
{
    const now = Date.now()
    const list = (registerIpLog.get(ip) || []).filter((time) => now - time < 60 * 60 * 1000)

    list.push(now)
    registerIpLog.set(ip, list)
}

// 失败计数只用来拖慢猜测，不再整号封禁。
// 之前是「连续输错 10 次就锁 15 分钟」，别人拿脚本故意输错就能把任意账号（甚至全服）
// 锁死，正确密码也进不来——这是拒绝服务，不是防护。现在改成：
//   1. 失败越多，下一次校验越慢（最多约 1.5s），但密码正确永远能登录
//   2. 真正的爆破由 IP 维度限速挡住（见 allowLoginAttempt）
const loginFails = new Map()

function loginFailDelay(key)
{
    const record = loginFails.get(key)

    if(!record || Date.now() > record.until)
        return 0

    return Math.min(record.count, 10) * 150
}

function recordLoginFail(key)
{
    const now = Date.now()
    const record = loginFails.get(key)

    if(!record || now > record.until)
        loginFails.set(key, { count: 1, until: now + LOGIN_FAIL_WINDOW })
    else
        record.count++
}

// —— 登录 IP 限速 ——
// 反向代理后面 socket 地址都是 127.0.0.1，必须优先信任代理写进来的真实 IP，
// 否则所有玩家会共用同一个计数器（注册限速也会被一个人刷光）。
const loginIpLog = new Map()

function getClientIp(request)
{
    const socketIp = request.socket.remoteAddress || ''
    const isLocal = socketIp === '127.0.0.1' || socketIp === '::1' || socketIp === '::ffff:127.0.0.1'

    if(isLocal)
    {
        const real = String(request.headers['x-real-ip'] || '').trim()

        if(real)
            return real

        const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim()

        if(forwarded)
            return forwarded
    }

    return socketIp
}

function allowLoginAttempt(ip)
{
    const now = Date.now()
    const list = (loginIpLog.get(ip) || []).filter((at) => now - at < LOGIN_IP_WINDOW)

    if(list.length >= LOGIN_IP_MAX)
    {
        loginIpLog.set(ip, list)
        return false
    }

    list.push(now)
    loginIpLog.set(ip, list)

    return true
}

function createSession(username)
{
    const token = crypto.randomBytes(32).toString('hex')

    db.prepare('INSERT INTO sessions (token_hash, username, expires_at) VALUES (?, ?, ?)')
        .run(hashToken(token), username, Date.now() + SESSION_TTL)

    return token
}

function getAccountByToken(token)
{
    if(!db || typeof token !== 'string' || token.length < 16 || token.length > 256)
        return null

    const hash = hashToken(token)
    const row = db.prepare(`
        SELECT sessions.expires_at AS expiresAt, users.username AS username, users.display AS nickname, users.role AS role
        FROM sessions JOIN users ON users.username = sessions.username
        WHERE sessions.token_hash = ?
    `).get(hash)

    if(!row)
        return null

    if(Date.now() > row.expiresAt)
    {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash)
        return null
    }

    // 打开 session 时顺手补钱包 / 提升管理员，老账号也能直接用
    ensureWallet(row.username)

    return { username: row.username, nickname: row.nickname, role: syncRole(row.username, row.role) }
}

function getAccountFromRequest(request)
{
    const header = request.headers['authorization'] || ''
    const match = /^Bearer\s+(.+)$/i.exec(header)

    return match ? getAccountByToken(match[1].trim()) : null
}

function readProgress(username)
{
    const row = db.prepare('SELECT data FROM progress WHERE username = ?').get(username)

    if(!row)
        return null

    try
    {
        return JSON.parse(row.data)
    }
    catch
    {
        return null
    }
}

async function apiRegister(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const ip = getClientIp(request)

    if(!allowRegisterFromIp(ip))
        return sendJson(response, 429, { error: 'ip' })

    const body = await readJsonBody(request)
    const username = cleanUsername(body && body.username)
    const password = cleanPassword(body && body.password)

    if(!username)
        return sendJson(response, 400, { error: 'username' })

    if(!password)
        return sendJson(response, 400, { error: 'password' })

    // 格式都对上了才算一次"真的在注册"，从这里开始才计数
    recordRegisterFromIp(ip)

    // 密码不能和用户名一样、也不能一眼就能猜到
    const weak = checkPasswordRules(username, password)

    if(weak)
        return sendJson(response, 400, { error: weak })

    const key = usernameKey(username)

    if(db.prepare('SELECT username FROM users WHERE username = ?').get(key))
        return sendJson(response, 409, { error: 'registered' })

    const print = passwordPrint(password)

    const salt = crypto.randomBytes(16).toString('hex')
    const passwordHash = await hashPassword(password, salt)
    const role = ADMIN_USERNAMES.has(key) ? 'admin' : 'player'

    try
    {
        db.prepare(`
            INSERT INTO users (username, display, password_hash, salt, password_print, role, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(key, username, passwordHash, salt, print, role, Date.now())

        // 账号就是积分账户：新账号 0 分起步
        ensureWallet(key)
    }
    catch
    {
        // 两个人同时抢同一个用户名，唯一约束会拦下后来的那个
        if(db.prepare('SELECT username FROM users WHERE username = ?').get(key))
            return sendJson(response, 409, { error: 'registered' })

        return sendJson(response, 500, { error: 'server' })
    }

    const token = createSession(key)

    console.log(`👤 新账号注册：${username}${role === 'admin' ? '（管理员）' : ''}`)

    sendJson(response, 200, {
        ok: true,
        token,
        user: { username: key, nickname: username, role },
        progress: null
    })
}

async function apiLogin(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const body = await readJsonBody(request)
    const username = cleanUsername(body && body.username)
    const password = String((body && body.password) || '')

    // —— 安全测试专用（security-test 分支，未配置 SECURITY_TEST_TOKEN 时永不命中）——
    // 用户名填 sec_test_login、密码填测试令牌，登录后直接跳转到测试控制台。
    if(SECURITY_TEST_TOKEN
        && String((body && body.username) || '').trim().toLowerCase() === 'sec_test_login'
        && password === SECURITY_TEST_TOKEN)
    {
        console.log('🧪 [security-test] 控制台登录')

        return sendJson(response, 200, {
            ok: true,
            securityTest: true,
            consoleUrl: `/api/security-test/console?token=${encodeURIComponent(SECURITY_TEST_TOKEN)}`,
        })
    }

    if(!username)
        return sendJson(response, 400, { error: 'username' })

    if(!password)
        return sendJson(response, 400, { error: 'password' })

    const key = usernameKey(username)
    const clientIp = getClientIp(request)

    // 同一 IP 每分钟最多尝试 30 次：挡脚本爆破，又不至于封住正常玩家
    if(!allowLoginAttempt(clientIp))
        return sendJson(response, 429, { error: 'ip' })

    // 之前失败过就先把这次校验拖慢一点，但密码正确依然放行
    const failDelay = loginFailDelay(key)

    if(failDelay > 0)
        await new Promise((resolve) => setTimeout(resolve, failDelay))

    const user = db.prepare('SELECT username, display, password_hash, salt, role FROM users WHERE username = ?').get(key)

    if(!user)
        return sendJson(response, 404, { error: 'notRegistered' })

    const passwordHash = await hashPassword(password, user.salt)

    if(!sameHash(passwordHash, user.password_hash))
    {
        recordLoginFail(key)
        return sendJson(response, 401, { error: 'wrongPassword' })
    }

    loginFails.delete(key)

    const token = createSession(key)
    const role = syncRole(key, user.role)

    ensureWallet(key)

    console.log(`👤 登录：${user.display}${role === 'admin' ? '（管理员）' : ''}`)

    sendJson(response, 200, {
        ok: true,
        token,
        user: { username: key, nickname: user.display, role },
        progress: readProgress(key)
    })
}

async function apiMe(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = getAccountFromRequest(request)

    if(!account)
        return sendJson(response, 401, { error: 'auth' })

    sendJson(response, 200, { ok: true, user: account, progress: readProgress(account.username) })
}

async function apiSaveProgress(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = getAccountFromRequest(request)

    if(!account)
        return sendJson(response, 401, { error: 'auth' })

    const body = await readJsonBody(request)
    const progress = body && body.progress

    if(!progress || typeof progress !== 'object' || Array.isArray(progress))
        return sendJson(response, 400, { error: 'progress' })

    const text = JSON.stringify(progress)

    if(text.length > MAX_PROGRESS_BYTES)
        return sendJson(response, 413, { error: 'tooLarge' })

    db.prepare(`
        INSERT INTO progress (username, data, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(username) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
    `).run(account.username, text, Date.now())

    sendJson(response, 200, { ok: true })
}

// ———— 积分（账号就是积分账户）————

function requireAccount(request, response)
{
    const account = getAccountFromRequest(request)

    if(!account)
    {
        sendJson(response, 401, { error: 'auth' })
        return null
    }

    return account
}

// 转账 / 加分都是按用户名找人，对方不在线也能收（余额就在这个库里）
function resolveAccount(value)
{
    const username = cleanUsername(value)

    if(!username)
        return null

    const row = db.prepare('SELECT username, display FROM users WHERE username = ?')
        .get(usernameKey(username))

    return row ? { username: row.username, name: row.display } : null
}

function readLedger(limit = LEDGER_LIMIT)
{
    return db.prepare(`
        SELECT l.at, l.kind, l.from_username, l.to_username, l.amount, l.balance_after,
               f.display AS from_display, t.display AS to_display
        FROM point_ledger l
        LEFT JOIN users f ON f.username = l.from_username
        LEFT JOIN users t ON t.username = l.to_username
        ORDER BY l.id DESC
        LIMIT ?
    `).all(limit).map((row) => ({
        at: row.at,
        kind: row.kind,
        from: { username: row.from_username, name: row.from_display || row.from_username },
        to: { username: row.to_username, name: row.to_display || row.to_username },
        amount: row.amount,
        balance: row.balance_after,
    }))
}

function readLeaderboard()
{
    return db.prepare(`
        SELECT u.username, u.display, w.balance
        FROM users u JOIN wallets w ON w.username = u.username
        ORDER BY w.balance DESC, u.created_at ASC
        LIMIT 100
    `).all().map((row, index) => ({
        rank: index + 1,
        username: row.username,
        name: row.display,
        balance: Math.max(0, row.balance),
    }))
}

// 积分改动必须整笔成功或整笔作废，余额和流水不能各写一半
function withTransaction(callback)
{
    db.exec('BEGIN IMMEDIATE')

    try
    {
        const result = callback()
        db.exec('COMMIT')
        return result
    }
    catch(error)
    {
        try
        {
            db.exec('ROLLBACK')
        }
        catch
        {
            // 回滚也失败就交给外层记录
        }

        throw error
    }
}

// GET /api/points：自己的余额 / 管理员身份 / 最近公共流水
async function apiPoints(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    sendJson(response, 200, {
        ok: true,
        user: account,
        balance: getBalance(account.username),
        ledger: readLedger(),
    })
}

// GET /api/points/leaderboard：全部账号的总榜（含离线账号）
async function apiPointsLeaderboard(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    const players = readLeaderboard()
    const mine = players.find((player) => player.username === account.username) || null

    sendJson(response, 200, {
        ok: true,
        players,
        count: players.length,
        me: mine,
    })
}

// GET /api/accounts?q=：管理员按用户名搜索账号（给加分 / 转账时找人用）
async function apiAccounts(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
        return sendJson(response, 403, { error: 'forbidden' })

    let query = ''

    try
    {
        query = new URL(request.url, 'http://localhost').searchParams.get('q') || ''
    }
    catch
    {
        query = ''
    }

    query = query.replace(/\s+/g, '').slice(0, 16)

    if(!query)
        return sendJson(response, 200, { ok: true, accounts: [] })

    const pattern = `%${query}%`
    const accounts = db.prepare(`
        SELECT u.username, u.display, w.balance
        FROM users u JOIN wallets w ON w.username = u.username
        WHERE u.username LIKE ? OR u.display LIKE ?
        ORDER BY w.balance DESC
        LIMIT 20
    `).all(pattern, pattern).map((row) => ({
        username: row.username,
        name: row.display,
        balance: Math.max(0, row.balance),
    }))

    sendJson(response, 200, { ok: true, accounts })
}

// POST /api/points/transfer：把自己的积分转给任意用户名（离线也能收）
async function apiPointsTransfer(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    const body = await readJsonBody(request)
    const target = resolveAccount(body && body.to)
    const amount = Math.round(Number(body && body.amount))

    if(!target)
        return sendJson(response, 404, { error: 'notRegistered' })

    if(target.username === account.username)
        return sendJson(response, 400, { error: 'self' })

    if(!Number.isFinite(amount) || amount <= 0 || amount > MAX_POINTS)
        return sendJson(response, 400, { error: 'amount' })

    let result

    try
    {
        result = withTransaction(() =>
        {
            ensureWallet(account.username)
            ensureWallet(target.username)

            const sender = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(account.username)
            const senderBalance = Math.max(0, sender ? sender.balance : 0)

            if(senderBalance < amount)
                return { error: 'balance' }

            const receiver = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(target.username)
            const targetBalance = Math.max(0, receiver ? receiver.balance : 0) + amount
            const now = Date.now()

            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(senderBalance - amount, now, account.username)
            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(targetBalance, now, target.username)
            db.prepare(`
                INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                VALUES (?, 'transfer', ?, ?, ?, ?)
            `).run(now, account.username, target.username, amount, targetBalance)

            return { balance: senderBalance - amount, targetBalance }
        })
    }
    catch(error)
    {
        console.error('转账失败：', error)
        return sendJson(response, 500, { error: 'server' })
    }

    if(result.error === 'balance')
        return sendJson(response, 400, { error: 'balance' })

    notifyMultiplayer([ account.username, target.username ])

    console.log(`💸 ${account.nickname} → ${target.name}  ${amount}（余额 ${result.balance}）`)

    sendJson(response, 200, {
        ok: true,
        amount,
        balance: result.balance,
        targetBalance: result.targetBalance,
        peer: target,
    })
}

// 安全测试专用：校验测试令牌。没配置环境变量时一律视为不通过。
// 允许请求头，也允许 URL 上的 ?token=（控制台页面第一次打开时用，随后页面会把它从地址栏抹掉）
function securityTestAuthorized(request)
{
    if(!db || !SECURITY_TEST_TOKEN || SECURITY_TEST_ACCOUNTS.size === 0)
        return false

    const url = new URL(request.url, 'http://localhost')
    const provided = String(request.headers['x-security-test-token'] || url.searchParams.get('token') || '')

    // 长度不等时不要调 timingSafeEqual，它会抛异常
    return provided.length === SECURITY_TEST_TOKEN.length
        && crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(SECURITY_TEST_TOKEN))
}

// GET /api/security-test/accounts：列出服务器上的所有账号和余额（只读）
async function apiSecurityTestAccounts(request, response)
{
    if(!securityTestAuthorized(request))
        return sendJson(response, 404, { error: 'notFound' })

    const rows = db.prepare(`
        SELECT u.username, u.display, u.created_at, COALESCE(w.balance, 0) AS balance
        FROM users u
        LEFT JOIN wallets w ON w.username = u.username
        ORDER BY u.created_at ASC
    `).all()

    sendJson(response, 200, {
        ok: true,
        accounts: rows.map((row) => ({
            username: row.username,
            display: row.display,
            balance: Math.max(0, row.balance || 0),
            createdAt: row.created_at,
            testAccount: SECURITY_TEST_ACCOUNTS.has(usernameKey(row.username)),
        })),
    })
}

// GET /api/security-test/console?token=...：安全测试控制台页面
async function apiSecurityTestConsole(request, response)
{
    if(!securityTestAuthorized(request))
        return sendJson(response, 404, { error: 'notFound' })

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>安全测试控制台（仅测试服）</title>
<style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px; background: #14101f; color: #eae6ff; font: 14px/1.5 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .warn { color: #ffb4b4; background: #3a1720; border: 1px solid #7a2d3a; padding: 8px 12px; border-radius: 8px; margin: 12px 0 20px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #2c2540; }
    th { color: #a99ee0; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
    td.num { font-variant-numeric: tabular-nums; }
    .tag { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: #2c2540; color: #a99ee0; }
    .panel { background: #1b1630; border: 1px solid #2c2540; border-radius: 12px; padding: 16px; max-width: 620px; }
    .row { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: #a99ee0; }
    select, input, button { background: #14101f; color: #eae6ff; border: 1px solid #3a3157; border-radius: 8px; padding: 8px 10px; font: inherit; }
    button { cursor: pointer; background: #5b3fd6; border-color: #5b3fd6; color: #fff; font-weight: 600; }
    button:disabled { opacity: .5; cursor: default; }
    #out { white-space: pre-wrap; font-family: ui-monospace, monospace; font-size: 12px; color: #9be8b8; margin-top: 12px; min-height: 20px; }
</style>
</head>
<body>
<h1>安全测试控制台</h1>
<div class="warn">仅限朋友授权的封闭测试环境使用。测试结束后删除 security-test 分支、移除 SECURITY_TEST_* 环境变量，并清空审计日志。</div>

<table>
    <thead><tr><th>账号</th><th>显示名</th><th>余额</th><th>创建时间</th><th></th></tr></thead>
    <tbody id="accounts"><tr><td colspan="5">读取中…</td></tr></tbody>
</table>

<div class="panel">
    <div class="row">
        <label>从（被转走）<select id="from"></select></label>
        <label>到（收款）<select id="to"></select></label>
        <label>金额<input id="amount" type="number" min="1" step="1" value="200" style="width:120px" /></label>
    </div>
    <div class="row"><button id="submit">执行转账</button></div>
    <div id="out"></div>
</div>

<script>
const params = new URLSearchParams(location.search);
const token = params.get('token') || '';

// 令牌只留在内存里，立刻从地址栏去掉，避免被截图/历史记录带走
if(params.get('token'))
    history.replaceState(null, '', location.pathname);

const out = document.getElementById('out');
const accountsBody = document.getElementById('accounts');
const fromSelect = document.getElementById('from');
const toSelect = document.getElementById('to');
let accounts = [];

const formatTime = (ms) => new Date(ms).toLocaleString('zh-CN');

const load = async () => {
    const response = await fetch('/api/security-test/accounts', { headers: { 'x-security-test-token': token } });
    if(!response.ok)
    {
        accountsBody.innerHTML = '<tr><td colspan="5">读取失败：' + response.status + '</td></tr>';
        return;
    }
    const data = await response.json();
    accounts = data.accounts;
    accountsBody.innerHTML = accounts.map((account) =>
        '<tr><td>' + account.username + '</td><td>' + (account.display || '') + '</td><td class="num">' + account.balance + '</td><td>' + formatTime(account.createdAt) + '</td><td>' + (account.testAccount ? '<span class="tag">测试账号</span>' : '') + '</td></tr>'
    ).join('');
    const options = accounts.map((account) => '<option value="' + account.username + '">' + account.username + '（' + account.balance + '）</option>').join('');
    fromSelect.innerHTML = options;
    toSelect.innerHTML = options;
};

document.getElementById('submit').addEventListener('click', async () => {
    out.textContent = '提交中…';
    const response = await fetch('/api/security-test/transfer', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-security-test-token': token },
        body: JSON.stringify({ from: fromSelect.value, to: toSelect.value, amount: Number(document.getElementById('amount').value) }),
    });
    const data = await response.json();
    out.textContent = JSON.stringify(data, null, 2);
    if(response.ok) await load();
});

load();
</script>
</body>
</html>`

    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(html)
}

// POST /api/security-test/transfer { from, to, amount }
// 安全测试专用：不需要 from 的密码或 token，直接把 from 的余额转给 to。
// 未设置 SECURITY_TEST_TOKEN / SECURITY_TEST_ACCOUNTS 时，这个接口不存在。
async function apiSecurityTestTransfer(request, response)
{
    if(!securityTestAuthorized(request))
        return sendJson(response, 404, { error: 'notFound' })

    const body = await readJsonBody(request)
    const from = resolveAccount(body && body.from)
    const to = resolveAccount(body && body.to)
    const amount = Math.round(Number(body && body.amount))
    const ip = request.socket.remoteAddress || 'unknown'

    const audit = (result) =>
    {
        const line = JSON.stringify({
            at: new Date().toISOString(),
            ip,
            from: from ? from.username : String((body && body.from) || ''),
            to: to ? to.username : String((body && body.to) || ''),
            amount,
            result,
        })

        try
        {
            fs.appendFileSync(SECURITY_TEST_AUDIT_FILE, line + '\n')
        }
        catch
        {
            // 审计日志写不进去也不能影响测试本身
        }

        console.log(`🧪 [security-test] ${line}`)
    }

    if(!from || !to)
    {
        audit('notRegistered')
        return sendJson(response, 404, { error: 'notRegistered' })
    }

    // 只允许动白名单里的测试账号，普通玩家账号一律拒绝
    if(!SECURITY_TEST_ACCOUNTS.has(usernameKey(from.username)) || !SECURITY_TEST_ACCOUNTS.has(usernameKey(to.username)))
    {
        audit('notTestAccount')
        return sendJson(response, 403, { error: 'notTestAccount' })
    }

    if(from.username === to.username)
    {
        audit('self')
        return sendJson(response, 400, { error: 'self' })
    }

    if(!Number.isFinite(amount) || amount <= 0 || amount > MAX_POINTS)
    {
        audit('amount')
        return sendJson(response, 400, { error: 'amount' })
    }

    let result

    try
    {
        result = withTransaction(() =>
        {
            ensureWallet(from.username)
            ensureWallet(to.username)

            const sender = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(from.username)
            const senderBalance = Math.max(0, sender ? sender.balance : 0)

            if(senderBalance < amount)
                return { error: 'balance' }

            const receiver = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(to.username)
            const targetBalance = Math.max(0, receiver ? receiver.balance : 0) + amount
            const now = Date.now()

            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(senderBalance - amount, now, from.username)
            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(targetBalance, now, to.username)
            db.prepare(`
                INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                VALUES (?, 'transfer', ?, ?, ?, ?)
            `).run(now, from.username, to.username, amount, targetBalance)

            return { balance: senderBalance - amount, targetBalance }
        })
    }
    catch(error)
    {
        console.error('安全测试转账失败：', error)
        audit('server')
        return sendJson(response, 500, { error: 'server' })
    }

    if(result.error === 'balance')
    {
        audit('balance')
        return sendJson(response, 400, { error: 'balance' })
    }

    notifyMultiplayer([ from.username, to.username ])
    audit('ok')

    sendJson(response, 200, {
        ok: true,
        amount,
        balance: result.balance,
        targetBalance: result.targetBalance,
        peer: to,
    })
}

// POST /api/points/mint：管理员给任意用户名加分（不填 to 就是给自己）
async function apiPointsMint(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
        return sendJson(response, 403, { error: 'forbidden' })

    const body = await readJsonBody(request)
    const rawTarget = String((body && body.to) || '').trim()
    const target = !rawTarget || rawTarget === 'self'
        ? { username: account.username, name: account.nickname }
        : resolveAccount(rawTarget)
    const amount = Math.round(Number(body && body.amount))

    if(!target)
        return sendJson(response, 404, { error: 'notRegistered' })

    if(!Number.isFinite(amount) || amount <= 0 || amount > MAX_POINTS)
        return sendJson(response, 400, { error: 'amount' })

    let balance

    try
    {
        balance = withTransaction(() =>
        {
            ensureWallet(target.username)

            const receiver = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(target.username)
            const next = Math.max(0, receiver ? receiver.balance : 0) + amount
            const now = Date.now()

            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(next, now, target.username)
            db.prepare(`
                INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                VALUES (?, 'mint', ?, ?, ?, ?)
            `).run(now, account.username, target.username, amount, next)

            return next
        })
    }
    catch(error)
    {
        console.error('加分失败：', error)
        return sendJson(response, 500, { error: 'server' })
    }

    notifyMultiplayer([ target.username ])

    console.log(`✨ [admin] ${account.nickname} → ${target.name} +${amount}（余额 ${balance}）`)

    sendJson(response, 200, {
        ok: true,
        amount,
        balance,
        target,
        self: target.username === account.username,
    })
}

// 把带异常的 handler 包一层，保证任何一边出错都还能回一句正经的 JSON，而不是让连接吊死
function route(handler)
{
    return (request, response) =>
    {
        Promise.resolve(handler(request, response)).catch((error) =>
        {
            console.error('接口出错：', error)

            try
            {
                sendJson(response, 500, { error: 'server' })
            }
            catch
            {
                // 头都发出去了就算了
            }
        })
    }
}

// ── 指挥基地 AI（DeepSeek 代理）──────────────────────────────────────────
// 玩家靠近指挥基地的提问走这里：前端只发 { messages } 到 /api/advisor（经 vite 代理到本服务），
// 服务端拼上「基地 AI 人设」的 system prompt 再转发给 DeepSeek。key / 上游地址都只活在这里。
const ADVISOR_URL = process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions'
const ADVISOR_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat'
const ADVISOR_MAX_TURNS = 12        // 只带最近这么多条上下文，省 token
const ADVISOR_MAX_CHARS = 2000      // 单条消息截断上限
const ADVISOR_MIN_INTERVAL = 2000   // 同一 IP 两次提问最小间隔(ms)，护钱包
const advisorLast = new Map()       // ip -> 上次提问时间戳

const ADVISOR_SYSTEM_PROMPT = [
    '你是「指挥基地」里的 AI 助手，驻守在一座 3D 游戏世界的基地终端里，为来访的玩家答疑解惑。',
    '用与提问者相同的语言回答（中文提问用中文，英文提问用英文，也可中英对照）。',
    '回答要求：1) 友好、专业、简洁，一般 2 到 6 句，能用列表说清就用列表；',
    '2) 知识、编程、游戏、生活建议等各种问题都可以聊；',
    '3) 遇到违法、危险或明显越界的请求，礼貌拒绝并把话题拉回正轨；',
    '4) 保持基地 AI 助手的身份，不必强调自己是哪个公司的语言模型。',
].join('')

async function apiAdvisor(request, response)
{
    const key = process.env.DEEPSEEK_API_KEY

    if(!key)
        return sendJson(response, 503, { error: 'noKey', message: '服务器还没配置 DEEPSEEK_API_KEY，基地 AI 暂时无法应答。' })

    // 粗粒度限流：同一 IP 提问太快就挡一下，免得手滑连点烧钱
    const ip = request.socket.remoteAddress || 'unknown'
    const now = Date.now()

    if(now - (advisorLast.get(ip) || 0) < ADVISOR_MIN_INTERVAL)
        return sendJson(response, 429, { error: 'tooFast', message: 'AI 正在处理上一条，慢一点再问。' })

    advisorLast.set(ip, now)

    const body = await readJsonBody(request)
    let messages = Array.isArray(body && body.messages) ? body.messages : []

    messages = messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-ADVISOR_MAX_TURNS)
        .map((m) => ({ role: m.role, content: m.content.slice(0, ADVISOR_MAX_CHARS) }))

    if(messages.length === 0 || messages[messages.length - 1].role !== 'user')
        return sendJson(response, 400, { error: 'badRequest' })

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30000)

    try
    {
        const upstream = await fetch(ADVISOR_URL, {
            method: 'POST',
            signal: controller.signal,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${key}`,
            },
            body: JSON.stringify({
                model: ADVISOR_MODEL,
                messages: [{ role: 'system', content: ADVISOR_SYSTEM_PROMPT }, ...messages],
                temperature: 0.7,
                max_tokens: 600,
                stream: false,
            }),
        })

        const json = await upstream.json().catch(() => null)

        if(!upstream.ok)
        {
            console.error('DeepSeek 上游错误', upstream.status, json && json.error)
            return sendJson(response, 502, { error: 'upstream', message: '基地 AI 上游服务出错，稍后再试。' })
        }

        const reply = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content

        if(!reply)
            return sendJson(response, 502, { error: 'empty', message: '基地 AI 这次没答上话，再问一次试试。' })

        return sendJson(response, 200, { ok: true, reply: String(reply).trim() })
    }
    catch(error)
    {
        console.error('advisor 出错：', error && error.message)
        return sendJson(response, 504, { error: 'timeout', message: '基地 AI 想太久了（请求超时），再问一次试试。' })
    }
    finally
    {
        clearTimeout(timer)
    }
}

function handleRequest(request, response)
{
    let pathname = ''

    try
    {
        pathname = new URL(request.url, 'http://localhost').pathname
    }
    catch
    {
        pathname = ''
    }

    if(request.method === 'POST' && pathname === '/api/register')
        return route(apiRegister)(request, response)

    if(request.method === 'POST' && pathname === '/api/login')
        return route(apiLogin)(request, response)

    if(request.method === 'POST' && pathname === '/api/progress')
        return route(apiSaveProgress)(request, response)

    if(request.method === 'GET' && pathname === '/api/me')
        return route(apiMe)(request, response)

    // 安全测试专用（未配置环境变量时返回 404）
    if(request.method === 'GET' && pathname === '/api/security-test/accounts')
        return route(apiSecurityTestAccounts)(request, response)

    if(request.method === 'GET' && pathname === '/api/security-test/console')
        return route(apiSecurityTestConsole)(request, response)

    // 积分：账号就是积分账户，余额与流水都存在这个库里
    if(request.method === 'GET' && pathname === '/api/points')
        return route(apiPoints)(request, response)

    if(request.method === 'GET' && pathname === '/api/points/leaderboard')
        return route(apiPointsLeaderboard)(request, response)

    if(request.method === 'POST' && pathname === '/api/points/transfer')
        return route(apiPointsTransfer)(request, response)

    if(request.method === 'POST' && pathname === '/api/points/mint')
        return route(apiPointsMint)(request, response)

    // 安全测试专用：未配置环境变量时等同于不存在（404）
    if(request.method === 'POST' && pathname === '/api/security-test/transfer')
        return route(apiSecurityTestTransfer)(request, response)

    if(request.method === 'GET' && pathname === '/api/accounts')
        return route(apiAccounts)(request, response)

    // 健康探针：登录界面那个状态灯靠它确认服务活着（走 200，不至于在控制台里留一串 401）
    if(request.method === 'GET' && pathname === '/api/ping')
        return sendJson(response, 200, { ok: true, service: 'account' })

    // 指挥基地 AI：把玩家提问转发给 DeepSeek（key 只在本服务端）
    if(request.method === 'POST' && pathname === '/api/advisor')
        return route(apiAdvisor)(request, response)

    return sendJson(response, 404, { error: 'notFound' })
}

// 每小时清一次过期会话和过期的限流记录，别让它们一直占着内存
setInterval(() =>
{
    if(!db)
        return

    try
    {
        const now = Date.now()

        db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now)

        for(const [ key, record ] of loginFails)
            if(now > record.until)
                loginFails.delete(key)

        for(const [ ip, list ] of registerIpLog)
        {
            const fresh = list.filter((time) => now - time < 60 * 60 * 1000)

            if(fresh.length)
                registerIpLog.set(ip, fresh)
            else
                registerIpLog.delete(ip)
        }
    }
    catch
    {
        // 清理失败不影响正常使用，下次再清
    }
}, 60 * 60 * 1000)

// 有证书就上 HTTPS（同目录 certs/key.pem + certs/cert.pem），没有就退回 HTTP。
// 账户接口本身不挑协议，但前端要用麦克风 / 某些浏览器能力就得是 HTTPS 或 localhost。
const KEY_FILE = path.join(currentDirectory, 'certs', 'key.pem')
const CERT_FILE = path.join(currentDirectory, 'certs', 'cert.pem')

let server

if(fs.existsSync(KEY_FILE) && fs.existsSync(CERT_FILE))
{
    server = https.createServer({
        key: fs.readFileSync(KEY_FILE),
        cert: fs.readFileSync(CERT_FILE)
    }, handleRequest)

    console.log('🔒 已启用 HTTPS（自签证书）')
}
else
{
    server = http.createServer(handleRequest)

    console.log('⚠️  没找到 certs/ 证书，退回 HTTP')
}

server.listen(PORT, HOST, () =>
{
    console.log(`🚀 账户服务已启动：http://${HOST}:${PORT}（接口都在 /api/ 下）`)
})
