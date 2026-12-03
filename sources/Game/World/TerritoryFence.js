import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { freezeMatrix } from '../utilities/freezeMatrix.js'

/**
 * 领地围栏：沿 Territory.bounds 的矩形四边逐段首尾拼接石栏板，把整块领地围起来
 *
 * 资产 static/garden/stoneFence.glb（manifest key = stoneFence）经 process.js 归一化后为
 * 2 × 0.773 × 0.216 m，长度轴为局部 X、底面中心为原点，故按各边方向绕 Y 旋转后逐段摆放。
 *
 * 若某段查不到地面（地图边缘）或地面低于水面（海里），栏板改坐在 y = 0（水面之上），
 * 使整圈围栏首尾连续、且不会沉到水下。
 *
 * 性能：石栏板单段约 7.5 万三角形，全圈 130 段。逐段 clone 会产生 130 个场景节点、
 * 130 次 draw call 和 130 个固定刚体。这里改为每条边一个 InstancedMesh（共 4 个），
 * 碰撞体合并进单个固定刚体，绘制与场景遍历开销都大幅下降。
 *
 * 几何面数：原始 74,998 三角形/段 × 130 段 ≈ 975 万，是全项目最大的单项。用
 * gltf-transform + meshoptimizer 离线减面到 11,376 三角形/段（约 15%，error 0.02，
 * 保留 UV 与法线），全圈降到约 148 万；5 米近景截图对比，回纹镂空、望柱与栏板轮廓
 * 无肉眼差异。继续降低 ratio 已无效果（UV 接缝把可合并的边界锁死，约 1.14 万触底）。
 */
export class TerritoryFence
{
    constructor()
    {
        this.game = Game.getInstance()

        // 单段栏板长度，需与 manifest stoneFence 的 normalize.target 保持一致
        this.segmentLength = 2

        // 距离 LOD：记录每块实例网格的远/近版本与中心点
        this.lods = []
        this.lodDistance = 22

        this.setFromBounds()

        this.game.ticker.events.on('tick', () =>
        {
            this.updateLods()
        }, 10)
    }

    async setFromBounds()
    {
        const bounds = this.game.territory.bounds
        if(!bounds)
            return

        const compressed = !!import.meta.env.VITE_COMPRESSED
        const compressedSuffix = compressed ? '-compressed' : ''

        let resource = null
        let resourceFar = null
        try
        {
            const resources = await this.game.resourcesLoader.load([
                [ 'stoneFence', `garden/stoneFence-low${compressedSuffix}.glb?cb=1`, 'gltf' ]
            ])
            resource = resources.stoneFence
        }
        catch(error)
        {
            console.log(`TerritoryFence > Couldn't load stoneFence: ${error}`)
            return
        }

        // 远景低模单独加载：失败时仅退化为不使用 LOD，不影响近景栏板
        try
        {
            const resourcesFar = await this.game.resourcesLoader.load([
                [ 'stoneFenceFar', 'garden/stoneFence-far.glb', 'gltf' ]
            ])
            resourceFar = resourcesFar.stoneFenceFar
        }
        catch(error)
        {
            console.log(`TerritoryFence > Couldn't load stoneFenceFar: ${error}`)
        }

        if(!resource)
            return

        // 解析一次原型：剥掉 GLB 内的碰撞体节点并更新材质，之后所有段共享
        // 同一份几何体/材质，交给 InstancedMesh 复用
        const prototype = resource.scene.clone(true)
        this.game.objects.getFromModel(prototype, {}, {})
        this.game.materials.updateObject(prototype)
        prototype.updateMatrixWorld(true)

        const parts = []
        prototype.traverse((child) =>
        {
            if(child.isMesh)
            {
                // 石栏板是纯装饰：投影会让阴影 pass 多出近千万三角形
                child.castShadow = false
                child.receiveShadow = true

                parts.push({
                    geometry: child.geometry,
                    material: child.material,
                    matrix: child.matrixWorld.clone(),
                })
            }
        })

        if(parts.length === 0)
            return

        // 远景低模：约 2,900 三角形/段，只用于 lodDistance 之外的段落
        const partsFar = []
        if(resourceFar)
        {
            const prototypeFar = resourceFar.scene.clone(true)
            this.game.materials.updateObject(prototypeFar)
            prototypeFar.updateMatrixWorld(true)

            prototypeFar.traverse((child) =>
            {
                if(child.isMesh)
                {
                    child.castShadow = false
                    child.receiveShadow = true

                    partsFar.push({
                        geometry: child.geometry,
                        material: child.material,
                        matrix: child.matrixWorld.clone(),
                    })
                }
            })
        }

        // 矩形四角，按顺时针首尾相连（北 → 东 → 南 → 西）
        const corners = [
            { x: bounds.minX, z: bounds.minZ },
            { x: bounds.maxX, z: bounds.minZ },
            { x: bounds.maxX, z: bounds.maxZ },
            { x: bounds.minX, z: bounds.maxZ },
        ]

        const colliders = []
        for(let i = 0; i < corners.length; i++)
            this.addEdge(corners[i], corners[(i + 1) % corners.length], parts, partsFar, colliders)

        // 全圈碰撞体合并为一个固定刚体（原先是每段一个，共 130 个刚体）
        if(colliders.length > 0)
        {
            this.game.objects.add(
                null,
                {
                    type: 'fixed',
                    colliders: colliders,
                }
            )
        }
    }

