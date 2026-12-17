// ———— 人机验证（Human Verify）· 浏览器组件 · 零依赖 ————
//
// 配套 server.js 使用，负责：
//   - 向服务端要题（POST challengeUrl，默认 /api/verify/challenge）
//   - 渲染三种题型并采集作答：click 点选文字 / slider 滑动拼图 / pow 工作量证明
//   - 交卷（POST answerUrl，默认 /api/verify/answer），拿到一次性通行证 token 交给业务表单
//
// 用法：
//   import { HumanVerify } from './shared/human-verify/client.js'
//   import './shared/human-verify/human-verify.css'
//
//   const verify = new HumanVerify(document.querySelector('.js-account-verify'), {
//       action: 'login',
//       language: 'en',
//       onVerified: () => { ... }
//   })
//   // 提交业务表单时：
//   if(!verify.isVerified()) { ...提示用户先完成验证... }
//   fetch('/api/login', {
//       method: 'POST',
//       headers: { 'Content-Type': 'application/json' },
//       body: JSON.stringify({ username, password, verifyToken: verify.getToken() })
//   })
//
// 组件不依赖任何第三方库，是原生 ES Module；所有样式类都带 hv- 前缀，样式在 human-verify.css。
// 答案永远只在服务端判分，这里只负责把用户的操作尽量真实地采集上来。

const DEFAULT_OPTIONS = {
    // 这次验证要换什么业务凭证：login / register / 自定义
    action: 'login',
    // 界面文案语言：'en' / 'zh'（其他值回退到英文）
    language: 'en',
    challengeUrl: '/api/verify/challenge',
    answerUrl: '/api/verify/answer',
    requestTimeoutMs: 12000,
    // 覆盖任意文案：{ verified: 'Done!' }
    strings: null,
    onStateChange: null,
    onVerified: null
}

const STRINGS = {
    en: {
        title: 'Security check',
        refresh: 'Get a new challenge',
        loading: 'Loading challenge…',
        clickPrompt: 'Click the characters in order:',
        sliderPrompt: 'Slide the piece into the gap',
        sliderHint: 'Drag the handle to fit the puzzle piece',
        sliderMore: 'Nudge it a little more, then press Enter',
        sliderKeyboard: 'Arrow keys move the piece, Enter submits',
        powWorking: 'Checking your browser…',
        verifying: 'Verifying…',
        verified: 'Verification passed',
        error: 'Verification failed, please try again',
        wrong: 'Not quite, have another go',
        expired: 'The challenge expired, loading a new one…',
        network: 'Cannot reach the verification service',
        rate: 'Too many requests, please wait a moment',
        retry: 'Retry',
        disabled: 'Human verification is disabled'
    },
    zh: {
        title: '安全验证',
        refresh: '换一题',
        loading: '正在加载题目…',
        clickPrompt: '请按顺序点击：',
        sliderPrompt: '拖动拼图块到缺口处',
        sliderHint: '拖动滑块，把拼图块对准缺口',
        sliderMore: '再微调一下，然后按回车',
        sliderKeyboard: '方向键移动拼图，回车提交',
        powWorking: '正在检查浏览器…',
        verifying: '正在验证…',
        verified: '验证通过',
        error: '验证失败，请重试',
        wrong: '还差一点，再试一次',
        expired: '题目已过期，正在换一题…',
        network: '无法连接验证服务',
        rate: '请求太频繁，请稍后再试',
        retry: '重试',
        disabled: '人机验证已关闭'
    }
}

const REFRESH_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M17.6 3.4v3.9h-3.9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const CHECK_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12.6l4.3 4.3L19 7.4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
const ARROW_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12h13M12.5 6.5 18 12l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>'

// ———— 小工具 ————

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value))
}

function round1(value)
{
    return Math.round(value * 10) / 10
}

function el(tag, className, text)
{
    const node = document.createElement(tag)

    if(className)
        node.className = className

    if(text !== undefined && text !== null)
        node.textContent = text

    return node
}

