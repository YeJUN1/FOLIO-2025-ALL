import * as THREE from 'three/webgpu'
import { color as tslColor, float as tslFloat, texture } from 'three/tsl'
import { Game } from '../Game.js'
import { InteractivePoints } from '../InteractivePoints.js'
import { MeshDefaultMaterial } from '../Materials/MeshDefaultMaterial.js'
import { CONFUCIUS_CONFIG } from './confuciusConfig.js'

/**
 * 孔子顾问（私塾 NPC）
 *
 * - 在蓝框标出的位置摆一座「私塾」(sishu.glb)，里面站一尊「孔子」(confucius.glb)
 * - 走近私塾门口出现交互提示，按 Q（=interact）打开对话面板
 * - 面板里用中文或英文提问，前端把 { messages } 发到 /api/advisor，
 *   由 account-login 服务端拼「孔子人设」转发 DeepSeek，回话贴回来
 *
 * 位置/朝向/缩放全部走 this.config，摆得不对就在浏览器里照着这几个数调（不用改逻辑）。
 * 摆放贴地复用 PandoraFence 的做法：直接读 world.floor 的 heightfield 顶点，
 * 因为构造时物理世界还没 step 过，射线打不到地面。
 */
export class Confucius
{
    constructor()
    {
        this.game = Game.getInstance()

        this.config = {
            // 蓝框在世界里的落点（与 World.js 清树用同一坐标，改一处即可）
            position: { ...CONFUCIUS_CONFIG.position },

            // 私塾：整体缩放 + 绕 Y 朝向（哪一面是门）
            sishu: { scale: 7, rotationY: 0 },

            // 孔子：立起来(rotationX) + 朝向 + 在私塾里的水平偏移 + 缩放
            // offsetZ 把他往门口挪、scale 放大，免得缩在屋里看不见
            confucius: { scale: 2.4, rotationX: Math.PI * 0.5, rotationY: 0, offsetX: 0, offsetZ: 3 },

            // 交互点（门口）相对私塾中心的水平偏移与离地高度
            point: { offsetX: 0, offsetZ: 4.5, height: 1.6, radius: 4 },
        }

        this.history = []

        this.group = new THREE.Group()
        this.game.scene.add(this.group)

        this.setModels()
        this.setInteractivePoint()
        this.setChat()
    }

    getGroundHeight(_x, _z)
    {
        const floor = this.game.world?.floor

        if(!floor?.physical?.colliders?.[0]?.shape?.heights)
            return 0

        const heights = floor.physical.colliders[0].shape.heights
        const rows = Math.round(Math.sqrt(heights.length))
        const size = this.game.terrain.size
        const indexX = Math.round(((_x / size) + 0.5) * (rows - 1))
        const indexZ = Math.round(((_z / size) + 0.5) * (rows - 1))

        return heights[indexZ + indexX * rows] ?? 0
    }

    setModels()
    {
        this.sishu = this.placeModel(this.game.resources.sishuModel, this.config.sishu, this.config.position.x, this.config.position.z)

        const confucius = this.config.confucius
        this.confucius = this.placeModel(
            this.game.resources.confuciusModel,
            confucius,
            this.config.position.x + confucius.offsetX,
            this.config.position.z + confucius.offsetZ,
        )
    }

    /**
     * 克隆一个 glb 资源、按目标缩放摆到 (x, z) 地面上，加进 this.group。
     * 用包围盒把模型最低点沉到地面（bottomOffset），避免悬空或陷地。
     */
    placeModel(_resource, _config, _x, _z)
    {
        if(!_resource?.scene)
        {
            console.warn('Confucius > 模型资源缺失，跳过摆放')
            return null
        }

        const model = _resource.scene.clone(true)

        model.traverse((child) =>
        {
            if(child.isMesh)
            {
                child.castShadow = true
                child.receiveShadow = true
            }
        })

        // 不走 game.materials.updateObject：那套卡通材质会把背光面染成蓝紫（baseColor×shadowColor）
        // 并按材质名缓存导致两个模型串贴图。这里给每个网格单独造“真颜色”材质。
        this.applyMaterials(model)

        // 先在单位缩放下量一次包围盒，算出把底面压到地面所需的下沉量
        const box = new THREE.Box3().setFromObject(model)
        const size = box.getSize(new THREE.Vector3())
        const scale = _config.scale ?? 1
        const bottomOffset = box.min.y * scale

        model.scale.setScalar(scale)

        if(typeof _config.rotationX === 'number')
            model.rotation.x = _config.rotationX

        if(typeof _config.rotationY === 'number')
            model.rotation.y = _config.rotationY

        // rotation 会改变包围盒，重新量一次高度决定抬升（rotationX 立起来的模型尤其需要）
        model.updateMatrixWorld(true)
        const rotatedBox = new THREE.Box3().setFromObject(model)

        const groundY = this.getGroundHeight(_x, _z)
        model.position.set(_x, groundY - rotatedBox.min.y, _z)

        this.group.add(model)

        return { model, size }
    }