    addEdge(_start, _end, _parts, _partsFar, _colliders)
    {
        const directionX = _end.x - _start.x
        const directionZ = _end.z - _start.z
        const lineLength = Math.hypot(directionX, directionZ)

        // 按单段长度等分数，步长用实际等分长度（与 2m 的差可忽略），保证首尾相接
        const count = Math.max(1, Math.round(lineLength / this.segmentLength))
        const stepX = directionX / count
        const stepZ = directionZ / count

        // 绕 Y 旋转使栏板局部 +X（长度轴）对齐该边方向
        const rotation = new THREE.Quaternion().setFromEuler(
            new THREE.Euler(0, Math.atan2(- directionZ, directionX), 0)
        )

        const placements = []
        const placementMatrix = new THREE.Matrix4()

        for(let i = 0; i < count; i++)
        {
            const x = _start.x + stepX * (i + 0.5)
            const z = _start.z + stepZ * (i + 0.5)

            // 跳过轨道旁的段（供火车过）
            const trackPath = this.game.train?.trackPath
            if(trackPath && trackPath.isNearTrack(x, z, 4))
                continue

            let y = this.getGroundElevation(x, z)

            // 没有地面（地图边缘）或地面低于水面（在海里）：栏板改坐在 y = 0，
            // 与岸边陆地上的段落（y ≈ 0）平齐，整圈连续且不会沉到水下
            if(y === null || y < this.game.water.surfaceElevation)
                y = 0

            placementMatrix.compose(
                new THREE.Vector3(x, y, z),
                rotation,
                new THREE.Vector3(1, 1, 1)
            )
            placements.push(placementMatrix.clone())

            // 用更高、更厚、且下探到地面以下的碰撞体替换 GLB 自带的薄 cuboid：
            //  · 高到 y = 1.5m —— 车辆高速冲撞也翻不过去
            //  · 下探到 y = -0.5m —— 车头无法从栏板下方钻过
            //  · 厚 0.3m —— 降低高速穿透，且相邻两段在转角处互相咬合不留缝
            // 视觉上仍是一块 0.773m 高的石栏板
            _colliders.push({
                shape: 'cuboid',
                parameters: [ 1, 1, 0.15 ],
                position: { x: x, y: y + 0.5, z: z },
                quaternion: rotation,
            })
        }

        if(placements.length === 0)
            return

        // 每条边、每种材质按 4 段一组切块建 InstancedMesh：
        // 整条边做成一个实例网格会让视锥剔除失效（只要边有任一段在视野内就整条绘制）。
        // 实测（只渲染两圈围栏，俯视全圈 / 围栏近景，draw call / 三角形）：
        //   2 段/块 → 33 / 18.2 万；近景 27 / 10.8 万
        //   4 段/块 → 28 / 21.7 万；近景 23 / 10.8 万
        //   8 段/块 → 25 / 27.0 万；近景 22 / 16.0 万
        //   16 段/块 → 23 / 28.1 万；近景 21 / 21.8 万
        // 取 4：比 8 段/块少 20%～33% 三角形，draw call 只多 1～3 个；再降到 2 收益递减。
        // 块跨度由 16 m 降到 8 m 后，距离 LOD（22 m 阈值）的块中心更贴近实际位置，切换更准。
        const chunkSize = 4
        const matrix = new THREE.Matrix4()

        for(let partIndex = 0; partIndex < _parts.length; partIndex++)
        {
            const part = _parts[partIndex]
            const partFar = _partsFar[partIndex] || null

            for(let start = 0; start < placements.length; start += chunkSize)
            {
                const chunk = placements.slice(start, start + chunkSize)

                const instance = new THREE.InstancedMesh(part.geometry, part.material, chunk.length)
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
                freezeMatrix(instance)

                // 该块的中心点，供距离 LOD 判定
                const center = new THREE.Vector3()
                for(const placement of chunk)
                    center.add(new THREE.Vector3().setFromMatrixPosition(placement))
                center.multiplyScalar(1 / chunk.length)

                const lod = { near: instance, far: null, center }

                if(partFar)
                {
                    const far = new THREE.InstancedMesh(partFar.geometry, partFar.material, chunk.length)
                    far.castShadow = false
                    far.receiveShadow = true
                    far.frustumCulled = true
                    far.visible = false

                    for(let i = 0; i < chunk.length; i++)
                    {
                        matrix.copy(partFar.matrix).premultiply(chunk[i])
                        far.setMatrixAt(i, matrix)
                    }

                    far.instanceMatrix.needsUpdate = true
                    far.computeBoundingSphere()

                    this.game.scene.add(far)
                    freezeMatrix(far)

                    lod.far = far
                }

                this.lods.push(lod)
            }
        }
    }

