const STORAGE_KEY = 'folioLanguage'
const LANGUAGES = [ 'en', 'zh' ]

const EN = {
    // Home
    'home.title': 'Bruno\'s Home',
    'home.welcome': 'Welcome!',
    'home.introHTML': 'My name is <strong>Bruno Simon</strong>, and I\'m a <strong>creative developer</strong> (mostly for the web).',
    'home.portfolio': 'This is my portfolio. Please drive around to learn more about me and discover the many secrets of this world.',
    'home.dontBreak': 'And don\'t break anything!',

    // Touch buttons
    'touch.interact': 'Interact',
    'touch.unstuck': 'Unstuck',

    // Options
    'options.title': 'Options',
    'options.language': 'Language',
    'options.language.tooltip': 'Switches the interface language',
    'options.audio': 'Audio',
    'options.audio.tooltip': 'Toggles sound',
    'options.quality': 'Quality',
    'options.quality.tooltip': 'Toggles some effects',
    'options.agentSkin': 'Agent skin',
    'options.agentSkin.tooltip': 'Switches ARIA between her classic and Hunyuan forms',
    'options.stuck': 'I\'m stuck!',
    'options.stuck.tooltip': 'Teleports you to the closest respawn',
    'options.respawn': 'Respawn',
    'options.reset': 'Reset',
    'options.reset.tooltip': 'Resets every object',
    'options.renderer': 'Renderer',
    'options.renderer.tooltip': 'Best for performance',
    'options.server': 'Server',
    'options.server.pending': 'Pending',
    'options.value.high': 'High',
    'options.value.low': 'Low',
    'options.value.classic': 'Classic',
    'options.value.hunyuan': 'Hunyuan Avatar',
    'options.value.online': 'Online',
    'options.value.offline': 'Offline',
    'options.tooltip.webgl': 'Your browser is <strong>not compatible</strong> with WebGPU resulting in performance loss',
    'options.tooltip.serverOnline': 'Enjoy the <strong>multiplayer</strong> features',
    'options.tooltip.serverOffline': 'Should be back soon',

    // Controls
    'controls.mouseKeyboard': 'Mouse Keyboard',
    'controls.touch': 'Mobile Tablet',
    'controls.gamepad': 'Gamepad',
    'controls.move': 'Move around',
    'controls.boost': 'Boost',
    'controls.turbo': 'Turbo boost',
    'controls.brake': 'Brake',
    'controls.jump': 'Jump',
    'controls.interact': 'Interact',
    'controls.exitCar': 'Exit / enter the car',
    'controls.map': 'Map',
    'controls.mute': 'Mute',
    'controls.whisper': 'Post a whisper',
    'controls.respawn': 'Respawn',
    'controls.hydraulics': 'Activate hydraulics',
    'controls.hydraulicsShort': 'Hydraulics',
    'controls.moveCamera': 'Move camera',
    'controls.look': 'Look around (click the game first, <span class="key">ESC</span> to release)',
    'controls.honk': 'Honk',
    'controls.key.wasd': '<span class="key">WASD</span> or <span class="key">ARROWS</span>',
    'controls.key.ctrlLeft': '<span class="key">CTRL LEFT</span> or <span class="key">B</span>',
    'controls.key.drag': '<span class="key">LEFT CLICK (DRAG)</span>',
    'controls.key.mouseMove': '<span class="key">MOUSE MOVE</span>',
    'controls.key.oneFinger': 'One finger',
    'controls.key.twoFingers': 'Two fingers',
    'controls.key.tap': 'Tap (on the car)',
    'controls.key.joyLeft': 'Joystick Left',
    'controls.key.joyLeftPress': 'Joystick Left (press)',
    'controls.key.joyRight': 'Joystick Right',
    'controls.key.joyRightPress': 'Joystick Right (press)',
    'controls.touchMoveCar': 'Move the car',
    'controls.touchCamera': 'Move camera / zoom',
    'controls.interactExit': 'Interact / Exit',
    'controls.accelerate': 'Accelerate',
    'controls.backward': 'Backward accelerate',
    'controls.turnWheels': 'Turn wheels',
    'controls.zoom': 'Zoom in/out',
    'controls.pause': 'Pause',

    // Achievements
    'achievements.title': 'Achievements',
    'achievements.rewards': 'Rewards',
    'achievements.unlockAt': 'Unlock at',
    'achievements.reset': 'Reset achievements',

    // Circuit
    'circuit.title': 'Circuit',
    'circuit.offline': 'Server currently offline. Scores can\'t be saved.',
    'circuit.noScore': 'No score yet today',
    'circuit.restart': 'Restart',
    'circuit.end': 'End',
    'circuit.controls': 'Controls',
    'circuit.yourTime': 'Your time',
    'circuit.notTop10': 'Sorry, you didn\'t make it to the top 10.',
    'circuit.submit': 'Submit',
    'circuit.or': 'or',
    'circuit.inTime': 'Resets in {time}',
    'circuit.nowSoon': 'Resetting now',

    // Whispers
    'whispers.title': 'Leave a whisper',
    'whispers.description': 'Whispers are messages left by visitors.',
    'whispers.rules': '- Everyone can see them<br />- New whispers remove old ones (max 30)<br />- One whisper per user<br />- Choose a flag<br />- No slur!<br />- Max 30 characters',
    'whispers.offline': 'Server currently offline',
    'whispers.search': 'Search…',
    'whispers.noResult': 'No result',
    'whispers.placeholder': 'Your message',
    'whispers.preview': 'Your message here',

    // Behind the scene
    'bts.title': 'Behind the scene',
    'bts.intro': 'Thank you for visiting my portfolio!<br />If you are curious about the stack and how I built this project, here\'s everything you need to know.',
    'bts.threejs.text': '<a href="https://threejs.org" target="_blank" rel="noreferrer">Three.js</a> is the library I\'m using to render this 3D world.<br />It was created by <strong>mr.doob</strong> (<a href="https://x.com/mrdoob" target="_blank" rel="noreferrer">X</a>, <a href="http://github.com/mrdoob" target="_blank" rel="noreferrer">GitHub</a>), followed by hundreds of awesome developers, one of which being Sunag (<a href="https://x.com/sea3dformat" target="_blank" rel="noreferrer">X</a>, <a href="https://github.com/sunag" target="_blank" rel="noreferrer">GitHub</a>) who added <a href="https://github.com/mrdoob/three.js/wiki/Three.js-Shading-Language" target="_blank" rel="noreferrer">TSL</a>, enabling the use of both WebGL and WebGPU, making this portfolio possible.',
    'bts.journey.title': 'Three.js Journey',
    'bts.journey.text': 'If you want to learn Three.js, I got you covered with this <a href="https://threejs-journey.com" target="_blank" rel="noreferrer">huge course</a>.<br />It contains everything you need to start building awesome stuff with Three.js (and much more).',
    'bts.devlogs.title': 'Devlogs',
    'bts.devlogs.text': 'I\'ve been making devlogs since the very start of this portfolio and you can find them all on my <a href="https://www.youtube.com/playlist?list=PL5nApUt6Z8sTZxEsEMd8x89OCKCAAfNL0" target="_blank" rel="noreferrer">Youtube channel</a>.',
    'bts.source.title': 'Source code',
    'bts.source.text': 'The code is available on <a href="https://github.com/brunosimon/folio-2025" target="_blank" rel="noreferrer">GitHub</a> under <a href="https://choosealicense.com/licenses/mit/" target="_blank" rel="noreferrer">MIT license</a>. Even the Blender files are there, so have fun!<br />For security reasons, I\'m not sharing the server code, but the portfolio works without it.',
    'bts.musics.title': 'Musics',
    'bts.musics.text': 'The music you hear was made especially for this portfolio by the awesome Kounine (<a href="https://linktr.ee/Kounine" target="_blank" rel="noreferrer">Linktree</a>).<br />They are now under <a href="https://choosealicense.com/licenses/cc0-1.0/" target="_blank" rel="noreferrer">CC0 license</a>, meaning you can do whatever you want with them!<br />Download them <a href="https://github.com/brunosimon/folio-2025/tree/main/static/sounds/musics" target="_blank" rel="noreferrer">here</a>.',
    'bts.links.title': 'Some more links',
    'bts.links.physics': 'Physics library ⇒ <a href="https://rapier.rs" target="_blank" rel="noreferrer">Rapier</a>',
    'bts.links.audio': 'Audio library ⇒ <a href="https://howlerjs.com" target="_blank" rel="noreferrer">Howler.js</a>',
    'bts.links.fonts': 'Fonts ⇒ <a href="https://fonts.google.com/specimen/Amatic+SC" target="_blank" rel="noreferrer">Amatic SC</a> & <a href="https://fonts.google.com/specimen/Nunito?query=Nunito" target="_blank" rel="noreferrer">Nunito</a>',

    // Modals
    'discord.public': 'Public server',
    'discord.public.text': 'Come hang out with the community<span class="optional">, show us your projects and ask us anything</span>.',
    'discord.join': 'Join server',
    'discord.private': 'Private messages',
    'discord.private.text': 'Contact me directly.<span class="optional"><br />I have to warn you, I try to answer everyone, but it might take a while.</span>',
    'discord.start': 'Start chating',

    // Server notifications
    'server.connected': 'Server connected',
    'server.disconnected': 'Server disconnected',

    // Agent
    'agent.skinChanged': 'Skin changed: {label}',

    // Points
    'points.title': 'Points',
    'points.tab.overview': 'Overview',
    'points.tab.rankings': 'Rankings',
    'points.tab.ledger': 'Ledger',
    'points.tab.transfer': 'Transfer',
    'points.tab.rules': 'Rules',
    'points.rules.showcase': 'Showcase',
    'points.rules.showcaseHint': 'Any level of polish counts',
    'points.rules.showcaseValue': '+300',
    'points.rules.feature': 'New feature',
    'points.rules.featureHint': 'Starting reward',
    'points.rules.featureValue': '+500',
    'points.rules.bugfix': 'Bug fix',
    'points.rules.bugfixHint': 'From 250, depending on difficulty',
    'points.rules.bugfixValue': '+250',
    'points.rules.teach': 'Teach your project',
    'points.rules.teachHint': 'Teach classmates your project work or skills',
    'points.rules.teachValue': '+2000',
    'points.rules.qa': 'Answer questions',
    'points.rules.qaHint': 'Help classmates with their questions',
    'points.rules.qaValue': '+200 min',
    'points.rules.note': 'Points are granted after review.',
    'points.adminTag': 'Admin',
    'points.close': 'Close',
    'points.maxTier': 'max tier',
    'points.rankUp': 'Rank up',
    'points.rankDown': 'Rank down',
    'points.rankNow': 'You are now #{rank} of {count}',
    'points.welcome': 'Welcome · {amount} starting points',
    'points.serverOfflineTransfer': 'Server offline · transfers need a live connection',
    'points.pickPlayer': 'Enter a username first',
    'points.target': 'Username',
    'points.targetPlaceholder': 'Type a username',
    'points.targetHint': 'Works even if they are offline',
    'points.amountPositive': 'Enter an amount greater than 0',
    'points.notEnough': 'Not enough points',
    'points.sending': 'Sending {amount} to {name}…',
    'points.noResponse': 'No response from server',
    'points.sent': 'Sent {amount} to {name}',
    'points.player': 'player',
    'points.receivedTitle': 'Points received',
    'points.received': '+{amount} from {name}',
    'points.serverOfflineMint': 'Server offline · adding points needs a live connection',
    'points.adding': 'Adding {amount}…',
    'points.invalidAmount': 'Invalid amount',
    'points.mintFailed': 'Could not add points',
    'points.forbidden': 'Only admins can add points',
    'points.added': 'Added {amount} points',
    'points.mintSent': 'Added {amount} to {name}',
    'points.add': 'Add',
    'points.addingButton': 'Adding…',
    'points.send': 'Send',
    'points.sendingButton': 'Sending…',
    'points.newTier': 'New tier',
    'points.level': '{tier} · level {level}',
    'points.sessionNet': 'Session net',
    'points.transfers': 'Transfers',
    'points.sentLabel': 'Sent',
    'points.receivedLabel': 'Received',
    'points.online': 'Online',
    'points.yourRank': 'Your rank',
    'points.toNext': '{amount} to {tier}',
    'points.maxTierReached': 'Max tier reached',
    'points.overviewNote': 'Points only move between players · no driving rewards',
    'points.filter.all': 'All',
    'points.filter.in': 'In',
    'points.filter.out': 'Out',
    'points.emptyNone': 'No public transfers yet',
    'points.emptyIn': 'No incoming transfers',
    'points.emptyOut': 'No outgoing transfers',
    'points.emptyHintNone': 'Transfers between players will show up here',
    'points.emptyHintFilter': 'Switch the filter to see other entries',
    'points.recent': 'Public ledger',
    'points.export': 'Export CSV',
    'points.exported': 'Exported',
    'points.ledgerAdded': 'manual points',
    'points.ledgerBalance': 'Balance after',
    'points.ledgerCount': '{shown} of {total} public entries · synced live',
    'points.multiplayerOffline': 'Multiplayer server offline',
    'points.transferOfflineHint': 'Transfers need a live connection · start it with <code>npm run multiplayer</code>',
    'points.noPlayers': 'No other players online',
    'points.noPlayersHint': 'Ask someone to join, then send them points',
    'points.available': 'Available',
    'points.sendTo': 'Send to',
    'points.amount': 'Amount',
    'points.max': 'Max',
    'points.adminGiftTitle': 'Points granted',
    'points.adminGift': '{name} added {amount} points to you',
    'points.mintLabel': 'Admin: add points',
    'points.mintNote': 'Admins can add points to any username, offline included · recorded in the ledger',
    'points.mintTarget': 'Recipient',
    'points.mintTargetSelf': 'Myself',
    'points.mintTargetPlaceholder': 'Username · leave empty for yourself',
    'points.balanceNote': 'Balances are held by the server · transfers are final',
    'points.mintAria': 'Add points amount',
    'points.rankingsOfflineHint': 'Start it with <code>npm run multiplayer</code>, then reload',
    'points.waitingPlayers': 'Waiting for players',
    'points.waitingHint': 'Your balance will appear once synced',
    'points.ranked': '{count} accounts',
    'points.myRank': 'Your rank #{rank} of {count}',
    'points.syncing': 'Syncing…',
    'points.balance': 'Balance',
    'points.myAccount': 'My account',
    'points.pickerPlaceholder': 'Select a player',
    'points.pickerSearch': 'Search or type a username',
    'points.pickerEmpty': 'No players found',
    'points.pickerDirect': 'Send to {name}',
    'points.recentTag': 'Recent',
    'points.copyUsername': 'Copy my username',
    'points.copiedName': 'Username copied: {name} · share it to receive points',
    'points.copyFailed': 'Copy failed, please copy it manually',
    'points.newbieTitle': 'New here?',
    'points.newbieHint': 'New accounts start at 0. Points come from an admin, or from another player transferring to you.',
    'points.confirmHint': 'Tap again within 15s to send {amount} to {name}. Transfers cannot be undone.',
    'points.confirmButton': 'Confirm {amount}',
    'points.confirmHintMint': 'Tap again within 15s to add {amount} to {name}.',
    'points.confirmButtonMint': 'Confirm +{amount}',
    'points.offline': 'Multiplayer offline · reconnecting',
    'points.retry': 'Retry',
    'points.syncFailed': 'Sync failed · tap Retry',
    'points.nickname': 'Nickname',
    'points.save': 'Save',
    'points.leaderboardNote': 'Top 50 accounts by balance · syncs every 30s',
    'points.reason.balance': 'Not enough points',
    'points.reason.offline': 'That player went offline',
    'points.reason.self': 'You cannot send points to yourself',
    'points.reason.amount': 'Invalid amount',
    'points.reason.notRegistered': 'No account with that username',
    'points.reason.auth': 'Your session expired, please sign in again',
    'points.reason.network': 'Network error · check your connection',
    'points.reason.failed': 'Transfer failed',

    // Tiers
    'tier.Rookie': 'Rookie',
    'tier.Rover': 'Rover',
    'tier.Drifter': 'Drifter',
    'tier.Ace': 'Ace',
    'tier.Legend': 'Legend',
    'tier.Mythic': 'Mythic',
}

