import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { InteractivePoints } from '../InteractivePoints.js'
import { smallestAngle } from '../utilities/maths.js'

/**
 * 边境牧羊犬「阿牧」（混元3D 生成，scripts 后处理后导出为 static/dog/dog.glb）
 * 摆在唐一琳的竹子围栏地盘里，纯视觉、不参与物理。
 *
 * 模型本身是没有任何骨骼的单网格（skins: 0 / animations: []），
 * 所以这里不靠骨骼动画，而是用「程序化动作」让它看起来是活的：
 *   - 呼吸起伏 / 走动时上下颠 + 左右摆 + 前倾（idle → walk → run 三档幅度）
 *   - 在 HOME 附近随机巡逻，跑/走速度不同，偶尔坐下
 *   - 玩家靠近就停下、转头看人、冒一句问候
 *   - 头顶气泡显示它说的话；按 Q 打开对话框，后端转发 DeepSeek 生成回答，
 *     再用浏览器 speechSynthesis 念出来（狼/狗腔调靠 pitch 抬高 + 语速加快）
 */

const HOME = { x: 51, z: -4.8 }
const TERRITORY = { minX: 16, maxX: 86, minZ: -37, maxZ: 27.4 }
const WANDER_RADIUS = 9
const WALK_SPEED = 1.15
const RUN_SPEED = 3.2
const PLAYER_NEAR_DISTANCE = 3.2
const PLAYER_NOTICE_DISTANCE = 12

const GREETINGS = [
    '汪！是你呀，我一直在围栏这儿守着。',
    '（摇尾巴）要摸摸头吗？',
    '汪汪！今天地盘很安全，放心逛。',
    '（歪头）你身上有零食的味道……',
]

export class Dog
{
    constructor()
    {
        this.game = Game.getInstance()

        this.ready = false
        this.state = 'idle'
        this.speed = 0
        this.target = null
        this.targetDeadline = 0
        this.nextThinkAt = 0
        this.sitUntil = 0
        this.facing = Math.PI
        this.groundTimer = 0
        this.pointSyncAt = - 1
        this.greetedAt = - Infinity

        this.bubbleVisibleUntil = 0

        this.chat = {
            messages: [],
            busy: false,
            voice: true,
        }

        this.setModel()
        this.setBubble()
        this.setInteraction()
        this.setChat()

        this.game.ticker.events.on('tick', () =>
        {
            this.update()
        }, 6)
    }

    /**
     * 模型
     */
    setModel()
    {
        const model = this.game.resources.dogModel.scene

        // 模型长度沿 X、最高点（耳朵）在 +X 一侧，即狗头朝 +X；转到面朝 +Z
        model.rotation.y = - Math.PI / 2

        // 放大两倍：头顶约 1.24m
        const targetHeight = 1.24
        let box = new THREE.Box3().setFromObject(model)
        const size = box.getSize(new THREE.Vector3())
        model.scale.setScalar(targetHeight / size.y)

        // 脚底对齐到原点，之后起伏/前倾都由 body 承担，不会把狗陷进地里
        box = new THREE.Box3().setFromObject(model)
        model.position.y = - box.min.y

        // 层级：root（朝向 + 世界坐标）→ body（程序化起伏）→ model（模型自身的朝向/缩放）
        this.body = new THREE.Group()
        this.body.add(model)

        this.root = new THREE.Group()
        this.root.add(this.body)
        this.root.position.set(HOME.x, 0, HOME.z)
        this.root.rotation.y = this.facing

        this.model = model

        this.game.objects.add({
            model: this.root
        })
    }

