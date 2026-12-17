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
//   POST /api/register  { username, password, verifyToken } -> { ok, token, user, progress }（需先过人机验证）
//   POST /api/login     { username, password, verifyToken } -> { ok, token, user, progress }（需先过人机验证）
//   GET  /api/me         Header: Authorization: Bearer t  -> { ok, user, progress }
//   POST /api/logout     Header: Authorization: Bearer t  -> { ok }（删除当前会话）
//   POST /api/account/nickname  { nickname, password }    -> { ok, user }（改名，需当前密码）
//   POST /api/account/password  { currentPassword, newPassword } -> { ok }（改密码并踢掉其他设备）
// 人机验证（HUMAN_VERIFY=off 时整段关闭）：
//   POST /api/verify/challenge { action }                -> { ok, challenge }（发题，答案只在服务端内存）
//   POST /api/verify/answer    { id, answer, behavior }  -> { ok, token, expiresIn }（判分，通过发一次性通行证）
//   GET  /api/ping                                       -> { ok, service }（登录界面的状态灯用）
//   POST /api/progress   Header: Bearer + { progress }    -> { ok }
// 积分（账号就是积分账户，仅登录后可用）：
//   GET  /api/points[?leaderboard=1]     Header: Bearer  -> { ok, user, balance, ledger [, leaderboard] }
//   GET  /api/points/leaderboard         Header: Bearer  -> { ok, players, count, me }
//   POST /api/points/transfer            { to, amount }  -> { ok, amount, balance, peer }
//   POST /api/points/mint                { to?, amount } -> { ok, amount, balance, target, action }（仅管理员；正数加分、负数扣分）
//   GET  /api/accounts?q=                Header: Bearer  -> { ok, accounts }（仅管理员）
//   GET  /api/admin/audit?limit=20       Header: Bearer  -> { ok, items }（仅管理员，加分/授权留痕）
// 造车厂（P1：报价 / 下单 / 工时 / 提车）：
//   POST /api/cars/quote                 { config }    -> { ok, quote, balance }
//   POST /api/cars/orders                { quote_id }  -> { ok, order, balance }
//   GET  /api/cars/orders                Header: Bearer -> { ok, now, orders }
//   POST /api/cars/orders/:id/cancel                    -> { ok, refund, order, balance }
//   POST /api/cars/orders/:id/deliver                   -> { ok, order, car }
//   GET  /api/cars                       Header: Bearer -> { ok, cars }
//   POST /api/cars/:id/tune              Header: Bearer, { paint } -> { ok, price, car, balance }
//   GET  /api/showroom[?model=&sort=]                   -> { ok, now, cars }（公开）
//   POST /api/cars/:id/like              Header: Bearer -> { ok, liked, likeCount, bonus }
// 错误码用名字回给前端（不暴露细节）：username / password / weakPassword / sameAsUsername /
//   registered / notRegistered / wrongPassword / locked / ip / auth / server / captcha

import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createCarFactory, ensureCarTables } from './car-factory.js'
import { createHumanVerify } from '../../shared/human-verify/server.js'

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

// 管理员用户名是公开的，如果谁先注册谁就自动变管理员，等于把加分权限送人。
// 所以首次注册管理员名字必须带上 .env 里的 ADMIN_BOOTSTRAP_KEY；
// 没配这个 key 时直接拒绝注册管理员名（已有管理员账号不受影响，照常登录）。
const ADMIN_BOOTSTRAP_KEY = process.env.ADMIN_BOOTSTRAP_KEY || ''

// —— 人机验证（Human Verify）——
// 登录 / 注册前先过一道人机验证（点选文字 / 滑动拼图 / 工作量证明），通过后拿
// 一次性通行证 verifyToken，提交登录 / 注册时带上，服务端核销后才继续。
//   HUMAN_VERIFY=off                     关闭校验（本地调试 / 自动化测试用）
//   HUMAN_VERIFY_TYPES=click,slider,pow  出题类型（默认 click,slider；pow 是无感工作量证明）
//   HUMAN_VERIFY_TEST_MODE=1             测试模式：答案随题目下发（仅限自动化测试，线上切勿开启）
const HUMAN_VERIFY_REQUIRED = process.env.HUMAN_VERIFY !== 'off'
const HUMAN_VERIFY_TYPES = String(process.env.HUMAN_VERIFY_TYPES || 'click,slider')
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .filter((type) => [ 'click', 'slider', 'pow' ].includes(type))
const humanVerify = createHumanVerify({
    types: HUMAN_VERIFY_TYPES.length ? HUMAN_VERIFY_TYPES : [ 'click', 'slider' ],
    debugAnswers: process.env.HUMAN_VERIFY_TEST_MODE === '1'
})

function secretMatches(provided, expected)
{
    const a = Buffer.from(String(provided))
    const b = Buffer.from(String(expected))

    return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b)
}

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
const SESSION_TTL = 24 * 60 * 60 * 1000   // 登录状态保持 24 小时（前端本来每次进游戏都要重登，短一点更安全）
const MAX_PROGRESS_BYTES = 64 * 1024           // 进度存档大小上限
const MAX_BODY_BYTES = 128 * 1024              // 请求体上限

