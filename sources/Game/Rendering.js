import * as THREE from 'three/webgpu'
import { pass, mrt, output, emissive, renderOutput, vec4, uniform } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { Game } from './Game.js'
import { cheapDOF } from './Passes/cheapDOF.js'
import { casSharpen } from './Passes/casSharpen.js'

export class Rendering
{
    constructor()
    {
        this.game = Game.getInstance()

        // 景深采样档位（仅高画质）：低帧率时先降采样次数，再动阴影和分辨率
        this.dofSteps = []

        // 世界就绪后才允许自适应，避免加载阶段的低帧率误降画质
        this.adaptiveReady = false
        this.adaptiveReadyAt = Infinity

        if(this.game.debug.active)
        {
            this.debugPanel = this.game.debug.panel.addFolder({
                title: '📸 Rendering',
                expanded: false,
            })
        }
    }

    start()
    {
        this.setStats()
        this.setAdaptiveResolution()

        this.game.ticker.events.on('tick', () =>
        {
            this.render()
        }, 998)

        this.game.viewport.events.on('change', () =>
        {
            this.resize()
        })

        // 画质切换时同步调整各向异性过滤强度
        this.game.quality.events.on('change', () =>
        {
            this.setTextureQuality()
        })
    }

    /**
     * 预热材质管线：把首帧的 shader 编译提前到加载阶段完成。
     * 否则进入动画播放时每出现一种新材质都会卡住数百毫秒到数秒，
     * 在 WebGL 后端下尤其明显（会用到 KHR_parallel_shader_compile）。
     */
    async warmup()
    {
        if(!this.renderer || !this.renderer.compileAsync || !this.game.view?.camera)
            return

        try
        {
            await this.renderer.compileAsync(this.game.scene, this.game.view.camera)
        }
        catch(error)
        {
            console.warn('Rendering > Warmup failed', error)
        }
    }

    /**
     * 提升贴图在斜视角下的清晰度。
     * 高画质用满显卡支持的各向异性（通常 16x），低画质降到 4x 控制采样成本。
     * 遍历场景与材质 uniform，覆盖标准材质和自定义 NodeMaterial。
     */
    setTextureQuality()
    {
        const maxAnisotropy = this.renderer.getMaxAnisotropy?.() || 1
        const target = Math.min(maxAnisotropy, this.game.quality.level === 0 ? 16 : 4)
        const textures = new Set()

        const apply = (texture) =>
        {
            if(!texture?.isTexture || texture.isRenderTargetTexture || textures.has(texture))
                return

            textures.add(texture)

            if(texture.anisotropy === target)
                return

            texture.anisotropy = target
            texture.needsUpdate = true
        }

        this.game.scene.traverse((object) =>
        {
            const materials = Array.isArray(object.material)
                ? object.material
                : object.material ? [ object.material ] : []

            for(const material of materials)
            {
                for(const key in material)
                    apply(material[key])

                if(material.uniforms)
                {
                    for(const key in material.uniforms)
                        apply(material.uniforms[key]?.value)
                }
            }
        })
    }

    async setRenderer()
    {
        this.renderer = new THREE.WebGPURenderer({
            canvas: this.game.canvasElement,
            powerPreference: 'high-performance',
            forceWebGL: true,
            // 说明：本机实测 WebGPU 路径虽无主线程 shader 卡顿，但管线创建会拖慢呈现，
            // 进入时间从 7.8s 恶化到 13–25s，故暂时继续强制 WebGL
            // 高画质靠 1.5x 超采样抗锯齿，关闭 4x MSAA 以省带宽；低画质没有超采样，保留 MSAA
            antialias: this.game.quality.level !== 0
        })
        this.renderer.setSize(this.game.viewport.width, this.game.viewport.height)
        this.renderer.setPixelRatio(this.game.viewport.pixelRatio)
        this.renderer.sortObjects = false

        this.renderer.domElement.classList.add('experience')
        this.renderer.shadowMap.enabled = true
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
        this.renderer.setOpaqueSort((a, b) =>
        {
            return a.renderOrder - b.renderOrder
        })
        this.renderer.setTransparentSort((a, b) =>
        {
            return a.renderOrder - b.renderOrder
        })

        if(location.hash.match(/inspector/i))
        {
            // 只在带 #inspector 时加载：Inspector 仅用于调试，不应计入首屏体积
            import('three/addons/inspector/Inspector.js').then(({ Inspector }) =>
            {
                this.renderer.inspector = new Inspector()
            })
        }

        // Make the renderer control the ticker
        this.renderer.setAnimationLoop((elapsedTime) => { this.game.ticker.update(elapsedTime) })

        return this.renderer
            .init()
    }