    updateLods()
    {
        if(this.lods.length === 0)
            return

        const cameraPosition = this.game.view.camera.position

        for(const lod of this.lods)
        {
            const nearVisible = cameraPosition.distanceTo(lod.center) < this.lodDistance
            lod.near.visible = nearVisible

            if(lod.far)
                lod.far.visible = !nearVisible
        }
    }

    getGroundElevation(_x, _z)
    {
        const startY = 50

        // 采样点正好落在地形边界（±96）时，竖直射线会擦不到 heightfield 而查不到地面。
        // 故把采样点向内收 0.5m（只影响取高度，栏板仍摆在原坐标 _x/_z）。
        const halfSize = this.game.terrain.size * 0.5
        const inset = 0.5
        const sampleX = Math.min(Math.max(_x, - halfSize + inset), halfSize - inset)
        const sampleZ = Math.min(Math.max(_z, - halfSize + inset), halfSize - inset)

        const ray = new this.game.RAPIER.Ray({ x: sampleX, y: startY, z: sampleZ }, { x: 0, y: - 1, z: 0 })

        // 只接受「地面」分类的碰撞体（heightfield 大地 + 地基），否则射线会打到边界线上
        // 的其它固定物件（场景装饰等）或已摆好的栏板顶面，导致栏板被架在半空
        const floorGroups = this.game.physics.categories.floor
        const hit = this.game.physics.world.castRay(
            ray, 100, true,
            undefined, undefined, undefined, undefined,
            (collider) => collider.collisionGroups() === floorGroups
        )

        return hit ? startY - hit.timeOfImpact : null
    }
}