    /**
     * 头顶气泡（canvas → Sprite，始终面向相机）
     */
    setBubble()
    {
        this.bubbleCanvas = document.createElement('canvas')
        this.bubbleCanvas.width = 512
        this.bubbleCanvas.height = 256
        this.bubbleContext = this.bubbleCanvas.getContext('2d')

        this.bubbleTexture = new THREE.Texture(this.bubbleCanvas)
        this.bubbleTexture.colorSpace = THREE.SRGBColorSpace
        this.bubbleTexture.minFilter = THREE.LinearFilter
        this.bubbleTexture.magFilter = THREE.LinearFilter
        this.bubbleTexture.generateMipmaps = false

        this.bubbleMaterial = new THREE.SpriteMaterial({
            map: this.bubbleTexture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            depthTest: false,
        })

        this.bubble = new THREE.Sprite(this.bubbleMaterial)
        this.bubble.renderOrder = 8
        this.bubble.scale.set(1.75, 0.875, 1)
        this.bubble.position.set(0, 1.62, 0)
        this.bubble.visible = false
        this.root.add(this.bubble)
    }

    drawBubble(text)
    {
        const context = this.bubbleContext
        const width = this.bubbleCanvas.width
        const height = this.bubbleCanvas.height
        const padding = 26
        const tailHeight = 34
        const boxHeight = height - tailHeight - 8

        context.clearRect(0, 0, width, height)

        // 气泡主体
        this.roundedRect(context, 6, 6, width - 12, boxHeight, 30)
        context.fillStyle = 'rgba(255, 251, 242, 0.97)'
        context.fill()
        context.lineWidth = 6
        context.strokeStyle = 'rgba(60, 45, 35, 0.85)'
        context.stroke()

        // 小尾巴
        context.beginPath()
        context.moveTo(width * 0.5 - 22, boxHeight + 4)
        context.lineTo(width * 0.5 + 10, boxHeight + 4)
        context.lineTo(width * 0.5 - 46, height - 4)
        context.closePath()
        context.fillStyle = 'rgba(255, 251, 242, 0.97)'
        context.fill()
        context.stroke()

        // 文字
        const fontSize = 34
        const lineHeight = 42
        const maxWidth = width - padding * 2

        context.font = `600 ${fontSize}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`
        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillStyle = '#2b2118'

        const lines = this.wrapText(context, text, maxWidth, 4)
        const startY = boxHeight * 0.5 - ((lines.length - 1) * lineHeight) * 0.5

        for(let i = 0; i < lines.length; i++)
            context.fillText(lines[i], width * 0.5, startY + i * lineHeight)

        this.bubbleTexture.needsUpdate = true
    }

    roundedRect(context, x, y, width, height, radius)
    {
        context.beginPath()
        context.moveTo(x + radius, y)
        context.arcTo(x + width, y, x + width, y + height, radius)
        context.arcTo(x + width, y + height, x, y + height, radius)
        context.arcTo(x, y + height, x, y, radius)
        context.arcTo(x, y, x + width, y, radius)
        context.closePath()
    }

    // 中英文混排的贪心折行：中文逐字断，英文按词断
    wrapText(context, text, maxWidth, maxLines)
    {
        const tokens = String(text).match(/[\u4e00-\u9fa5]|[^\s\u4e00-\u9fa5]+|\s+/g) || []
        const lines = []
        let current = ''

        for(const token of tokens)
        {
            const candidate = current + token

            if(current && context.measureText(candidate.trim()).width > maxWidth)
            {
                lines.push(current.trim())
                current = token.trim()

                if(lines.length === maxLines)
                    break
            }
            else
            {
                current = candidate
            }
        }

        if(lines.length < maxLines && current.trim())
            lines.push(current.trim())

        // 超长就截断加省略号
        if(lines.length === maxLines)
        {
            let last = lines[maxLines - 1]

            while(last.length > 1 && context.measureText(last + '…').width > maxWidth)
                last = last.slice(0, - 1)

            lines[maxLines - 1] = last + (last.length < String(text).length ? '…' : '')
        }

        return lines.length ? lines : ['汪汪！']
    }

    showBubble(text, duration = 7)
    {
        if(!text)
            return

        this.drawBubble(text)
        this.bubble.visible = true
        this.bubbleVisibleUntil = this.game.ticker.elapsed + duration
        this.bubbleMaterial.opacity = 1
    }