// 只接受服务端生成的那种纯图形 SVG，挡掉脚本 / 外链 / 事件属性
function parseSvg(markup)
{
    if(typeof markup !== 'string')
        return null

    const trimmed = markup.trim()

    if(!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>$/i.test(trimmed))
        return null

    if(/<script|foreignObject|<iframe|<object|<embed|<use|<image|<a[\s>]|javascript:|on[a-z]+\s*=/i.test(trimmed))
        return null

    let root = null

    try
    {
        if(typeof DOMParser !== 'undefined')
        {
            const doc = new DOMParser().parseFromString(trimmed, 'image/svg+xml')

            if(!doc || doc.querySelector('parsererror'))
                return null

            root = doc.documentElement

            if(!root || root.nodeName.toLowerCase() !== 'svg')
                return null

            const blocked = [ 'script', 'foreignobject', 'iframe', 'object', 'embed', 'use', 'image', 'a', 'animate', 'set' ]

            for(const node of root.querySelectorAll('*'))
            {
                if(blocked.includes(node.nodeName.toLowerCase()))
                    return null

                for(const attr of Array.from(node.attributes))
                {
                    if(/^on/i.test(attr.name) || /javascript:|data:/i.test(attr.value))
                        return null
                }
            }

            root = document.importNode(root, true)
        }
        else
        {
            // 没有 DOMParser 的环境（极老的浏览器）直接放弃
            return null
        }
    }
    catch
    {
        return null
    }

    if(!root || root.nodeName.toLowerCase() !== 'svg')
        return null

    root.removeAttribute('width')
    root.removeAttribute('height')
    root.setAttribute('preserveAspectRatio', 'xMidYMid meet')

    return root
}

// ———— 纯 JS SHA-256（PoW 用；不依赖 crypto.subtle，非安全上下文也能跑）————

const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

function rotr(value, bits)
{
    return (value >>> bits) | (value << (32 - bits))
}

export function sha256Bytes(text)
{
    const bytes = textEncoder.encode(String(text))
    const bitLength = bytes.length * 8
    const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
    const padded = new Uint8Array(paddedLength)

    padded.set(bytes)
    padded[bytes.length] = 0x80

    const view = new DataView(padded.buffer)

    view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296), false)
    view.setUint32(paddedLength - 4, bitLength >>> 0, false)

    const hash = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ])
    const w = new Uint32Array(64)

    for(let offset = 0; offset < paddedLength; offset += 64)
    {
        for(let i = 0; i < 16; i++)
            w[i] = view.getUint32(offset + i * 4, false)

        for(let i = 16; i < 64; i++)
        {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
        }

        let a = hash[0]
        let b = hash[1]
        let c = hash[2]
        let d = hash[3]
        let e = hash[4]
        let f = hash[5]
        let g = hash[6]
        let h = hash[7]

        for(let i = 0; i < 64; i++)
        {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
            const ch = (e & f) ^ (~e & g)
            const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
            const maj = (a & b) ^ (a & c) ^ (b & c)
            const temp2 = (S0 + maj) >>> 0

            h = g
            g = f
            f = e
            e = (d + temp1) >>> 0
            d = c
            c = b
            b = a
            a = (temp1 + temp2) >>> 0
        }

        hash[0] = (hash[0] + a) >>> 0
        hash[1] = (hash[1] + b) >>> 0
        hash[2] = (hash[2] + c) >>> 0
        hash[3] = (hash[3] + d) >>> 0
        hash[4] = (hash[4] + e) >>> 0
        hash[5] = (hash[5] + f) >>> 0
        hash[6] = (hash[6] + g) >>> 0
        hash[7] = (hash[7] + h) >>> 0
    }

    const out = new Uint8Array(32)
    const outView = new DataView(out.buffer)

    for(let i = 0; i < 8; i++)
        outView.setUint32(i * 4, hash[i], false)

    return out
}