    setPostprocessing()
    {
        this.postProcessing = new THREE.RenderPipeline(this.renderer)

        const scenePass = pass(this.game.scene, this.game.view.camera)
        const scenePassColor = scenePass.getTextureNode('output')

        this.bloomPass = bloom(scenePassColor)
        // 泛光 mip 数：高画质 3（原 5），光晕范围略收窄但省下多次降采样/模糊 pass
        this.bloomPass._nMips = this.game.quality.level === 0 ? 3 : 2
        this.bloomPass.threshold.value = 1
        this.bloomPass.strength.value = 0.25
        this.bloomPass.smoothWidth.value = 1

        this.cheapDOFPass = cheapDOF(renderOutput(scenePass))
        this.compositePass = this.cheapDOFPass.add(this.bloomPass)

        // 高画质在「景深 + 泛光」之后追加一次轻量锐化，抵消合成分辨率带来的柔化
        this.sharpenResolution = uniform(new THREE.Vector2(1, 1))
        this.sharpenPass = casSharpen(this.compositePass, this.sharpenResolution)
        this.sharpenEnabled = true
        this.updateSharpenResolution()

        // Quality
        const qualityChange = (level) =>
        {
            if(level === 0)
            {
                this.dofSteps = [ 8, 6, 4 ]
                this.cheapDOFPass.repeats.value = this.dofSteps[0]
                this.sharpenEnabled = true
                this.postProcessing.outputNode = this.sharpenPass
            }
            else if(level === 1)
            {
                this.dofSteps = []
                this.sharpenEnabled = false
                this.postProcessing.outputNode = scenePassColor.add(this.bloomPass)
            }

            this.postProcessing.needsUpdate = true
        }
        qualityChange(this.game.quality.level)
        this.game.quality.events.on('change', qualityChange)

        // Debug
        if(this.game.debug.active)
        {
            const bloomPanel = this.debugPanel.addFolder({
                title: 'bloom',
                expanded: false,
            })

            bloomPanel.addBinding(this.bloomPass.threshold, 'value', { label: 'threshold', min: 0, max: 2, step: 0.01 })
            bloomPanel.addBinding(this.bloomPass.strength, 'value', { label: 'strength', min: 0, max: 3, step: 0.01 })
            bloomPanel.addBinding(this.bloomPass.radius, 'value', { label: 'radius', min: 0, max: 1, step: 0.01 })
            bloomPanel.addBinding(this.bloomPass.smoothWidth, 'value', { label: 'smoothWidth', min: 0, max: 1, step: 0.01 })

            const blurPanel = this.debugPanel.addFolder({
                title: 'blur',
                expanded: true,
            })

            blurPanel.addBinding(this.cheapDOFPass.start, 'value', { label: 'start', min: 0, max: 0.5, step: 0.001 })
            blurPanel.addBinding(this.cheapDOFPass.end, 'value', { label: 'end', min: 0, max: 0.5, step: 0.001 })
            // blurPanel.addBinding(this.cheapDOFPass.size, 'value', { label: 'size', min: 1, max: 5, step: 1 })
            // blurPanel.addBinding(this.cheapDOFPass.separation, 'value', { label: 'separation', min: 0, max: 5, step: 0.001 })
            blurPanel.addBinding(this.cheapDOFPass.repeats, 'value', { label: 'repeats', min: 1, max: 100, step: 1 })
            blurPanel.addBinding(this.cheapDOFPass.amount, 'value', { label: 'amount', min: 0, max: 0.02, step: 0.0001 })
        }
    }