const USERNAME_MIN = 2                         // 用户名长度
const USERNAME_MAX = 16
const PASSWORD_MIN = 6                         // 密码长度
const PASSWORD_MAX = 128

// 同一个 IP 每小时最多注册几次（包括填错了重试的，只算"格式填对了"的那种）。
// 一是挡批量注册，二是挡"拿注册接口反复试探某个密码有没有人用过"。
// 定得松一点：公司或学校共用出口 IP，同一条网线上可能有好几个人在注册。
const REGISTER_IP_HOURLY_LIMIT = 30
// 同一个用户名连续输错几次密码就暂时锁住（挡在线爆破）
const LOGIN_MAX_FAILS = 5
const LOGIN_FAIL_WINDOW = 15 * 60 * 1000
const LOGIN_LOCK_TIME = 5 * 60 * 1000          // 触发后锁 5 分钟
// 同一个 IP 连续登录失败太多也挡一下：防止换着用户名撞库，把别人的积分偷走
const LOGIN_IP_MAX_FAILS = Math.max(1, Number(process.env.LOGIN_IP_MAX_FAILS) || 20)
const LOGIN_IP_FAIL_WINDOW = 15 * 60 * 1000
const IP_BLACKLIST_TIME = 60 * 60 * 1000       // IP 黑名单 1 小时后自动解除
// 转账节流：给被盗 token 快速清空余额加一道阻力，也避免脚本刷流水
const TRANSFER_MIN_INTERVAL = 1000
const TRANSFER_WINDOW = 10 * 60 * 1000
const TRANSFER_MAX_PER_WINDOW = 20

