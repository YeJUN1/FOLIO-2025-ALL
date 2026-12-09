import * as THREE from 'three/webgpu'
import { color as tslColor, Fn, texture, uniform, uv, vec3, vec4 } from 'three/tsl'
import gsap from 'gsap'
import { Game } from '../Game.js'
import { I18n } from '../I18n.js'
import { InteractivePoints } from '../InteractivePoints.js'
import { smallestAngle } from '../utilities/maths.js'

/**
 * 岛屿智能体 ARIA
 *
 * - 固定在默认出生点旁的低多边形小机器人，纯 three.js 几何体拼装（不依赖外部模型）
 * - 悬浮：整体上下浮沉、光环与环绕碎片旋转、发光核心呼吸、随机眨眼
 * - 注视：玩家进入 18m 内时整体平滑转向玩家，离开后回到初始朝向
 * - 头顶名牌常驻并始终面向相机；靠近 2.5m 出现交互点，按 E 说一句台词
 * - 两套形象可切换：classic（几何体）与 avatar（混元生成 GLB），选择存 localStorage
 */

const SKIN_STORAGE_KEY = 'folioAgentSkin'
const SKINS = [
    { id: 'classic', label: 'Classic' },
    { id: 'avatar', label: 'Hunyuan Avatar' },
]

const LINES = [
    '你好，旅人。这座岛上有好几块私人地盘，闯进去会被赶出来。',
    '按 C 可以下车走走，按 R 把车翻回来。',
    '地图在出生点旁边的 kiosk 上，能看见所有人的地盘边界。',
    '我就在这儿待着。需要我的时候，靠近按 E。',
    '这里的每一棵树都是手摆的——别撞它们。',
]

export class Agent
{
    constructor()
    {
        this.game = Game.getInstance()

        this.facing = 0
        this.initialFacing = 0
        this.blinkAt = 4
        this.distance = Infinity
        this.skin = this.readSkin()
        this.avatarModel = null
        this.avatarLoadingPromise = null

        this.setAnchor()
        this.setVisual()
        this.setLabel()
        this.setInteraction()
        this.setDebug()

        this.setSkin(this.skin, false)

        this.game.ticker.events.on('tick', () =>
        {
            this.update()
        }, 7)
    }

    /**
     * 固定在龚浩翔领地（x -96~-13.5，z 23~80）内，
     * 避开与陈艾琳的交叠带（z 23~46），落在其特殊出生点 (-40, 55) 西北侧空地
     */
    setAnchor()
    {
        this.anchor = new THREE.Vector3(-48, 0, 62)

        // 初始面向龚浩翔的特殊出生点
        this.facing = Math.atan2(-40 - this.anchor.x, 55 - this.anchor.z)
        this.initialFacing = this.facing

        const startY = 50
        const ray = new this.game.RAPIER.Ray(
            { x: this.anchor.x, y: startY, z: this.anchor.z },
            { x: 0, y: - 1, z: 0 }
        )
        const hit = this.game.physics.world.castRay(ray, 100, true)

        // 若落点在深海，至少浮在水面上方
        this.groundY = Math.max(hit ? startY - hit.timeOfImpact : 0, this.game.water.surfaceElevation)
        this.anchor.y = this.groundY + 1.32
    }

