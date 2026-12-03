import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { freezeMatrix } from '../utilities/freezeMatrix.js'

/**
 * 「划地盘」领地围栏（数据驱动、纯视觉）
 * 读取 static/territory/territory.json，把 static/territory/fence.glb（竖立的木板栏杆件，
 * 宽沿局部 X、底面在 y=0）沿每块领地矩形四周首尾相接摆成一圈，并在游戏地图（M 键）
 * 上为每块领地加上主人名字标注（所有人共享同一份 static 数据，天然同步）。
 *
 * - 每件用 physics 射线贴地（复用 Floor.js 的 heightfield 碰撞体），落不到地面时兜底到水面高度
 * - 纯视觉：模型名不含 physical，addFromModel 不创建碰撞体，玩家可穿过（性能与实现最简）
 * - 改围栏范围/密度/领地列表：只改 territory.json，无需动代码；重跑 scripts/territory-prepare.js 换件
 *
 * 性能：栏杆件单件约 1 万三角形，全图 245 件。逐件 clone 会产生 245 个场景节点、
 * 245 次 draw call（主 pass 与阴影 pass 各一份）以及 245 个 10 万三角形的独立网格。
 * 这里按「每条边、每 8 件一组」合并为 InstancedMesh：节点与 draw call 降到约 31 个，
 * 同时保留按空间块视锥剔除的粒度（整条边一个网格会让包围球横跨上百米，无法剔除）。
 *
 * 几何面数：原始 fence.glb 每件 1 万三角形，全图 245 件 = 245 万，是主 pass 的
 * 单项大头。用 gltf-transform + meshoptimizer 离线减面到每件 2206 三角形
 * （fence-low.glb，ratio 0.2 / error 0.01，保留 UV 与法线），全图降到 54 万；
 * 3 米近景截图与高模对比，尖顶、横档、板条轮廓无肉眼差异。
 */
export class Territory
{
    constructor()
    {
        this.game = Game.getInstance()
        this.items = []
        this.instances = []
        this.visible = true

        // 每 8 件一组：单组约 8 万三角形，视锥剔除粒度与绘制批次平衡
        this.chunkSize = 8

        this.setFromDescription()
    }

