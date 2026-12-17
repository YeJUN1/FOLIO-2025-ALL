// 人机验证 × 账号服务 集成测试（Node 内置 test runner，无额外依赖）
//
// 会真实启动 account-login/server/account-server.js（随机端口 + 临时数据库），
// 并用 HUMAN_VERIFY_TEST_MODE=1 让服务端把测试答案随题目下发，从而端到端验证：
//   - /api/verify/challenge 发题、/api/verify/answer 判分并发放一次性通行证
//   - /api/register、/api/login 必须带有效 verifyToken，否则 403 { error: 'captcha' }
//   - 通行证绑动作（login / register 不能混用）、只能核销一次、密码错了也要重新验证
//   - 错答案扣次数，三次机会用完题目作废；拿到题立刻交卷（minSolveMs）算错
//   - pow 题型；HUMAN_VERIFY=off 时整段关闭
//
// 同一份文件会被 apply-to-folio.mjs 复制到 FOLIO 的 tests/human-verify-api.test.mjs，
// 所以既能在 FOLIO 里跑（npm test），也能在 人机验证 工作区里对着 _mirror 跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url))

// 找 FOLIO 根目录：在 FOLIO/tests 下就是上一级；在工作区 human-verify/tests 下退回 _mirror（或已 apply 的真实 FOLIO）
const ROOT = [
    path.resolve(TEST_DIR, '..'),
    process.env.FOLIO_ROOT ? path.resolve(process.env.FOLIO_ROOT) : null,
    path.resolve(TEST_DIR, '..', '..', '_mirror', 'FOLIO-2025-ALL'),
    path.resolve(TEST_DIR, '..', '..', '..', 'FOLIO-2025-ALL')
].filter(Boolean).find((dir) => existsSync(path.join(dir, 'account-login', 'server', 'account-server.js')))

if(!ROOT)
    throw new Error('找不到 FOLIO 根目录（account-login/server/account-server.js）；可以用环境变量 FOLIO_ROOT 指定')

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

async function startServer(env = {})
{
    const tempDir = await mkdtemp(path.join(tmpdir(), 'folio-verify-test-'))
    const port = 41000 + Math.floor(Math.random() * 2000)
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
            LOGIN_IP_MAX_FAILS: '100',
            MULTIPLAYER_INTERNAL_SECRET: 'test-secret',
            MULTIPLAYER_INTERNAL_URL: 'http://127.0.0.1:1',
            // 覆盖本机 .env 里可能存在的开关，确保真的在测人机验证
            HUMAN_VERIFY: 'on',
            HUMAN_VERIFY_TYPES: 'click,slider',
            HUMAN_VERIFY_TEST_MODE: '1',
            ...env,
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 各题型最短作答时间（服务端默认 minSolveMs），测试里多等一点免得踩线
const TYPE_WAIT_MS = { click: 420, slider: 320, pow: 0 }

async function issue(base, action)
{
    const { status, data } = await api(base, '/api/verify/challenge', {
        method: 'POST',
        body: { action },
    })

    assert.equal(status, 200)
    assert.equal(data.ok, true)
    assert.ok(data.challenge && data.challenge.id)
    assert.ok(data.challenge.testAnswer, '测试模式应下发 testAnswer')

    return data.challenge
}

async function solve(base, action)
{
    const challenge = await issue(base, action)
    const wait = TYPE_WAIT_MS[challenge.type] || 0

    if(wait > 0)
        await sleep(wait)

    const { status, data } = await api(base, '/api/verify/answer', {
        method: 'POST',
        body: {
            id: challenge.id,
            answer: challenge.testAnswer.answer,
            behavior: challenge.testAnswer.behavior,
        },
    })

    assert.equal(status, 200)
    assert.equal(data.ok, true)
    assert.equal(typeof data.token, 'string')
    assert.ok(data.token.length >= 20)

    return { challenge, token: data.token }
}

async function getToken(base, action)
{
    return (await solve(base, action)).token
}

test('人机验证：发题 → 交卷 → 注册 → 登录（通行证一次性、绑动作）', async () =>
{
    const server = await startServer()

    try
    {
        const { base } = server

        // 1. 发题：默认 click / slider 两种题型之一
        const challenge = await issue(base, 'register')

        assert.ok([ 'click', 'slider' ].includes(challenge.type))
        assert.equal(challenge.action, 'register')
        assert.ok(challenge.expiresIn > 0)
        assert.equal('secret' in challenge, false)

        // 2. 没带通行证 / 伪造通行证：注册被挡
        const noPass = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player01', password: PASSWORD },
        })

        assert.equal(noPass.status, 403)
        assert.deepEqual(noPass.data, { error: 'captcha' })

        const fakePass = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player01', password: PASSWORD, verifyToken: 'not-a-real-token' },
        })

        assert.equal(fakePass.status, 403)
        assert.deepEqual(fakePass.data, { error: 'captcha' })

        // 3. 拿到 register 通行证 → 注册成功
        const registerToken = await getToken(base, 'register')
        const registered = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player01', password: PASSWORD, verifyToken: registerToken },
        })

        assert.equal(registered.status, 200)
        assert.equal(registered.data.ok, true)
        assert.equal(registered.data.user.username, 'player01')

        // 4. 同一张通行证重放：第二次注册直接 403
        const replay = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player02', password: PASSWORD, verifyToken: registerToken },
        })

        assert.equal(replay.status, 403)
        assert.deepEqual(replay.data, { error: 'captcha' })

        // 5. 动作绑定：login 的通行证拿去注册不行，但拿回来还能登录
        const loginToken = await getToken(base, 'login')
        const crossUse = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player02', password: PASSWORD, verifyToken: loginToken },
        })

        assert.equal(crossUse.status, 403)
        assert.deepEqual(crossUse.data, { error: 'captcha' })

        const logged = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'player01', password: PASSWORD, verifyToken: loginToken },
        })

        assert.equal(logged.status, 200)
        assert.equal(logged.data.ok, true)
        assert.equal(logged.data.user.username, 'player01')

        // 6. 登录不带通行证：403
        const loginNoPass = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'player01', password: PASSWORD },
        })

        assert.equal(loginNoPass.status, 403)
        assert.deepEqual(loginNoPass.data, { error: 'captcha' })
    }
    finally
    {
        await stopServer(server)
    }
})

