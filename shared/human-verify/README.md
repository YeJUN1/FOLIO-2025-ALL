# human-verify · 可复用的登录人机验证模块

一套零第三方依赖的人机验证方案：**服务端纯 Node 内置模块**（`crypto` / `zlib`），**前端原生 ES Module + 一份 CSS**。
拿来就能放进任意 Node 项目的登录 / 注册 / 敏感接口前面，也可以直接应用到 FOLIO-2025-ALL（见下文“应用到 FOLIO-2025-ALL”）。

## 特性

- **三种题型**，发题时随机挑一种，可配置：
  - `click` 点选文字：按提示顺序依次点击图里的汉字。汉字是用“笔画坐标”画出来的 SVG `<path>`，不是 `<text>`，脚本读 DOM 拿不到答案；字的位置带随机抖动、旋转、缩放和干扰线 / 干扰点。
  - `slider` 滑动拼图：把拼图块拖到缺口上。背景图和拼图块由服务端实时栅格化成 PNG（内置极简 PNG 编码器），缺口横坐标 `holeX` 只存在服务端内存里；校验拖动轨迹（采样数、时长、起点、中间过程、时间单调）。
  - `pow` 工作量证明：客户端算 nonce 让 `sha256(challenge:nonce)` 前 N 位为 0，用户无感，适合当“减速带”挡批量脚本。
- **一次性通行证**：答对后服务端发 `token`，绑定 `action`（login / register / 自定义）+ IP + 有效期；`peekPass` 只核对不消耗，`consumePass` 核销一次即废；重放、串动作、换 IP、过期都会被拒。
- **服务端判分**：答案永远不随题目下发（除非显式开 `debugAnswers` 仅用于自动化测试）。
- **防脚本细节**：题目 2 分钟过期、每题 3 次机会、发题限流（每 IP 每分钟 60 次，可调）、“交卷太快算错”（`minSolveMs`）、click 要求点击间隔（`minClickSpreadMs`）、slider 要求真人轨迹。
- **前端组件**：状态机（`loading / challenge / verifying / verified / error / disabled`）、Pointer Events 拖拽 + 键盘操作、中英文文案、`hv-` 前缀样式与 CSS 变量主题；服务端关闭验证（`disabled`）时组件自动显示“已关闭”并视为通过。
- **可独立搬走**：核心只有 `server.js`、`client.js`、`human-verify.css` 三个文件，不依赖任何 npm 包。

## 文件结构

```
human-verify/
├── server.js              # 服务端引擎（createHumanVerify + 纯函数导出）
├── client.js              # 浏览器组件（HumanVerify，零依赖 ES Module）
├── human-verify.css       # 组件样式（hv- 前缀）
├── package.json           # 包入口（exports: "." / "./server" / "./client" / "./human-verify.css"）
├── README.md
├── tests/
│   ├── server.test.mjs          # 引擎单元测试（node --test，18 个用例）
│   └── folio-integration.test.mjs # 对账号服务的端到端集成测试（会 spawn account-server）
└── demo/
    ├── server.mjs         # demo 服务（复刻 /api/verify/* + 模拟业务核销接口）
    ├── demo.js            # demo 页面脚本
    └── index.html         # demo 页面（切题型 / 切动作 / 切语言 / 自动作答 / 模拟提交）
```

## 运行 Demo

在工作区根目录（`人机验证/`）：

```powershell
npm run demo
# 或：node human-verify/demo/server.mjs
```

打开 `http://127.0.0.1:5180/`：

- 切换题型：随机 / click / slider / pow；切换验证动作：login / register / 自定义。
- “自动作答（演示）”会用 demo 服务随题下发的 `testAnswer` 走真实交卷接口（等过“交卷太快”保护时间再交）；
  启动时设 `HV_DEMO_DEBUG=0` 可关闭 `testAnswer`，此时只能手动完成验证。
- “模拟业务提交（核销通行证）”模拟登录接口：带 `verifyToken` 调用 `/api/demo/submit`，成功后通行证立即作废，组件自动换题。
- 换动作 / 换语言 / 重建组件 / 重置验证都可以现场体验。
- 环境变量：`PORT`（默认 5180）、`HOST`（默认 127.0.0.1）、`HV_DEMO_DEBUG=0` 关闭测试答案。

## 复用到其他项目

### 1. 复制文件

把 `server.js`、`client.js`、`human-verify.css`（可选 `package.json`）复制进目标项目，例如 `shared/human-verify/`。

### 2. 服务端接入（Node，Express / 原生 http / Koa 都行）