export function sha256Hex(text)
{
    const bytes = sha256Bytes(text)
    let hex = ''

    for(let i = 0; i < bytes.length; i++)
        hex += bytes[i].toString(16).padStart(2, '0')

    return hex
}

export function hasLeadingZeroBits(bytes, bits)
{
    if(bits <= 0)
        return true

    const fullBytes = Math.floor(bits / 8)
    const restBits = bits % 8

    for(let i = 0; i < fullBytes; i++)
    {
        if(bytes[i] !== 0)
            return false
    }

    if(restBits)
    {
        const mask = (0xFF << (8 - restBits)) & 0xFF

        if((bytes[fullBytes] & mask) !== 0)
            return false
    }

    return true
}

// ———— 组件 ————

export class HumanVerify
{
    constructor(container, options = {})
    {
        if(typeof container === 'string')
            container = document.querySelector(container)

        if(!container)
            throw new Error('HumanVerify: container not found')

        this.container = container
        this.options = { ...DEFAULT_OPTIONS, ...options }

        const language = String(this.options.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en'
        this.strings = { ...STRINGS[language], ...(this.options.strings || {}) }

        this.action = String(this.options.action || '').trim().slice(0, 32)
        this.state = 'loading'
        this.challenge = null
        this.challengeAt = 0
        this.token = ''
        this.tokenExpiresAt = 0
        this.disabled = false
        this.interacted = false
        this.destroyed = false

        this.requestSeq = 0
        this.timers = new Set()
        this.controller = null

        this.buildSkeleton()
        this.refresh()
    }

    // ———— DOM 骨架 ————

    buildSkeleton()
    {
        const s = this.strings

        this.root = el('div', 'hv-root')
        this.root.dataset.state = 'loading'

        const head = el('div', 'hv-head')
        const title = el('span', 'hv-title', s.title)

        this.refreshButton = el('button', 'hv-refresh')
        this.refreshButton.type = 'button'
        this.refreshButton.setAttribute('aria-label', s.refresh)
        this.refreshButton.title = s.refresh
        this.refreshButton.innerHTML = REFRESH_ICON

        head.append(title, this.refreshButton)

        const body = el('div', 'hv-body')

        this.panelLoading = el('div', 'hv-panel hv-panel-loading')
        this.panelLoading.append(el('span', 'hv-spinner'), el('span', 'hv-loading-text', s.loading))

        this.panelChallenge = el('div', 'hv-panel hv-panel-challenge')
        this.panelChallenge.hidden = true

        this.panelVerifying = el('div', 'hv-panel hv-panel-verifying')
        this.panelVerifying.hidden = true
        this.panelVerifying.append(el('span', 'hv-spinner'), el('span', 'hv-verifying-text', s.verifying))

        this.panelVerified = el('div', 'hv-panel hv-panel-verified')
        this.panelVerified.hidden = true

        const check = el('span', 'hv-check')
        check.innerHTML = CHECK_ICON
        this.panelVerified.append(check, el('span', 'hv-verified-text', s.verified))

        this.panelError = el('div', 'hv-panel hv-panel-error')
        this.panelError.hidden = true

        this.errorText = el('span', 'hv-error-text')
        this.retryButton = el('button', 'hv-retry', s.retry)
        this.retryButton.type = 'button'
        this.panelError.append(this.errorText, this.retryButton)

        this.panelDisabled = el('div', 'hv-panel hv-panel-disabled')
        this.panelDisabled.hidden = true
        this.panelDisabled.append(el('span', 'hv-disabled-text', s.disabled))

        body.append(
            this.panelLoading,
            this.panelChallenge,
            this.panelVerifying,
            this.panelVerified,
            this.panelError,
            this.panelDisabled
        )

        this.root.append(head, body)
        this.container.append(this.root)

        this.refreshButton.addEventListener('click', () => this.refresh())
        this.retryButton.addEventListener('click', () => this.refresh())
    }

    // ———— 状态机 ————

    setState(state)
    {
        this.state = state
        this.root.dataset.state = state

        this.panelLoading.hidden = state !== 'loading'
        this.panelChallenge.hidden = state !== 'challenge'
        this.panelVerifying.hidden = state !== 'verifying'
        this.panelVerified.hidden = state !== 'verified'
        this.panelError.hidden = state !== 'error'
        this.panelDisabled.hidden = state !== 'disabled'

        this.refreshButton.classList.toggle('is-spinning', state === 'loading')

        if(typeof this.options.onStateChange === 'function')
        {
            try
            {
                this.options.onStateChange(state, this)
            }
            catch(error)
            {
                console.error('HumanVerify onStateChange 出错：', error)
            }
        }
    }

    // 对外：这次验证通过了没有（disabled 视为通过：服务端关掉了验证）
    isVerified()
    {
        return this.disabled || this.getToken() !== ''
    }

    // 对外：拿一次性通行证（还没验证 / 已过期就返回空串）
    getToken()
    {
        if(this.disabled || this.state !== 'verified' || !this.token)
            return ''

        if(Date.now() >= this.tokenExpiresAt)
            return ''

        return this.token
    }

    // 对外：登录 / 注册切换时调用；换了动作就重新要题（通行证绑定动作，不能串用）
    setAction(action)
    {
        const next = String(action || '').trim().slice(0, 32)

        if(next === this.action)
            return

        this.action = next
        this.refresh()
    }

    // 对外：业务请求被拒（例如密码输错、通行证已核销）时重置验证
    reset()
    {
        this.refresh()
    }

    // 对外：表单想提醒用户先完成验证时，把注意力拉过来
    focus()
    {
        try
        {
            this.root.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        }
        catch
        {
            this.root.scrollIntoView()
        }

        this.root.classList.remove('is-nudge')
        void this.root.offsetWidth
        this.root.classList.add('is-nudge')
        this.later(() => this.root.classList.remove('is-nudge'), 600)
    }

    // 对外：销毁组件（清理定时器 / 事件监听 / DOM）
    destroy()
    {
        if(this.destroyed)
            return

        this.destroyed = true
        this.requestSeq += 1
        this.clearTimers()
        this.abortListeners()
        this.challenge = null
        this.token = ''
        this.root.remove()
    }

    // ———— 定时器 & 事件监听 ————

    later(fn, ms)
    {
        const id = setTimeout(() =>
        {
            this.timers.delete(id)

            try
            {
                fn()
            }
            catch(error)
            {
                console.error('HumanVerify 定时任务出错：', error)
            }
        }, ms)

        this.timers.add(id)
        return id
    }

    clearTimers()
    {
        for(const id of this.timers)
            clearTimeout(id)

        this.timers.clear()
    }

    abortListeners()
    {
        if(this.controller)
        {
            try
            {
                this.controller.abort()
            }
            catch
            {
                // 已经取消过也无所谓
            }
        }

        this.controller = null
    }

    // ———— 请求 ————

    async post(url, payload)
    {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(this.options.requestTimeoutMs) || 12000))

