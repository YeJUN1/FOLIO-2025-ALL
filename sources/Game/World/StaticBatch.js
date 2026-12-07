import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/**
 * 静态几何合批
 * 把场景里大量独立的小 mesh 按「同一材质实例 + 相同属性集」合并成少数几个大 mesh。
 * 只处理不透明、非实例化、非骨骼、非动态的 mesh；原 mesh 只隐藏不删除，
 * 以免破坏物理体、引用、交互点。
 */

const SKIP_PATTERN = /vehicle|player|boat|sail|wheel|agent|puppet|whisper|confetti|rain|snow|lightning|fireball|tornado|leaf|leaves|water|grass|wind|trail|particle/i

const isDynamicChain = (start, root) =>
{
    let node = start
    while(node && node !== root)
    {
        if(node.userData && node.userData.dynamic)
            return true

        if(node.name && SKIP_PATTERN.test(node.name))
            return true

        node = node.parent
    }
    return false
}

export const staticBatch = (root, options = {}) =>
{
    const minGroup = options.minGroup || 2

    const groups = new Map()

    root.traverse((object) =>
    {
        if(!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || object.isBatchedMesh)
            return

        if(!object.visible)
            return

        if(!object.material || Array.isArray(object.material) || object.material.transparent)
            return

        if(!object.geometry || !object.geometry.attributes || !object.geometry.attributes.position || !object.geometry.attributes.normal)
            return

        if(isDynamicChain(object, root))
            return

        const attributesKey = Object.keys(object.geometry.attributes).sort().join(',')

        // 按 72m × 72m 空间分块，保证合批后每个 mesh 的包围球足够小、视锥剔除仍然有效
        object.updateWorldMatrix(true, false)
        const cellX = Math.floor(object.matrixWorld.elements[12] / 72)
        const cellZ = Math.floor(object.matrixWorld.elements[14] / 72)

        const key = [ object.material.uuid, object.geometry.index ? 1 : 0, attributesKey, cellX, cellZ ].join('|')

        if(!groups.has(key))
            groups.set(key, [])

        groups.get(key).push(object)
    })

    let batchCount = 0
    let mergedMeshCount = 0
    let savedTriangles = 0

    groups.forEach((meshes) =>
    {
        if(meshes.length < minGroup)
            return

        const geometries = []
        let valid = true

        for(const mesh of meshes)
        {
            mesh.updateWorldMatrix(true, false)

            let geometry = mesh.geometry.clone()

            // 统一属性，避免 merge 失败
            for(const attributeKey of Object.keys(geometry.attributes))
            {
                if(![ 'position', 'normal', 'uv', 'color' ].includes(attributeKey))
                    geometry.deleteAttribute(attributeKey)
            }

            // 缺 uv / color 的补一个，保证属性集一致
            if(!geometry.attributes.uv)
                geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((geometry.attributes.position.count) * 2), 2))

            if(!geometry.attributes.color && meshes[0].geometry.attributes.color)
                geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array((geometry.attributes.position.count) * 3).fill(1), 3))

            geometry.applyMatrix4(mesh.matrixWorld)

            if(!!geometry.index !== !!meshes[0].geometry.index)
            {
                if(meshes[0].geometry.index)
                    geometry = geometry.toNonIndexed()
                else
                {
                    valid = false
                    break
                }
            }

            geometries.push(geometry)
        }

        if(!valid || geometries.length === 0)
            return

        let mergedGeometry = null
        try
        {
            mergedGeometry = mergeGeometries(geometries, false)
        }
        catch(error)
        {
            mergedGeometry = null
        }

        if(!mergedGeometry)
        {
            geometries.forEach((geometry) => geometry.dispose())
            return
        }

        mergedGeometry.computeBoundingSphere()
        mergedGeometry.computeBoundingBox()

        const mergedMesh = new THREE.Mesh(mergedGeometry, meshes[0].material)
        mergedMesh.name = `staticBatch_${batchCount}`
        mergedMesh.castShadow = false
        mergedMesh.receiveShadow = false
        mergedMesh.matrixAutoUpdate = false
        mergedMesh.frustumCulled = true
        mergedMesh.updateMatrix()

        root.add(mergedMesh)

        for(const mesh of meshes)
        {
            mesh.visible = false
            savedTriangles += (mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count) / 3
        }

        mergedMeshCount += meshes.length
        batchCount++
    })

    if(batchCount > 0)
        console.log(`[StaticBatch] ${mergedMeshCount} meshes → ${batchCount} batches`)

    return { batchCount, mergedMeshCount }
}

export default staticBatch
