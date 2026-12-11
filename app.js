/* AI 비서실 대시보드
 * - 세션 토큰은 sessionStorage 에만 저장합니다(비밀값 없음).
 * - 비서실 지시: 25초 폴링, 화면에 띄운 즉시 ack
 * - 에이전트 채팅방: 28초마다 피드 동기화, '정리·되돌리기'는 화면에서만
 */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = 'aiOffice.session';
  var MODE_KEY = 'aiOffice.mode';
  var TURNS_KEY = 'aiOffice.turns';
  var CLEARED_KEY = 'aiOffice.cleared';
  var DESK_POLL_MS = 25000;
  var CHAT_POLL_MS = 28000;

  var state = {
    session: null,
    tab: 'desk',
    mode: sessionStorage.getItem(MODE_KEY) === 'meeting' ? 'meeting' : 'single',
    turns: [4, 6, 8].indexOf(Number(sessionStorage.getItem(TURNS_KEY))) >= 0
      ? Number(sessionStorage.getItem(TURNS_KEY))
      : 4,
    cleared: new Set(readJson(CLEARED_KEY, [])),
    acked: new Set(),
    feed: [],
    timers: { desk: null, chat: null },
    lastFeed: { desk: [], chat: [] }
  };

  // ────────────────────────────────────────────────────────── 유틸
  function $(selector) { return document.querySelector(selector); }
  function $$(selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); }

  function readJson(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  var toastTimer = null;
  function toast(message) {
    var node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.hidden = true; }, 2600);
  }

  function agentKey(source) { return source === 'pickle' ? 'pickle' : 'muse'; }
  function agentName(source) { return source === 'pickle' ? '피클AI' : '뮤즈'; }
  function agentEmoji(source) { return source === 'pickle' ? '🥒' : '🎨'; }

  function stripMeetingHeader(message) {
    return String(message || '').replace(/^\[자동 회의 \d+\/\d+\]\s*주제:\s*/, '');
  }

  function timeLabel(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function shortMessage(item) {
    var text = item.meeting_id ? String(item.topic || '') : String(item.message || '');
    return text.length > 120 ? text.slice(0, 120) + '…' : text;
  }

  // ────────────────────────────────────────────────────────── API
  function baseUrl() {
    return String(CONFIG.RELAY_URL || '').replace(/\/+$/, '');
  }

  function api(path, options) {
    options = options || {};
    var url = baseUrl() + path;
    var headers = { 'Content-Type': 'application/json' };
    Object.assign(headers, options.headers || {});
    if (state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    return fetch(url, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.status === 401) {
          logout('세션이 만료됐어요. 다시 로그인해 주세요.');
          throw new Error('unauthorized');
        }
        if (!response.ok) {
          var reason = (data && (data.detail || data.error)) || ('HTTP ' + response.status);
          throw new Error(reason);
        }
        return data;
      });
    });
  }

  // ────────────────────────────────────────────────────────── 세션
  function loadSession() {
    var saved = readJson(SESSION_KEY, null);
    if (!saved || !saved.token) return null;
    if (saved.expiresAt && Number(saved.expiresAt) < Date.now()) {
      sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return saved;
  }

  function saveSession(token, email, expiresIn) {
    var session = {
      token: token,
      email: email,
      expiresAt: Date.now() + (Number(expiresIn || 86400) * 1000)
    };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    state.session = session;
    return session;
  }

  function logout(message) {
    state.session = null;
    sessionStorage.removeItem(SESSION_KEY);
    state.acked = new Set();
    stopTimers();
    $('#app-view').hidden = true;
    $('#login-view').hidden = false;
    $('#login-error').textContent = message || '';
    $('#login-error').hidden = !message;
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (err) { /* noop */ }
    }
    if (!CONFIG.GOOGLE_CLIENT_ID || !CONFIG.RELAY_URL) showSetupWarning();
  }

  // ────────────────────────────────────────────────────────── 로그인 화면
  function showSetupWarning() {
    var missing = [];
    if (!CONFIG.GOOGLE_CLIENT_ID) missing.push('GOOGLE_CLIENT_ID');
    if (!CONFIG.RELAY_URL) missing.push('RELAY_URL');
    var warning = $('#setup-warning');
    warning.textContent =
      '설정이 아직 비어 있어요: ' + missing.join(', ') +
      '. config.js 에 값을 넣고 다시 열어 주세요. (비밀값은 넣지 않습니다)';
    warning.hidden = false;
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    $('#login-error').hidden = true;
    fetch(baseUrl() + '/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: response.credential })
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          return { status: res.status, data: data };
        });
      })
      .then(function (result) {
        if (result.status !== 200 || !result.data.session_token) {
          var reason = result.data && (result.data.detail || result.data.error);
          var text = '로그인하지 못했어요.';
          if (reason === 'email_not_allowed') text = '이 계정은 허용 목록에 없어요. 다른 계정으로 시도해 주세요.';
          else if (reason === 'google_login_not_configured') text = '서버에 GOOGLE_CLIENT_ID 가 설정되지 않았어요.';
          else if (reason === 'invalid_google_token') text = 'Google 토큰을 확인하지 못했어요. 다시 시도해 주세요.';
          $('#login-error').textContent = text;
          $('#login-error').hidden = false;
          return;
        }
        saveSession(result.data.session_token, result.data.email, result.data.expires_in);
        enterApp();
      })
      .catch(function (err) {
        $('#login-error').textContent =
          '릴레이 서버에 연결하지 못했어요. (' + String(err.message || err) + ')';
        $('#login-error').hidden = false;
      });
  }

  function initGoogle() {
    if (!CONFIG.GOOGLE_CLIENT_ID || !CONFIG.RELAY_URL) {
      showSetupWarning();
      return;
    }
    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      if (window.google && google.accounts && google.accounts.id) {
        clearInterval(timer);
        google.accounts.id.initialize({
          client_id: CONFIG.GOOGLE_CLIENT_ID,
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true
        });
        google.accounts.id.renderButton($('#gsi-button'), {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          locale: 'ko'
        });
        return;
      }
      if (attempts > 40) {
        clearInterval(timer);
        $('#login-error').textContent = 'Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.';
        $('#login-error').hidden = false;
      }
    }, 250);
  }

  // ────────────────────────────────────────────────────────── 앱 진입
  function enterApp() {
    $('#login-view').hidden = true;
    $('#app-view').hidden = false;
    $('#who').textContent = state.session ? state.session.email : '';
    refreshActive();
    startTimers();
  }

  function startTimers() {
    stopTimers();
    state.timers.desk = setInterval(function () {
      if (state.tab === 'desk' && !document.hidden) refreshDesk().catch(function () {});
    }, DESK_POLL_MS);
    state.timers.chat = setInterval(function () {
      if (state.tab === 'chat' && !document.hidden) refreshChat().catch(function () {});
    }, CHAT_POLL_MS);
  }

  function stopTimers() {
    clearInterval(state.timers.desk);
    clearInterval(state.timers.chat);
    state.timers.desk = null;
    state.timers.chat = null;
  }

  function refreshActive() {
    if (state.tab === 'desk') return refreshDesk().catch(handleError);
    return refreshChat().catch(handleError);
  }

  function handleError(err) {
    if (err && err.message === 'unauthorized') return;
    toast('연결 실패: ' + String((err && err.message) || err));
  }

  function syncLabel(selector) {
    var now = new Date();
    $(selector).textContent = '동기화 ' + now.toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  // ────────────────────────────────────────────────────── 1. 비서실 지시
  function refreshDesk() {
    return api('/api/agent-chat/feed?limit=60').then(function (data) {
      var items = (data.items || []).filter(function (item) { return !item.meeting_id; });
      items.sort(function (a, b) { return String(b.created_at).localeCompare(String(a.created_at)); });
      state.lastFeed.desk = items;
      renderDesk(items);
      syncLabel('#desk-sync');
      ackVisible(items);
    });
  }

  function ackVisible(items) {
    items.forEach(function (item) {
      if (item.acked || state.acked.has(item.id)) return;
      state.acked.add(item.id);
      api('/api/muse-chat/ack', { method: 'POST', body: { id: item.id } })
        .then(function () { item.acked = true; })
        .catch(function () { state.acked.delete(item.id); });
    });
  }

  function renderDesk(items) {
    var list = $('#desk-list');
    list.innerHTML = '';
    if (!items.length) {
      list.appendChild(el('p', 'empty', '아직 보낸 지시가 없어요. 위에서 뮤즈나 피클에게 한 번 물어보세요.'));
      return;
    }
    items.slice(0, 30).forEach(function (item) {
      var card = el('div', 'desk-item');
      var row = el('div', 'q');
      row.appendChild(el('span', 'pill-tag ' + agentKey(item.source), agentName(item.source)));
      row.appendChild(el('span', 'q-text', shortMessage(item)));
      row.appendChild(
        el('span', 'pill-tag ' + (item.status === 'done' ? 'done' : 'wait'),
          item.status === 'done' ? '답변' : '대기')
      );
      card.appendChild(row);

      var meta = el('p', 'muted small', timeLabel(item.created_at));
      card.appendChild(meta);

      if (item.status === 'done' && item.reply) {
        card.appendChild(el('p', 'a', item.reply));
      } else {
        card.appendChild(el('p', 'waiting', agentName(item.source) + '의 답변을 기다리는 중…'));
      }
      list.appendChild(card);
    });
  }

  // ─────────────────────────────────────────────────── 2. 에이전트 채팅방
  function refreshChat() {
    return api('/api/agent-chat/feed?limit=120').then(function (data) {
      state.feed = data.items || [];
      state.lastFeed.chat = state.feed;
      renderChat(state.feed);
      syncLabel('#chat-sync');
    });
  }

  function buildBlocks(items) {
    var blocks = [];
    var meetingIndex = {};
    items
      .slice()
      .sort(function (a, b) {
        var diff = String(a.created_at).localeCompare(String(b.created_at));
        if (diff !== 0) return diff;
        return Number(a.turn_index || 1) - Number(b.turn_index || 1);
      })
      .forEach(function (item) {
        if (!item.meeting_id) {
          blocks.push({ type: 'single', item: item });
          return;
        }
        if (!(item.meeting_id in meetingIndex)) {
          meetingIndex[item.meeting_id] = blocks.length;
          blocks.push({
            type: 'meeting',
            id: item.meeting_id,
            topic: item.topic,
            max: Number(item.max_turns || 0),
            turns: [item]
          });
        } else {
          blocks[meetingIndex[item.meeting_id]].turns.push(item);
        }
      });
    blocks.forEach(function (block) {
      if (block.type === 'meeting') {
        block.turns.sort(function (a, b) { return Number(a.turn_index || 1) - Number(b.turn_index || 1); });
      }
    });
    return blocks;
  }

  function msgRow(who, name, badge, content) {
    var row = el('div', 'msg ' + who);
    row.appendChild(el('div', 'avatar ' + who, who === 'me' ? '🙋' : agentEmoji(who)));
    var wrap = el('div', 'bubble-wrap');
    var head = el('div', 'name-row');
    head.appendChild(el('span', null, name));
    if (badge) head.appendChild(el('span', 'n-badge', badge));
    wrap.appendChild(head);
    wrap.appendChild(content);
    row.appendChild(wrap);
    return row;
  }

  function typingNode() {
    var node = el('div', 'typing');
    node.appendChild(el('i'));
    node.appendChild(el('i'));
    node.appendChild(el('i'));
    return node;
  }

  function renderSingle(item) {
    var log = $('#chat-log');
    log.appendChild(msgRow('me', '나', null, el('div', 'bubble', shortMessage(item))));

    var who = agentKey(item.source);
    var content;
    if (item.status === 'done' && item.reply) {
      content = el('div', 'bubble', item.reply);
    } else {
      content = el('div', 'bubble', null);
      content.appendChild(typingNode());
    }
    log.appendChild(msgRow(who, agentName(item.source), null, content));
  }

  function renderMeeting(block) {
    var log = $('#chat-log');
    block.turns.forEach(function (turn) {
      var who = agentKey(turn.source);
      var n = Number(turn.turn_index || 1);
      var max = Number(turn.max_turns || block.max || 0);
      var badge = n + '/' + max;

      if (n <= 1) {
        log.appendChild(msgRow('me', '나', badge, el('div', 'bubble', stripMeetingHeader(turn.message))));
      } else {
        var done = turn.status === 'done';
        var text = '🤝 회의 ' + n + '/' + max + ' · ' + agentName(turn.source) +
          (done ? '에게 전달함' : '에게 전달 중');
        log.appendChild(el('div', 'relay-badge', text));
      }

      var content;
      if (turn.status === 'done' && turn.reply) {
        content = el('div', 'bubble', turn.reply);
      } else {
        content = el('div', 'bubble', null);
        content.appendChild(typingNode());
      }
      log.appendChild(msgRow(who, agentName(turn.source), badge, content));
    });
  }

  function renderChat(items) {
    var log = $('#chat-log');
    var nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.innerHTML = '';

    var visible = items.filter(function (item) { return !state.cleared.has(item.id); });
    if (!visible.length) {
      log.appendChild(el('p', 'empty', '아직 대화가 없어요. 아래에서 뮤즈나 피클에게 말을 걸어 보세요.'));
    } else {
      buildBlocks(visible).forEach(function (block) {
        if (block.type === 'single') renderSingle(block.item);
        else renderMeeting(block);
      });
    }

    updateChatStatus(visible);
    $('#btn-undo').disabled = state.cleared.size === 0;
    if (nearBottom) log.scrollTop = log.scrollHeight;
  }

  function updateChatStatus(items) {
    var status = $('#chat-status');
    var label = $('#chat-status-text');
    var pending = items.filter(function (item) { return item.status === 'pending'; });

    if (pending.length) {
      var last = pending[pending.length - 1];
      label.textContent = last.meeting_id
        ? '회의 ' + last.turn_index + '/' + last.max_turns + ' · ' + agentName(last.source) + ' 답변을 기다려요'
        : agentName(last.source) + '의 답변을 기다려요';
      status.hidden = false;
      return;
    }

    var meetings = items.filter(function (item) { return item.meeting_id; });
    if (meetings.length) {
      var newest = meetings[meetings.length - 1];
      label.textContent = '회의 ' + newest.turn_index + '/' + newest.max_turns + ' · 마지막 답변까지 끝났어요';
      status.hidden = false;
      return;
    }

    status.hidden = true;
  }

  // ─────────────────────────────────────────────────────── 모드 / 턴 수
  function applyMode() {
    $$('.seg').forEach(function (button) {
      button.classList.toggle('active', button.dataset.mode === state.mode);
    });
    $('#turns-row').hidden = state.mode !== 'meeting';
    $('#chat-target').hidden = state.mode === 'meeting';

    $$('.pill').forEach(function (pill) {
      pill.classList.toggle('active', Number(pill.dataset.turns) === state.turns);
    });

    var input = $('#chat-input');
    var hint = $('#chat-hint');
    if (state.mode === 'meeting') {
      input.placeholder = '회의 주제를 입력하세요';
      hint.textContent = state.turns + '턴 회의 · 마지막은 ' +
        (state.turns % 2 === 0 ? '피클AI' : '뮤즈') + ' 마무리';
    } else {
      var target = $('#chat-target').value === 'pickle' ? '피클AI' : '뮤즈';
      input.placeholder = target + '에게 한 번만 물어보세요';
      hint.textContent = '보내면 ' + target + '가 한 번 답하고 끝나요.';
    }
  }

  function setMode(mode) {
    state.mode = mode === 'meeting' ? 'meeting' : 'single';
    sessionStorage.setItem(MODE_KEY, state.mode);
    applyMode();
  }

  function setTurns(turns) {
    if ([4, 6, 8].indexOf(turns) === -1) return;
    state.turns = turns;
    sessionStorage.setItem(TURNS_KEY, String(turns));
    applyMode();
  }

  // ─────────────────────────────────────────────────────── 전송 / 정리
  function sendChat(event) {
    event.preventDefault();
    var input = $('#chat-input');
    var text = input.value.trim();
    if (!text) return;

    var payload;
    if (state.mode === 'meeting') {
      payload = { message: text, meeting_turns: state.turns };
    } else {
      payload = {
        message: text,
        source: $('#chat-target').value === 'pickle' ? 'pickle' : 'web'
      };
    }

    var button = $('#chat-send');
    button.disabled = true;
    api('/api/muse-chat/send', { method: 'POST', body: payload })
      .then(function () {
        input.value = '';
        autoGrow(input);
        return refreshChat();
      })
      .then(function () {
        var log = $('#chat-log');
        log.scrollTop = log.scrollHeight;
        toast(state.mode === 'meeting' ? '회의를 시작했어요 · ' + state.turns + '턴' : '보냈어요');
      })
      .catch(handleError)
      .then(function () { button.disabled = false; });
  }

  function sendDesk(event) {
    event.preventDefault();
    var input = $('#desk-input');
    var text = input.value.trim();
    if (!text) return;

    var button = $('#desk-send');
    button.disabled = true;
    api('/api/muse-chat/send', {
      method: 'POST',
      body: {
        message: text,
        source: $('#desk-target').value === 'pickle' ? 'pickle' : 'web'
      }
    })
      .then(function () {
        input.value = '';
        return refreshDesk();
      })
      .then(function () { toast('지시를 보냈어요'); })
      .catch(handleError)
      .then(function () { button.disabled = false; });
  }

  function tidy() {
    state.cleared = new Set(state.feed.map(function (item) { return item.id; }));
    var ids = Array.from(state.cleared).slice(-300);
    sessionStorage.setItem(CLEARED_KEY, JSON.stringify(ids));
    renderChat(state.feed);
    toast('화면에서만 정리했어요 · 서버 기록은 그대로예요');
  }

  function undo() {
    state.cleared = new Set();
    sessionStorage.removeItem(CLEARED_KEY);
    renderChat(state.feed);
    toast('되돌렸어요');
  }

  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 140) + 'px';
  }

  // ────────────────────────────────────────────────────────── 초기화
  function init() {
    $('#desk-form').addEventListener('submit', sendDesk);
    $('#chat-form').addEventListener('submit', sendChat);
    $('#logout').addEventListener('click', function () { logout(''); });
    $('#btn-tidy').addEventListener('click', tidy);
    $('#btn-undo').addEventListener('click', undo);

    $$('.seg').forEach(function (button) {
      button.addEventListener('click', function () { setMode(button.dataset.mode); });
    });
    $$('.pill').forEach(function (pill) {
      pill.addEventListener('click', function () { setTurns(Number(pill.dataset.turns)); });
    });

    $('#chat-target').addEventListener('change', applyMode);
    $('#chat-input').addEventListener('input', function (event) { autoGrow(event.target); });

    $$('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        state.tab = tab.dataset.tab;
        $$('.tab').forEach(function (other) {
          var active = other === tab;
          other.classList.toggle('active', active);
          other.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        $('#panel-desk').classList.toggle('active', state.tab === 'desk');
        $('#panel-chat').classList.toggle('active', state.tab === 'chat');
        $('#panel-desk').hidden = state.tab !== 'desk';
        $('#panel-chat').hidden = state.tab !== 'chat';
        refreshActive();
      });
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.session) refreshActive();
    });

    applyMode();

    var configReady = !!(CONFIG.GOOGLE_CLIENT_ID && CONFIG.RELAY_URL);
    var session = configReady ? loadSession() : null;
    if (session) {
      state.session = session;
      enterApp();
    } else {
      $('#app-view').hidden = true;
      $('#login-view').hidden = false;
      initGoogle();
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
