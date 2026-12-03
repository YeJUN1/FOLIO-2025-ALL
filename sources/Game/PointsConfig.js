/**
 * 积分系统配置：段位与存档键
 *
 * 积分不再由驾驶行为产生，全部由玩家之间点对点转账流转，
 * 余额由多人服务端托管（multiplayer/server.js）。
 */

export const STORAGE_KEY = 'folioPoints'

export const TIERS = [
    { at: 0,     name: 'Rookie',  color: '#7cb342' },
    { at: 400,   name: 'Rover',   color: '#29b6f6' },
    { at: 1500,  name: 'Drifter', color: '#7c4dff' },
    { at: 4500,  name: 'Ace',     color: '#ffa000' },
    { at: 12000, name: 'Legend',  color: '#f4511e' },
    { at: 30000, name: 'Mythic',  color: '#e91e63' },
]

export function getTier(score)
{
    let index = 0

    for(let i = 0; i < TIERS.length; i++)
    {
        if(score >= TIERS[i].at)
            index = i
    }

    return { index, tier: TIERS[index], next: TIERS[index + 1] || null }
}
