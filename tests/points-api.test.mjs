// 积分接口集成测试（Node 内置 test runner，无额外依赖）
//
// 覆盖这一轮积分优化的关键行为：
//   - brief 轻量响应只带余额 + 名次，不拉流水和总榜
//   - 全量响应只回前 50 名，但 count / me.rank 仍是全量口径
//   - 同分按注册时间排序，100 名开外也能拿到正确排名
//   - 转账 / 管理员加分的余额、流水与权限
//
// 运行：npm run test:points
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER = path.join(ROOT, 'account-login', 'server', 'account-server.js')
const PASSWORD = 'Test123456!'
const ADMIN_KEY = 'test-admin-key'

async function waitForPing(base, child, stderr)
{
    for(let i = 0; i < 100; i++)
    {
        if(child.exitCode !== null)
            throw new Error(`账号服务提前退出：${stderr()}`)

        try
        {
            const response = await fetch(`${base}/api/ping`)

            if(response.ok)
                return
        }
        catch
        {
            // 还没起来
        }

        await new Promise((resolve) => setTimeout(resolve, 100))
    }

    throw new Error(`账号服务启动超时：${stderr()}`)
}

async function startServer()
{
    const tempDir = await mkdtemp(path.join(tmpdir(), 'folio-points-test-'))
    const port = 39000 + Math.floor(Math.random() * 2000)
    const base = `http://127.0.0.1:${port}`
    let stderr = ''

    const child = spawn(process.execPath, [ SERVER ], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: '127.0.0.1',
            ACCOUNT_DB_FILE: path.join(tempDir, 'data.db'),
            ACCOUNT_PEPPER_FILE: path.join(tempDir, 'pepper.txt'),
            ADMIN_USERNAMES: 'admin',
            ADMIN_BOOTSTRAP_KEY: ADMIN_KEY,
            LOGIN_IP_MAX_FAILS: '30',
            MULTIPLAYER_INTERNAL_SECRET: 'test-secret',
            MULTIPLAYER_INTERNAL_URL: 'http://127.0.0.1:1',
            // 这些测试直接调登录 / 注册，不走人机验证（人机验证有单独的集成测试）
            HUMAN_VERIFY: 'off',
        },
        stdio: [ 'ignore', 'pipe', 'pipe' ],
    })

    child.stdout.resume()
    child.stderr.on('data', (chunk) =>
    {
        stderr += chunk
    })

    await waitForPing(base, child, () => stderr)

    return {
        base,
        child,
        tempDir,
        dbFile: path.join(tempDir, 'data.db'),
        stderr: () => stderr,
    }
}

async function stopServer(server)
{
    if(server.child.exitCode === null)
    {
        server.child.kill()

        await new Promise((resolve) =>
        {
            const timer = setTimeout(resolve, 3000)

            server.child.once('exit', () =>
            {
                clearTimeout(timer)
                resolve()
            })
        })
    }

    await rm(server.tempDir, { recursive: true, force: true })
}