// 存档放在同目录的 data.db，跟代码分开，删代码不会顺手删掉账号。
// ACCOUNT_DB_FILE 只给测试用，指向临时库，避免污染真实账号数据。
const DB_FILE = process.env.ACCOUNT_DB_FILE
    ? path.resolve(process.env.ACCOUNT_DB_FILE)
    : path.join(currentDirectory, 'data.db')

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

        -- 管理员操作审计：加分、授权等敏感操作留痕，只有管理员能看
        CREATE TABLE IF NOT EXISTS admin_audit (
            id             INTEGER PRIMARY KEY AUTOINCREMENT,
            at             INTEGER NOT NULL,
            actor          TEXT NOT NULL,
            action         TEXT NOT NULL,
            target         TEXT NOT NULL DEFAULT '',
            amount         INTEGER NOT NULL DEFAULT 0,
            balance_after  INTEGER NOT NULL DEFAULT 0,
            ip             TEXT NOT NULL DEFAULT ''
        );

        -- 登录异常 IP 黑名单：只有管理员能看到，到期自动失效
        CREATE TABLE IF NOT EXISTS ip_blacklist (
            ip          TEXT PRIMARY KEY,
            fail_count  INTEGER NOT NULL DEFAULT 0,
            reason      TEXT NOT NULL DEFAULT '',
            created_at  INTEGER NOT NULL,
            until       INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS sessions_username ON sessions (username);
        CREATE INDEX IF NOT EXISTS point_ledger_at ON point_ledger (at);
        CREATE INDEX IF NOT EXISTS wallets_balance ON wallets (balance);
        CREATE INDEX IF NOT EXISTS admin_audit_at ON admin_audit (at);
        CREATE INDEX IF NOT EXISTS ip_blacklist_until ON ip_blacklist (until);
    `)

    addMissingColumns()

    // 造车厂：报价 / 订单 / 车库三张表
    ensureCarTables(db)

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
        logAdminAction('config', 'grant', username, 0, 0, '')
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

// ———— 新版密码哈希 v2 ————
// 比旧版更慢的 scrypt 参数 + 服务器 pepper；哈希串里自带参数，
// 以后要再升级只加版本号即可，老账号登录成功后会自动换成新格式。
const SCRYPT_V2 = { N: 32768, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }

function scryptV2(password, salt)
{
    return new Promise((resolve, reject) =>
    {
        crypto.scrypt(pepper + password, salt, SCRYPT_KEYLEN, SCRYPT_V2, (error, key) =>
        {
            if(error)
                reject(error)
            else
                resolve(key.toString('hex'))
        })
    })
}

async function hashPasswordV2(password, salt)
{
    const key = await scryptV2(password, salt)

    return `v2$${SCRYPT_V2.N}$${SCRYPT_V2.r}$${SCRYPT_V2.p}$${salt}$${key}`
}

// 校验密码：兼容旧格式，并告诉调用方是否需要顺手升级哈希
async function verifyPassword(password, user)
{
    const stored = String((user && user.password_hash) || '')

    if(stored.startsWith('v2$'))
    {
        const parts = stored.split('$')

        if(parts.length !== 6)
            return { ok: false }

        const N = Number(parts[1])
        const r = Number(parts[2])
        const p = Number(parts[3])
        const salt = parts[4]
        const expected = parts[5]

        if(!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p))
            return { ok: false }

        const actual = await new Promise((resolve, reject) =>
        {
            crypto.scrypt(pepper + password, salt, SCRYPT_KEYLEN, { N, r, p, maxmem: SCRYPT_V2.maxmem }, (error, key) =>
            {
                if(error)
                    reject(error)
                else
                    resolve(key.toString('hex'))
            })
        }).catch(() => null)

        return { ok: !!actual && sameHash(actual, expected) }
    }

    // 旧格式：没有 pepper 的 scrypt，密码正确就顺手升级
    const legacy = await hashPassword(password, user.salt)

    return { ok: sameHash(legacy, stored), needsRehash: true }
}

// 旧哈希验证通过后，换成 v2（与登录共用）
async function upgradePasswordIfNeeded(password, key, needsRehash)
{
    if(!needsRehash)
        return

    try
    {
        const newSalt = crypto.randomBytes(16).toString('hex')
        const upgraded = await hashPasswordV2(password, newSalt)
        db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE username = ?')
            .run(upgraded, newSalt, key)
    }
    catch(error)
    {
        console.error('密码哈希升级失败：', error)
    }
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
const PEPPER_FILE = process.env.ACCOUNT_PEPPER_FILE
    ? path.resolve(process.env.ACCOUNT_PEPPER_FILE)
    : path.join(currentDirectory, 'password-pepper.txt')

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

// 同一个用户名连续输错密码就暂时锁住，挡在线爆破。存在内存里，重启就清空。
const loginFails = new Map()

function isLoginLocked(key)
{
    const record = loginFails.get(key)

    if(!record)
        return false

    if(Date.now() > record.until)
    {
        loginFails.delete(key)
        return false
    }

    return record.count >= LOGIN_MAX_FAILS
}

function recordLoginFail(key)
{
    const now = Date.now()
    const record = loginFails.get(key)

    if(!record || now > record.until)
    {
        loginFails.set(key, { count: 1, until: now + LOGIN_FAIL_WINDOW })
    }
    else
    {
        record.count++

        // 达到阈值后从"统计窗口"切换成固定 5 分钟锁定
        if(record.count >= LOGIN_MAX_FAILS)
            record.until = now + LOGIN_LOCK_TIME
    }
}

// 取真实客户端 IP：服务在 nginx 后面时 socket 都是 127.0.0.1，
// 只有本机代理给的 X-Forwarded-For 才可信；直连时一律用 socket 地址，防止伪造。
function clientIp(request)
{
    const socketIp = request.socket.remoteAddress || 'unknown'
    const isLoopback = socketIp === '127.0.0.1' || socketIp === '::1' || socketIp === '::ffff:127.0.0.1'

    if(isLoopback)
    {
        // nginx 用 $remote_addr 覆盖写入 X-Real-IP，不能被客户端伪造
        const realIp = String(request.headers['x-real-ip'] || '').trim()

        if(realIp)
            return realIp

        // 没有 X-Real-IP 时取 X-Forwarded-For 的最后一段（最后一跳是可信代理加的）
        const forwarded = String(request.headers['x-forwarded-for'] || '')
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)

        if(forwarded.length > 0)
            return forwarded[forwarded.length - 1]
    }

    return socketIp
}

// 同一个 IP 的登录失败时间戳，只记失败、不记成功
const loginIpFails = new Map()

function recentLoginIpFails(ip)
{
    const now = Date.now()
    const list = (loginIpFails.get(ip) || []).filter((time) => now - time < LOGIN_IP_FAIL_WINDOW)

    if(list.length)
        loginIpFails.set(ip, list)
    else
        loginIpFails.delete(ip)

    return list
}

function isLoginIpThrottled(ip)
{
    return isIpBlacklisted(ip) || recentLoginIpFails(ip).length >= LOGIN_IP_MAX_FAILS
}

function recordLoginIpFail(ip)
{
    const list = recentLoginIpFails(ip)
    list.push(Date.now())
    loginIpFails.set(ip, list)

    // 同一 IP 反复失败：写进黑名单，管理员能在积分面板里看到并手动解封
    if(list.length >= LOGIN_IP_MAX_FAILS && !isIpBlacklisted(ip))
        blacklistIp(ip, list.length)
}

// ———— IP 黑名单（持久化，重启不丢）————

function isIpBlacklisted(ip)
{
    if(!db)
        return false

    const row = db.prepare('SELECT until FROM ip_blacklist WHERE ip = ?').get(ip)

    if(!row)
        return false

    if(Date.now() > row.until)
    {
        db.prepare('DELETE FROM ip_blacklist WHERE ip = ?').run(ip)
        return false
    }

    return true
}

function blacklistIp(ip, failCount)
{
    const now = Date.now()

    try
    {
        db.prepare(`
            INSERT INTO ip_blacklist (ip, fail_count, reason, created_at, until)
            VALUES (?, ?, 'loginFailures', ?, ?)
            ON CONFLICT(ip) DO UPDATE SET
                fail_count = excluded.fail_count,
                created_at = excluded.created_at,
                until = excluded.until
        `).run(ip, failCount, now, now + IP_BLACKLIST_TIME)

        console.warn(`🚫 登录异常 IP 已拉黑：${ip}（${failCount} 次失败）`)
    }
    catch(error)
    {
        console.error('IP 黑名单写入失败：', error)
    }
}

// 每个账号最近的转账时间（成功才记），防止 token 被盗后瞬间清空余额
const transferLog = new Map()

function recentTransfers(username)
{
    const now = Date.now()
    const list = (transferLog.get(username) || []).filter((time) => now - time < TRANSFER_WINDOW)

    if(list.length)
        transferLog.set(username, list)
    else
        transferLog.delete(username)

    return list
}

function allowTransferFrom(username)
{
    const list = recentTransfers(username)

    if(list.length >= TRANSFER_MAX_PER_WINDOW)
        return false

    const last = list[list.length - 1]

    return !last || Date.now() - last >= TRANSFER_MIN_INTERVAL
}

function recordTransferFrom(username)
{
    const list = recentTransfers(username)
    list.push(Date.now())
    transferLog.set(username, list)
}

// 管理员操作审计：写不进去也不能影响正常业务，所以单独兜底
function logAdminAction(actor, action, target, amount, balanceAfter, ip)
{
    try
    {
        db.prepare(`
            INSERT INTO admin_audit (at, actor, action, target, amount, balance_after, ip)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(Date.now(), actor, action, String(target || ''), Number(amount) || 0, Number(balanceAfter) || 0, String(ip || ''))
    }
    catch(error)
    {
        console.error('审计写入失败：', error)
    }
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

