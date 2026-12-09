import { createWarmer } from './preload.js';

const state = {
  user: null,
  games: [],
  pendingGame: null,
  mode: 'login',
  submitting: false,
};

const els = {
  userbar: document.getElementById('userbar'),
  heroActions: document.getElementById('heroActions'),
  heroAccountLabel: document.getElementById('heroAccountLabel'),
  heroProfileLabel: document.getElementById('heroProfileLabel'),
  statGames: document.getElementById('statGames'),
  statOnline: document.getElementById('statOnline'),
  statProfiles: document.getElementById('statProfiles'),
  hallStatus: document.getElementById('hallStatus'),
  gameGrid: document.getElementById('gameGrid'),
  accountState: document.getElementById('accountState'),
  accountName: document.getElementById('accountName'),
  accountId: document.getElementById('accountId'),
  accountProfiles: document.getElementById('accountProfiles'),
  accountSession: document.getElementById('accountSession'),
  modal: document.getElementById('authModal'),
  authTitle: document.getElementById('authTitle'),
  authLead: document.getElementById('authLead'),
  authForm: document.getElementById('authForm'),
  authUsername: document.getElementById('authUsername'),
  authPassword: document.getElementById('authPassword'),
  authError: document.getElementById('authError'),
  authSubmit: document.getElementById('authSubmit'),
  toast: document.getElementById('toast'),
  tabs: [...document.querySelectorAll('[data-auth-mode]')],
};

const userAgent = navigator.userAgent || '';
const isSafariEngine = /AppleWebKit/.test(userAgent)
  && !/Chrome\/|Chromium\/|Edg\/|OPR\/|Firefox\//.test(userAgent);
const allowDeepAssets = window.matchMedia('(min-width: 900px)').matches
  && !(navigator.connection && navigator.connection.saveData)
  && navigator.onLine !== false;

const warmer = createWarmer({
  document,
  location: window.location,
  fetchImpl: (url, options) => fetch(url, options),
  getGames: () => state.games,
  setTimer: (callback, delay) => window.setTimeout(callback, delay),
  idleCallback: (run) => {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      window.setTimeout(run, 1800);
    }
  },
  connection: navigator.connection || {},
  useFetchForAssets: isSafariEngine,
  allowDeepAssets,
});

function esc(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
  });
}

async function api(path, options = {}) {
  const response = await fetch(`/portal-api${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.error || `请求失败 (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const live = { data: null, timer: 0 };

function liveValue(game) {
  const counts = live.data && live.data.counts;
  const value = counts ? counts[game.id] : null;
  return Number.isFinite(value) ? value : null;
}

function liveLabel(game) {
  if (game.id === 'forge') {
    return '单机';
  }
  const value = liveValue(game);
  return value === null ? '—' : `${value} 在线`;
}

function liveMuted(game) {
  return game.id === 'forge' || liveValue(game) === null;
}

async function refreshLive() {
  try {
    live.data = await api('/live');
  } catch {
    // 保留上一次成功的数据
  }
  if (els.statOnline) {
    const total = live.data && live.data.total;
    els.statOnline.textContent = Number.isFinite(total) ? String(total) : '—';
  }
  document.querySelectorAll('[data-live]').forEach((element) => {
    const game = state.games.find((item) => item.id === element.dataset.live);
    if (!game) {
      return;
    }
    element.textContent = liveLabel(game);
    element.classList.toggle('muted', liveMuted(game));
  });
}

function startLive() {
  if (live.timer) {
    return;
  }
  refreshLive();
  live.timer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      refreshLive();
    }
  }, 10000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshLive();
    }
  });
}

function profileCount(user) {
  return user && user.games ? Object.keys(user.games).length : 0;
}

function renderUserbar() {
  if (state.user) {
    const initial = state.user.username.slice(0, 1).toUpperCase();
    els.userbar.innerHTML = `
      <span class="user-chip">
        <span class="user-avatar">${esc(initial)}</span>
        <span>
          <strong>${esc(state.user.username)}</strong>
          <small>主账号已登录</small>
        </span>
      </span>
      <button class="btn btn-ghost" type="button" id="logoutBtn">退出</button>
    `;
    return;
  }
  els.userbar.innerHTML = `
    <button class="btn btn-ghost" type="button" data-open-auth="login">登录</button>
    <button class="btn btn-primary" type="button" data-open-auth="register">注册</button>
  `;
}