```js
import { createHumanVerify } from './shared/human-verify/server.js'

const humanVerify = createHumanVerify({
    types: [ 'click', 'slider' ],       // 可加 'pow'
    // debugAnswers: true,              // 仅自动化测试！会把答案随题目下发
})

// 发题：POST /api/verify/challenge  body: { action }
function challenge(request, response)
{
    const result = humanVerify.issueChallenge({
        action: request.body.action,     // 'login' / 'register' / 自定义
        ip: request.ip                   // 客户端 IP（反向代理后请确保拿到真实 IP）
    })

    if(!result.ok)
        return response.status(429).json({ error: result.error || 'rate' })

    response.json({ ok: true, challenge: result.challenge })
}

// 交卷：POST /api/verify/answer  body: { id, answer, behavior }
function answer(request, response)
{
    const result = humanVerify.verifyAnswer({
        id: request.body.id,
        ip: request.ip,
        answer: request.body.answer,
        behavior: request.body.behavior
    })

    if(result.ok)
        return response.json({ ok: true, token: result.token, expiresIn: result.expiresIn })

    if(result.error === 'expired')
        return response.status(410).json({ ok: false, error: 'expired' })

    response.status(400).json({ ok: false, error: 'failed', attemptsLeft: result.attemptsLeft })
}

// 登录：POST /api/login  body: { username, password, verifyToken }
function login(request, response)
{
    const ip = request.ip
    const pass = humanVerify.peekPass(request.body.verifyToken, { action: 'login', ip })

    if(!pass.ok)
        return response.status(403).json({ error: 'captcha' })

    // ……校验用户名 / 密码……

    // 业务校验都通过后再核销：密码错了还要重新过验证，挡撞库也挡刷密码
    if(!humanVerify.consumePass(pass.record))
        return response.status(403).json({ error: 'captcha' })

    response.json({ ok: true /*, token: 你的登录凭证 */ })
}
```

要点：

- 注册这类“校验多、可能中途失败”的接口：先 `peekPass(..., { action: 'register', ip })` 核对，所有业务校验通过、写库之前再 `consumePass(pass.record)`，避免用户填错用户名就白白消耗一次验证。
- 登录：核对通过后立刻 `usePass(token, { action: 'login', ip })`（等价于 `peekPass` + `consumePass`）也可以。
- 通行证动作必须和发题时的 `action` 一致，`login` 的票不能拿去 `register`。
- 进程退出前可调 `humanVerify.dispose()` 清理定时器；过期数据由定时器 + 每次调用顺带清理，无需自己维护。

### 3. 前端接入

```js
import { HumanVerify } from './shared/human-verify/client.js'
import './shared/human-verify/human-verify.css'

const verify = new HumanVerify(document.querySelector('.js-account-verify'), {
    action: 'login',        // 切到注册页时调用 verify.setAction('register')
    language: 'zh',         // 'zh' / 'en'
    // challengeUrl: '/api/verify/challenge',
    // answerUrl: '/api/verify/answer',
    onVerified: (token) =>
    {
        console.log('验证通过', token)
    }
})

// 提交表单时：
if(!verify.isVerified())
{
    verify.focus()          // 滚动到组件并抖动提示
    return showError('请先完成人机验证')
}

fetch('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, verifyToken: verify.getToken() })
})
```

如果业务接口返回 `captcha`（例如通行证已核销 / 过期），调用 `verify.reset()` 重新取题。

**构造参数**

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `action` | `'login'` | 当前验证动作，会随发题请求发给服务端并与通行证绑定 |
| `language` | `'en'` | 文案语言，`'zh'` / `'en'` |
| `challengeUrl` | `'/api/verify/challenge'` | 发题接口地址（可带 query，如 `?type=slider`） |
| `answerUrl` | `'/api/verify/answer'` | 交卷接口地址 |
| `requestTimeoutMs` | `12000` | 单次请求超时 |
| `strings` | `null` | 覆盖任意界面文案对象，如 `{ verified: 'Done!' }` |
| `onStateChange` | `null` | `(state, instance) => {}`，状态：`loading / challenge / verifying / verified / error / disabled` |
| `onVerified` | `null` | `(token, instance) => {}` |

**实例方法**

| 方法 | 说明 |
| --- | --- |
| `isVerified()` | 是否已通过（`disabled` 视为通过） |
| `getToken()` | 取一次性通行证；未通过 / 已过期 / disabled 时返回 `''` |
| `setAction(action)` | 切换动作（如登录↔注册），动作变了会自动重新取题 |
| `reset()` | 重置并重新取题（业务接口返回 `captcha` 后调用） |
| `focus()` | 滚动到组件并抖动提示 |
| `destroy()` | 销毁组件，清理定时器 / 监听 / DOM |

## HTTP 协议