// —— 人机验证：发题 / 交卷 ——
// 发题：按 action（login / register）出题，答案只在服务端内存里。
async function apiVerifyChallenge(request, response)
{
    if(!HUMAN_VERIFY_REQUIRED)
        return sendJson(response, 200, { ok: true, disabled: true })

    const body = await readJsonBody(request)
    const action = String((body && body.action) || '').trim().slice(0, 32)
    const result = humanVerify.issueChallenge({ action, ip: clientIp(request) })

    if(!result.ok)
        return sendJson(response, 429, { error: result.error || 'rate' })

    sendJson(response, 200, { ok: true, challenge: result.challenge })
}

// 交卷：对了发一次性通行证（绑 action + IP + 有效期），错了扣次数
async function apiVerifyAnswer(request, response)
{
    if(!HUMAN_VERIFY_REQUIRED)
        return sendJson(response, 200, { ok: true, disabled: true })

    const body = await readJsonBody(request)
    const result = humanVerify.verifyAnswer({
        id: body && body.id,
        ip: clientIp(request),
        answer: body && body.answer,
        behavior: body && body.behavior
    })

    if(result.ok)
        return sendJson(response, 200, { ok: true, token: result.token, expiresIn: result.expiresIn })

    if(result.error === 'expired')
        return sendJson(response, 410, { ok: false, error: 'expired' })

    sendJson(response, 400, {
        ok: false,
        error: 'failed',
        attemptsLeft: result.attemptsLeft
    })
}