    setStats()
    {
        if(!location.hash.match(/stats/i))
            return
            
        this.stats = {}
        this.stats.feed = {}
        this.stats.update = () =>
        {
            this.stats.feed.drawCalls = this.renderer.info.render.drawCalls.toLocaleString()
            this.stats.feed.triangles = this.renderer.info.render.triangles.toLocaleString()
            this.stats.feed.geometries = this.renderer.info.memory.geometries.toLocaleString()
            this.stats.feed.textures = this.renderer.info.memory.textures.toLocaleString()
        }

        this.stats.update()

        // Debug
        if(this.game.debug.active)
        {
             const debugPanel = this.debugPanel.addFolder({
                title: 'Stats',
                expanded: true,
            })

            for(const feedName in this.stats.feed)
            {
                debugPanel.addBinding(this.stats.feed, feedName, { readonly: true })
            }
        }
    }

    /**
     * 离屏渲染状态保存 / 恢复（轨迹、积雪、噪声等）。
     * 不使用 THREE.RendererUtils：它的 restoreRendererState() 会调用 setPixelRatio，
     * 即使像素比未变也会重设 canvas 尺寸并触发 resize，导致离屏渲染每帧重建
     * 绘制缓冲与后处理目标，是帧率抖动的主要来源。
     */
    beginOffscreenRender()
    {
        const renderer = this.renderer
        const state = {
            renderTarget: renderer.getRenderTarget(),
            activeCubeFace: renderer.getActiveCubeFace?.(),
            activeMipmapLevel: renderer.getActiveMipmapLevel?.(),
            renderObjectFunction: renderer.getRenderObjectFunction(),
            mrt: renderer.getMRT(),
            clearColor: renderer.getClearColor(new THREE.Color()),
            clearAlpha: renderer.getClearAlpha(),
            autoClear: renderer.autoClear,
            scissorTest: renderer.getScissorTest(),
        }

        renderer.setMRT(null)
        renderer.setRenderObjectFunction(null)
        renderer.setClearColor(0x000000, 1)
        renderer.autoClear = true

        return state
    }

    endOffscreenRender(state)
    {
        const renderer = this.renderer
        renderer.setRenderTarget(state.renderTarget, state.activeCubeFace, state.activeMipmapLevel)
        renderer.setRenderObjectFunction(state.renderObjectFunction)
        renderer.setMRT(state.mrt)
        renderer.setClearColor(state.clearColor, state.clearAlpha)
        renderer.autoClear = state.autoClear
        renderer.setScissorTest(state.scissorTest)
    }

    /**
     * 锐化采样偏移依赖实际绘制缓冲尺寸，分辨率/像素比变化后需要同步更新。
     */
    updateSharpenResolution()
    {
        if(!this.sharpenResolution)
            return

        const pixelRatio = this.game.viewport.pixelRatio
        this.sharpenResolution.value.set(
            Math.max(1, Math.round(this.game.viewport.width * pixelRatio)),
            Math.max(1, Math.round(this.game.viewport.height * pixelRatio))
        )
    }

    /**
     * 锐化开关（仅高画质可用）。
     * 全屏 5 采样 pass 在低性能设备上是明显开销；自适应降档时先关闭它，
     * 再考虑降阴影分辨率和渲染分辨率，避免画面直接变糊。
     */
    setSharpenEnabled(enabled)
    {
        if(!this.sharpenPass || this.game.quality.level !== 0)
            return false

        if(enabled === this.sharpenEnabled)
            return false

        this.sharpenEnabled = enabled
        this.postProcessing.outputNode = enabled ? this.sharpenPass : this.compositePass
        this.postProcessing.needsUpdate = true

        return true
    }

    resize()
    {
        this.renderer.setSize(this.game.viewport.width, this.game.viewport.height)
        this.renderer.setPixelRatio(this.game.viewport.pixelRatio)
        this.updateSharpenResolution()
    }

    startAdaptiveQuality()
    {
        const elapsed = this.game.ticker.elapsedScaled

        this.adaptiveReady = true
        this.adaptiveReadyAt = elapsed + 5
        this.adaptiveLastChange = elapsed
        this.adaptiveStableSince = null
    }