test('人机验证：登录密码错了也要重新过验证（通行证当场核销）', async () =>
{
    const server = await startServer()

    try
    {
        const { base } = server

        // 先走完整流程注册一个账号
        const registerToken = await getToken(base, 'register')
        const registered = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'player03', password: PASSWORD, verifyToken: registerToken },
        })

        assert.equal(registered.status, 200)

        // 合法通行证 + 错误密码 → 401 authFailed，通行证同时被核销
        const loginToken = await getToken(base, 'login')
        const wrong = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'player03', password: 'WrongPass123!', verifyToken: loginToken },
        })

        assert.equal(wrong.status, 401)
        assert.deepEqual(wrong.data, { error: 'authFailed' })

        // 同一张通行证再试正确密码 → 403 captcha（撞库脚本每次都得重新过验证）
        const retry = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'player03', password: PASSWORD, verifyToken: loginToken },
        })

        assert.equal(retry.status, 403)
        assert.deepEqual(retry.data, { error: 'captcha' })

        // 重新过验证后正常登录
        const freshToken = await getToken(base, 'login')
        const ok = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'player03', password: PASSWORD, verifyToken: freshToken },
        })

        assert.equal(ok.status, 200)
        assert.equal(ok.data.ok, true)
    }
    finally
    {
        await stopServer(server)
    }
})

test('人机验证：答错扣次数，机会用完题目作废', async () =>
{
    const server = await startServer()

    try
    {
        const { base } = server
        const challenge = await issue(base, 'login')
        const wait = TYPE_WAIT_MS[challenge.type] || 0

        if(wait > 0)
            await sleep(wait)

        const wrongBody = { id: challenge.id, answer: { fake: true }, behavior: { fake: true } }

        const first = await api(base, '/api/verify/answer', { method: 'POST', body: wrongBody })

        assert.equal(first.status, 400)
        assert.deepEqual(first.data, { ok: false, error: 'failed', attemptsLeft: 2 })

        const second = await api(base, '/api/verify/answer', { method: 'POST', body: wrongBody })

        assert.equal(second.status, 400)
        assert.deepEqual(second.data, { ok: false, error: 'failed', attemptsLeft: 1 })

        // 最后一次机会答对：依然能拿到通行证
        const lastChance = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: {
                id: challenge.id,
                answer: challenge.testAnswer.answer,
                behavior: challenge.testAnswer.behavior,
            },
        })

        assert.equal(lastChance.status, 200)
        assert.equal(lastChance.data.ok, true)

        // 另一道题：连错三次，题目作废，再交卷返回 410 expired
        const doomed = await issue(base, 'register')
        const waitDoomed = TYPE_WAIT_MS[doomed.type] || 0

        if(waitDoomed > 0)
            await sleep(waitDoomed)

        const doomedBody = { id: doomed.id, answer: { fake: true }, behavior: { fake: true } }

        const r1 = await api(base, '/api/verify/answer', { method: 'POST', body: doomedBody })
        const r2 = await api(base, '/api/verify/answer', { method: 'POST', body: doomedBody })
        const r3 = await api(base, '/api/verify/answer', { method: 'POST', body: doomedBody })

        assert.equal(r1.data.attemptsLeft, 2)
        assert.equal(r2.data.attemptsLeft, 1)
        assert.equal(r3.data.attemptsLeft, 0)

        const gone = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: {
                id: doomed.id,
                answer: doomed.testAnswer.answer,
                behavior: doomed.testAnswer.behavior,
            },
        })

        assert.equal(gone.status, 410)
        assert.deepEqual(gone.data, { ok: false, error: 'expired' })
    }
    finally
    {
        await stopServer(server)
    }
})