    setVisual()
    {
        // 整体（负责朝向）
        this.group = new THREE.Group()
        this.group.position.copy(this.anchor)
        this.group.rotation.y = this.facing
        this.group.scale.setScalar(1.12)
        this.game.scene.add(this.group)

        // 浮动层（负责浮沉与轻微摆动）
        this.bob = new THREE.Group()
        this.group.add(this.bob)

        // 经典几何体形象
        this.classicGroup = new THREE.Group()
        this.bob.add(this.classicGroup)

        // 混元 GLB 形象（首次选择时才加载）
        this.avatarGroup = new THREE.Group()
        this.avatarGroup.visible = false
        this.bob.add(this.avatarGroup)

        // 材质
        const shellMaterial = new THREE.MeshStandardMaterial({
            color: '#e4f1ff',
            emissive: '#1b4a5a',
            emissiveIntensity: 0.35,
            roughness: 0.35,
            metalness: 0.15,
            flatShading: true,
        })
        const visorMaterial = new THREE.MeshStandardMaterial({
            color: '#12202e',
            roughness: 0.2,
            metalness: 0.55,
            flatShading: true,
        })

        // 发光（眼睛 / 天线 / 光环共用一套强度）
        this.glowIntensity = uniform(2.4)
        this.glowMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true })
        this.glowMaterial.colorNode = tslColor('#7ef2ff').mul(this.glowIntensity)

        // 身体：低多边形球体
        this.body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.46, 1), shellMaterial)
        this.body.castShadow = true
        this.body.receiveShadow = true
        this.classicGroup.add(this.body)

        // 面罩：压扁的深色球，略向前凸
        const visor = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), visorMaterial)
        visor.scale.set(1.05, 0.82, 0.6)
        visor.position.set(0, 0.03, 0.33)
        visor.castShadow = true
        this.classicGroup.add(visor)

        // 眼睛
        this.eye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), this.glowMaterial)
        this.eye.scale.set(1, 1.12, 0.5)
        this.eye.position.set(0, 0.05, 0.5)
        this.classicGroup.add(this.eye)

        // 两侧耳罩
        const earGeometry = new THREE.CylinderGeometry(0.09, 0.09, 0.08, 8)
        for(const side of [- 1, 1])
        {
            const ear = new THREE.Mesh(earGeometry, visorMaterial)
            ear.rotation.z = Math.PI * 0.5
            ear.position.set(side * 0.45, 0.02, 0)
            ear.castShadow = true
            this.classicGroup.add(ear)

            const earGlow = new THREE.Mesh(new THREE.CircleGeometry(0.045, 12), this.glowMaterial)
            earGlow.rotation.y = side * Math.PI * 0.5
            earGlow.position.set(side * 0.5, 0.02, 0)
            this.classicGroup.add(earGlow)
        }

        // 头顶天线
        const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 6), visorMaterial)
        antenna.position.set(0, 0.6, 0)
        this.classicGroup.add(antenna)

        const antennaTip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), this.glowMaterial)
        antennaTip.position.set(0, 0.77, 0)
        this.classicGroup.add(antennaTip)

        // 腰间的水平光环
        this.halo = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.018, 6, 40), this.glowMaterial)
        this.halo.rotation.x = Math.PI * 0.5
        this.halo.position.y = - 0.36
        this.classicGroup.add(this.halo)

        // 倾斜轨道环（绕身体转）
        this.orbit = new THREE.Group()
        this.classicGroup.add(this.orbit)

        const orbitRing = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.014, 6, 48), this.glowMaterial)
        orbitRing.rotation.x = Math.PI * 0.5
        orbitRing.rotation.z = 0.28
        this.orbit.add(orbitRing)

        // 轨道上的小方块碎片
        const shardGeometry = new THREE.BoxGeometry(0.07, 0.07, 0.07)
        this.shards = []
        for(let i = 0; i < 3; i++)
        {
            const angle = (i / 3) * Math.PI * 2
            const shard = new THREE.Mesh(shardGeometry, this.glowMaterial)
            shard.position.set(Math.cos(angle) * 0.72, 0, Math.sin(angle) * 0.72)
            shard.rotation.set(angle, angle * 0.5, 0)
            this.orbit.add(shard)
            this.shards.push(shard)
        }

        // 地面假阴影
        this.shadow = new THREE.Mesh(
            new THREE.CircleGeometry(0.42, 24),
            new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0, 0, 0), transparent: true, opacity: 0.28, depthWrite: false })
        )
        this.shadow.rotation.x = - Math.PI * 0.5
        this.shadow.position.set(this.anchor.x, this.groundY + 0.03, this.anchor.z)
        this.game.scene.add(this.shadow)
    }

    setLabel()
    {
        // 画布：黑底白字，白色通道当作 alpha 用
        const width = 512
        const height = 128
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height

        const context = canvas.getContext('2d')
        context.fillStyle = '#000000'
        context.fillRect(0, 0, width, height)

        context.textAlign = 'center'
        context.textBaseline = 'middle'
        context.fillStyle = '#ffffff'

        context.font = `700 64px "Amatic SC"`
        context.fillText('ARIA', width * 0.5, height * 0.42)

        context.font = `700 24px "Nunito"`
        context.fillText('ISLAND AGENT', width * 0.5, height * 0.78)

        const labelTexture = new THREE.Texture(canvas)
        labelTexture.minFilter = THREE.LinearFilter
        labelTexture.magFilter = THREE.LinearFilter
        labelTexture.generateMipmaps = false
        labelTexture.needsUpdate = true

        const labelMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
        labelMaterial.outputNode = Fn(() =>
        {
            const mask = texture(labelTexture, uv()).r
            return vec4(vec3(0.75, 0.96, 1).mul(2), mask)
        })()

        this.label = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.475), labelMaterial)
        this.label.renderOrder = 5
        this.game.scene.add(this.label)
    }

    setInteraction()
    {
        this.interactivePoint = this.game.interactivePoints.create(
            new THREE.Vector3(this.anchor.x, this.anchor.y + 1.5, this.anchor.z),
            '和 ARIA 打个招呼 — 按 E',
            InteractivePoints.ALIGN_LEFT,
            InteractivePoints.STATE_CONCEALED,
            () =>
            {
                this.talk()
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
    }

    // ---- 形象切换 ----

    readSkin()
    {
        const stored = localStorage.getItem(SKIN_STORAGE_KEY)

        return SKINS.some(item => item.id === stored) ? stored : 'classic'
    }

    getSkinLabel()
    {
        return SKINS.find(item => item.id === this.skin)?.label || 'Classic'
    }

    cycleSkin()
    {
        const index = SKINS.findIndex(item => item.id === this.skin)
        this.setSkin(SKINS[(index + 1) % SKINS.length].id)
    }

    setSkin(skin, notify = true)
    {
        if(!SKINS.some(item => item.id === skin))
            skin = 'classic'

        this.skin = skin
        localStorage.setItem(SKIN_STORAGE_KEY, skin)

        if(skin === 'classic' || this.avatarModel)
        {
            this.applySkinVisibility()

            if(notify)
                this.showSkinNotification()

            return
        }

        // 首次切到混元形象：加载完成后再替换
        this.loadAvatar().then((model) =>
        {
            if(!model)
            {
                this.skin = 'classic'
                localStorage.setItem(SKIN_STORAGE_KEY, 'classic')
                this.applySkinVisibility()

                if(notify)
                {
                    this.game.notifications.show(/* html */`
                        <div class="top"><div class="title">ARIA</div></div>
                        <div class="bottom"><div class="description">混元形象还没准备好，先保持默认造型。</div></div>
                    `, '', 3)
                }

                return
            }

            this.applySkinVisibility()

            if(notify)
                this.showSkinNotification()
        })
    }

    applySkinVisibility()
    {
        const showingAvatar = this.skin === 'avatar' && !!this.avatarModel
        this.classicGroup.visible = !showingAvatar
        this.avatarGroup.visible = showingAvatar
    }

    showSkinNotification()
    {
        const label = this.skin === 'avatar' ? I18n.t('options.value.hunyuan') : I18n.t('options.value.classic')

        this.game.notifications.show(/* html */`
            <div class="top"><div class="title">ARIA</div></div>
            <div class="bottom"><div class="description">${I18n.t('agent.skinChanged', { label })}</div></div>
        `, '', 2.5)
    }

    loadAvatar()
    {
        if(this.avatarModel)
            return Promise.resolve(this.avatarModel)

        if(this.avatarLoadingPromise)
            return this.avatarLoadingPromise

        const compressedSuffix = import.meta.env.VITE_COMPRESSED ? '-compressed' : ''

        this.avatarLoadingPromise = this.game.resourcesLoader
            .load([
                [ 'agentAvatar', `agent/agentAria${compressedSuffix}.glb?cb=1`, 'gltf' ],
            ])
            .then((resources) =>
            {
                const model = resources.agentAvatar.scene

                model.traverse((child) =>
                {
                    if(child.isMesh)
                    {
                        child.castShadow = true
                        child.receiveShadow = true
                        child.frustumCulled = false
                    }
                })

                this.game.materials.updateObject(model)

                // 混元模型正面朝 -Z（实测），转 180° 让它与 group 的朝向一致
                model.rotation.y = Math.PI

                // process.js 已缩放到 1.6m 并把底部归零；这里兜底再对齐一次
                const box = new THREE.Box3().setFromObject(model)
                const size = box.getSize(new THREE.Vector3())
                model.scale.setScalar(1.45 / Math.max(size.y, 0.0001))
                box.setFromObject(model)
                model.position.set(
                    - (box.min.x + box.max.x) * 0.5,
                    - box.min.y - 0.9,
                    - (box.min.z + box.max.z) * 0.5
                )

                this.avatarModel = model
                this.avatarGroup.add(model)

                return model
            })
            .catch((error) =>
            {
                console.warn('Agent > 混元形象加载失败', error)

                return null
            })

        return this.avatarLoadingPromise
    }

    talk()
    {
        const line = LINES[Math.floor(Math.random() * LINES.length)]

        this.game.notifications.show(/* html */`
            <div class="top">
                <div class="title">ARIA</div>
            </div>
            <div class="bottom">
                <div class="description">${line}</div>
            </div>
        `, '', 4)

        // 说的时候眼睛亮一下
        gsap.fromTo(this.glowIntensity, { value: 2.4 }, {
            value: 6,
            duration: 0.16,
            yoyo: true,
            repeat: 1,
            ease: 'power2.out',
            overwrite: true,
        })
    }

    update()
    {
        const player = this.game.player

        if(!player)
            return

        const delta = this.game.ticker.delta
        const elapsed = this.game.ticker.elapsed

        // 浮沉与轻微摆动
        const bob = Math.sin(elapsed * 1.35) * 0.085
        this.bob.position.y = bob
        this.bob.rotation.z = Math.sin(elapsed * 0.75) * 0.025
        this.bob.rotation.x = Math.cos(elapsed * 0.62) * 0.02

        // 光环与轨道
        this.halo.rotation.z += delta * 0.4
        this.orbit.rotation.y += delta * 0.55
        this.orbit.rotation.z = Math.sin(elapsed * 0.5) * 0.16

        for(let i = 0; i < this.shards.length; i++)
            this.shards[i].rotation.y += delta * (0.8 + i * 0.25)

        // 呼吸光
        this.glowIntensity.value = 2.1 + Math.sin(elapsed * 2.1) * 0.5

        // 眨眼
        if(elapsed > this.blinkAt)
        {
            this.blinkAt = elapsed + 2.6 + Math.random() * 3.4
            gsap.to(this.eye.scale, { y: 0.12, duration: 0.07, yoyo: true, repeat: 1, ease: 'power2.in', overwrite: true })
        }

        // 注视玩家
        const dx = player.position.x - this.anchor.x
        const dz = player.position.z - this.anchor.z
        this.distance = Math.hypot(dx, dz)

        const targetFacing = this.distance < 18 ? Math.atan2(dx, dz) : this.initialFacing
        this.facing += smallestAngle(this.facing, targetFacing) * Math.min(1, delta * 3)
        this.group.rotation.y = this.facing

        // 名牌跟随并面向相机
        this.label.position.set(this.anchor.x, this.anchor.y + bob + 1.18, this.anchor.z)
        this.label.quaternion.copy(this.game.view.camera.quaternion)

        // 影子随高度缩放
        this.shadow.scale.setScalar(1 - bob * 0.9)
    }

    setDebug()
    {
        if(!this.game.debug.active)
            return

        const debugPanel = this.game.debug.panel.addFolder({
            title: '🤖 Agent ARIA',
            expanded: false,
        })

        debugPanel.addButton({ title: 'say something' }).on('click', () =>
        {
            this.talk()
        })

        debugPanel.addButton({ title: 'cycle skin' }).on('click', () =>
        {
            this.cycleSkin()
        })
    }
}
