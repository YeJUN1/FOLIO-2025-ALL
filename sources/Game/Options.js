import { Game } from './Game.js'
import { I18n } from './I18n.js'

export class Options
{
    constructor()
    {
        this.game = Game.getInstance()
        this.element = this.game.menu.items.get('options').contentElement
        this.updaters = []

        this.setLanguage()
        this.setSound()
        this.setQuality()
        this.setAgentSkin()
        this.setRespawn()
        this.setReset()
        this.setRenderer()
        this.setServer()

        // 语言切换后刷新所有动态写入的文案
        I18n.onChange(() =>
        {
            for(const updater of this.updaters)
                updater()
        })
    }

    setLanguage()
    {
        const element = this.element.querySelector('.js-language')
        const text = element.querySelector('span')

        const update = () =>
        {
            text.textContent = I18n.language === 'zh' ? '中文' : 'English'
        }

        element.addEventListener('click', () =>
        {
            I18n.toggle()
            update()
        })

        this.updaters.push(update)
        update()
    }

    setSound()
    {
        const element = this.element.querySelector('.js-audio-toggle')

        element.addEventListener('click', this.game.audio.mute.toggle)
    }

    setQuality()
    {
        const element = this.element.querySelector('.js-quality-toggle')
        const text = element.querySelector('span')

        const update = () =>
        {
            text.textContent = I18n.t(this.game.quality.level === 0 ? 'options.value.high' : 'options.value.low')
        }

        element.addEventListener('click', () =>
        {
            this.game.quality.changeLevel(this.game.quality.level === 0 ? 1 : 0)
        })

        this.game.quality.events.on('change', update)

        this.updaters.push(update)
        update()
    }

    setAgentSkin()
    {
        const element = this.element.querySelector('.js-agent-skin')
        const text = element.querySelector('span')

        const update = () =>
        {
            const agent = this.game.world?.agent
            const label = agent ? agent.getSkinLabel() : 'Classic'
            text.textContent = label === 'Hunyuan Avatar'
                ? I18n.t('options.value.hunyuan')
                : I18n.t('options.value.classic')
        }

        element.addEventListener('click', () =>
        {
            const agent = this.game.world?.agent

            if(!agent)
                return

            agent.cycleSkin()
            update()
        })

        this.game.menu.events.on('opened', update)

        this.updaters.push(update)
        update()
    }

    setRespawn()
    {
        const element = this.element.querySelector('.js-respawn')

        element.addEventListener('click', () =>
        {
            this.game.player.respawn()
            this.game.menu.close()
        })
    }

    setReset()
    {
        const element = this.element.querySelector('.js-reset')

        element.addEventListener('click', () =>
        {
            this.game.reset()
            this.game.menu.close()
        })
    }

    setRenderer()
    {
        const element = this.element.querySelector('.js-renderer')
        const text = element.querySelector('span')
        const tooltip = element.querySelector('.js-tooltip')

        const update = () =>
        {
            if(this.game.rendering.renderer.backend.isWebGLBackend)
            {
                element.classList.remove('is-success')
                element.classList.add('is-danger')

                text.textContent = 'WebGL'
                tooltip.innerHTML = I18n.t('options.tooltip.webgl')
            }
            else
            {
                text.textContent = 'WebGPU'
                tooltip.innerHTML = I18n.t('options.renderer.tooltip')
            }
        }

        this.updaters.push(update)
        update()
    }

    setServer()
    {
        const element = this.element.querySelector('.js-server')
        const text = element.querySelector('span')
        const tooltip = element.querySelector('.js-tooltip')

        const update = () =>
        {
            if(this.game.server.connected)
            {
                element.classList.add('is-success')
                element.classList.remove('is-danger')

                text.textContent = I18n.t('options.value.online')
                tooltip.innerHTML = I18n.t('options.tooltip.serverOnline')
            }
            else
            {
                element.classList.remove('is-success')
                element.classList.add('is-danger')

                text.textContent = I18n.t('options.value.offline')
                tooltip.innerHTML = I18n.t('options.tooltip.serverOffline')
            }
        }

        this.game.server.events.on('connected', update)
        this.game.server.events.on('disconnected', update)

        this.updaters.push(update)
        update()
    }
}