| 接口 | 方法 | 请求体 | 成功响应 | 失败响应 |
| --- | --- | --- | --- | --- |
| `/api/verify/challenge` | POST | `{ action }` | `200 { ok: true, challenge }` | `429 { error: 'rate' }` |
| `/api/verify/answer` | POST | `{ id, answer, behavior }` | `200 { ok: true, token, expiresIn }` | `400 { ok: false, error: 'failed', attemptsLeft }` / `410 { ok: false, error: 'expired' }` |

业务接口（如登录 / 注册）在请求体里带 `verifyToken`；通行证无效时返回 `403 { error: 'captcha' }`。

`challenge` 公共字段（按题型）：

- 通用：`id`、`type`、`action`、`expiresIn`（秒）
- `click`：`width`、`height`、`svg`（整张图）、`order`（要按顺序点的字）、`count`
- `slider`：`width`、`height`、`background`（PNG data URL）、`piece: { image, width, height, padLeft, padTop }`、`holeY`、`maxX`（没有 `holeX`）
- `pow`：`challenge`（32 位 hex）、`difficulty`（前导零位数）
- 仅在 `debugAnswers: true` 时额外带 `testAnswer: { answer, behavior }`

## 服务端配置（createHumanVerify 的 options）

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `types` | `['click', 'slider']` | 可选题型，随机抽取；非法值被过滤，全非法时回退 `['click']` |
| `challengeTtlMs` | `120000` | 题目有效期（2 分钟） |
| `passTtlMs` | `300000` | 通行证有效期（5 分钟） |
| `maxAttempts` | `3` | 每题最多试几次，答错扣一次，扣完作废 |
| `bindIp` | `true` | 题目与通行证是否绑定 IP |
| `debugAnswers` | `false` | 是否随题下发 `testAnswer`（**仅自动化测试**，开启时启动会打印警告） |
| `challengeRateLimit` | `{ windowMs: 60000, max: 60 }` | 每 IP 发题频率限制 |
| `minSolveMs` | `{ click: 350, slider: 250, pow: 0 }` | 从发题到交卷的最短耗时，更快算错 |
| `click` | `{ width: 360, height: 200, glyphCount: 5, targetCount: 3, hitRadius: 32, minGap: 64, minClickSpreadMs: 70 }` | 点选文字：画布尺寸、展示字数、要点击数、命中半径、字间最小间距、点击最小跨度 |
| `slider` | `{ width: 320, height: 160, pieceSize: 46, tolerance: 5, minDragMs: 120, minSamples: 4 }` | 滑动拼图：画布 / 拼图块尺寸、横向容差、最短拖动时长、最少采样点数 |
| `pow` | `{ difficulty: 16 }` | 工作量证明难度（前导零位数，0~32） |
| `clock` | `() => Date.now()` | 时钟函数（测试可注入假时钟） |

## 安全机制一览

- 答案与坐标只存在服务端内存，客户端拿到的题目不含 `holeX` / `targets`。
- click 的汉字用 SVG 路径绘制，不是 `<text>`，DOM 里读不到字；绘制顺序打乱。
- slider 背景和拼图块是服务端实时生成的 PNG，缺口位置随机；校验最终位置（容差 ±5px）和轨迹（时长、采样、起点、终点、中间过程、时间单调）。
- 每题限次 + 过期作废 + 发题限流，挡“反复试错”和“刷题”。
- `minSolveMs` 挡“拿到题立刻答完”的脚本；click 还要求点击跨度（`minClickSpreadMs`）。
- 通行证绑动作 + IP + 过期，核销一次即失效；`peekPass` 不消耗，方便“业务校验通过后再核销”。
- 交卷接口只按题目 id 找题，不看客户端上报的题型；IP 用 HMAC 哈希后存储，不保存明文。
- 前端 `parseSvg` 只接受白名单内的 SVG 结构（拒绝 `<script>`、`foreignObject`、事件属性等），渲染题目时不直接注入 `innerHTML`。

## 应用到 FOLIO-2025-ALL

工作区（`人机验证/`）里的 `apply-to-folio.mjs` 会一键完成所有改动（默认目标 `..\FOLIO-2025-ALL`，也可以位置参数指定路径），脚本幂等、可重复运行：

```powershell
# 先看会改什么（不写盘）
node apply-to-folio.mjs --dry-run

# 正式应用（默认目标 ..\FOLIO-2025-ALL）
node apply-to-folio.mjs

# 或指定目标目录
node apply-to-folio.mjs "D:\path\to\FOLIO-2025-ALL"
```

脚本做两件事：