const ZH = {
    // Home
    'home.title': 'Bruno 的家',
    'home.welcome': '欢迎！',
    'home.introHTML': '我叫 <strong>Bruno Simon</strong>，是一名<strong>创意开发者</strong>（主要面向 Web）。',
    'home.portfolio': '这里是我的作品集。开着车到处逛逛，多了解我一些，也去发现这个世界里藏着的许多秘密。',
    'home.dontBreak': '还有，别把东西弄坏了！',

    // Touch buttons
    'touch.interact': '互动',
    'touch.unstuck': '脱困',

    // Options
    'options.title': '设置',
    'options.language': '语言',
    'options.language.tooltip': '切换界面语言',
    'options.audio': '声音',
    'options.audio.tooltip': '开启或关闭声音',
    'options.quality': '画质',
    'options.quality.tooltip': '切换部分特效',
    'options.agentSkin': '助手形象',
    'options.agentSkin.tooltip': '在 ARIA 的经典形象与混元形象之间切换',
    'options.stuck': '我卡住了！',
    'options.stuck.tooltip': '将你传送到最近的复活点',
    'options.respawn': '重生',
    'options.reset': '重置',
    'options.reset.tooltip': '重置所有物体',
    'options.renderer': '渲染器',
    'options.renderer.tooltip': '性能最佳',
    'options.server': '服务器',
    'options.server.pending': '连接中',
    'options.value.high': '高',
    'options.value.low': '低',
    'options.value.classic': '经典',
    'options.value.hunyuan': '混元形象',
    'options.value.online': '在线',
    'options.value.offline': '离线',
    'options.tooltip.webgl': '你的浏览器<strong>不兼容</strong> WebGPU，性能会有所下降',
    'options.tooltip.serverOnline': '享受<strong>多人</strong>玩法',
    'options.tooltip.serverOffline': '稍后就会恢复',

    // Controls
    'controls.mouseKeyboard': '鼠标键盘',
    'controls.touch': '手机平板',
    'controls.gamepad': '手柄',
    'controls.move': '移动',
    'controls.boost': '加速',
    'controls.turbo': '超级加速',
    'controls.brake': '刹车',
    'controls.jump': '跳跃',
    'controls.interact': '互动',
    'controls.exitCar': '上下车',
    'controls.map': '地图',
    'controls.mute': '静音',
    'controls.whisper': '发布留言',
    'controls.respawn': '重生',
    'controls.hydraulics': '使用液压悬挂',
    'controls.hydraulicsShort': '液压悬挂',
    'controls.moveCamera': '移动视角',
    'controls.look': '环顾四周（先点击游戏画面，按 <span class="key">ESC</span> 释放）',
    'controls.honk': '鸣笛',
    'controls.key.wasd': '<span class="key">WASD</span> 或 <span class="key">ARROWS</span>',
    'controls.key.ctrlLeft': '<span class="key">CTRL LEFT</span> 或 <span class="key">B</span>',
    'controls.key.drag': '<span class="key">左键拖动</span>',
    'controls.key.mouseMove': '<span class="key">移动鼠标</span>',
    'controls.key.oneFinger': '单指',
    'controls.key.twoFingers': '双指',
    'controls.key.tap': '轻点（车辆）',
    'controls.key.joyLeft': '左摇杆',
    'controls.key.joyLeftPress': '左摇杆（按下）',
    'controls.key.joyRight': '右摇杆',
    'controls.key.joyRightPress': '右摇杆（按下）',
    'controls.touchMoveCar': '驾驶车辆',
    'controls.touchCamera': '移动视角 / 缩放',
    'controls.interactExit': '互动 / 退出',
    'controls.accelerate': '前进',
    'controls.backward': '倒车',
    'controls.turnWheels': '转向',
    'controls.zoom': '放大 / 缩小',
    'controls.pause': '暂停',

    // Achievements
    'achievements.title': '成就',
    'achievements.rewards': '奖励',
    'achievements.unlockAt': '解锁于',
    'achievements.reset': '重置成就',

    // Circuit
    'circuit.title': '赛道',
    'circuit.offline': '服务器当前离线，成绩无法保存。',
    'circuit.noScore': '今天还没有成绩',
    'circuit.restart': '重新开始',
    'circuit.end': '结束',
    'circuit.controls': '操作说明',
    'circuit.yourTime': '你的用时',
    'circuit.notTop10': '很遗憾，你没进前十。',
    'circuit.submit': '提交',
    'circuit.or': '或',
    'circuit.inTime': '距重置还有 {time}',
    'circuit.nowSoon': '即将重置',

    // Whispers
    'whispers.title': '留下留言',
    'whispers.description': '留言是访客们留下的消息。',
    'whispers.rules': '- 所有人都能看到<br />- 新留言会替换旧留言（最多 30 条）<br />- 每人只能留一条<br />- 选一面旗帜<br />- 禁止辱骂！<br />- 最多 30 个字符',
    'whispers.offline': '服务器当前离线',
    'whispers.search': '搜索…',
    'whispers.noResult': '没有结果',
    'whispers.placeholder': '输入你的留言',
    'whispers.preview': '你的留言会显示在这里',

    // Behind the scene
    'bts.title': '幕后',
    'bts.intro': '谢谢你参观我的作品集！<br />如果你好奇这个项目的技术栈和制作过程，下面就是你想知道的一切。',
    'bts.threejs.text': '<a href="https://threejs.org" target="_blank" rel="noreferrer">Three.js</a> 是我用来渲染这个 3D 世界的库。<br />它由 <strong>mr.doob</strong>（<a href="https://x.com/mrdoob" target="_blank" rel="noreferrer">X</a>、<a href="http://github.com/mrdoob" target="_blank" rel="noreferrer">GitHub</a>）创造，数百位出色的开发者参与其中，其中 Sunag（<a href="https://x.com/sea3dformat" target="_blank" rel="noreferrer">X</a>、<a href="https://github.com/sunag" target="_blank" rel="noreferrer">GitHub</a>）加入了 <a href="https://github.com/mrdoob/three.js/wiki/Three.js-Shading-Language" target="_blank" rel="noreferrer">TSL</a>，让 WebGL 与 WebGPU 都能使用，这个作品集才得以实现。',
    'bts.journey.title': 'Three.js Journey',
    'bts.journey.text': '如果你想学 Three.js，我为你准备了这门<a href="https://threejs-journey.com" target="_blank" rel="noreferrer">超大型课程</a>。<br />里面有你需要的一切，帮你用 Three.js（以及更多东西）做出很棒的作品。',
    'bts.devlogs.title': '开发日志',
    'bts.devlogs.text': '从这个作品集一开始我就在做开发日志，你可以在我的 <a href="https://www.youtube.com/playlist?list=PL5nApUt6Z8sTZxEsEMd8x89OCKCAAfNL0" target="_blank" rel="noreferrer">YouTube 频道</a> 找到全部视频。',
    'bts.source.title': '源代码',
    'bts.source.text': '代码以 <a href="https://choosealicense.com/licenses/mit/" target="_blank" rel="noreferrer">MIT 协议</a> 开源在 <a href="https://github.com/brunosimon/folio-2025" target="_blank" rel="noreferrer">GitHub</a> 上。连 Blender 文件都在，尽情玩吧！<br />出于安全考虑，服务器代码没有公开，但没有它作品集也能正常运行。',
    'bts.musics.title': '音乐',
    'bts.musics.text': '你听到的音乐由超棒的 Kounine 专门为这个作品集创作（<a href="https://linktr.ee/Kounine" target="_blank" rel="noreferrer">Linktree</a>）。<br />它们现在采用 <a href="https://choosealicense.com/licenses/cc0-1.0/" target="_blank" rel="noreferrer">CC0 协议</a>，你可以随意使用！<br />点<a href="https://github.com/brunosimon/folio-2025/tree/main/static/sounds/musics" target="_blank" rel="noreferrer">这里</a>下载。',
    'bts.links.title': '更多链接',
    'bts.links.physics': '物理引擎 ⇒ <a href="https://rapier.rs" target="_blank" rel="noreferrer">Rapier</a>',
    'bts.links.audio': '音频库 ⇒ <a href="https://howlerjs.com" target="_blank" rel="noreferrer">Howler.js</a>',
    'bts.links.fonts': '字体 ⇒ <a href="https://fonts.google.com/specimen/Amatic+SC" target="_blank" rel="noreferrer">Amatic SC</a> & <a href="https://fonts.google.com/specimen/Nunito?query=Nunito" target="_blank" rel="noreferrer">Nunito</a>',

    // Modals
    'discord.public': '公开服务器',
    'discord.public.text': '来和社区一起玩<span class="optional">，展示你的项目，问我们任何问题</span>。',
    'discord.join': '加入服务器',
    'discord.private': '私信',
    'discord.private.text': '直接联系我。<span class="optional"><br />先提醒一句，我会尽量回复每个人，但可能需要等一段时间。</span>',
    'discord.start': '开始聊天',

    // Server notifications
    'server.connected': '服务器已连接',
    'server.disconnected': '服务器已断开',

    // Agent
    'agent.skinChanged': '形象已切换：{label}',

    // Points
    'points.title': '积分',
    'points.tab.overview': '概览',
    'points.tab.rankings': '排行榜',
    'points.tab.ledger': '流水',
    'points.tab.transfer': '转账',
    'points.tab.rules': '积分规则',
    'points.rules.showcase': '展示',
    'points.rules.showcaseHint': '无论完成度如何',
    'points.rules.showcaseValue': '+300',
    'points.rules.feature': '新增功能',
    'points.rules.featureHint': '打底奖励',
    'points.rules.featureValue': '+500',
    'points.rules.bugfix': '修复 Bug',
    'points.rules.bugfixHint': '按难度评定，250 打底',
    'points.rules.bugfixValue': '+250 起',
    'points.rules.teach': '教授项目成果',
    'points.rules.teachHint': '把项目成果或技巧分享给同学',
    'points.rules.teachValue': '+2000',
    'points.rules.qa': '答疑',
    'points.rules.qaHint': '回答同学的问题，按情况加价',
    'points.rules.qaValue': '+200 起',
    'points.rules.note': '审核通过后发放积分。',
    'points.adminTag': '管理员',
    'points.close': '关闭',
    'points.maxTier': '已达最高段位',
    'points.rankUp': '排名上升',
    'points.rankDown': '排名下降',
    'points.rankNow': '你现在的排名是第 {rank} / {count} 名',
    'points.welcome': '欢迎 · 初始 {amount} 积分',
    'points.serverOfflineTransfer': '服务器离线 · 转账需要保持连接',
    'points.pickPlayer': '请先输入用户名',
    'points.target': '用户名',
    'points.targetPlaceholder': '输入账号用户名',
    'points.targetHint': '对方不在线也能收到',
    'points.amountPositive': '请输入大于 0 的金额',
    'points.notEnough': '积分不足',
    'points.sending': '正在向 {name} 转账 {amount}…',
    'points.noResponse': '服务器没有响应',
    'points.sent': '已向 {name} 转账 {amount}',
    'points.player': '玩家',
    'points.receivedTitle': '收到积分',
    'points.received': '+{amount} 来自 {name}',
    'points.serverOfflineMint': '服务器离线 · 加分需要保持连接',
    'points.adding': '正在增加 {amount}…',
    'points.invalidAmount': '金额无效',
    'points.mintFailed': '加分失败',
    'points.forbidden': '只有管理员可以加分',
    'points.added': '已增加 {amount} 积分',
    'points.mintSent': '已给 {name} 增加 {amount} 分',
    'points.add': '添加',
    'points.addingButton': '添加中…',
    'points.send': '发送',
    'points.sendingButton': '发送中…',
    'points.newTier': '新段位',
    'points.level': '{tier} · {level} 级',
    'points.sessionNet': '本次净额',
    'points.transfers': '转账次数',
    'points.sentLabel': '已送出',
    'points.receivedLabel': '已收到',
    'points.online': '在线',
    'points.yourRank': '你的排名',
    'points.toNext': '距 {tier} 还差 {amount}',
    'points.maxTierReached': '已达最高段位',
    'points.overviewNote': '积分只在玩家之间流转 · 开车不再产生积分',
    'points.filter.all': '全部',
    'points.filter.in': '收入',
    'points.filter.out': '支出',
    'points.emptyNone': '还没有公共流水',
    'points.emptyIn': '没有收入记录',
    'points.emptyOut': '没有支出记录',
    'points.emptyHintNone': '玩家之间的转账会显示在这里',
    'points.emptyHintFilter': '切换筛选条件查看其他记录',
    'points.recent': '公共流水',
    'points.export': '导出 CSV',
    'points.exported': '已导出',
    'points.ledgerAdded': '手动加分',
    'points.ledgerBalance': '变动后余额',
    'points.ledgerCount': '{shown} / {total} 条公共流水 · 实时同步',
    'points.multiplayerOffline': '多人服务器离线',
    'points.transferOfflineHint': '转账需要保持连接 · 用 <code>npm run multiplayer</code> 启动服务',
    'points.noPlayers': '没有其他玩家在线',
    'points.noPlayersHint': '叫人来一起玩，然后给他转积分',
    'points.available': '可用余额',
    'points.sendTo': '转账给',
    'points.amount': '金额',
    'points.max': '全部',
    'points.adminGiftTitle': '收到管理员加分',
    'points.adminGift': '{name} 为你增加了 {amount} 分',
    'points.mintLabel': '管理员加分',
    'points.mintNote': '仅管理员可给任意用户名加分（离线也能加）· 会记录在流水',
    'points.mintTarget': '加分对象',
    'points.mintTargetSelf': '我自己',
    'points.mintTargetPlaceholder': '用户名 · 留空=给自己',
    'points.balanceNote': '余额由服务器托管 · 转账不可撤回',
    'points.mintAria': '加分金额',
    'points.rankingsOfflineHint': '用 <code>npm run multiplayer</code> 启动服务，然后刷新页面',
    'points.waitingPlayers': '等待玩家上线',
    'points.waitingHint': '同步后就会显示你的余额',
    'points.ranked': '{count} 个账号',
    'points.myRank': '你的排名：第 {rank} / {count} 名',
    'points.syncing': '同步中…',
    'points.balance': '余额',
    'points.myAccount': '我的账号',
    'points.pickerPlaceholder': '选择玩家',
    'points.pickerSearch': '搜索或输入用户名',
    'points.pickerEmpty': '没有找到玩家',
    'points.pickerDirect': '转给 {name}',
    'points.recentTag': '最近',
    'points.copyUsername': '复制我的用户名',
    'points.copiedName': '已复制用户名 {name} · 发给朋友就能收积分',
    'points.copyFailed': '复制失败，请手动复制',
    'points.newbieTitle': '新玩家看这里',
    'points.newbieHint': '新账号从 0 分开始。积分只能由管理员发放，或由其他玩家转给你。',
    'points.confirmHint': '15 秒内再点一次，向 {name} 转出 {amount}。转账不可撤回。',
    'points.confirmButton': '确认转出 {amount}',
    'points.confirmHintMint': '15 秒内再点一次，为 {name} 加 {amount} 分。',
    'points.confirmButtonMint': '确认加 {amount}',
    'points.offline': '多人离线 · 正在重连',
    'points.retry': '重试',
    'points.syncFailed': '同步失败 · 请点重试',
    'points.nickname': '昵称',
    'points.save': '保存',
    'points.leaderboardNote': '余额前 50 名 · 每 30 秒同步',
    'points.reason.balance': '积分不足',
    'points.reason.offline': '该玩家已离线',
    'points.reason.self': '不能给自己转积分',
    'points.reason.amount': '金额无效',
    'points.reason.notRegistered': '没有这个账号',
    'points.reason.network': '网络错误 · 请检查连接',
    'points.reason.auth': '登录已失效，请重新登录',
    'points.reason.failed': '转账失败',

    // Tiers
    'tier.Rookie': '新手',
    'tier.Rover': '漫游者',
    'tier.Drifter': '漂移者',
    'tier.Ace': '王牌',
    'tier.Legend': '传奇',
    'tier.Mythic': '神话',
}