    updateBubble(elapsed)
    {
        if(!this.bubble.visible)
            return

        if(elapsed > this.bubbleVisibleUntil)
        {
            this.bubbleMaterial.opacity -= 0.035

            if(this.bubbleMaterial.opacity <= 0)
            {
                this.bubbleMaterial.opacity = 0
                this.bubble.visible = false
            }
        }
    }

    /**
     * 按 Q 互动
     */
    setInteraction()
    {
        this.interactivePoint = this.game.interactivePoints.create(
            new THREE.Vector3(HOME.x, 1.6, HOME.z),
            '和边牧「阿牧」说话',
            InteractivePoints.ALIGN_LEFT,
            InteractivePoints.STATE_CONCEALED,
            () =>
            {
                this.game.modals.open('dog')
            },
            () =>
            {
                this.game.inputs.interactiveButtons.addItems([ 'interact' ])
            },
            () =>
            {
                this.game.inputs.interactiveButtons.removeItems([ 'interact' ])
            },
            () =>
            {
                this.game.inputs.interactiveButtons.removeItems([ 'interact' ])
            }
        )

        if(this.interactivePoint)
            this.interactivePoint.triggerRadius = 4
    }

    /**
     * 对话框
     */
    setChat()
    {
        this.messagesElement = document.querySelector('.js-dog-messages')
        this.formElement = document.querySelector('.js-dog-form')
        this.inputElement = document.querySelector('.js-dog-input')
        this.voiceElement = document.querySelector('.js-dog-voice')

        if(!this.formElement)
            return

        this.chat.voice = localStorage.getItem('dogVoice') !== 'off'
        this.updateVoiceButton()

        this.formElement.addEventListener('submit', (event) =>
        {
            event.preventDefault()

            const value = this.inputElement ? this.inputElement.value : ''

            if(this.inputElement)
                this.inputElement.value = ''

            this.send(value)
        })

        if(this.voiceElement)
        {
            this.voiceElement.addEventListener('click', () =>
            {
                this.chat.voice = !this.chat.voice
                localStorage.setItem('dogVoice', this.chat.voice ? 'on' : 'off')
                this.updateVoiceButton()

                if(!this.chat.voice && 'speechSynthesis' in window)
                    window.speechSynthesis.cancel()
            })
        }

        const modal = this.game.modals.items.get('dog')

        if(modal)
        {
            modal.events.on('opened', () =>
            {
                this.inputElement?.focus()
            })
        }

        this.renderMessages()
    }

    updateVoiceButton()
    {
        if(!this.voiceElement)
            return

        this.voiceElement.classList.toggle('is-off', !this.chat.voice)
        this.voiceElement.textContent = this.chat.voice ? '🔊 朗读开' : '🔇 朗读关'
    }