async function apiRegister(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const ip = clientIp(request)

    if(!allowRegisterFromIp(ip))
        return sendJson(response, 429, { error: 'ip' })

    const body = await readJsonBody(request)
    const username = cleanUsername(body && body.username)
    const password = cleanPassword(body && body.password)

    if(!username)
        return sendJson(response, 400, { error: 'username' })

    if(!password)
        return sendJson(response, 400, { error: 'password' })

    // 人机验证：先核对一次性通行证（只核对不核销，等下面业务校验都过了再核销）
    const verifyPass = HUMAN_VERIFY_REQUIRED
        ? humanVerify.peekPass(body && body.verifyToken, { action: 'register', ip })
        : { ok: true, record: null }

    if(!verifyPass.ok)
        return sendJson(response, 403, { error: 'captcha' })

    // 格式都对上了才算一次"真的在注册"，从这里开始才计数
    recordRegisterFromIp(ip)

    // 密码不能和用户名一样、也不能一眼就能猜到
    const weak = checkPasswordRules(username, password)

    if(weak)
        return sendJson(response, 400, { error: weak })

    const key = usernameKey(username)

    if(db.prepare('SELECT username FROM users WHERE username = ?').get(key))
        return sendJson(response, 409, { error: 'registered' })

    // 管理员名字不能靠"先到先得"抢注：必须带上服务器配置的引导密钥
    if(ADMIN_USERNAMES.has(key))
    {
        const adminKey = String((body && body.adminKey) || '')

        if(!ADMIN_BOOTSTRAP_KEY || !secretMatches(adminKey, ADMIN_BOOTSTRAP_KEY))
            return sendJson(response, 403, { error: 'forbidden' })
    }

    // 业务校验都过了：核销通行证，一票只能用一次
    if(verifyPass.record && !humanVerify.consumePass(verifyPass.record))
        return sendJson(response, 403, { error: 'captcha' })

    const print = passwordPrint(password)

    const salt = crypto.randomBytes(16).toString('hex')
    const passwordHash = await hashPasswordV2(password, salt)
    const role = ADMIN_USERNAMES.has(key) ? 'admin' : 'player'

    try
    {
        db.prepare(`
            INSERT INTO users (username, display, password_hash, salt, password_print, role, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(key, username, passwordHash, salt, print, role, Date.now())

        // 账号就是积分账户：新账号 0 分起步
        ensureWallet(key)

        // 用引导密钥开通的管理员账号，留一条审计
        if(role === 'admin')
            logAdminAction('bootstrap', 'grant', key, 0, 0, clientIp(request))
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

    if(!username)
        return sendJson(response, 400, { error: 'username' })

    if(!password)
        return sendJson(response, 400, { error: 'password' })

    const key = usernameKey(username)

    if(isLoginLocked(key))
        return sendJson(response, 429, { error: 'locked' })

    const ip = clientIp(request)

    if(isLoginIpThrottled(ip))
        return sendJson(response, 429, { error: 'ip' })

    // 人机验证：通行证绑定 login 动作 + IP；核对后立刻核销，
    // 密码错了也得重新过验证，挡撞库也挡刷密码
    if(HUMAN_VERIFY_REQUIRED)
    {
        const verifyPass = humanVerify.peekPass(body && body.verifyToken, { action: 'login', ip })

        if(!verifyPass.ok || !humanVerify.consumePass(verifyPass.record))
            return sendJson(response, 403, { error: 'captcha' })
    }

    const user = db.prepare('SELECT username, display, password_hash, salt, role FROM users WHERE username = ?').get(key)

    // 统一提示：不告诉对方"账号不存在"还是"密码错"，避免被枚举账号。
    // 账号不存在时也做一次等价耗时的哈希，响应时间上看不出差别。
    if(!user)
    {
        await scryptV2(password, 'missing-account-dummy-salt').catch(() => null)
        recordLoginIpFail(ip)
        return sendJson(response, 401, { error: 'authFailed' })
    }

    const verified = await verifyPassword(password, user)

    if(!verified.ok)
    {
        // 管理员账号被撞库是高风险信号，单独留痕
        if(user.role === 'admin' || ADMIN_USERNAMES.has(key))
            logAdminAction(key, 'loginFail', '', 0, 0, ip)

        recordLoginFail(key)
        recordLoginIpFail(ip)
        return sendJson(response, 401, { error: 'authFailed' })
    }

    // 旧格式哈希：登录成功后顺手升级成更强的 v2
    await upgradePasswordIfNeeded(password, key, verified.needsRehash)

    loginFails.delete(key)

    const token = createSession(key)
    const role = syncRole(key, user.role)

    ensureWallet(key)

    // 管理员每次登录都记一条，方便发现异常时间 / 异常 IP
    if(role === 'admin')
        logAdminAction(key, 'login', '', 0, 0, ip)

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

// POST /api/account/nickname：修改显示名，必须输入当前密码
async function apiChangeNickname(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    const ip = clientIp(request)

    if(isLoginLocked(account.username))
        return sendJson(response, 429, { error: 'locked' })

    if(isLoginIpThrottled(ip))
        return sendJson(response, 429, { error: 'ip' })

    const body = await readJsonBody(request)
    const nickname = cleanUsername(body && body.nickname)
    const password = String((body && body.password) || '')

    if(!nickname)
        return sendJson(response, 400, { error: 'nickname' })

    if(!password)
        return sendJson(response, 400, { error: 'password' })

    const user = db.prepare('SELECT username, display, password_hash, salt, role FROM users WHERE username = ?').get(account.username)

    if(!user)
        return sendJson(response, 401, { error: 'auth' })

    const verified = await verifyPassword(password, user)

    if(!verified.ok)
    {
        recordLoginFail(account.username)
        recordLoginIpFail(ip)
        return sendJson(response, 401, { error: 'wrongPassword' })
    }

    await upgradePasswordIfNeeded(password, account.username, verified.needsRehash)

    // 不能改成别人的登录名或显示名，避免冒充
    const conflict = db.prepare(`
        SELECT username FROM users
        WHERE username != ? AND (username = ? OR lower(display) = ?)
    `).get(account.username, usernameKey(nickname), nickname.toLowerCase())

    if(conflict)
        return sendJson(response, 409, { error: 'nicknameTaken' })

    db.prepare('UPDATE users SET display = ? WHERE username = ?').run(nickname, account.username)

    sendJson(response, 200, {
        ok: true,
        user: { username: account.username, nickname, role: account.role },
    })
}

// POST /api/account/password：修改密码，必须输入当前密码；所有设备保持在线
async function apiChangePassword(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    const ip = clientIp(request)

    if(isLoginLocked(account.username))
        return sendJson(response, 429, { error: 'locked' })

    if(isLoginIpThrottled(ip))
        return sendJson(response, 429, { error: 'ip' })

    const body = await readJsonBody(request)
    const currentPassword = String((body && body.currentPassword) || '')
    const newPassword = cleanPassword(body && body.newPassword)

    if(!currentPassword)
        return sendJson(response, 400, { error: 'password' })

    if(!newPassword)
        return sendJson(response, 400, { error: 'password' })

    const user = db.prepare('SELECT username, display, password_hash, salt, role FROM users WHERE username = ?').get(account.username)

    if(!user)
        return sendJson(response, 401, { error: 'auth' })

    const verified = await verifyPassword(currentPassword, user)

    if(!verified.ok)
    {
        recordLoginFail(account.username)
        recordLoginIpFail(ip)
        return sendJson(response, 401, { error: 'wrongPassword' })
    }

    const weak = checkPasswordRules(account.username, newPassword)

    if(weak)
        return sendJson(response, 400, { error: weak })

    if(newPassword === currentPassword)
        return sendJson(response, 400, { error: 'samePassword' })

    const salt = crypto.randomBytes(16).toString('hex')
    const passwordHash = await hashPasswordV2(newPassword, salt)

    db.prepare('UPDATE users SET password_hash = ?, salt = ? WHERE username = ?')
        .run(passwordHash, salt, account.username)

    loginFails.delete(account.username)

    if(account.role === 'admin')
        logAdminAction(account.username, 'password', '', 0, 0, ip)

    sendJson(response, 200, { ok: true })
}

// POST /api/logout：把这枚 token 从服务器删掉。
// 就算 token 已经被别人复制走，退出登录后它也不能再用了。
async function apiLogout(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const header = request.headers['authorization'] || ''
    const match = /^Bearer\s+(.+)$/i.exec(header)

    if(match && match[1])
    {
        const account = getAccountFromRequest(request)

        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(match[1].trim()))

        if(account && account.role === 'admin')
            logAdminAction(account.username, 'logout', '', 0, 0, clientIp(request))
    }

    sendJson(response, 200, { ok: true })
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

    const row = db.prepare('SELECT username, display, role FROM users WHERE username = ?')
        .get(usernameKey(username))

    return row ? { username: row.username, name: row.display, role: row.role || 'player' } : null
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

function readLeaderboard(limit = 50)
{
    return db.prepare(`
        SELECT u.username, u.display, u.role AS role, w.balance
        FROM users u JOIN wallets w ON w.username = u.username
        ORDER BY w.balance DESC, u.created_at ASC
        LIMIT ?
    `).all(limit).map((row, index) => ({
        rank: index + 1,
        username: row.username,
        name: row.display,
        role: row.role || 'player',
        balance: Math.max(0, row.balance),
    }))
}

// 自己的名次与总人数：不依赖前 N 名列表，100 名开外也能显示正确排名
function readRank(username, balance)
{
    // 与 readLeaderboard 的排序保持一致：余额高的在前，同分按注册时间早的在前
    const total = db.prepare(`
        SELECT COUNT(*) AS count
        FROM users u JOIN wallets w ON w.username = u.username
    `).get()

    const above = db.prepare(`
        SELECT COUNT(*) AS count
        FROM users u JOIN wallets w ON w.username = u.username
        WHERE w.balance > ?
           OR (w.balance = ? AND u.created_at < (SELECT created_at FROM users WHERE username = ?))
    `).get(balance, balance, username)

    return {
        rank: Number(above ? above.count : 0) + 1,
        count: Number(total ? total.count : 0),
    }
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
// ?leaderboard=1 时把总榜一起带回来，客户端轮询只发一个请求就够
async function apiPoints(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    let params

    try
    {
        params = new URL(request.url, 'http://localhost').searchParams
    }
    catch
    {
        params = new URLSearchParams()
    }

    // brief：面板关着时的轻量轮询，只回余额 + 自己的名次，不拉流水和总榜
    const brief = params.get('brief') === '1'
    const withLeaderboard = params.get('leaderboard') === '1'
    const balance = getBalance(account.username)
    const payload = {
        ok: true,
        user: account,
        balance,
    }

    if(brief)
    {
        const rank = readRank(account.username, balance)

        payload.rank = rank.rank
        payload.count = rank.count
    }
    else
    {
        payload.ledger = readLedger()

        if(withLeaderboard)
        {
            const players = readLeaderboard()
            const rank = readRank(account.username, balance)
            const me = players.find((player) => player.username === account.username) || {
                rank: rank.rank,
                username: account.username,
                name: account.nickname || account.username,
                role: account.role || 'player',
                balance,
            }

            payload.leaderboard = {
                players,
                count: rank.count,
                me,
            }
        }
    }

    sendJson(response, 200, payload)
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
    const balance = getBalance(account.username)
    const rank = readRank(account.username, balance)
    const mine = players.find((player) => player.username === account.username) || {
        rank: rank.rank,
        username: account.username,
        name: account.nickname || account.username,
        balance,
    }

    sendJson(response, 200, {
        ok: true,
        players,
        count: rank.count,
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
    {
        logAdminAction(account.username, 'denied', '/api/accounts', 0, 0, clientIp(request))
        return sendJson(response, 403, { error: 'forbidden' })
    }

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

// GET /api/admin/audit?limit=20：管理员操作审计（加分、授权等），仅管理员可见
async function apiAdminAudit(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
    {
        logAdminAction(account.username, 'denied', '/api/admin/audit', 0, 0, clientIp(request))
        return sendJson(response, 403, { error: 'forbidden' })
    }

    let limit = 20

    try
    {
        const value = Number(new URL(request.url, 'http://localhost').searchParams.get('limit'))

        if(Number.isFinite(value) && value > 0)
            limit = Math.min(100, Math.round(value))
    }
    catch
    {
        limit = 20
    }

    const items = db.prepare(`
        SELECT id, at, actor, action, target, amount, balance_after AS balanceAfter, ip
        FROM admin_audit
        ORDER BY id DESC
        LIMIT ?
    `).all(limit)

    sendJson(response, 200, { ok: true, items })
}

// GET /api/admin/blacklist：登录异常 IP 名单（仅管理员可见，过期自动清理）
async function apiAdminBlacklist(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
    {
        logAdminAction(account.username, 'denied', '/api/admin/blacklist', 0, 0, clientIp(request))
        return sendJson(response, 403, { error: 'forbidden' })
    }

    const now = Date.now()
    db.prepare('DELETE FROM ip_blacklist WHERE until <= ?').run(now)

    const items = db.prepare(`
        SELECT ip, fail_count AS failCount, reason, created_at AS createdAt, until
        FROM ip_blacklist
        ORDER BY created_at DESC
        LIMIT 50
    `).all()

    sendJson(response, 200, { ok: true, items })
}

// POST /api/admin/blacklist/remove：管理员手动解封某个 IP
async function apiAdminUnblock(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
    {
        logAdminAction(account.username, 'denied', '/api/admin/blacklist/remove', 0, 0, clientIp(request))
        return sendJson(response, 403, { error: 'forbidden' })
    }

    const body = await readJsonBody(request)
    const ip = String((body && body.ip) || '').trim()

    if(!ip || ip.length > 64)
        return sendJson(response, 400, { error: 'ip' })

    const removed = db.prepare('DELETE FROM ip_blacklist WHERE ip = ?').run(ip).changes

    if(removed)
        logAdminAction(account.username, 'unblock', ip, 0, 0, clientIp(request))

    sendJson(response, 200, { ok: true, removed })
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

            // 节流：正常玩家不会一秒转好几次，脚本盗号会。
            // 放在余额检查之后，失败请求依旧回报真实原因，不会被限流掩盖。
            if(!allowTransferFrom(account.username))
                return { error: 'rate' }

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

    if(result.error === 'rate')
        return sendJson(response, 429, { error: 'rate' })

    recordTransferFrom(account.username)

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

// POST /api/points/mint：管理员给任意用户名加分或扣分（不填 to 就是给自己；amount 为负数表示扣分）
async function apiPointsMint(request, response)
{
    if(!db)
        return sendJson(response, 503, { error: 'server' })

    const account = requireAccount(request, response)

    if(!account)
        return

    if(account.role !== 'admin')
    {
        logAdminAction(account.username, 'denied', '/api/points/mint', 0, 0, clientIp(request))
        return sendJson(response, 403, { error: 'forbidden' })
    }

    const body = await readJsonBody(request)
    const rawTarget = String((body && body.to) || '').trim()
    const target = !rawTarget || rawTarget === 'self'
        ? { username: account.username, name: account.nickname }
        : resolveAccount(rawTarget)
    const amount = Math.round(Number(body && body.amount))

    if(!target)
        return sendJson(response, 404, { error: 'notRegistered' })

    // 管理员加分 / 扣分：正数为加，负数为扣；绝对值不设上限（受 JS 安全整数限制）
    if(!Number.isSafeInteger(amount))
        return sendJson(response, 400, { error: 'amount' })

    // 0 分：只确认操作，不改余额也不写流水
    if(amount === 0)
    {
        ensureWallet(target.username)
        const wallet = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(target.username)
        const balance = Math.max(0, wallet ? wallet.balance : 0)

        return sendJson(response, 200, {
            ok: true,
            amount,
            balance,
            target,
            self: target.username === account.username,
            action: 'mint',
        })
    }

    const isDeduct = amount < 0
    const absAmount = Math.abs(amount)
    let balance
    const ip = clientIp(request)

    try
    {
        balance = withTransaction(() =>
        {
            ensureWallet(target.username)

            const receiver = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(target.username)
            const current = Math.max(0, receiver ? receiver.balance : 0)
            const next = isDeduct ? current - absAmount : current + absAmount

            // 不允许扣成负数
            if(next < 0)
            {
                const error = new Error('insufficient')
                error.code = 'insufficient'
                throw error
            }

            const now = Date.now()

            db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                .run(next, now, target.username)
            db.prepare(`
                INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                VALUES (?, ?, ?, ?, ?, ?)
            `).run(now, isDeduct ? 'deduct' : 'mint', account.username, target.username, absAmount, next)
            db.prepare(`
                INSERT INTO admin_audit (at, actor, action, target, amount, balance_after, ip)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(now, account.username, isDeduct ? 'deduct' : 'mint', target.username, absAmount, next, ip)

            return next
        })
    }
    catch(error)
    {
        if(error && error.code === 'insufficient')
            return sendJson(response, 400, { error: 'insufficient' })

        console.error('加分失败：', error)
        return sendJson(response, 500, { error: 'server' })
    }

    notifyMultiplayer([ target.username ])

    console.log(`✨ [admin] ${account.nickname} → ${target.name} ${isDeduct ? '-' : '+'}${absAmount}（余额 ${balance}）`)

    sendJson(response, 200, {
        ok: true,
        amount: absAmount,
        action: isDeduct ? 'deduct' : 'mint',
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
    const ip = clientIp(request)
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

// 造车厂接口：数据库与积分工具由这里注入，余额仍然只有账号服务能改
const carFactory = createCarFactory({
    getDb: () => db,
    sendJson,
    requireAccount,
    withTransaction,
    ensureWallet,
    getBalance,
    notifyMultiplayer,
    readJsonBody,
    getAccountFromRequest,
})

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

    // 人机验证：发题 / 交卷（登录、注册前先过这道）
    if(request.method === 'POST' && pathname === '/api/verify/challenge')
        return route(apiVerifyChallenge)(request, response)

    if(request.method === 'POST' && pathname === '/api/verify/answer')
        return route(apiVerifyAnswer)(request, response)

    if(request.method === 'POST' && pathname === '/api/register')
        return route(apiRegister)(request, response)

    if(request.method === 'POST' && pathname === '/api/login')
        return route(apiLogin)(request, response)

    if(request.method === 'POST' && pathname === '/api/progress')
        return route(apiSaveProgress)(request, response)

    if(request.method === 'POST' && pathname === '/api/logout')
        return route(apiLogout)(request, response)

    // 账号资料：改名 / 改密码（都要验证当前密码）
    if(request.method === 'POST' && pathname === '/api/account/nickname')
        return route(apiChangeNickname)(request, response)

    if(request.method === 'POST' && pathname === '/api/account/password')
        return route(apiChangePassword)(request, response)

    if(request.method === 'GET' && pathname === '/api/me')
        return route(apiMe)(request, response)

    // 管理员操作审计
    if(request.method === 'GET' && pathname === '/api/admin/audit')
        return route(apiAdminAudit)(request, response)

    // 登录异常 IP 黑名单（仅管理员）
    if(request.method === 'GET' && pathname === '/api/admin/blacklist')
        return route(apiAdminBlacklist)(request, response)

    if(request.method === 'POST' && pathname === '/api/admin/blacklist/remove')
        return route(apiAdminUnblock)(request, response)

    // 积分：账号就是积分账户，余额与流水都存在这个库里
    if(request.method === 'GET' && pathname === '/api/points')
        return route(apiPoints)(request, response)

    if(request.method === 'GET' && pathname === '/api/points/leaderboard')
        return route(apiPointsLeaderboard)(request, response)

    if(request.method === 'POST' && pathname === '/api/points/transfer')
        return route(apiPointsTransfer)(request, response)

    if(request.method === 'POST' && pathname === '/api/points/mint')
        return route(apiPointsMint)(request, response)

    if(request.method === 'GET' && pathname === '/api/accounts')
        return route(apiAccounts)(request, response)

    // 造车厂：报价 → 下单 → 订单（倒计时）→ 提车 / 取消
    if(request.method === 'POST' && pathname === '/api/cars/quote')
        return route(carFactory.quote)(request, response)

    if(request.method === 'POST' && pathname === '/api/cars/orders')
        return route(carFactory.createOrder)(request, response)

    if(request.method === 'GET' && pathname === '/api/cars/orders')
        return route(carFactory.listOrders)(request, response)

    if(request.method === 'GET' && pathname === '/api/cars')
        return route(carFactory.listCars)(request, response)

    // 展厅：公开列表（带 token 时返回 likedByMe / mine）
    if(request.method === 'GET' && pathname === '/api/showroom')
        return route(carFactory.showroom)(request, response)

    const carOrderAction = /^\/api\/cars\/orders\/([A-Za-z0-9-]+)\/(cancel|deliver)$/.exec(pathname)

    if(request.method === 'POST' && carOrderAction)
    {
        const handler = carOrderAction[2] === 'cancel' ? carFactory.cancelOrder : carFactory.deliverOrder

        return route((req, res) => handler(req, res, carOrderAction[1]))(request, response)
    }

    const carLikeAction = /^\/api\/cars\/([A-Za-z0-9-]+)\/like$/.exec(pathname)

    if(request.method === 'POST' && carLikeAction)
        return route((req, res) => carFactory.toggleLike(req, res, carLikeAction[1]))(request, response)

    const carTuneAction = /^\/api\/cars\/([A-Za-z0-9-]+)\/tune$/.exec(pathname)

    if(request.method === 'POST' && carTuneAction)
        return route((req, res) => carFactory.tuneCar(req, res, carTuneAction[1]))(request, response)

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

        for(const [ ip, list ] of loginIpFails)
        {
            const fresh = list.filter((time) => now - time < LOGIN_IP_FAIL_WINDOW)

            if(fresh.length)
                loginIpFails.set(ip, fresh)
            else
                loginIpFails.delete(ip)
        }

        for(const [ username, list ] of transferLog)
        {
            const fresh = list.filter((time) => now - time < TRANSFER_WINDOW)

            if(fresh.length)
                transferLog.set(username, fresh)
            else
                transferLog.delete(username)
        }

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