const DICTIONARIES = { en: EN, zh: ZH }
const DEFAULT_LANGUAGE = 'en'

class I18nManager
{
    constructor()
    {
        this.language = this.detectLanguage()
        this.listeners = new Set()

        if(document.readyState === 'loading')
            document.addEventListener('DOMContentLoaded', () => this.apply())
        else
            this.apply()
    }

    detectLanguage()
    {
        try
        {
            const stored = localStorage.getItem(STORAGE_KEY)

            if(LANGUAGES.includes(stored))
                return stored
        }
        catch
        {
            // 忽略存储不可用
        }

        const browser = (navigator.language || navigator.userLanguage || DEFAULT_LANGUAGE).toLowerCase()

        return browser.startsWith('zh') ? 'zh' : DEFAULT_LANGUAGE
    }

    t(key, params = null)
    {
        const dictionary = DICTIONARIES[this.language] || DICTIONARIES[DEFAULT_LANGUAGE]
        let value = dictionary[key]

        if(value === undefined)
            value = DICTIONARIES[DEFAULT_LANGUAGE][key]

        if(value === undefined)
            return key

        if(params)
        {
            value = value.replace(/\{(\w+)\}/g, (match, name) =>
            {
                return params[name] !== undefined ? params[name] : match
            })
        }

        return value
    }