function renderHero() {
  const count = profileCount(state.user);
  els.statGames.textContent = String(state.games.length || 0);
  els.statProfiles.textContent = String(count);
  els.heroAccountLabel.textContent = state.user ? `@${state.user.username}` : '等待接入';
  els.heroProfileLabel.textContent = state.user
    ? `${count} 个档案已同步`
    : '登录后自动创建';

  if (state.user) {
    els.heroActions.innerHTML = `
      <button class="btn btn-primary" type="button" data-scroll="hall">选择游戏</button>
      <button class="btn btn-ghost" type="button" data-scroll="accountPanel">账号中心</button>
    `;
  } else {
    els.heroActions.innerHTML = `
      <button class="btn btn-primary" type="button" data-open-auth="login">主账号登录</button>
      <button class="btn btn-ghost" type="button" data-open-auth="register">创建账号</button>
    `;
  }
}

function renderGames() {
  const games = state.games;
  els.hallStatus.textContent = `${games.length} 款可用 // ${state.user ? '主账号已连接' : '游客模式'}`;
  els.gameGrid.setAttribute('aria-busy', 'false');

  if (!games.length) {
    els.gameGrid.innerHTML = '<p class="game-desc">游戏列表加载失败，请刷新重试。</p>';
    return;
  }

  els.gameGrid.innerHTML = games
    .map((game, index) => {
      const ready = Boolean(state.user && game.profile);
      const ssoText = game.sso ? '进入游戏自动登录' : '免登录直接进入';
      const profileText = ready
        ? `档案已创建 · <strong>${esc(game.profile.profileId)}</strong> · ${ssoText}`
        : state.user
          ? `档案创建中 · ${ssoText}`
          : `登录后自动创建游戏档案 · ${ssoText}`;
      return `
        <article class="game-card" data-game="${esc(game.id)}" style="--accent:${esc(game.accent)}">
          <div class="game-art">
            <span class="game-status">ONLINE</span>
            <span class="game-live ${liveMuted(game) ? 'muted' : ''}" data-live="${esc(game.id)}">${esc(liveLabel(game))}</span>
            <span class="game-initial">${esc(game.name.slice(0, 1))}</span>
            <span class="game-mode">${esc(game.mode)}</span>
          </div>
          <div class="game-body">
            <div class="game-title">
              <h3>${esc(game.name)}<small>${esc(game.subtitle)}</small></h3>
              <div class="game-tags">
                <span class="game-players ${game.players === '联机' ? 'multi' : 'solo'}">${esc(game.players || '单人')}</span>
                <span class="game-tag">${esc(game.genre)}</span>
              </div>
            </div>
            <p class="game-desc">${esc(game.description)}</p>
            <div class="game-profile ${ready ? 'ready' : ''}">${profileText}</div>
            <div class="game-foot">
              <span class="game-index">0${index + 1} / ${esc(game.external ? 'REMOTE' : 'LOCAL')}</span>
              <button class="btn btn-primary" type="button" data-launch="${esc(game.id)}">进入游戏</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  els.gameGrid.querySelectorAll('.game-card').forEach((card) => {
    const game = games.find((item) => item.id === card.dataset.game);
    if (!game || game.external) {
      return;
    }
    const warm = () => warmer.warm(game);
    card.addEventListener('pointerenter', warm, { once: true });
    card.addEventListener('focusin', warm, { once: true });
  });

  warmer.schedule();
}

function renderAccount() {
  const totalGames = state.games.length;
  if (state.user) {
    els.accountState.textContent = 'ONLINE';
    els.accountState.classList.add('online');
    els.accountName.textContent = state.user.username;
    els.accountId.textContent = state.user.id;
    els.accountProfiles.textContent = `${profileCount(state.user)} / ${totalGames}`;
    els.accountSession.textContent = '主账号已登录';
  } else {
    els.accountState.textContent = '未登录';
    els.accountState.classList.remove('online');
    els.accountName.textContent = '游客';
    els.accountId.textContent = '—';
    els.accountProfiles.textContent = `0 / ${totalGames}`;
    els.accountSession.textContent = '仅浏览';
  }
}

function render() {
  renderUserbar();
  renderHero();
  renderGames();
  renderAccount();
}

function setMode(mode) {
  state.mode = mode;
  const isLogin = mode === 'login';
  els.tabs.forEach((tab) => {
    const active = tab.dataset.authMode === mode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  els.authTitle.textContent = isLogin ? '接入主账号' : '创建主账号';
  els.authLead.textContent = isLogin
    ? '登录后即可进入游戏，并自动创建对应游戏档案。'
    : '注册后立即登录，主账号会为每个游戏建立独立档案。';
  els.authSubmit.textContent = isLogin ? '登录' : '注册并登录';
  els.authPassword.autocomplete = isLogin ? 'current-password' : 'new-password';
  els.authError.hidden = true;
}

function openAuth(mode = 'login', gameId = null) {
  state.pendingGame = gameId;
  setMode(mode);
  els.authForm.reset();
  els.modal.hidden = false;
  document.body.style.overflow = 'hidden';
  requestAnimationFrame(() => els.authUsername.focus());
}

function closeAuth() {
  state.pendingGame = null;
  els.modal.hidden = true;
  document.body.style.overflow = '';
}

function showError(message) {
  els.authError.textContent = message;
  els.authError.hidden = !message;
}

let toastTimer = 0;

function toast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 3200);
}

async function loadGames() {
  let data = null;
  if (window.__portalGames) {
    data = await window.__portalGames;
    window.__portalGames = null;
  }
  if (!data || !Array.isArray(data.games)) {
    data = await api('/games');
  }
  state.user = data.user;
  state.games = data.games;
  render();
}

async function launch(gameId) {
  const game = state.games.find((item) => item.id === gameId);
  if (!state.user) {
    if (game && game.sso === false) {
      window.location.assign(game.url);
      return;
    }
    openAuth('login', gameId);
    return;
  }
  const button = document.querySelector(`[data-launch="${gameId}"]`);
  if (button) {
    button.disabled = true;
    button.textContent = '连接中...';
  }
  try {
    const data = await api('/launch', {
      method: 'POST',
      body: JSON.stringify({ gameId }),
    });
    window.location.assign(data.url);
  } catch (error) {
    if (error.status === 401) {
      state.user = null;
      render();
      openAuth('login', gameId);
      return;
    }
    toast(error.message);
    if (button) {
      button.disabled = false;
      button.textContent = '进入游戏';
    }
  }
}

async function submitAuth(event) {
  event.preventDefault();
  if (state.submitting) {
    return;
  }
  const username = els.authUsername.value.trim();
  const password = els.authPassword.value;
  if (!username || !password) {
    showError('请填写用户名和密码');
    return;
  }
  const launchGame = state.pendingGame;
  state.submitting = true;
  els.authSubmit.disabled = true;
  els.authSubmit.textContent = '处理中...';
  showError('');
  try {
    const data = await api(state.mode === 'login' ? '/login' : '/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    state.user = data.user;
    state.games = data.games;
    state.submitting = false;
    els.authSubmit.disabled = false;
    closeAuth();
    render();
    toast(state.mode === 'login' ? '主账号已连接' : '主账号已创建');
    if (launchGame) {
      await launch(launchGame);
    }
  } catch (error) {
    state.submitting = false;
    els.authSubmit.disabled = false;
    els.authSubmit.textContent = state.mode === 'login' ? '登录' : '注册并登录';
    showError(error.message);
  }
}

async function logout() {
  try {
    await api('/logout', { method: 'POST' });
  } catch {
    // 本地状态仍然需要清除
  }
  state.user = null;
  try {
    await loadGames();
  } catch {
    render();
  }
  toast('已退出主账号');
}

document.addEventListener('click', (event) => {
  const authTrigger = event.target.closest('[data-open-auth]');
  if (authTrigger) {
    openAuth(authTrigger.dataset.openAuth);
    return;
  }
  if (event.target.closest('[data-close-auth]')) {
    closeAuth();
    return;
  }
  const tab = event.target.closest('[data-auth-mode]');
  if (tab) {
    setMode(tab.dataset.authMode);
    return;
  }
  const launchTrigger = event.target.closest('[data-launch]');
  if (launchTrigger) {
    launch(launchTrigger.dataset.launch);
    return;
  }
  if (event.target.closest('#logoutBtn')) {
    logout();
    return;
  }
  const scrollTrigger = event.target.closest('[data-scroll]');
  if (scrollTrigger) {
    const target = document.getElementById(scrollTrigger.dataset.scroll);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth' });
    }
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !els.modal.hidden) {
    closeAuth();
  }
});

els.authForm.addEventListener('submit', submitAuth);

loadGames().catch((error) => {
  els.userbar.innerHTML = '<span class="userbar-loading">主账号服务不可用</span>';
  els.hallStatus.textContent = '加载失败';
  els.gameGrid.setAttribute('aria-busy', 'false');
  toast(error.message);
  render();
});

startLive();