    async setFromDescription()
    {
        const cb = '?cb=1'

        let description = null
        try
        {
            const response = await fetch(`territory/territory.json${cb}`)
            if(response.ok)
                description = await response.json()
        }
        catch(error)
        {
            // 尚未配置领地，静默跳过
        }

        if(!description || !description.rect)
            return

        // 领地列表：territories 数组优先，兼容旧版单 rect（视作无名领地，只围不标）
        const territories = description.territories ?? [{ rect: description.rect, fence: true, label: false }]

        // 懒加载栏杆件
        let resource
        try
        {
            const resources = await this.game.resourcesLoader.load([
                [ 'territoryFence', `territory/fence-low-draco.glb${cb}`, 'gltf' ],
            ])
            resource = resources.territoryFence
        }
        catch(error)
        {
            console.log(`Territory > Couldn't load fence: ${error}`)
            return
        }

        if(!resource)
            return

        // 解析一次原型：剥掉 GLB 内的碰撞体节点并更新材质，之后所有件共享
        // 同一份几何体/材质，交给 InstancedMesh 复用（不再逐件 clone）
        const prototype = resource.scene.clone(true)
        // 与旧实现一致：GLB 根节点的变换不参与摆放（旧的逐件 clone 也覆盖了根节点的旋转/缩放）
        prototype.position.set(0, 0, 0)
        prototype.quaternion.identity()
        prototype.scale.set(1, 1, 1)
        this.game.objects.getFromModel(prototype, {}, {})
        this.game.materials.updateObject(prototype)
        prototype.updateMatrixWorld(true)

        const parts = []
        prototype.traverse((child) =>
        {
            if(child.isMesh)
            {
                parts.push({
                    geometry: child.geometry,
                    material: child.material,
                    matrix: child.matrixWorld.clone(),
                })
            }
        })

        if(parts.length === 0)
            return

        // 量出栏杆件的"件长"（局部 X 包围盒宽度），据此决定首尾相接的间距
        const bounds = new THREE.Box3().setFromObject(resource.scene)
        const pieceLength = bounds.max.x - bounds.min.x
        const scale = description.scale ?? 1
        const step = pieceLength * scale * (description.overlap ?? 1)

        const trackPath = this.game.train?.trackPath

        for(const territory of territories)
        {
            if(!(territory.fence ?? true))
                continue

            for(const side of this.getPerimeterSides(territory.rect, step))
            {
                const placements = []

                for(const point of side.points)
                {
                    // 过滤掉轨道旁的点（供火车过）
                    if(trackPath && trackPath.isNearTrack(point.x, point.z, 4))
                        continue

                    const groundY = this.getGroundElevation(point.x, point.z)
                    const minY = this.game.water.surfaceElevation + (description.minAboveWater ?? 0)
                    const y = Math.max(groundY, minY) + (description.yOffset ?? 0)

                    const matrix = new THREE.Matrix4().compose(
                        new THREE.Vector3(point.x, y, point.z),
                        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, side.rotationY, 0)),
                        new THREE.Vector3(scale, scale, scale)
                    )

                    placements.push(matrix)
                }

                this.buildInstances(placements, parts)
            }
        }

        this.setDebug()
    }

    /**
     * 按矩形四边分别返回有序点位：同一条边的点位连续，才能按 8 件一组切块，
     * 让每块的包围球只覆盖十几米，视锥剔除才有效。
     */
    getPerimeterSides(_rect, _step)
    {
        const { minX, maxX, minZ, maxZ } = _rect

        // 上/下两条边：沿世界 X 排布，件宽轴(X)对齐 X → rotationY = 0
        const top = { rotationY: 0, points: [] }
        const bottom = { rotationY: 0, points: [] }
        for(let x = minX; x <= maxX + 1e-6; x += _step)
        {
            bottom.points.push({ x: x, z: minZ })
            top.points.push({ x: x, z: maxZ })
        }

        // 左/右两条边：沿世界 Z 排布，件宽轴需转到 Z → rotationY = 90°
        const left = { rotationY: Math.PI / 2, points: [] }
        const right = { rotationY: Math.PI / 2, points: [] }
        for(let z = minZ; z <= maxZ + 1e-6; z += _step)
        {
            left.points.push({ x: minX, z: z })
            right.points.push({ x: maxX, z: z })
        }

        return [ top, bottom, left, right ]
    }

    buildInstances(_placements, _parts)
    {
        if(_placements.length === 0)
            return

        const matrix = new THREE.Matrix4()

        for(const part of _parts)
        {
            for(let start = 0; start < _placements.length; start += this.chunkSize)
            {
                const chunk = _placements.slice(start, start + this.chunkSize)

                const instance = new THREE.InstancedMesh(part.geometry, part.material, chunk.length)
                // 薄木板围栏的阴影在地面上只有几像素，但单件 1 万三角形：
                // 全圈投影会让阴影 pass 多出近百万三角形。与石栏板 / 竹林围栏保持一致，
                // 这些装饰围栏只接收阴影、不投射阴影。
                instance.castShadow = false
                instance.receiveShadow = true
                instance.frustumCulled = true

                for(let i = 0; i < chunk.length; i++)
                {
                    matrix.copy(part.matrix).premultiply(chunk[i])
                    instance.setMatrixAt(i, matrix)
                }

                instance.instanceMatrix.needsUpdate = true
                instance.computeBoundingSphere()

                this.game.scene.add(instance)
                // 实例矩阵上传后网格本身不再移动，冻结后跳过每帧矩阵遍历
                freezeMatrix(instance)

                this.instances.push(instance)
            }
        }

        // 保留逐件的可见性记录（调试面板按整体切换时仍需知道件数）
        for(const placement of _placements)
            this.items.push({ matrix: placement })
    }

    getGroundElevation(_x, _z)
    {
        const startY = 50
        const ray = new this.game.RAPIER.Ray({ x: _x, y: startY, z: _z }, { x: 0, y: - 1, z: 0 })
        const hit = this.game.physics.world.castRay(ray, 100, true)

        return hit ? startY - hit.timeOfImpact : 0
    }

    setVisible(_visible)
    {
        this.visible = _visible
        for(const instance of this.instances)
            instance.visible = _visible
    }

    setDebug()
    {
        if(!this.game.debug.active)
            return

        const debugPanel = this.game.debug.panel.addFolder({
            title: '🚧 Territory',
            expanded: false
        })

        debugPanel.addBinding(this, 'visible', { label: 'visible' }).on('change', () =>
        {
            this.setVisible(this.visible)
        })
    }
}