test('人机验证：拿到题立刻交卷算错（minSolveMs）', async () =>
{
    // 固定 click 题型：最短作答时间 350ms，避免随机到别的题型
    const server = await startServer({ HUMAN_VERIFY_TYPES: 'click' })

    try
    {
        const { base } = server
        const challenge = await issue(base, 'login')

        assert.equal(challenge.type, 'click')

        // 不等待直接交正确答案
        const fast = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: {
                id: challenge.id,
                answer: challenge.testAnswer.answer,
                behavior: challenge.testAnswer.behavior,
            },
        })

        assert.equal(fast.status, 400)
        assert.deepEqual(fast.data, { ok: false, error: 'failed', attemptsLeft: 2 })

        // 等过最短作答时间后再交：通过
        await sleep(TYPE_WAIT_MS.click)

        const ok = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: {
                id: challenge.id,
                answer: challenge.testAnswer.answer,
                behavior: challenge.testAnswer.behavior,
            },
        })

        assert.equal(ok.status, 200)
        assert.equal(ok.data.ok, true)
    }
    finally
    {
        await stopServer(server)
    }
})

test('人机验证：pow 题型（无感工作量证明）', async () =>
{
    const server = await startServer({ HUMAN_VERIFY_TYPES: 'pow' })

    try
    {
        const { base } = server
        const solved = await solve(base, 'register')

        assert.equal(solved.challenge.type, 'pow')
        assert.match(solved.challenge.challenge, /^[0-9a-f]{32}$/)
        assert.equal(solved.challenge.difficulty, 16)
        assert.equal(typeof solved.challenge.testAnswer.answer.nonce, 'string')

        const registered = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'powplayer', password: PASSWORD, verifyToken: solved.token },
        })

        assert.equal(registered.status, 200)
        assert.equal(registered.data.ok, true)

        // 错误 nonce 被拒：从 0 往上找一个 sha256 前 16 位不为 0 的 nonce，保证确定性
        const other = await issue(base, 'login')
        let badNonce = '0'

        for(let i = 0; i < 200; i++)
        {
            const digest = createHash('sha256').update(`${other.challenge}:${i}`).digest()

            if(digest[0] !== 0 || digest[1] !== 0)
            {
                badNonce = String(i)
                break
            }
        }

        const wrong = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: { id: other.id, answer: { nonce: badNonce }, behavior: {} },
        })

        assert.equal(wrong.status, 400)
        assert.equal(wrong.data.error, 'failed')
        assert.equal(wrong.data.attemptsLeft, 2)
    }
    finally
    {
        await stopServer(server)
    }
})

test('人机验证：HUMAN_VERIFY=off 时整段关闭，注册 / 登录不要求通行证', async () =>
{
    const server = await startServer({ HUMAN_VERIFY: 'off' })

    try
    {
        const { base } = server

        const challenge = await api(base, '/api/verify/challenge', {
            method: 'POST',
            body: { action: 'register' },
        })

        assert.equal(challenge.status, 200)
        assert.deepEqual(challenge.data, { ok: true, disabled: true })

        const answer = await api(base, '/api/verify/answer', {
            method: 'POST',
            body: { id: 'x', answer: {}, behavior: {} },
        })

        assert.equal(answer.status, 200)
        assert.deepEqual(answer.data, { ok: true, disabled: true })

        const registered = await api(base, '/api/register', {
            method: 'POST',
            body: { username: 'offplayer', password: PASSWORD },
        })

        assert.equal(registered.status, 200)
        assert.equal(registered.data.ok, true)

        const logged = await api(base, '/api/login', {
            method: 'POST',
            body: { username: 'offplayer', password: PASSWORD },
        })

        assert.equal(logged.status, 200)
        assert.equal(logged.data.ok, true)
    }
    finally
    {
        await stopServer(server)
    }
})
