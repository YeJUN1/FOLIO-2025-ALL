import { Account } from './Account.js'
import { Game } from './Game.js'
import { I18n } from './I18n.js'

// 服务端错误 => 文案 key
const ERROR_KEYS = {
    nickname: 'security.error.nickname',
    password: 'security.error.passwordRule',
    wrongPassword: 'security.error.wrongPassword',
    nicknameTaken: 'security.error.nicknameTaken',
    sameAsUsername: 'security.error.sameAsUsername',
    weakPassword: 'security.error.weak',
    samePassword: 'security.error.samePassword',
    locked: 'security.error.locked',
    ip: 'security.error.ip',
    auth: 'security.error.auth',
    network: 'security.error.network',
    server: 'security.error.server',
}

/**
 * 账户安全面板：改名、改密码，两者都必须输入当前密码。
 * 改密码成功后所有设备保持在线。
 */
export class AccountSecurity
{
    constructor()
    {
        this.game = Game.getInstance()
        this.account = Account.getInstance()
        this.modal = this.game.modals.items.get('account')

        if(!this.modal)
            return

        this.element = this.modal.element
        this.nicknameForm = this.element.querySelector('.js-security-nickname')
        this.nicknameInput = this.element.querySelector('.js-security-nickname-input')
        this.nicknamePasswordInput = this.element.querySelector('.js-security-nickname-password')
        this.nicknameStatusElement = this.element.querySelector('.js-security-nickname-status')
        this.nicknameButton = this.element.querySelector('.js-security-nickname-submit')

        this.passwordForm = this.element.querySelector('.js-security-password')
        this.currentPasswordInput = this.element.querySelector('.js-security-current-password')
        this.newPasswordInput = this.element.querySelector('.js-security-new-password')
        this.confirmPasswordInput = this.element.querySelector('.js-security-confirm-password')
        this.passwordStatusElement = this.element.querySelector('.js-security-password-status')
        this.passwordButton = this.element.querySelector('.js-security-password-submit')

        this.nicknamePending = false
        this.passwordPending = false

        this.setEvents()
    }

    setEvents()
    {
        this.nicknameForm?.addEventListener('submit', (event) =>
        {
            event.preventDefault()
            this.submitNickname()
        })

        this.passwordForm?.addEventListener('submit', (event) =>
        {
            event.preventDefault()
            this.submitPassword()
        })
    }

    async submitNickname()
    {
        if(this.nicknamePending || !this.account)
            return

        const nickname = this.nicknameInput.value.trim()
        const password = this.nicknamePasswordInput.value

        if(nickname.length < 2 || nickname.length > 16)
            return this.setStatus('nickname', I18n.t('security.error.nickname'), 'error')

        if(!password)
            return this.setStatus('nickname', I18n.t('security.error.passwordRequired'), 'error')

        this.nicknamePending = true
        this.nicknameButton.disabled = true
        this.setStatus('nickname', I18n.t('security.pending'), 'pending')

        const result = await this.account.request('/api/account/nickname', {
            body: { nickname, password },
        })

        this.nicknamePending = false
        this.nicknameButton.disabled = false

        if(!result.ok)
            return this.setStatus('nickname', this.errorText(result.error), 'error')

        const user = result.data.user

        this.account.setUser(user)
        this.nicknameInput.value = user.nickname
        this.nicknamePasswordInput.value = ''

        const nametagName = this.account.nametag?.querySelector('.nametag-name')

        if(nametagName)
            nametagName.textContent = user.nickname

        this.setStatus('nickname', I18n.t('security.success.name'), 'success')
    }

    async submitPassword()
    {
        if(this.passwordPending || !this.account)
            return

        const currentPassword = this.currentPasswordInput.value
        const newPassword = this.newPasswordInput.value
        const confirmPassword = this.confirmPasswordInput.value

        if(!currentPassword)
            return this.setStatus('password', I18n.t('security.error.passwordRequired'), 'error')

        if(newPassword.length < 6)
            return this.setStatus('password', I18n.t('security.error.passwordRule'), 'error')

        if(newPassword !== confirmPassword)
            return this.setStatus('password', I18n.t('security.error.passwordMismatch'), 'error')

        if(newPassword === currentPassword)
            return this.setStatus('password', I18n.t('security.error.samePassword'), 'error')

        this.passwordPending = true
        this.passwordButton.disabled = true
        this.setStatus('password', I18n.t('security.pending'), 'pending')

        const result = await this.account.request('/api/account/password', {
            body: { currentPassword, newPassword },
        })

        this.passwordPending = false
        this.passwordButton.disabled = false

        if(!result.ok)
            return this.setStatus('password', this.errorText(result.error), 'error')

        this.currentPasswordInput.value = ''
        this.newPasswordInput.value = ''
        this.confirmPasswordInput.value = ''

        this.setStatus('password', I18n.t('security.success.password'), 'success')
    }

    errorText(error)
    {
        const key = ERROR_KEYS[error]

        return key ? I18n.t(key) : I18n.t('security.error.server')
    }

    setStatus(form, text, type)
    {
        const element = form === 'nickname' ? this.nicknameStatusElement : this.passwordStatusElement

        if(!element)
            return

        element.textContent = text
        element.className = `security-status js-security-${form}-status${type ? ` is-${type}` : ''}`
    }
}