    setLanguage(language)
    {
        if(!LANGUAGES.includes(language))
            return

        this.language = language

        try
        {
            localStorage.setItem(STORAGE_KEY, language)
        }
        catch
        {
            // 忽略存储不可用
        }

        this.apply()

        for(const listener of this.listeners)
            listener(language)
    }

    toggle()
    {
        this.setLanguage(this.language === 'zh' ? 'en' : 'zh')
    }

    onChange(listener)
    {
        this.listeners.add(listener)

        return () => this.listeners.delete(listener)
    }

    apply(root = document)
    {
        document.documentElement.lang = this.language === 'zh' ? 'zh-CN' : 'en'

        for(const element of root.querySelectorAll('[data-i18n]'))
            element.textContent = this.t(element.dataset.i18n)

        for(const element of root.querySelectorAll('[data-i18n-html]'))
            element.innerHTML = this.t(element.dataset.i18nHtml)

        for(const element of root.querySelectorAll('[data-i18n-placeholder]'))
            element.setAttribute('placeholder', this.t(element.dataset.i18nPlaceholder))

        for(const element of root.querySelectorAll('[data-i18n-title]'))
            element.setAttribute('title', this.t(element.dataset.i18nTitle))

        for(const element of root.querySelectorAll('[data-i18n-aria]'))
            element.setAttribute('aria-label', this.t(element.dataset.i18nAria))
    }
}

export const I18n = new I18nManager()
