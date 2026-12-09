import * as THREE from 'three/webgpu'
import { color, uniform, vec2 } from 'three/tsl'
import { Game } from './Game.js'
import gsap from 'gsap'

export class Reveal
{
    constructor()
    {
        this.game = Game.getInstance()
        
        this.step = -1

        // 登录门禁是否已经放开；放开后不应该再停在「CLICK TO START」等按键
        this.accountReady = false
        this.resumeIntro = null

        // 第 1 步的兜底定时器：动画 onComplete 迟到时也能进游戏
        this.stepTimeout = null

        // 登录后的进场预算：到点无论开场动画走到哪，都直接进世界
        this.entryTimer = null
        const respawn = this.game.respawns.getDefault()
        this.position = respawn.position.clone()
        this.position2Uniform = uniform(vec2(this.position.x, this.position.z))
        this.distance = uniform(0)
        this.thickness = uniform(0.05)
        this.color = uniform(color('#e88eff'))
        this.intensity = uniform(5.5)
        this.intensityMultiplier = 1
        this.sound = this.game.audio.register({
            path: 'sounds/reveal/reveal-1.mp3',
            autoplay: false,
            loop: false,
            volume: 0.5,
            preload: true
        })

        if(this.game.debug.active)
        {
            this.debugPanel = this.game.debug.panel.addFolder({
                title: '📜 Reveal',
                expanded: false,
            })

            this.debugPanel.addBinding(this.distance, 'value', { label: 'distance', min: 0, max: 20, step: 0.01 })
            this.debugPanel.addBinding(this.thickness, 'value', { label: 'thickness', min: 0, max: 1, step: 0.001 })
            // this.game.debug.addThreeColorBinding(this.debugPanel, this.color.value, 'color')
            this.debugPanel.addBinding(this.intensity, 'value', { label: 'intensity', min: 1, max: 20, step: 0.001 })
        }

        this.update = this.update.bind(this)
        this.game.ticker.events.on('tick', this.update, 10)
    }

    /**
     * 出生点被 territory 的 applySpawn 异步挪走后，把揭示圈（着色器环心）与点击判定球一起搬到新中心。
     * Reveal 在 Game.js 里比 World 还早建，构造时 position/position2Uniform 都锁定了老 landing，
     * 不同步就会看到「环在老处、字在新处」。position2Uniform 是 TSL uniform，改 .value 即时生效。
     */
    recenter(_position)
    {
        this.position.x = _position.x
        this.position.z = _position.z

        const value = this.position2Uniform.value

        if(typeof value.set === 'function')
            value.set(_position.x, _position.z)
        else
        {
            value.x = _position.x
            value.y = _position.z
        }
    }

    /**
     * 登录门禁放开时由 Account 调用，保证「登录完就能进游戏」。
     * 两种情况都要兜住：
     * - 开场还没走到等待点击：置位 accountReady，等 updateStep(0) 时直接跳过按键等待
     * - 开场已经停在「CLICK TO START」：拿保存下来的 resumeIntro 立即继续
     *
     * 登录后不再等开场动画：世界一就绪立刻进游戏（最多再等 200ms 轮询一次）。
     */
    startFromAccount()
    {
        this.accountReady = true

        const resume = this.resumeIntro

        if(resume)
            resume()

        const enter = () =>
        {
            if(this.step >= 2)
                return

            // 资源还没加载完、世界还没建好：等它建好（这时硬进会缺角色和物理）
            if(this.step < 0)
            {
                this.entryTimer = setTimeout(enter, 200)
                return
            }

            this.enterGame()
        }

        clearTimeout(this.entryTimer)
        enter()
    }

    /**
     * 跳过剩余的揭示动画，直接进入游戏。
     * 第 1 步负责音频、操作过滤器和镜头交给玩家，所以没走过就先补上。
     */
    enterGame()
    {
        if(this.step < 0 || this.step >= 2)
            return

        if(this.step < 1)
            this.updateStep(1)

        this.updateStep(2)
    }

