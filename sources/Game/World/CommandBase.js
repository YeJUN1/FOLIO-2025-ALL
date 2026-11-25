import * as THREE from 'three/webgpu'
import { color as tslColor, float as tslFloat, texture } from 'three/tsl'
import { Game } from '../Game.js'
import { InteractivePoints } from '../InteractivePoints.js'
import { MeshDefaultMaterial } from '../Materials/MeshDefaultMaterial.js'
import { COMMAND_BASE_CONFIG } from './commandBaseConfig.js'

/**
 * 指挥基地 → 整屏内嵌 DeepTutor（combo 模式）
 *
 * - 在原私塾位置摆一座「指挥基地」(commandbase.glb)
 * - 走近基地出现交互提示，按 Q（=interact）打开一个近全屏模态
 * - 模态里用 iframe 整屏加载 DeepTutor 的 /chat 页；combo 四段（对话·提问·测验·可视化）
 *   与 ask_user 答题交互全部由 DeepTutor 原生 UI 提供，游戏侧不再自研聊天
 * - 进入模态时才给 iframe 赋 src（加载 DeepTutor），关闭时清空 src（卸载，避免后台残留会话）
 *
 * 位置/朝向/缩放全部走 this.config，摆得不对就在浏览器里照着这几个数调（不用改逻辑）。
 * 摆放贴地复用 PandoraFence 的做法：直接读 world.floor 的 heightfield 顶点，
 * 因为构造时物理世界还没 step 过，射线打不到地面。
 */
export class CommandBase
{
    constructor()
    {
        this.game = Game.getInstance()

        this.config = {
            // 基地在世界里的落点（与 World.js 清树用同一坐标，改一处即可）
            position: { ...COMMAND_BASE_CONFIG.position },

            // 基地模型：整体缩放 + 绕 Y 朝向（哪一面是入口）。原始模型仅约 1m 见方，放大 12 倍成建筑尺度
            base: { scale: 12, rotationY: 0 },

            // 交互点（入口前）相对基地中心的水平偏移与离地高度
            point: { offsetX: 0, offsetZ: 9, height: 1.6, radius: 5 },

            // 按 Q 后整屏内嵌的 DeepTutor 聊天页
            deeptutor: { url: COMMAND_BASE_CONFIG.deeptutor.url },
        }

        this.group = new THREE.Group()
        this.game.scene.add(this.group)

        this.setModels()
        this.setPhysics()
        this.setInteractivePoint()
        this.setFrame()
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
        this.base = this.placeModel(this.game.resources.commandBaseModel, this.config.base, this.config.position.x, this.config.position.z)
    }

    /**
     * 给基地加固定碰撞箱（走 game.objects 的 rapier 静态体，和路灯/砖块同一套路）。
     * 半尺寸直接量放大后模型的包围盒 → 模型 scale 改多大，碰撞箱跟着变多大。
     * 水平方向收 15%，避免外观边缘还没碰到人就先被隐形墙“吸住”。
     */
    setPhysics()
    {
        const model = this.base?.model

        if(!model)
            return

        model.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(model)
        const center = box.getCenter(new THREE.Vector3())
        const size = box.getSize(new THREE.Vector3())
        const shrink = 0.85

        this.game.objects.add(
            null,
            {
                type: 'fixed',
                position: center,
                rotation: new THREE.Quaternion(),
                colliders: [ { shape: 'cuboid', parameters: [ size.x * shrink / 2, size.y / 2, size.z * shrink / 2 ], category: 'object' } ],
                onCollision: (force, position) =>
                {
                    this.game.audio.groups.get('hitDefault').playRandomNext(force, position)
                }
            },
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
            console.warn('CommandBase > 模型资源缺失，跳过摆放')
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
        // 并按材质名缓存导致模型串贴图。这里给每个网格单独造“真颜色”材质。
        this.applyMaterials(model)

        // 先在单位缩放下量一次包围盒，算出把底面压到地面所需的下沉量
        const box = new THREE.Box3().setFromObject(model)
        const size = box.getSize(new THREE.Vector3())
        const scale = _config.scale ?? 1
        const bottomOffset = box.min.y * scale

        model.scale.setScalar(scale)

        if(typeof _config.rotationY === 'number')
            model.rotation.y = _config.rotationY

        // rotation 会改变包围盒，重新量一次高度决定抬升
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
            '指挥基地 Command Base',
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

        // 基地入口前留一点余量，走近几步就能按 Q，不必精确站桩
        if(this.interactivePoint)
            this.interactivePoint.triggerRadius = point.radius ?? 5
    }

    // ── 内嵌 DeepTutor 模态 ──────────────────────────────────

    setFrame()
    {
        this.frame = document.querySelector('.js-commandbase-frame')

        if(!this.frame)
        {
            console.warn('CommandBase > 找不到 DeepTutor iframe，基地交互不可用')
            return
        }

        const modal = this.game.modals.items.get('commandbase')
        const nametags = document.querySelector('.js-nametags')

        // 打开时才加载 DeepTutor（进入才连，退出即卸载）
        modal?.events.on('opened', () =>
        {
            const src = this.frame.dataset.src || this.config.deeptutor.url

            if(src && this.frame.getAttribute('src') !== src)
                this.frame.setAttribute('src', src)

            // 头顶名牌浮层盖在模态上面挡视野 → 打开时整层隐藏
            if(nametags)
                nametags.style.display = 'none'

            // 把焦点交给 iframe，玩家可直接在 DeepTutor 里打字
            this.frame.focus()
        })

        // 关闭时清空 src，卸载内嵌页、释放焦点回游戏
        modal?.events.on('closed', () =>
        {
            this.frame.setAttribute('src', 'about:blank')
            this.frame.blur()

            if(nametags)
                nametags.style.display = ''
        })
    }

    openChat()
    {
        this.game.modals.open('commandbase')
    }
}