    /**
     * 为混元导出的写实模型造一套“显示真实贴图颜色”的材质。
     * 关键：关掉 core shadow（背光面乘 shadowColor 的蓝紫）与 light bounce（朝地掺紫），
     * 保留 hasDropShadows 让它仍能接收地面投影、“坐”在地上。
     */
    applyMaterials(_model)
    {
        _model.traverse((child) =>
        {
            if(!child.isMesh)
                return

            const src = Array.isArray(child.material) ? child.material[0] : child.material

            const parameters = {
                hasCoreShadows: false,
                hasLightBounce: false,
                hasWater: false,
                hasDropShadows: true,
                hasFog: true,
            }

            if(src.map)
            {
                src.map.colorSpace = THREE.SRGBColorSpace
                parameters.colorNode = texture(src.map).rgb

                if(src.alphaMap)
                {
                    parameters.alphaNode = texture(src.alphaMap).g
                    parameters.transparent = true
                }
                else
                {
                    parameters.alphaNode = tslFloat(src.opacity ?? 1)
                    parameters.transparent = !!src.transparent
                }
            }
            else
            {
                parameters.colorNode = tslColor(src.color ?? new THREE.Color(0xffffff))
                parameters.alphaNode = tslFloat(src.opacity ?? 1)
                parameters.transparent = !!src.transparent
            }

            const material = new MeshDefaultMaterial(parameters)
            material.map = src.map ?? null
            child.material = material
        })
    }

    setInteractivePoint()
    {
        const point = this.config.point
        const x = this.config.position.x + point.offsetX
        const z = this.config.position.z + point.offsetZ
        const groundY = this.getGroundHeight(x, z)
        const position = new THREE.Vector3(x, groundY + point.height, z)

        this.interactivePoint = this.game.interactivePoints.create(
            position,
            '孔子 Confucius',
            InteractivePoints.ALIGN_RIGHT,
            InteractivePoints.STATE_CONCEALED,
            () =>
            {
                this.openChat()
            },
            () =>
            {
                this.game.inputs.interactiveButtons.addItems(['interact'])
            },
            () =>
            {
                this.game.inputs.interactiveButtons.removeItems(['interact'])
            },
            () =>
            {
                this.game.inputs.interactiveButtons.removeItems(['interact'])
            }
        )

        // 私塾门口留一点余量，走近几步就能按 Q，不必精确站桩
        if(this.interactivePoint)
            this.interactivePoint.triggerRadius = point.radius ?? 4
    }

    // ── 对话面板 ──────────────────────────────────────────────

    setChat()
    {
        this.elements = {
            modal: document.querySelector('.js-modal.confucius'),
            form: document.querySelector('.js-confucius-form'),
            input: document.querySelector('.js-confucius-input'),
            log: document.querySelector('.js-confucius-log'),
            submit: document.querySelector('.js-confucius-submit'),
        }

        if(!this.elements.form)
        {
            console.warn('Confucius > 找不到对话面板 DOM，问答不可用')
            return
        }

        this.elements.form.addEventListener('submit', (event) =>
        {
            event.preventDefault()
            this.ask()
        })

        // 面板关闭时把光标从输入框收回来，别让 ESC 之后还锁着打字
        this.game.modals.items.get('confucius')?.events.on('closed', () =>
        {
            this.elements.input?.blur()
        })
    }

    openChat()
    {
        this.game.modals.open('confucius')
    }

    addMessage(_role, _text)
    {
        const row = document.createElement('div')
        row.className = `msg is-${_role}`

        const bubble = document.createElement('div')
        bubble.className = 'bubble'
        bubble.textContent = _text

        row.appendChild(bubble)
        this.elements.log.appendChild(row)
        this.elements.log.scrollTop = this.elements.log.scrollHeight
    }

    setBusy(_busy)
    {
        this.busy = _busy
        this.elements.submit?.classList.toggle('is-busy', _busy)
        this.elements.input.disabled = _busy
    }

    async ask()
    {
        if(this.busy)
            return

        const text = (this.elements.input.value || '').trim()

        if(!text)
            return

        this.elements.input.value = ''
        this.addMessage('user', text)
        this.history.push({ role: 'user', content: text })
        this.setBusy(true)

        try
        {
            const response = await fetch('/api/advisor', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ messages: this.history }),
            })

            const data = await response.json().catch(() => null)

            if(!response.ok || !data?.ok)
            {
                const message = data?.message || '孔子暂时无法应答，稍后再试。'
                this.addMessage('confucius', message)
                return
            }

            const reply = data.reply
            this.history.push({ role: 'assistant', content: reply })
            this.addMessage('confucius', reply)
        }
        catch(error)
        {
            console.error('Confucius > 提问失败：', error)
            this.addMessage('confucius', '连不上私塾的先生（网络或服务没起来）。要问孔子，得先用 npm start 把账号服务一起拉起来。')
        }
        finally
        {
            this.setBusy(false)
            this.elements.input?.focus()
        }
    }
}