    async send(text)
    {
        const message = String(text || '').trim()

        if(!message || this.chat.busy)
            return

        this.chat.busy = true
        this.chat.error = null
        this.chat.messages.push({ role: 'user', content: message })
        this.renderMessages()

        try
        {
            const response = await fetch('/api/dog', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ messages: this.chat.messages.slice(- 8) }),
            })

            const json = await response.json().catch(() => null)

            if(!response.ok || !json || !json.reply)
            {
                this.chat.error = (json && json.message) || '狗狗没听见（AI 接口没有响应）'
            }
            else
            {
                this.chat.messages.push({ role: 'assistant', content: json.reply })
                this.showBubble(json.reply, 9)
                this.speak(json.reply)
            }
        }
        catch
        {
            this.chat.error = '连不上账号服务（/api/dog），先确认 3000 端口的服务在跑。'
        }
        finally
        {
            this.chat.busy = false
            this.renderMessages()
        }
    }

    renderMessages()
    {
        if(!this.messagesElement)
            return

        const escape = (value) => String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')

        const rows = this.chat.messages.slice(- 20).map((message) =>
        {
            const isDog = message.role === 'assistant'
            return /* html */`
                <div class="dog-message ${isDog ? 'is-dog' : 'is-player'}">
                    <span class="who">${isDog ? '阿牧' : '你'}</span>
                    <p>${escape(message.content)}</p>
                </div>
            `
        })

        if(this.chat.busy)
            rows.push(/* html */`<div class="dog-message is-dog is-typing"><span class="who">阿牧</span><p>汪汪…（正在想）</p></div>`)

        if(this.chat.error)
            rows.push(/* html */`<div class="dog-error">${escape(this.chat.error)}</div>`)

        this.messagesElement.innerHTML = rows.join('')
        this.messagesElement.scrollTop = this.messagesElement.scrollHeight
    }

    speak(text)
    {
        if(!this.chat.voice || !('speechSynthesis' in window))
            return

        const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 200))
        const isChinese = /[\u4e00-\u9fa5]/.test(text)

        utterance.lang = isChinese ? 'zh-CN' : 'en-US'
        utterance.rate = 1.08
        utterance.pitch = 1.35

        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(utterance)
    }

    /**
     * 地面高度
     */
    getGroundHeight(x, z)
    {
        if(!this.game.physics || !this.game.RAPIER)
            return null

        const ray = new this.game.RAPIER.Ray({ x, y: 5, z }, { x: 0, y: - 1, z: 0 })
        const hit = this.game.physics.world.castRay(ray, 12, true)

        return hit ? 5 - hit.timeOfImpact : null
    }

    /**
     * 行为：巡逻 / 停下 / 看人
     */
    think(elapsed)
    {
        this.sitUntil = 0

        // 抽几个候选点，跳过水里和太陡的位置
        for(let i = 0; i < 6; i++)
        {
            const angle = Math.random() * Math.PI * 2
            const radius = 2 + Math.random() * WANDER_RADIUS
            const x = HOME.x + Math.cos(angle) * radius
            const z = HOME.z + Math.sin(angle) * radius

            if(x < TERRITORY.minX + 4 || x > TERRITORY.maxX - 4 || z < TERRITORY.minZ + 4 || z > TERRITORY.maxZ - 4)
                continue

            const ground = this.getGroundHeight(x, z)

            if(ground === null)
                continue

            const waterLevel = this.game.water ? this.game.water.surfaceElevation : - 0.3

            if(ground < waterLevel + 0.05)
                continue

            if(Math.abs(ground - this.root.position.y) > 2)
                continue

            const run = Math.random() < 0.35

            this.target = { x, z }
            this.speed = run ? RUN_SPEED : WALK_SPEED
            this.state = run ? 'run' : 'walk'
            this.targetDeadline = elapsed + 30
            return
        }

        this.nextThinkAt = elapsed + 2 + Math.random() * 2
    }

    updateMovement(delta, elapsed)
    {
        const player = this.game.player
        const root = this.root

        if(!player)
            return

        const dx = player.position.x - root.position.x
        const dz = player.position.z - root.position.z
        const playerDistance = Math.hypot(dx, dz)
        const isChatting = this.game.modals?.current?.name === 'dog'

        if(isChatting || playerDistance < PLAYER_NEAR_DISTANCE)
        {
            // 玩家在身边（或正在聊天）：停住、转头看人、冒一句问候
            this.target = null
            this.speed = 0
            this.state = 'idle'
            this.sitUntil = 0
            this.nextThinkAt = elapsed + (isChatting ? 0.5 : 2)

            const targetFacing = Math.atan2(dx, dz)
            this.facing += smallestAngle(this.facing, targetFacing) * Math.min(1, delta * 7)

            if(!isChatting && elapsed - this.greetedAt > 25 && playerDistance < PLAYER_NEAR_DISTANCE)
            {
                this.greetedAt = elapsed
                this.showBubble(GREETINGS[Math.floor(Math.random() * GREETINGS.length)], 5)
            }
        }
        else if(this.target)
        {
            const targetX = this.target.x - root.position.x
            const targetZ = this.target.z - root.position.z
            const distance = Math.hypot(targetX, targetZ)

            if(distance < 0.45 || elapsed > this.targetDeadline)
            {
                this.target = null
                this.speed = 0
                this.state = 'idle'
                this.nextThinkAt = elapsed + 1.2 + Math.random() * 3
                this.sitUntil = Math.random() < 0.45 ? elapsed + 1.5 + Math.random() * 2.5 : 0
            }
            else
            {
                const step = Math.min(distance, this.speed * delta)
                root.position.x += (targetX / distance) * step
                root.position.z += (targetZ / distance) * step

                const targetFacing = Math.atan2(targetX, targetZ)
                this.facing += smallestAngle(this.facing, targetFacing) * Math.min(1, delta * 5)
            }
        }
        else if(elapsed > this.nextThinkAt)
        {
            this.think(elapsed)
        }

        // 玩家在附近但没贴上来时也转过去看一眼
        if(!this.target && playerDistance < PLAYER_NOTICE_DISTANCE && this.state === 'idle')
        {
            const targetFacing = Math.atan2(dx, dz)
            this.facing += smallestAngle(this.facing, targetFacing) * Math.min(1, delta * 2)
        }

        root.rotation.y = this.facing

        // 贴地（限频，别每帧都打射线）
        this.groundTimer -= delta

        if(this.groundTimer <= 0)
        {
            this.groundTimer = 0.2

            const ground = this.getGroundHeight(root.position.x, root.position.z)

            if(ground !== null)
                root.position.y += (ground - root.position.y) * 0.6
        }
    }

    updateBody(elapsed)
    {
        const speed = this.speed
        const moving = speed > 0
        const sitting = this.sitUntil > elapsed

        // 呼吸 / 走路起伏
        const bobAmplitude = speed > 2 ? 0.075 : moving ? 0.032 : 0.011
        const bobSpeed = speed > 2 ? 14 : moving ? 8.5 : 1.7
        const bob = Math.sin(elapsed * bobSpeed) * bobAmplitude

        this.body.position.y = bob - (sitting ? 0.03 : 0)

        // 跑起来前倾，坐下时胸口抬起
        const lean = speed > 2 ? 0.09 : moving ? 0.03 : 0
        const sittingLean = sitting ? - 0.16 : 0
        this.body.rotation.x += ((lean + sittingLean) - this.body.rotation.x) * 0.12

        // 走动时左右轻摆，静止时只有一点点
        const sway = speed > 2 ? 0.05 : moving ? 0.028 : 0.008
        this.body.rotation.z = Math.sin(elapsed * bobSpeed * 0.5) * sway
    }

    updatePoint(elapsed)
    {
        if(!this.interactivePoint)
            return

        if(elapsed - this.pointSyncAt < 0.25)
            return

        this.pointSyncAt = elapsed

        const x = this.root.position.x
        const z = this.root.position.z
        const point = this.interactivePoint

        if(Math.hypot(x - point.position.x, z - point.position.y) < 0.15)
            return

        this.game.interactivePoints.moveItem(point, x, this.root.position.y + 1.6, z)
        this.game.interactivePoints.needsTest = true
    }

    update()
    {
        const elapsed = this.game.ticker.elapsed
        const delta = Math.min(this.game.ticker.delta, 0.05)

        // 物理世界第一次 step 之前 raycast 打不到地形，等第一帧再贴地
        if(!this.ready)
        {
            const ground = this.getGroundHeight(this.root.position.x, this.root.position.z)

            if(ground !== null)
            {
                this.root.position.y = ground
                this.ready = true
            }
        }

        if(this.ready)
        {
            this.updateMovement(delta, elapsed)
            this.updateBody(elapsed)
            this.updatePoint(elapsed)
        }

        this.updateBubble(elapsed)
    }
}
