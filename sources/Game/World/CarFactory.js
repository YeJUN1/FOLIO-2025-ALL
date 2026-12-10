import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'

/**
 * 造车厂（腾讯混元 3D 生成，卡通低模，约 5 万面）
 *
 * 模型原点在底面中心，所以直接把它「站」在射线打到的地面上即可。
 * 想挪位置 / 改朝向 / 改大小，只改下面的 CONFIG。
 */
const CONFIG = {
    position: { x: - 57, z: - 17 },   // 龚浩翔围栏区（fenceEnclosureZone）中心偏南的平地
    yaw: 0,
    height: 8,              // 目标高度（米），模型会自动等比缩放到这个高度
    colliderRatio: 0.86,    // 碰撞体比视觉模型略小一点，避免贴墙卡住
}

export class CarFactory
{
    constructor(resource)
    {
        this.game = Game.getInstance()

        const model = resource.scene

        // 等比缩放到目标高度
        model.updateMatrixWorld(true)
        let box = new THREE.Box3().setFromObject(model)
        const size = box.getSize(new THREE.Vector3())
        model.scale.setScalar(CONFIG.height / size.y)

        model.updateMatrixWorld(true)
        box = new THREE.Box3().setFromObject(model)
        const scaledSize = box.getSize(new THREE.Vector3())

        // 从空中垂直向下打射线，找到落点处的地面高度
        const ray = new this.game.RAPIER.Ray(
            { x: CONFIG.position.x, y: 60, z: CONFIG.position.z },
            { x: 0, y: - 1, z: 0 }
        )
        const hit = this.game.physics.world.castRay(ray, 200, true)
        const groundY = hit ? 60 - hit.timeOfImpact : 0

        // 模型原点在底面，放在地面高度上就不会悬空 / 陷地
        model.rotation.y = CONFIG.yaw
        model.position.set(CONFIG.position.x, groundY, CONFIG.position.z)

        this.game.objects.add({ model })

        // 固定碰撞体：挡住玩家和车，避免直接穿模
        const half = {
            x: scaledSize.x * 0.5 * CONFIG.colliderRatio,
            y: scaledSize.y * 0.5,
            z: scaledSize.z * 0.5 * CONFIG.colliderRatio,
        }

        this.game.objects.add(
            null,
            {
                type: 'fixed',
                friction: 0.4,
                position: {
                    x: CONFIG.position.x,
                    y: groundY + scaledSize.y * 0.5,
                    z: CONFIG.position.z,
                },
                colliders: [
                    { shape: 'cuboid', parameters: [ half.x, half.y, half.z ] },
                ],
            }
        )
    }
}