        try
        {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload || {}),
                signal: controller.signal
            })

            let data = null

            try
            {
                data = await response.json()
            }
            catch
            {
                data = null
            }

            if(!response.ok)
                return { ok: false, error: (data && data.error) || 'server', data: data || null, network: false }

            return { ok: true, error: null, data: data || {}, network: false }
        }
        catch
        {
            return { ok: false, error: 'network', data: null, network: true }
        }
        finally
        {
            clearTimeout(timer)
        }
    }

    // 展示错误面板；给了 autoRefreshMs 就在这么多毫秒后自动换题
    showError(text, autoRefreshMs)
    {
        this.errorText.textContent = text || this.strings.error
        this.setState('error')

        if(autoRefreshMs)
        {
            const seq = this.requestSeq
            this.later(() =>
            {
                if(this.state === 'error' && seq === this.requestSeq)
                    this.refresh()
            }, autoRefreshMs)
        }
    }

    // ———— 要题 ————

    async refresh()
    {
        if(this.destroyed)
            return

        this.clearTimers()
        this.abortListeners()
        this.requestSeq += 1
        const seq = this.requestSeq

        this.challenge = null
        this.token = ''
        this.tokenExpiresAt = 0
        this.disabled = false
        this.interacted = false
        this.setState('loading')

        const result = await this.post(this.options.challengeUrl, { action: this.action })

        if(seq !== this.requestSeq || this.destroyed)
            return

        if(!result.ok)
        {
            const error = (result.data && result.data.error) || result.error

            if(error === 'rate')
                this.showError(this.strings.rate)
            else if(result.network)
                this.showError(this.strings.network)
            else
                this.showError(this.strings.error)

            return
        }

        const data = result.data || {}

        if(data.disabled)
        {
            this.disabled = true
            this.setState('disabled')
            return
        }

        const challenge = data.challenge

        if(!challenge || typeof challenge !== 'object' || typeof challenge.id !== 'string')
        {
            this.showError(this.strings.error)
            return
        }

        this.challenge = challenge
        this.challengeAt = performance.now()

        if(!this.renderChallenge())
        {
            this.showError(this.strings.error)
            return
        }

        this.setState('challenge')
        this.armExpiryTimers(challenge)
    }

    // 题目快到期时自动换题：没人动过就提前 4 秒换，已经开始作答就留到最后一秒
    armExpiryTimers(challenge)
    {
        if(!challenge || challenge.type === 'pow')
            return

        const expiresIn = Math.max(30, Number(challenge.expiresIn) || 120)

        this.later(() =>
        {
            if(this.state === 'challenge' && !this.interacted && this.challenge && this.challenge.id === challenge.id)
                this.refresh()
        }, Math.max(5000, (expiresIn - 4) * 1000))

        this.later(() =>
        {
            if(this.state === 'challenge' && this.challenge && this.challenge.id === challenge.id)
                this.refresh()
        }, Math.max(8000, (expiresIn - 1) * 1000))
    }

    // 答错了但还有剩余次数：不换题，清掉刚才的标记重新来一遍
    retryCurrent()
    {
        if(!this.challenge)
        {
            this.refresh()
            return
        }

        this.interacted = false
        this.challengeAt = performance.now()

        if(!this.renderChallenge())
        {
            this.refresh()
            return
        }

        this.setState('challenge')
        this.armExpiryTimers(this.challenge)
    }

    // ———— 渲染题目 ————

    renderChallenge()
    {
        this.clearTimers()
        this.abortListeners()
        this.controller = new AbortController()
        this.panelChallenge.replaceChildren()

        const challenge = this.challenge

        if(!challenge)
            return false

        if(challenge.type === 'click')
            return this.renderClick(challenge)

        if(challenge.type === 'slider')
            return this.renderSlider(challenge)

        if(challenge.type === 'pow')
            return this.renderPow(challenge)

        return false
    }

    renderClick(challenge)
    {
        const s = this.strings
        const order = Array.isArray(challenge.order) ? challenge.order : []

        if(!order.length || !challenge.width || !challenge.height)
            return false

        const svg = parseSvg(challenge.svg)

        if(!svg)
            return false

        const prompt = el('div', 'hv-prompt')
        prompt.append(el('span', 'hv-prompt-text', s.clickPrompt))

        for(let i = 0; i < order.length; i++)
        {
            if(i > 0)
                prompt.append(el('span', 'hv-arrow', '→'))

            prompt.append(el('span', 'hv-chip', String(order[i])))
        }

        const counter = el('span', 'hv-prompt-count', `0/${order.length}`)
        prompt.append(counter)

        const canvas = el('div', 'hv-canvas')
        canvas.append(svg)

        this.panelChallenge.append(prompt, canvas)

        const points = []
        let submitting = false

        canvas.addEventListener('click', (event) =>
        {
            if(this.state !== 'challenge' || submitting || this.challenge !== challenge)
                return

            const rect = svg.getBoundingClientRect()

            if(rect.width <= 0 || rect.height <= 0)
                return

            this.interacted = true

            // 把鼠标位置换算回题目坐标（viewBox），四舍五入到 0.1
            const x = round1(((event.clientX - rect.left) / rect.width) * challenge.width)
            const y = round1(((event.clientY - rect.top) / rect.height) * challenge.height)
            const t = Math.max(0, Math.round(performance.now() - this.challengeAt))

            points.push({ x, y, t })

            const mark = el('span', 'hv-mark', String(points.length))
            mark.style.left = `${(x / challenge.width) * 100}%`
            mark.style.top = `${(y / challenge.height) * 100}%`
            canvas.append(mark)

            counter.textContent = `${points.length}/${order.length}`

            if(points.length >= order.length)
            {
                submitting = true
                canvas.classList.add('is-full')

                // 稍等一瞬再交卷：让最后一个标记先画出来
                this.later(() =>
                {
                    if(this.state !== 'challenge' || this.challenge !== challenge)
                        return

                    this.submitAnswer({ points: points.slice() }, { interaction: 'pointer', clicks: points.length })
                }, 90)
            }
        }, { signal: this.controller.signal })

        return true
    }

    renderSlider(challenge)
    {
        const s = this.strings
        const pieceInfo = challenge.piece

        if(!pieceInfo || !challenge.background || !challenge.width || !challenge.height || !(challenge.maxX > 0))
            return false

        const width = challenge.width
        const height = challenge.height
        const maxX = challenge.maxX
        const padLeft = Number(pieceInfo.padLeft) || 0
        const padTop = Number(pieceInfo.padTop) || 0

        const prompt = el('div', 'hv-prompt')
        prompt.append(el('span', 'hv-prompt-text', s.sliderPrompt))

        const stage = el('div', 'hv-stage')

        const bg = el('img', 'hv-bg')
        bg.alt = ''
        bg.draggable = false
        bg.src = challenge.background

        const piece = el('img', 'hv-piece')
        piece.alt = ''
        piece.draggable = false
        piece.src = pieceInfo.image
        piece.style.width = `${(pieceInfo.width / width) * 100}%`
        piece.style.height = `${(pieceInfo.height / height) * 100}%`
        piece.style.top = `${((challenge.holeY - padTop) / height) * 100}%`

        stage.append(bg, piece)

        const track = el('div', 'hv-track')
        track.tabIndex = 0
        track.setAttribute('role', 'slider')
        track.setAttribute('aria-label', `${s.sliderPrompt}. ${s.sliderKeyboard}`)
        track.setAttribute('aria-valuemin', '0')
        track.setAttribute('aria-valuemax', String(Math.round(maxX)))
        track.setAttribute('aria-valuenow', '0')
        track.style.setProperty('--hv-progress', '0')

        const fill = el('div', 'hv-fill')
        const hint = el('div', 'hv-track-hint', s.sliderHint)
        const handle = el('div', 'hv-handle')
        handle.setAttribute('aria-hidden', 'true')
        handle.innerHTML = ARROW_ICON

        track.append(fill, hint, handle)
        this.panelChallenge.append(prompt, stage, track)

        let x = 0
        let moves = []
        let dragging = false
        let dragStartClientX = 0
        let dragStartAt = 0
        let keyboardStartAt = 0
        let lastSample = { t: 0, x: 0 }
        let finished = false

        const applyX = () =>
        {
            piece.style.left = `${((x - padLeft) / width) * 100}%`
            const progress = maxX > 0 ? x / maxX : 0
            track.style.setProperty('--hv-progress', progress.toFixed(4))
            track.classList.toggle('is-moved', x > 0)
            track.setAttribute('aria-valuenow', String(Math.round(x)))
        }

        applyX()

        // 轨迹采样：调用方保证时间单调递增
        const pushSample = (t, value) =>
        {
            const last = moves.length ? moves[moves.length - 1] : null
            const time = last ? Math.max(last[0], Math.round(t)) : Math.round(t)

            if(last && last[1] === value)
                return

            moves.push([ time, value ])
            lastSample = { t: time, x: value }
        }

        const finish = (behavior) =>
        {
            finished = true
            const outMoves = moves.slice()
            const first = outMoves[0]
            const last = outMoves[outMoves.length - 1]

            // 真人偶尔拖得极快（<130ms），补足最低时长，别误伤诚实操作
            if(last && first && last[0] - first[0] < 130)
                last[0] = first[0] + 130

            this.submitAnswer({ x: round1(x) }, { ...behavior, moves: outMoves })
        }

        // —— 鼠标 / 触屏拖拽 ——

        handle.addEventListener('pointerdown', (event) =>
        {
            if(this.state !== 'challenge' || finished || this.challenge !== challenge)
                return

            if(event.pointerType === 'mouse' && event.button !== 0)
                return

            event.preventDefault()
            this.interacted = true

            // 每一轮拖动都从 0 开始采样（哪怕刚用键盘挪过）
            dragging = true
            dragStartClientX = event.clientX
            dragStartAt = performance.now()
            x = 0
            moves = [[ 0, 0 ]]
            lastSample = { t: 0, x: 0 }
            applyX()
            track.classList.add('is-dragging')
        }, { signal: this.controller.signal })

        window.addEventListener('pointermove', (event) =>
        {
            if(!dragging)
                return

            x = clamp(event.clientX - dragStartClientX, 0, maxX)
            applyX()

            const t = Math.round(performance.now() - dragStartAt)
            const rounded = round1(x)

            if(Math.abs(rounded - lastSample.x) >= 0.5 || t - lastSample.t >= 100)
                pushSample(t, rounded)
        }, { signal: this.controller.signal })

        const onPointerUp = () =>
        {
            if(!dragging)
                return

            dragging = false
            track.classList.remove('is-dragging')

            if(finished || this.state !== 'challenge' || this.challenge !== challenge)
                return

            const t = Math.round(performance.now() - dragStartAt)
            const rounded = round1(x)

            pushSample(t, rounded)

            if(x < 10)
            {
                // 退回起点：复位，允许重新拖
                x = 0
                moves = []
                lastSample = { t: 0, x: 0 }
                applyX()
                return
            }

            finish({ interaction: 'pointer' })
        }

        window.addEventListener('pointerup', onPointerUp, { signal: this.controller.signal })
        window.addEventListener('pointercancel', onPointerUp, { signal: this.controller.signal })

        // —— 键盘操作：方向键移动，回车 / 空格交卷 ——

        track.addEventListener('keydown', (event) =>
        {
            if(this.state !== 'challenge' || finished || this.challenge !== challenge)
                return

            if(event.key === 'ArrowRight' || event.key === 'ArrowLeft')
            {
                event.preventDefault()
                this.interacted = true

                if(keyboardStartAt === 0)
                {
                    keyboardStartAt = performance.now()
                    x = 0
                    moves = [[ 0, 0 ]]
                    lastSample = { t: 0, x: 0 }
                }

                const step = Math.max(2, Math.round(maxX * 0.035))
                x = clamp(x + (event.key === 'ArrowRight' ? step : -step), 0, maxX)
                applyX()

                const t = Math.round(performance.now() - keyboardStartAt)
                pushSample(t, round1(x))
                return
            }

            if(event.key === 'Enter' || event.key === ' ')
            {
                event.preventDefault()

                if(x < 10 || moves.length < 4)
                {
                    hint.textContent = s.sliderMore
                    return
                }

                finish({ interaction: 'keyboard' })
            }
        }, { signal: this.controller.signal })

        return true
    }

    renderPow(challenge)
    {
        const s = this.strings

        if(typeof challenge.challenge !== 'string' || !challenge.challenge)
            return false

        const wrap = el('div', 'hv-pow')
        const text = el('div', 'hv-pow-text', s.powWorking)
        const bar = el('div', 'hv-pow-bar')
        const fill = el('span', 'hv-pow-fill')
        const meta = el('div', 'hv-pow-meta', '0 hashes')

        bar.append(fill)
        wrap.append(text, bar, meta)
        this.panelChallenge.append(wrap)

        const difficulty = clamp(Math.floor(Number(challenge.difficulty) || 0), 0, 32)
        const prefix = `${challenge.challenge}:`
        const expected = Math.pow(2, difficulty)
        const seq = this.requestSeq
        let nonce = 0
        let hashes = 0
        let stopped = false

        this.controller.signal.addEventListener('abort', () =>
        {
            stopped = true
        }, { once: true })

        const run = async () =>
        {
            while(!stopped && !this.destroyed && this.requestSeq === seq && this.challenge === challenge)
            {
                // 每批 3000 次后让出主线程，页面不卡死
                for(let i = 0; i < 3000; i++, nonce++)
                {
                    hashes += 1

                    if(hasLeadingZeroBits(sha256Bytes(prefix + nonce), difficulty))
                    {
                        if(stopped || this.requestSeq !== seq || this.challenge !== challenge)
                            return

                        this.submitAnswer({ nonce: String(nonce) }, { hashes })
                        return
                    }
                }

                if(fill.isConnected)
                {
                    // 指数分布：期望值附近大约 63% 把握，进度条不承诺一定算得完
                    const ratio = Math.min(0.97, 1 - Math.exp(-hashes / Math.max(1, expected)))
                    fill.style.width = `${Math.round(ratio * 100)}%`
                    meta.textContent = `${hashes.toLocaleString()} hashes`
                }

                await new Promise((resolve) => setTimeout(resolve, 0))
            }
        }

        run()

        return true
    }

    // ———— 交卷 ————

    async submitAnswer(answer, behavior)
    {
        if(this.state !== 'challenge' || !this.challenge || this.destroyed)
            return

        const challenge = this.challenge
        const seq = this.requestSeq

        this.clearTimers()
        this.abortListeners()
        this.setState('verifying')

        const result = await this.post(this.options.answerUrl, {
            id: challenge.id,
            answer,
            behavior: behavior || {}
        })

        if(seq !== this.requestSeq || this.destroyed || this.challenge !== challenge)
            return

        if(result.ok && result.data && result.data.token)
        {
            const expiresIn = Math.max(30, Number(result.data.expiresIn) || 300)

            this.challenge = null
            this.token = String(result.data.token)
            this.tokenExpiresAt = Date.now() + expiresIn * 1000
            this.setState('verified')

            if(typeof this.options.onVerified === 'function')
            {
                try
                {
                    this.options.onVerified(this.token, this)
                }
                catch(error)
                {
                    console.error('HumanVerify onVerified 出错：', error)
                }
            }

            // 通行证快过期前自动换一道新题，保证“已验证”状态可信
            this.later(() =>
            {
                if(this.state === 'verified' && this.challenge === null)
                    this.refresh()
            }, Math.max(3000, (expiresIn - 15) * 1000))

            return
        }

        const data = result.data || {}
        const error = data.error || result.error

        if(error === 'expired')
        {
            this.showError(this.strings.expired, 800)
            return
        }

        if(error === 'failed')
        {
            const attemptsLeft = Number(data.attemptsLeft) || 0

            this.errorText.textContent = attemptsLeft > 0 ? `${this.strings.wrong} (${attemptsLeft})` : this.strings.wrong
            this.setState('error')

            // 还有剩余次数就重试同一题，否则换新题
            this.later(() =>
            {
                if(this.state !== 'error' || seq !== this.requestSeq)
                    return

                if(attemptsLeft > 0 && this.challenge === challenge)
                    this.retryCurrent()
                else
                    this.refresh()
            }, 900)

            return
        }

        if(result.network)
        {
            this.showError(this.strings.network)
            return
        }

        this.showError(this.strings.error)
    }
}
