/**
 * 冻结静态对象矩阵。
 *
 * matrixAutoUpdate = false         → 每帧不再用 position/quaternion/scale 重组局部矩阵
 * matrixWorldAutoUpdate = false    → 渲染器 updateMatrixWorld 直接跳过该子树
 *
 * 只用于确定不会移动的对象。实例矩阵（InstancedMesh.instanceMatrix）与
 * 着色器动画不受影响，仍可逐帧更新。
 */
export const freezeMatrix = (object) =>
{
    object.updateMatrixWorld(true)

    object.traverse((child) =>
    {
        child.matrixAutoUpdate = false
        child.matrixWorldAutoUpdate = false
    })
}