1. **复制模块**：`server.js`、`client.js`、`human-verify.css`、`package.json`、`README.md` → 目标项目 `shared/human-verify/`；并把 `human-verify/tests/folio-integration.test.mjs` 复制为目标项目 `tests/human-verify-api.test.mjs`（放进目标项目后会自动以目标项目为根目录跑集成测试）。
2. **打补丁**（只改匹配到锚点的文件，先备份再写回，保留原换行）：
   - `account-login/server/account-server.js`：接入引擎、新增 `/api/verify/challenge` 与 `/api/verify/answer`、`apiRegister` / `apiLogin` 强制校验并核销通行证（无有效通行证返回 `403 { error: 'captcha' }`）。
   - `sources/index.html`、`sources/Game/Account.js`、`sources/style/account.styl`：登录卡插入 `.js-account-verify` 容器，创建组件、随登录/注册切换动作、提交前检查 `isVerified()`、请求体带 `verifyToken`、失败按需 `reset()`。
   - 旧版 `account-login/client/account-markup.html`、`Account.js`、`account.styl`：同样接入。
   - `.env.example`：补充人机验证配置注释。
   - `tests/points-api.test.mjs`、`tests/car-factory-api.test.mjs`：测试环境里显式加 `HUMAN_VERIFY: 'off'`，保证原有测试不受影响。
   - 被修改的原始文件备份在目标项目的 `human-verify-backup/` 下（只备份首次修改前的版本，确认没问题后可删）。

应用后在 FOLIO 项目里：

```powershell
# 跑全部测试（原有测试 + 新增人机验证集成测试）
npm test

# 启动（账号服务 + 多人服务 + 游戏）
npm run dev
```

**FOLIO 账号服务的人机验证环境变量**（写在 FOLIO 的 `.env` 里，不写则用默认值）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HUMAN_VERIFY` | 开启 | 设为 `off` 关闭校验（本地调试 / 自动化测试用） |
| `HUMAN_VERIFY_TYPES` | `click,slider` | 出题类型，可写 `click,slider,pow`；非法项被忽略 |
| `HUMAN_VERIFY_TEST_MODE` | 关闭 | 设为 `1` 时答案随题目下发（**仅自动化测试，线上切勿开启**） |

## 测试

在工作区根目录（`人机验证/`）：

```powershell
# 全部测试（单元 + 集成）
npm test

# 只跑引擎单元测试（18 个用例，用假时钟，秒出结果）
npm run test:unit

# 只跑集成测试（会 spawn 镜像 / 目标项目的 account-server，每个用例独立临时数据库）
npm run test:folio
```

- `human-verify/tests/server.test.mjs`：纯函数（SHA-256 与 `node:crypto` 一致、前导零判断、PNG 签名、滑块轨迹校验）、三种题型出题与判分、失败扣次 / 作废、题目过期、发题限流、通行证（绑动作 / 绑 IP / 过期 / 一次性 / `peekPass` 不消耗）。
- `human-verify/tests/folio-integration.test.mjs`：定位顺序——同目录向上的 FOLIO 项目（复制到目标项目 `tests/` 后即走这个）→ 环境变量 `FOLIO_ROOT` → 工作区的 `_mirror/FOLIO-2025-ALL` → 工作区同级的 `../FOLIO-2025-ALL`。每个用例用 `mkdtemp` 建临时数据库并随机端口 spawn `account-login/server/account-server.js`，覆盖：注册 / 登录全程通行证一次性与动作绑定、密码错误也要重新过验证、答错扣次作废、`minSolveMs`、pow 题型、`HUMAN_VERIFY=off` 整段关闭。

> 提示：Windows PowerShell 下不能直接依赖 glob 展开，工作区的 `npm run test:*` 已经在脚本里给通配符加了引号；在 FOLIO 里跑 `npm test` 用的是它自带的 `node --test "tests/**/*.test.mjs"`。

## 注意事项与扩展

- **状态在内存里**：题目和通行证存在 `createHumanVerify` 实例的内存 Map 中，适合单进程账号服务。如果要多实例 / 多进程部署：要么按 IP 做 sticky session，要么把 `passes` / `challenges` 换成共享存储（Redis 等），通行证记录结构是 `{ token, action, ipKey, createdAt, expiresAt }`。
- **真实客户端 IP**：部署在 Nginx / 反向代理后面时，服务端要正确取 `X-Forwarded-For` 里的真实 IP（FOLIO 的 `clientIp` 已处理），否则所有人共用一个代理 IP，限流和绑定都会失真。
- **HTTPS**：通行证是明文 token 放在 JSON 里，生产环境请走 HTTPS。
- **`debugAnswers` / `HUMAN_VERIFY_TEST_MODE=1` 仅限测试**，线上务必保持关闭。
- **调难度**：`pow.difficulty`（16 约几十毫秒到几百毫秒）、`slider.tolerance`、`click.targetCount` / `hitRadius`、`minSolveMs`、`challengeRateLimit` 都可以按业务场景微调。
- **自定义题型文案 / 样式**：文案用 `strings` 覆盖，样式用 `--hv-*` CSS 变量或覆盖 `.hv-*` 类即可。