async function api(base, pathname, options = {})
{
    const headers = {}

    if(options.token)
        headers.Authorization = `Bearer ${options.token}`

    if(options.body)
        headers['Content-Type'] = 'application/json'

    const response = await fetch(`${base}${pathname}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
    })

    let data = null

    try
    {
        data = await response.json()
    }
    catch
    {
        // 非 JSON 响应
    }

    return { status: response.status, data }
}

async function register(base, username, adminKey)
{
    const body = { username, password: PASSWORD }

    if(adminKey)
        body.adminKey = adminKey

    const result = await api(base, '/api/register', {
        method: 'POST',
        body,
    })

    assert.equal(result.status, 200, `注册 ${username} 失败：${JSON.stringify(result.data)}`)

    return result.data
}

test('积分接口：轻量轮询、排名与转账', async (t) =>
{
    const server = await startServer()
    t.after(() => stopServer(server))

    const alice = await register(server.base, 'alice')
    const bob = await register(server.base, 'bob')
    const admin = await register(server.base, 'admin', ADMIN_KEY)
    const tokens = { alice: alice.token, bob: bob.token, admin: admin.token }

    await t.test('brief 只返回余额和名次，不返回流水/总榜', async () =>
    {
        const result = await api(server.base, '/api/points?brief=1', { token: tokens.alice })

        assert.equal(result.status, 200)
        assert.equal(result.data.balance, 0)
        assert.equal(result.data.rank, 1)
        assert.equal(result.data.count, 3)
        assert.equal(result.data.ledger, undefined)
        assert.equal(result.data.leaderboard, undefined)
    })

    await t.test('未登录访问积分接口返回 auth', async () =>
    {
        const result = await api(server.base, '/api/points?brief=1')

        assert.equal(result.status, 401)
        assert.equal(result.data.error, 'auth')
    })

    await t.test('管理员加分：自己能加，普通玩家被拒绝', async () =>
    {
        const minted = await api(server.base, '/api/points/mint', {
            token: tokens.admin,
            method: 'POST',
            body: { to: 'alice', amount: 1000 },
        })

        assert.equal(minted.status, 200)
        assert.equal(minted.data.balance, 1000)

        const denied = await api(server.base, '/api/points/mint', {
            token: tokens.alice,
            method: 'POST',
            body: { amount: 100 },
        })

        assert.equal(denied.status, 403)
        assert.equal(denied.data.error, 'forbidden')
    })

    await t.test('全量响应：前 50 名、正确 count 与 me.rank', async () =>
    {
        const result = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        assert.equal(result.status, 200)
        assert.equal(result.data.ledger.length, 1)
        assert.equal(result.data.ledger[0].kind, 'mint')
        assert.equal(result.data.leaderboard.players.length, 3)
        assert.equal(result.data.leaderboard.count, 3)
        assert.equal(result.data.leaderboard.players[0].username, 'alice')
        assert.equal(result.data.leaderboard.me.rank, 1)
    })

    await t.test('转账：扣减、到账、流水与同分排序', async () =>
    {
        const transfer = await api(server.base, '/api/points/transfer', {
            token: tokens.alice,
            method: 'POST',
            body: { to: 'bob', amount: 200 },
        })

        assert.equal(transfer.status, 200)
        assert.equal(transfer.data.balance, 800)
        assert.equal(transfer.data.targetBalance, 200)
        assert.equal(transfer.data.peer.username, 'bob')

        const aliceState = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })
        assert.equal(aliceState.data.balance, 800)
        assert.equal(aliceState.data.ledger.length, 2)
        assert.equal(aliceState.data.ledger[0].kind, 'transfer')
        assert.equal(aliceState.data.ledger[0].from.username, 'alice')
        assert.equal(aliceState.data.ledger[0].to.username, 'bob')
        assert.equal(aliceState.data.ledger[0].amount, 200)

        const bobBrief = await api(server.base, '/api/points?brief=1', { token: tokens.bob })
        assert.equal(bobBrief.data.balance, 200)
        assert.equal(bobBrief.data.rank, 2)

        // 同分（0 分）按注册时间：bob 早于 admin
        const adminBrief = await api(server.base, '/api/points?brief=1', { token: tokens.admin })
        assert.equal(adminBrief.data.rank, 3)
    })

    await t.test('转账错误：转自己、余额不足、目标不存在、金额非法', async () =>
    {
        const cases = [
            { body: { to: 'alice', amount: 10 }, status: 400, error: 'self' },
            { body: { to: 'bob', amount: 999999 }, status: 400, error: 'balance' },
            { body: { to: 'nobody', amount: 10 }, status: 404, error: 'notRegistered' },
            { body: { to: 'bob', amount: 0 }, status: 400, error: 'amount' },
        ]

        for(const item of cases)
        {
            const result = await api(server.base, '/api/points/transfer', {
                token: tokens.alice,
                method: 'POST',
                body: item.body,
            })

            assert.equal(result.status, item.status, JSON.stringify(item.body))
            assert.equal(result.data.error, item.error, JSON.stringify(item.body))
        }
    })

    await t.test('100 名开外：全量只回 50 人，但 me.rank 与 count 正确', async () =>
    {
        // 直接往临时库里塞 55 个高分账号，避免走 55 次注册的密码哈希
        const database = new DatabaseSync(server.dbFile)
        const insertUser = database.prepare(`
            INSERT INTO users (username, display, password_hash, salt, password_print, role, created_at)
            VALUES (?, ?, 'x', 'x', NULL, 'player', ?)
        `)
        const insertWallet = database.prepare(`
            INSERT INTO wallets (username, balance, updated_at) VALUES (?, ?, ?)
        `)
        const now = Date.now()

        database.exec('BEGIN')

        try
        {
            for(let i = 0; i < 55; i++)
            {
                const username = `filler${String(i).padStart(2, '0')}`
                insertUser.run(username, username, now + i)
                insertWallet.run(username, 10000 + i, now + i)
            }

            database.exec('COMMIT')
        }
        catch(error)
        {
            database.exec('ROLLBACK')
            throw error
        }
        finally
        {
            database.close()
        }

        const full = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        assert.equal(full.status, 200)
        assert.equal(full.data.leaderboard.players.length, 50)
        assert.equal(full.data.leaderboard.count, 58)
        assert.equal(full.data.leaderboard.me.rank, 56)

        const brief = await api(server.base, '/api/points?brief=1', { token: tokens.alice })
        assert.equal(brief.data.rank, 56)
        assert.equal(brief.data.count, 58)
    })
})

test('积分防护：管理员名抢注、退出登录、转账节流与登录限流', async (t) =>
{
    const server = await startServer()
    t.after(() => stopServer(server))

    let adminToken = ''

    await t.test('管理员用户名不能靠注册抢注', async () =>
    {
        const missing = await api(server.base, '/api/register', {
            method: 'POST',
            body: { username: 'admin', password: PASSWORD },
        })

        assert.equal(missing.status, 403)
        assert.equal(missing.data.error, 'forbidden')

        const wrong = await api(server.base, '/api/register', {
            method: 'POST',
            body: { username: 'admin', password: PASSWORD, adminKey: 'nope' },
        })

        assert.equal(wrong.status, 403)
        assert.equal(wrong.data.error, 'forbidden')

        const admin = await register(server.base, 'admin', ADMIN_KEY)
        assert.equal(admin.user.role, 'admin')
        adminToken = admin.token
    })

    await t.test('退出登录后 token 立即失效', async () =>
    {
        const user = await register(server.base, 'logoutuser')

        const before = await api(server.base, '/api/me', { token: user.token })
        assert.equal(before.status, 200)

        const logout = await api(server.base, '/api/logout', {
            method: 'POST',
            token: user.token,
        })
        assert.equal(logout.status, 200)

        const after = await api(server.base, '/api/me', { token: user.token })
        assert.equal(after.status, 401)
        assert.equal(after.data.error, 'auth')

        // 重新登录还是能进，只是旧 token 没了
        const login = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'logoutuser', password: PASSWORD },
        })
        assert.equal(login.status, 200)
        assert.ok(login.data.token)
    })

    await t.test('管理员操作会写入审计日志', async () =>
    {
        const player = await register(server.base, 'audited')

        const forbidden = await api(server.base, '/api/admin/audit', { token: player.token })
        assert.equal(forbidden.status, 403)
        assert.equal(forbidden.data.error, 'forbidden')

        const minted = await api(server.base, '/api/points/mint', {
            token: adminToken,
            method: 'POST',
            body: { to: 'audited', amount: 50 },
        })
        assert.equal(minted.status, 200)

        const audit = await api(server.base, '/api/admin/audit?limit=5', { token: adminToken })
        assert.equal(audit.status, 200)

        const latest = audit.data.items[0]
        assert.equal(latest.action, 'mint')
        assert.equal(latest.actor, 'admin')
        assert.equal(latest.target, 'audited')
        assert.equal(latest.amount, 50)
        assert.ok(latest.balanceAfter >= 50)
        assert.ok(typeof latest.at === 'number')

        // 越权尝试也要留痕
        const denied = await api(server.base, '/api/points/mint', {
            token: player.token,
            method: 'POST',
            body: { to: 'audited', amount: 10 },
        })
        assert.equal(denied.status, 403)

        // 管理员登录成功 / 失败都记录
        const failedLogin = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'admin', password: 'WrongPassword1' },
        })
        assert.equal(failedLogin.status, 401)

        const adminLogin = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'admin', password: PASSWORD },
        })
        assert.equal(adminLogin.status, 200)
        adminToken = adminLogin.data.token

        const extended = await api(server.base, '/api/admin/audit?limit=10', { token: adminToken })
        const actions = extended.data.items.map((item) => item.action)
        assert.ok(actions.includes('denied'))
        assert.ok(actions.includes('loginFail'))
        assert.ok(actions.includes('login'))

        const deniedItem = extended.data.items.find((item) => item.action === 'denied')
        assert.equal(deniedItem.actor, 'audited')
        assert.equal(deniedItem.target, '/api/points/mint')

        // 退出登录也记录（另外开一个会话退出，主 token 留给后面的用例）
        const tempLogin = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'admin', password: PASSWORD },
        })
        assert.equal(tempLogin.status, 200)

        await api(server.base, '/api/logout', {
            method: 'POST',
            token: tempLogin.data.token,
        })

        const afterLogout = await api(server.base, '/api/admin/audit?limit=10', { token: adminToken })
        assert.ok(afterLogout.data.items.some((item) => item.action === 'logout'))
    })

    await t.test('管理员扣分：不能扣成负数，且写流水与审计', async () =>
    {
        const player = await register(server.base, 'deducted')

        await api(server.base, '/api/points/mint', {
            token: adminToken,
            method: 'POST',
            body: { to: 'deducted', amount: 120 },
        })

        const deducted = await api(server.base, '/api/points/mint', {
            token: adminToken,
            method: 'POST',
            body: { to: 'deducted', amount: -50 },
        })
        assert.equal(deducted.status, 200)
        assert.equal(deducted.data.action, 'deduct')
        assert.equal(deducted.data.amount, 50)
        assert.equal(deducted.data.balance, 70)

        // 扣分不能让余额变成负数
        const tooMuch = await api(server.base, '/api/points/mint', {
            token: adminToken,
            method: 'POST',
            body: { to: 'deducted', amount: -1000 },
        })
        assert.equal(tooMuch.status, 400)
        assert.equal(tooMuch.data.error, 'insufficient')

        const brief = await api(server.base, '/api/points?brief=1', { token: player.token })
        assert.equal(brief.status, 200)
        assert.equal(brief.data.balance, 70)

        const ledger = await api(server.base, '/api/points', { token: player.token })
        const entry = ledger.data.ledger.find((item) => item.kind === 'deduct')
        assert.ok(entry)
        assert.equal(entry.amount, 50)
        assert.equal(entry.balance, 70)

        const audit = await api(server.base, '/api/admin/audit?limit=5', { token: adminToken })
        assert.equal(audit.data.items[0].action, 'deduct')
        assert.equal(audit.data.items[0].amount, 50)
        assert.equal(audit.data.items[0].target, 'deducted')
    })

    await t.test('转账太快会被节流，且不会重复扣款', async () =>
    {
        const alice = await register(server.base, 'speedalice')
        const bob = await register(server.base, 'speedbob')

        await api(server.base, '/api/points/mint', {
            token: adminToken,
            method: 'POST',
            body: { to: 'speedalice', amount: 100 },
        })

        const first = await api(server.base, '/api/points/transfer', {
            token: alice.token,
            method: 'POST',
            body: { to: 'speedbob', amount: 10 },
        })
        assert.equal(first.status, 200)

        const second = await api(server.base, '/api/points/transfer', {
            token: alice.token,
            method: 'POST',
            body: { to: 'speedbob', amount: 10 },
        })
        assert.equal(second.status, 429)
        assert.equal(second.data.error, 'rate')

        const state = await api(server.base, '/api/points?brief=1', { token: alice.token })
        assert.equal(state.data.balance, 90)

        const bobState = await api(server.base, '/api/points?brief=1', { token: bob.token })
        assert.equal(bobState.data.balance, 10)
    })

    await t.test('改昵称 / 改密码都要验证当前密码', async () =>
    {
        const user = await register(server.base, 'secureuser')

        const wrongNick = await api(server.base, '/api/account/nickname', {
            token: user.token,
            method: 'POST',
            body: { nickname: '新名字', password: 'WrongPassword1' },
        })
        assert.equal(wrongNick.status, 401)
        assert.equal(wrongNick.data.error, 'wrongPassword')

        const okNick = await api(server.base, '/api/account/nickname', {
            token: user.token,
            method: 'POST',
            body: { nickname: '新名字', password: PASSWORD },
        })
        assert.equal(okNick.status, 200)
        assert.equal(okNick.data.user.nickname, '新名字')

        const me = await api(server.base, '/api/me', { token: user.token })
        assert.equal(me.data.user.nickname, '新名字')

        // 不能改成别人的登录名 / 显示名
        const taken = await api(server.base, '/api/account/nickname', {
            token: user.token,
            method: 'POST',
            body: { nickname: 'admin', password: PASSWORD },
        })
        assert.equal(taken.status, 409)

        // 再开一个会话，改密码后所有设备都应保持在线
        const other = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'secureuser', password: PASSWORD },
        })
        assert.equal(other.status, 200)

        const wrongPwd = await api(server.base, '/api/account/password', {
            token: user.token,
            method: 'POST',
            body: { currentPassword: 'WrongPassword1', newPassword: 'NewPassword123' },
        })
        assert.equal(wrongPwd.status, 401)

        const okPwd = await api(server.base, '/api/account/password', {
            token: user.token,
            method: 'POST',
            body: { currentPassword: PASSWORD, newPassword: 'NewPassword123' },
        })
        assert.equal(okPwd.status, 200)

        const stillOnline = await api(server.base, '/api/me', { token: other.data.token })
        assert.equal(stillOnline.status, 200)

        const current = await api(server.base, '/api/me', { token: user.token })
        assert.equal(current.status, 200)

        const oldLogin = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'secureuser', password: PASSWORD },
        })
        assert.equal(oldLogin.status, 401)

        const newLogin = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'secureuser', password: 'NewPassword123' },
        })
        assert.equal(newLogin.status, 200)
    })

    await t.test('连续输错密码会锁定账号 5 分钟', async () =>
    {
        await register(server.base, 'lockme')

        for(let i = 0; i < 5; i++)
        {
            const failed = await api(server.base, '/api/login', {
                method: 'POST',
                body: { username: 'lockme', password: 'WrongPassword1' },
            })

            assert.equal(failed.status, 401)
            assert.equal(failed.data.error, 'authFailed')
        }

        const locked = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'lockme', password: 'WrongPassword1' },
        })
        assert.equal(locked.status, 429)
        assert.equal(locked.data.error, 'locked')
    })

    await t.test('异常 IP 会被拉黑，管理员可见并可解除', async () =>
    {
        const db = new DatabaseSync(server.dbFile)
        const now = Date.now()
        db.prepare(`
            INSERT OR REPLACE INTO ip_blacklist (ip, fail_count, reason, created_at, until)
            VALUES (?, ?, 'loginFailures', ?, ?)
        `).run('127.0.0.1', 30, now, now + 60 * 60 * 1000)
        db.close()

        const blocked = await api(server.base, '/api/login', {
            method: 'POST',
            body: { username: 'ipblockeduser', password: 'WrongPassword1' },
        })
        assert.equal(blocked.status, 429)
        assert.equal(blocked.data.error, 'ip')

        const list = await api(server.base, '/api/admin/blacklist', { token: adminToken })
        assert.equal(list.status, 200)
        assert.ok(list.data.items.some((item) => item.ip === '127.0.0.1'))

        const removed = await api(server.base, '/api/admin/blacklist/remove', {
            token: adminToken,
            method: 'POST',
            body: { ip: '127.0.0.1' },
        })
        assert.equal(removed.status, 200)
        assert.equal(removed.data.removed, 1)

        const after = await api(server.base, '/api/admin/blacklist', { token: adminToken })
        assert.ok(!after.data.items.some((item) => item.ip === '127.0.0.1'))
    })
})

test('积分流水：结构、排序、上限与失败不记账', async (t) =>
{
    const server = await startServer()
    t.after(() => stopServer(server))

    const alice = await register(server.base, 'alice')
    const bob = await register(server.base, 'bob')
    const admin = await register(server.base, 'admin', ADMIN_KEY)
    const tokens = { alice: alice.token, bob: bob.token, admin: admin.token }

    await t.test('没有交易时流水为空数组', async () =>
    {
        const result = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        assert.equal(result.status, 200)
        assert.deepEqual(result.data.ledger, [])
    })

    await t.test('默认 /api/points 返回流水，但不返回总榜', async () =>
    {
        const result = await api(server.base, '/api/points', { token: tokens.alice })

        assert.equal(result.status, 200)
        assert.ok(Array.isArray(result.data.ledger))
        assert.equal(result.data.leaderboard, undefined)
    })

    await t.test('加分流水：from=管理员、to=目标、balance=目标余额', async () =>
    {
        const minted = await api(server.base, '/api/points/mint', {
            token: tokens.admin,
            method: 'POST',
            body: { to: 'alice', amount: 500 },
        })

        assert.equal(minted.status, 200)

        const result = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })
        const entry = result.data.ledger[0]

        assert.equal(entry.kind, 'mint')
        assert.equal(entry.from.username, 'admin')
        assert.equal(entry.to.username, 'alice')
        assert.equal(entry.amount, 500)
        assert.equal(entry.balance, 500)
        assert.equal(typeof entry.at, 'number')
        assert.ok(entry.at > 0)
        assert.equal(entry.from.name, 'admin')
        assert.equal(entry.to.name, 'alice')
    })

    await t.test('转账流水：最新在前，balance 记录收款方余额', async () =>
    {
        await api(server.base, '/api/points/mint', {
            token: tokens.admin,
            method: 'POST',
            body: { to: 'bob', amount: 100 },
        })

        const transfer = await api(server.base, '/api/points/transfer', {
            token: tokens.alice,
            method: 'POST',
            body: { to: 'bob', amount: 200 },
        })

        assert.equal(transfer.status, 200)

        const result = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })
        const ledger = result.data.ledger

        assert.equal(ledger.length, 3)
        assert.equal(ledger[0].kind, 'transfer')
        assert.equal(ledger[0].from.username, 'alice')
        assert.equal(ledger[0].to.username, 'bob')
        assert.equal(ledger[0].amount, 200)
        // balance_after 是收款方转账后的余额：bob 原有 100 + 200
        assert.equal(ledger[0].balance, 300)
        assert.equal(ledger[1].kind, 'mint')
        assert.equal(ledger[1].to.username, 'bob')
        assert.equal(ledger[2].kind, 'mint')
        assert.equal(ledger[2].to.username, 'alice')
        assert.ok(ledger[0].at >= ledger[1].at && ledger[1].at >= ledger[2].at)
    })

    await t.test('流水是公共的：收款方看到同一份记录', async () =>
    {
        const aliceView = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })
        const bobView = await api(server.base, '/api/points?leaderboard=1', { token: tokens.bob })

        assert.deepEqual(
            aliceView.data.ledger.map((entry) => [ entry.kind, entry.from.username, entry.to.username, entry.amount ]),
            bobView.data.ledger.map((entry) => [ entry.kind, entry.from.username, entry.to.username, entry.amount ])
        )
    })

    await t.test('失败的转账不会写入流水', async () =>
    {
        const before = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        await api(server.base, '/api/points/transfer', {
            token: tokens.alice,
            method: 'POST',
            body: { to: 'bob', amount: 999999 },
        })
        await api(server.base, '/api/points/transfer', {
            token: tokens.alice,
            method: 'POST',
            body: { to: 'nobody', amount: 10 },
        })
        await api(server.base, '/api/points/transfer', {
            token: tokens.alice,
            method: 'POST',
            body: { to: 'alice', amount: 10 },
        })

        const after = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        assert.equal(after.data.ledger.length, before.data.ledger.length)
        assert.deepEqual(after.data.ledger, before.data.ledger)
    })

    await t.test('流水最多返回最近 100 条', async () =>
    {
        // 直接插 105 条，避免 105 次 HTTP 转账拖慢测试
        const database = new DatabaseSync(server.dbFile)
        const insert = database.prepare(`
            INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
            VALUES (?, 'transfer', 'alice', 'bob', 1, 1)
        `)
        const baseAt = 1_700_000_000_000

        database.exec('BEGIN')

        try
        {
            for(let i = 0; i < 105; i++)
                insert.run(baseAt + i)

            database.exec('COMMIT')
        }
        catch(error)
        {
            database.exec('ROLLBACK')
            throw error
        }
        finally
        {
            database.close()
        }

        const result = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })
        const ledger = result.data.ledger

        assert.equal(ledger.length, 100)
        assert.equal(ledger[0].at, baseAt + 104)
        assert.equal(ledger[99].at, baseAt + 5)
        assert.ok(ledger[0].at > ledger[99].at)
    })

    await t.test('管理员加分：0 分不写流水，单次可超过 100 万', async () =>
    {
        const database = new DatabaseSync(server.dbFile)

        try
        {
            const countBobMints = () => Number(database.prepare(
                "SELECT COUNT(*) AS count FROM point_ledger WHERE kind = 'mint' AND to_username = 'bob'"
            ).get().count)
            const bobBalance = () => Number(database.prepare(
                "SELECT balance FROM wallets WHERE username = 'bob'"
            ).get()?.balance ?? 0)

            const mintsBefore = countBobMints()

            const zero = await api(server.base, '/api/points/mint', {
                token: tokens.admin,
                method: 'POST',
                body: { to: 'bob', amount: 0 },
            })

            assert.equal(zero.status, 200)
            assert.equal(zero.data.amount, 0)
            // 0 分：只确认操作，不产生任何流水
            assert.equal(countBobMints(), mintsBefore)

            const before = bobBalance()

            const huge = await api(server.base, '/api/points/mint', {
                token: tokens.admin,
                method: 'POST',
                body: { to: 'bob', amount: 2_000_000 },
            })

            assert.equal(huge.status, 200)
            assert.equal(huge.data.amount, 2_000_000)
            assert.equal(bobBalance(), before + 2_000_000)
        }
        finally
        {
            database.close()
        }
    })
})