    updateStep(step)
    {
        // 同一步骤重复触发会重复销毁开场元素（登录门禁与动画回调可能撞在一起）
        if(step > 0 && this.step >= step)
            return

        const speedMultiplier = location.hash.match(/skip/i) ? 4 : 1

        // Step 0
        if(step === 0)
        {
            // Intro loader => Hide circle
            this.game.world.intro.circle.hide(() =>
            {
                // 已经靠进场预算直接进游戏了：这段开场动画整体作废
                if(this.step >= 1)
                    return

                // Grid
                this.game.world.grid.show()

                // Reveal
                this.distance.value = 0

                gsap.to(
                    this.distance,
                    {
                        value: 3.5,
                        ease: 'back.out(1.7)',
                        duration: 2 / speedMultiplier,
                        overwrite: true,
                    }
                )

                // View
                this.game.view.zoom.smoothedRatio = 0.6
                this.game.view.zoom.baseRatio = 0.6

                gsap.to(
                    this.game.view.zoom,
                    {
                        baseRatio: 0.3,
                        // smoothedRatio: 0.4,
                        ease: 'power1.inOut',
                        duration: 1.25 / speedMultiplier,
                        overwrite: true,
                    }
                )

                // Intro loader => Show label and sound button
                this.game.world.intro.setText()
                this.game.world.intro.setSoundButton()
                this.game.ticker.wait(1, () =>
                {
                    this.game.world.intro.showLabel()
                })

                // Cherry trees
                if(this.game.world.cherryTrees)
                    this.game.world.cherryTrees.leaves.seeThroughMultiplier = 0.5

                // Click
                // 已经登录（门禁已放开）就不必再停在"按任意键开始"，直接播放揭示
                if(location.hash.match(/skip/i) || this.accountReady || (this.game.account && !this.game.account.gated))
                {
                    this.updateStep(1)
                }
                else
                {
                    // Next function
                    const next = () =>
                    {
                        this.resumeIntro = null
                        this.updateStep(1)
                        this.game.inputs.events.off('introStart', inputCallback)
                        this.game.rayCursor.removeIntersect(intersect)
                    }

                    // 记住「继续」入口，登录门禁放开时可以直接调用它
                    this.resumeIntro = next

                    // Input callback
                    const inputCallback = () =>
                    {
                        next()
                    }

                    // Intsect
                    const position = this.position.clone()
                    position.y = 0
                    
                    const intersect = this.game.rayCursor.addIntersect({
                        active: true,
                        shape: new THREE.Sphere(position, 3.5),
                        onClick: next,
                        onEnter: () =>
                        {
                            gsap.to(this, { intensityMultiplier: 1.22, duration: 0.2, overwrite: true })
                        },
                        onLeave: () =>
                        {
                            gsap.to(this, { intensityMultiplier: 1, duration: 0.2, overwrite: true })
                        }
                    })
                    
                    // Inputs (for gamepad and keyboard)
                    this.game.inputs.addActions([
                        { name: 'introStart', categories: [ 'intro' ], keys: [ 'Gamepad.cross', 'Keyboard.Enter', 'Keyboard.ArrowUp', 'Keyboard.ArrowDown', 'Keyboard.KeyW', 'Keyboard.KeyD' ] },
                    ])

            // { name: 'forward',               categories: [ 'wandering', 'racing', 'cinematic' ], keys: [ 'Keyboard.ArrowUp', 'Keyboard.KeyW', 'Gamepad.up', 'Gamepad.r2' ] },
            // { name: 'right',                 categories: [ 'wandering', 'racing', 'cinematic' ], keys: [ 'Keyboard.ArrowRight', 'Keyboard.KeyD', 'Gamepad.right' ] },
                    this.game.inputs.events.on('introStart', inputCallback)
                }
            })
        }
        else if(step === 1)
        {
            // Audio
            // 某些浏览器（尤其 Safari 的自动播放策略）可能拒绝创建音频上下文，
            // 不能因为声音起不来就把整段进场卡死
            try
            {
                this.game.audio.init()
            }
            catch(error)
            {
                console.warn('audio init failed', error)
            }
            this.sound.play()

            // Reveal
            gsap.to(
                this.distance,
                {
                    value: 30,
                    ease: 'back.in(1.3)',
                    duration: 2 / speedMultiplier,
                    overwrite: true,
                    onComplete: () =>
                    {
                        this.distance.value = 99999
                    }
                }
            )

            // Intro loader => Hide label
            this.game.world.intro.hideLabel()

            // Inputs
            this.game.inputs.filters.clear()
            this.game.inputs.filters.add('wandering')

            // View
            this.game.view.focusPoint.isTracking = true
            this.game.view.focusPoint.magnet.active = false

            // 低帧率兜底：动画 onComplete 在极慢的机器上可能迟到很久，
            // 用真实时间保证最多 6 秒一定进入游戏（updateStep 内部有幂等保护）
            clearTimeout(this.stepTimeout)
            this.stepTimeout = setTimeout(() =>
            {
                this.updateStep(2)
            }, 6000)

            // View
            gsap.to(
                this.game.view.zoom,
                {
                    baseRatio: 0,
                    // smoothedRatio: 0,
                    ease: 'back.in(1.5)',
                    duration: 1.75 / speedMultiplier,
                    overwrite: true,
                    onComplete: () =>
                    {
                        this.updateStep(2)
                    }
                }
            )

            // Cherry trees
            if(this.game.world.cherryTrees)
            {
                gsap.to(
                    this.game.world.cherryTrees.leaves,
                    {
                        seeThroughMultiplier: 1,
                        ease: 'power1.inOut',
                        duration: 2 / speedMultiplier,
                        overwrite: true
                    }
                )
            }
        }
        else if(step === 2)
        {
            clearTimeout(this.stepTimeout)
            clearTimeout(this.entryTimer)

            this.game.interactivePoints.recover()

            // 这一步里任何模块出错（比如 whisper 数据异常）都不该把玩家永远留在紫色网格上
            try
            {
                this.game.world.step(2)
            }
            catch(error)
            {
                console.error('world step 2 failed', error)
            }

            this.game.world.grid.destroy()
            this.game.world.intro.destroy()
            this.game.world.intro = null

            this.game.overlay.moveOnTop()

            this.game.server.start()

            this.game.menu.preopen()

            this.game.ticker.events.off('tick', this.update)
        }

        this.step = step
    }

    update()
    {
        this.color.value.copy(this.game.dayCycles.properties.revealColor.value)
        this.intensity.value = this.game.dayCycles.properties.revealIntensity.value * this.intensityMultiplier
    }
}