    setAdaptiveResolution()
    {
        // 帧率自适应：低于 45fps 时按「景深采样 → 阴影分辨率 → 像素比」逐级下调；
        // 高于 57fps 时按相反顺序恢复。降级冷却 3 秒，升级需连续 10 秒高帧率，
        // 避免在阈值附近来回抖动（分辨率反复切换最容易被察觉）。
        this.adaptiveLastChange = 0
        this.adaptiveStableSince = null

        this.game.ticker.events.on('tick', () =>
        {
            const elapsed = this.game.ticker.elapsedScaled

            // 世界就绪 5 秒后才开始；冷却期内不重复调整
            if(!this.adaptiveReady || elapsed < this.adaptiveReadyAt || elapsed - this.adaptiveLastChange < 3)
                return

            // 高画质但后处理尚未就绪时，先不要调整，避免跳过景深档位直接降分辨率
            if(this.game.quality.level === 0 && this.dofSteps.length === 0)
                return

            const viewport = this.game.viewport
            const lighting = this.game.lighting
            const current = viewport.pixelRatioAdaptive === null ? viewport.pixelRatioMax : viewport.pixelRatioAdaptive
            const deltaAverage = this.game.ticker.deltaAverage

            const shadowSteps = lighting?.shadowMapSteps || []
            const shadowIndex = shadowSteps.indexOf(lighting?.mapSize)
            const canLowerShadow = shadowIndex >= 0 && shadowIndex < shadowSteps.length - 1
            const canRaiseShadow = shadowIndex > 0

            const dofSteps = this.dofSteps
            const dofIndex = dofSteps.indexOf(this.cheapDOFPass?.repeats?.value)
            const canLowerDof = dofIndex >= 0 && dofIndex < dofSteps.length - 1
            const canRaiseDof = dofIndex > 0

            // 锐化：高画质下的全屏 5 采样 pass，降档时排在景深之后、阴影之前
            const canLowerSharpen = this.game.quality.level === 0 && this.sharpenEnabled
            const canRaiseSharpen = this.game.quality.level === 0 && !this.sharpenEnabled

            // 慢帧占比：deltaAverage 被截断在 1/30s，看不出「平均 50fps 但每隔几帧卡一下」的抖动。
            // 只要最近 60 帧里有较多超预算帧，也按低帧率处理。
            const slowRatio = this.game.ticker.slowRatio
            const isStable = deltaAverage < 1 / 57 && slowRatio < 0.05

            // 记录「连续稳定高帧率」起点：升级前要求稳定 10 秒，一旦变差立即清零
            if(isStable)
            {
                if(this.adaptiveStableSince === null)
                    this.adaptiveStableSince = elapsed
            }
            else
            {
                this.adaptiveStableSince = null
            }

            let changed = false

            if(deltaAverage > 1 / 45 || slowRatio > 0.25)
            {
                if(canLowerDof)
                {
                    this.cheapDOFPass.repeats.value = dofSteps[dofIndex + 1]
                    changed = true
                }
                else if(canLowerSharpen)
                {
                    this.setSharpenEnabled(false)
                    changed = true
                }
                else if(canLowerShadow)
                {
                    lighting.setShadowMapSize(shadowSteps[shadowIndex + 1])
                    changed = true
                }
                else if(current > 1)
                {
                    viewport.pixelRatioAdaptive = Math.max(1, current - 0.25)
                    changed = true
                }
            }
            else if(isStable && elapsed - this.adaptiveStableSince >= 10)
            {
                if(current < viewport.pixelRatioMax)
                {
                    viewport.pixelRatioAdaptive = Math.min(viewport.pixelRatioMax, current + 0.25)
                    changed = true
                }
                else if(canRaiseShadow)
                {
                    lighting.setShadowMapSize(shadowSteps[shadowIndex - 1])
                    changed = true
                }
                else if(canRaiseSharpen)
                {
                    this.setSharpenEnabled(true)
                    changed = true
                }
                else if(canRaiseDof)
                {
                    this.cheapDOFPass.repeats.value = dofSteps[dofIndex - 1]
                    changed = true
                }
            }

            if(!changed)
                return

            this.adaptiveLastChange = elapsed

            // 仅当像素比发生变化时才重建画布尺寸；阴影调整由 Lighting 自己处理
            if(viewport.pixelRatioAdaptive !== null)
            {
                viewport.applyPixelRatio()
                viewport.events.trigger('change')
            }
        }, 999)
    }

    async render()
    {
        // this.renderer.render(this.game.scene, this.game.view.camera)
        this.postProcessing.render()

        if(this.stats)
            this.stats.update()

        if(this.game.monitoring?.stats)
        {
            this.game.rendering.renderer.resolveTimestampsAsync(THREE.TimestampQuery.RENDER)
            this.game.monitoring.stats.update()
        }
    }
}