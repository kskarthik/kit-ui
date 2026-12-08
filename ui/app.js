// Kit ACP Web UI - Client Application
(function () {
  'use strict';

  // --- State ---
  let eventSource = null;
  let nextId = 0;
  const pendingRequests = new Map();

  let sessionId = null;
  let currentSessionHasMessages = false;
  let serverCwd = '';
  let currentModel = '';
  let currentApproval = 'ask';
  let availableSkills = [];
  let isGenerating = false;
  let currentPromptRequestId = null;
  let selectedAutocompleteIndex = -1;

  // Session management state
  let sessions = [];
  let sessionToDelete = null;

  // Stream state for current assistant turn
  let currentAssistantRow = null;
  let currentAssistantText = '';
  let currentThoughtText = '';
  let currentThoughtDetails = null;
  let currentThoughtEl = null;
  let currentBodyEl = null;
  let currentCursorEl = null;
  const activeToolCards = new Map();

  // --- DOM Elements ---
  const chatViewport = document.getElementById('chatViewport');
  const messagesList = document.getElementById('messagesList');
  const welcomeContainer = document.getElementById('welcomeContainer');
  const quickSkillsGrid = document.getElementById('quickSkillsGrid');
  const promptInput = document.getElementById('promptInput');
  const uploadBtn = document.getElementById('uploadBtn');
  const fileUploadInput = document.getElementById('fileUploadInput');
  const attachmentPreviewList = document.getElementById('attachmentPreviewList');
  const sendBtn = document.getElementById('sendBtn');
  const stopBtn = document.getElementById('stopBtn');
  const newChatBtn = document.getElementById('newChatBtn');
  const clearChatBtn = document.getElementById('clearChatBtn');
  const deleteCurrentSessionBtn = document.getElementById('deleteCurrentSessionBtn');
  const modelSelect = document.getElementById('modelSelect');
  const approvalSelect = document.getElementById('approvalSelect');
  const tabSessionsBtn = document.getElementById('tabSessionsBtn');
  const tabSkillsBtn = document.getElementById('tabSkillsBtn');
  const sessionsPanel = document.getElementById('sessionsPanel');
  const skillsPanel = document.getElementById('skillsPanel');
  const sessionsList = document.getElementById('sessionsList');
  const sessionsCount = document.getElementById('sessionsCount');
  const sessionsSearch = document.getElementById('sessionsSearch');
  const refreshSessionsBtn = document.getElementById('refreshSessionsBtn');
  const skillsList = document.getElementById('skillsList');
  const skillsCount = document.getElementById('skillsCount');
  const skillsSearch = document.getElementById('skillsSearch');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const cwdText = document.getElementById('cwdText');
  const currentModelBadge = document.getElementById('currentModelBadge');
  const currentSessionBadge = document.getElementById('currentSessionBadge');
  const menuToggle = document.getElementById('menuToggle');
  const topNavNewChatBtn = document.getElementById('topNavNewChatBtn');
  const sidebar = document.getElementById('sidebar');
  const sidebarBackdrop = document.getElementById('sidebarBackdrop');
  const autocompletePopover = document.getElementById('autocompletePopover');
  const popoverList = document.getElementById('popoverList');
  const permissionBanner = document.getElementById('permissionBanner');
  const permissionTitle = document.getElementById('permissionTitle');
  const permissionDesc = document.getElementById('permissionDesc');
  const permissionActions = document.getElementById('permissionActions');

  // Modal elements
  const deleteModalBackdrop = document.getElementById('deleteModalBackdrop');
  const deleteModalMessage = document.getElementById('deleteModalMessage');
  const cancelDeleteBtn = document.getElementById('cancelDeleteBtn');
  const confirmDeleteBtn = document.getElementById('confirmDeleteBtn');

  // --- Markdown Configuration ---
  if (window.marked) {
    const customRenderer = {
      link(token) {
        const href = token.href || '#';
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        const text = this.parser.parseInline(token.tokens);
        return `<a href="${href}"${title} target="_blank" rel="noopener noreferrer">${text}</a>`;
      }
    };
    marked.use({ renderer: customRenderer });

    marked.setOptions({
      breaks: true,
      gfm: true,
      highlight: function (code, lang) {
        if (window.hljs && lang && hljs.getLanguage(lang)) {
          try {
            return hljs.highlight(code, { language: lang }).value;
          } catch (e) {}
        }
        return code;
      }
    });
  }

  // --- Initialize SSE (Server-Sent Events) Connection ---
  function connectEvents() {
    if (eventSource) {
      eventSource.close();
    }

    updateStatus('connecting', 'Connecting...');
    eventSource = new EventSource('/events');

    eventSource.onopen = async () => {
      console.log('[SSE] Connected to backend');
      updateStatus('connected', 'Connected');

      // Fetch server info for CWD
      try {
        const info = await fetch('/api/info').then(r => r.json());
        if (info && info.cwd) {
          serverCwd = info.cwd;
          cwdText.textContent = serverCwd;
          cwdText.title = serverCwd;
        }
      } catch (e) {
        console.warn('Failed to fetch /api/info:', e);
      }

      // Send initialize request
      try {
        const result = await sendRequest('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: {
            name: 'kit-ui',
            title: 'kit-ui',
            version: '1.0.0'
          }
        });
        console.log('[ACP] Initialized:', result);
        await fetchSessions();
        await startNewSession();
      } catch (err) {
        console.error('[ACP] Init failed:', err);
        updateStatus('disconnected', 'Init failed');
        renderErrorMessage(`Initialization error: ${err.message || JSON.stringify(err)}`);
      }
    };

    eventSource.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        handleAcpMessage(msg);
      } catch (err) {
        console.error('[SSE] Error parsing message:', err, event.data);
      }
    };

    eventSource.onerror = () => {
      console.warn('[SSE] Connection lost. Reconnecting...');
      updateStatus('disconnected', 'Reconnecting...');
      sessionId = null;
    };
  }

  function updateStatus(state, text) {
    statusDot.className = `status-dot ${state}`;
    statusText.textContent = text;
  }

  // --- JSON-RPC Communication via HTTP POST ---
  function send(obj) {
    return fetch('/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(obj)
    }).then((res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return res;
    }).catch((err) => {
      console.warn('[RPC Error]', err);
      throw err;
    });
  }

  function sendRequest(method, params, timeoutMs = 0) {
    return new Promise((resolve, reject) => {
      nextId++;
      const id = nextId;
      let timer = null;

      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };

      pendingRequests.set(id, {
        resolve: (val) => { cleanup(); resolve(val); },
        reject: (err) => { cleanup(); reject(err); }
      });

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (pendingRequests.has(id)) {
            pendingRequests.delete(id);
            reject(new Error(`Request ${method} timed out`));
          }
        }, timeoutMs);
      }

      send({
        jsonrpc: '2.0',
        id: id,
        method: method,
        params: params
      }).catch((err) => {
        if (pendingRequests.has(id)) {
          pendingRequests.delete(id);
          cleanup();
          reject(err);
        }
      });
    });
  }

  function sendNotification(method, params) {
    send({
      jsonrpc: '2.0',
      method: method,
      params: params
    }).catch(() => {});
  }

  // --- ACP Protocol Message Handling ---
  function handleAcpMessage(msg) {
    // 1. Response to our request
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      if (pendingRequests.has(msg.id)) {
        const { resolve, reject } = pendingRequests.get(msg.id);
        pendingRequests.delete(msg.id);
        if (msg.error) {
          reject(msg.error);
        } else {
          resolve(msg.result);
        }
      }
      return;
    }

    // 2. Notifications from server
    if (msg.method === 'session/update') {
      const { update } = msg.params || {};
      if (!update) return;
      handleSessionUpdate(update);
      return;
    }

    // 3. Request from agent to client (e.g. Permission request)
    if (msg.method === 'session/request_permission' && msg.id !== undefined) {
      handlePermissionRequest(msg);
      return;
    }

    // 4. System notices
    if (msg.method === 'system/log') {
      console.log(`[ACP System Log]`, msg.params?.message);
      return;
    }

    if (msg.method === 'system/exit') {
      const reason = msg.params?.error || 'Agent process exited';
      console.warn('[ACP System Exit]', reason);
      for (const [id, pending] of pendingRequests.entries()) {
        pendingRequests.delete(id);
        pending.reject(new Error(`Agent process exited: ${reason}`));
      }
      if (isGenerating) {
        finishTurn();
        renderErrorMessage(`Agent process exited: ${reason}`);
      }
      updateStatus('disconnected', 'Agent exited');
    }
  }

  // --- Session Management ---
  async function startNewSession(refreshBefore = false) {
    if (sessionId) {
      const prevId = sessionId;
      await sendRequest('session/close', { sessionId: prevId }, 2000).catch(() => {});
    }
    if (refreshBefore) {
      await fetchSessions();
    }
    currentSessionHasMessages = false;
    closeMobileSidebar();
    clearChatView();
    updateStatus('connecting', 'Creating session...');

    if (!serverCwd) {
      try {
        const info = await fetch('/api/info').then(r => r.json());
        if (info && info.cwd) {
          serverCwd = info.cwd;
          cwdText.textContent = serverCwd;
          cwdText.title = serverCwd;
        }
      } catch (e) {}
    }

    try {
      const res = await sendRequest('session/new', {
        cwd: serverCwd || '.',
        mcpServers: []
      });
      sessionId = res.sessionId;
      currentSessionBadge.textContent = `#${sessionId.slice(0, 8)}`;
      updateStatus('connected', 'Ready');
      console.log('[ACP] New session created:', sessionId);
      if (res.configOptions) {
        populateConfigOptions(res.configOptions);
      }
      renderSessionItems();
    } catch (err) {
      console.error('[ACP] Failed to create session:', err);
      updateStatus('disconnected', 'Session Error');
      renderErrorMessage(`Failed to create session: ${err.message || (err.data && err.data.error) || JSON.stringify(err)}`);
    }
  }

  async function loadSession(sid) {
    if (!sid) return;
    if (sid === sessionId && !welcomeContainer.classList.contains('hidden')) return;
    if (isGenerating) {
      renderErrorMessage('Please stop the current generation before switching sessions.');
      return;
    }

    if (sessionId && sessionId !== sid) {
      const prevId = sessionId;
      await sendRequest('session/close', { sessionId: prevId }, 2000).catch(() => {});
    }

    closeMobileSidebar();
    clearChatView();
    sessionId = sid;
    currentSessionHasMessages = true;
    currentSessionBadge.textContent = `#${sid.slice(0, 8)}`;
    updateStatus('connecting', 'Loading session...');
    renderSessionItems();

    try {
      const res = await sendRequest('session/load', {
        sessionId: sid,
        cwd: serverCwd || '.'
      });
      console.log('[ACP] Loaded session:', sid, res);
      updateStatus('connected', 'Ready');
      if (res && res.configOptions) {
        populateConfigOptions(res.configOptions);
      }
    } catch (err) {
      console.error('[ACP] Failed to load session:', err);
      updateStatus('disconnected', 'Load error');
      renderErrorMessage(`Failed to load session: ${err.message || (err.data && err.data.error) || JSON.stringify(err)}`);
    } finally {
      finishTurn();
      attachBodyCopyButtons(messagesList);
      scrollToBottom();
      renderSessionItems();
      fetchSessions();
    }
  }

  async function fetchSessions() {
    try {
      const res = await sendRequest('session/list', { cwd: serverCwd || '.' }, 10000);
      sessions = (res && res.sessions) ? res.sessions : [];
      renderSessionItems();
    } catch (err) {
      console.warn('Failed to fetch sessions via kit acp:', err);
    }
  }

  function renderSessionItems() {
    if (!sessionsList) return;
    const query = (sessionsSearch ? sessionsSearch.value : '').trim().toLowerCase();
    const filtered = sessions.filter(s => {
      if (!query) return true;
      const title = (s.title || '').toLowerCase();
      const id = (s.sessionId || '').toLowerCase();
      return title.includes(query) || id.includes(query);
    });

    if (sessionsCount) {
      sessionsCount.textContent = sessions.length;
    }

    const hasCurrent = sessionId && sessions.some(s => s.sessionId === sessionId);

    sessionsList.innerHTML = '';

    if (!hasCurrent && sessionId) {
      const unsavedItem = document.createElement('div');
      unsavedItem.className = 'session-item active';
      unsavedItem.innerHTML = `
        <div class="session-main">
          <div class="session-title">New conversation</div>
          <div class="session-time">Active now</div>
        </div>
      `;
      sessionsList.appendChild(unsavedItem);
    }

    if (filtered.length === 0 && (!sessionId || hasCurrent)) {
      const empty = document.createElement('div');
      empty.className = 'loading-state';
      empty.textContent = query ? 'No matching sessions' : 'No saved sessions';
      sessionsList.appendChild(empty);
      return;
    }

    filtered.forEach(s => {
      const item = document.createElement('div');
      const isActive = s.sessionId === sessionId;
      item.className = `session-item ${isActive ? 'active' : ''}`;

      const timeStr = formatRelativeTime(s.updatedAt);
      const titleText = escapeHtml(s.title || 'Untitled session');

      item.innerHTML = `
        <div class="session-main">
          <div class="session-title" title="${titleText}">${titleText}</div>
          <div class="session-time">${timeStr}</div>
        </div>
        <button class="session-delete-btn" title="Delete session" aria-label="Delete session">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.session-delete-btn')) return;
        loadSession(s.sessionId);
      });

      const deleteBtn = item.querySelector('.session-delete-btn');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          promptDeleteSession(s.sessionId, s.title || 'Untitled session');
        });
      }

      sessionsList.appendChild(item);
    });
  }

  function promptDeleteSession(sid, title) {
    sessionToDelete = { id: sid, title: title };
    if (deleteModalMessage) {
      deleteModalMessage.textContent = `Are you sure you want to delete session "${title}"? This action cannot be undone.`;
    }
    if (deleteModalBackdrop) {
      deleteModalBackdrop.classList.remove('hidden');
      if (confirmDeleteBtn) confirmDeleteBtn.focus();
    }
  }

  function hideDeleteModal() {
    if (deleteModalBackdrop) {
      deleteModalBackdrop.classList.add('hidden');
    }
    sessionToDelete = null;
  }

  async function confirmDelete() {
    if (!sessionToDelete) return;
    const { id: sid } = sessionToDelete;
    hideDeleteModal();

    try {
      updateStatus('connecting', 'Deleting session...');

      let deleted = false;
      try {
        const res = await fetch(`/api/sessions?id=${encodeURIComponent(sid)}`, { method: 'DELETE' }).then(r => r.json());
        if (res && res.status === 'ok') deleted = true;
      } catch (e) {}

      if (!deleted) {
        await sendRequest('session/delete', { sessionId: sid });
      }

      console.log('[Session] Deleted:', sid);

      if (sid === sessionId) {
        await startNewSession(true);
      } else {
        updateStatus('connected', 'Ready');
        await fetchSessions();
      }
    } catch (err) {
      console.error('Failed to delete session:', err);
      updateStatus('connected', 'Ready');
      renderErrorMessage(`Failed to delete session: ${err.message || JSON.stringify(err)}`);
    }
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return '';
    const date = new Date(isoStr);
    if (isNaN(date.getTime())) return '';

    const now = new Date();
    const diffMs = now - date;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDay = Math.floor(diffHour / 24);

    if (diffSec < 60) return 'Just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHour < 24) return `${diffHour}h ago`;
    if (diffDay < 7) return `${diffDay}d ago`;

    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  const STORAGE_KEY_MODEL = 'kit-ui:model';
  const STORAGE_KEY_APPROVAL = 'kit-ui:approval';

  function getSavedPref(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function setSavedPref(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
    } catch (_) {}
  }

  function populateConfigOptions(options) {
    for (const opt of options) {
      if (opt.id === 'model') {
        modelSelect.innerHTML = '';
        modelSelect.disabled = false;
        currentModel = opt.currentValue;
        currentModelBadge.textContent = formatModelName(currentModel);

        const allOpts = flattenOptions(opt.options);
        for (const o of allOpts) {
          const optEl = document.createElement('option');
          optEl.value = o.value;
          optEl.textContent = o.name || o.value;
          if (o.value === opt.currentValue) optEl.selected = true;
          modelSelect.appendChild(optEl);
        }

        const savedModel = getSavedPref(STORAGE_KEY_MODEL);
        if (savedModel && allOpts.some(o => o.value === savedModel) && savedModel !== opt.currentValue) {
          modelSelect.value = savedModel;
          currentModel = savedModel;
          currentModelBadge.textContent = formatModelName(savedModel);
          if (sessionId) {
            sendRequest('session/set_config_option', {
              sessionId: sessionId,
              configId: 'model',
              value: savedModel
            }).catch(err => console.error('Failed to restore saved model:', err));
          }
        }
      } else if (opt.id === 'approval') {
        approvalSelect.innerHTML = '';
        approvalSelect.disabled = false;
        currentApproval = opt.currentValue;

        const approvalOpts = opt.options || [];
        for (const o of approvalOpts) {
          const optEl = document.createElement('option');
          optEl.value = o.value;
          optEl.textContent = o.name || o.value;
          if (o.value === opt.currentValue) optEl.selected = true;
          approvalSelect.appendChild(optEl);
        }

        const savedApproval = getSavedPref(STORAGE_KEY_APPROVAL);
        if (savedApproval && approvalOpts.some(o => o.value === savedApproval) && savedApproval !== opt.currentValue) {
          approvalSelect.value = savedApproval;
          currentApproval = savedApproval;
          if (sessionId) {
            sendRequest('session/set_config_option', {
              sessionId: sessionId,
              configId: 'approval',
              value: savedApproval
            }).catch(err => console.error('Failed to restore saved approval:', err));
          }
        }
      }
    }
  }

  function flattenOptions(options) {
    let out = [];
    for (const entry of options || []) {
      if (entry.group && entry.options) {
        out = out.concat(entry.options);
      } else {
        out.push(entry);
      }
    }
    return out;
  }

  function formatModelName(modelStr) {
    if (!modelStr) return 'Unknown Model';
    const parts = modelStr.split('/');
    return parts.length > 1 ? parts[1] : parts[0];
  }

  // --- Session Updates (Streaming, Tools, Thinking) ---
  function handleSessionUpdate(update) {
    const kind = update.sessionUpdate;

    // Available commands / Skills update
    if (kind === 'available_commands_update') {
      availableSkills = update.availableCommands || [];
      renderSkillsList(availableSkills);
      renderQuickSkills(availableSkills);
      return;
    }

    // User message chunk (from session/load replay)
    if (kind === 'user_message_chunk') {
      finishTurn();
      const content = update.content || {};
      if (content.type === 'image' && content.data) {
        const mimeType = content.mimeType || 'image/png';
        renderUserMessage('', [{
          isImage: true,
          name: 'Image',
          mimeType,
          dataUrl: `data:${mimeType};base64,${content.data}`
        }]);
      } else if (content.type === 'resource' && content.resource) {
        const uri = content.resource.uri || 'attachment';
        const name = uri.replace(/^file:\/\//, '').split('/').pop() || 'attachment';
        renderUserMessage('', [{ isImage: false, name }]);
      } else {
        const text = content.text || '';
        if (text) {
          renderUserMessage(text);
        }
      }
      scrollToBottom();
      return;
    }

    // Ensure we have an active assistant row
    if (!currentAssistantRow && (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk' || kind === 'tool_call')) {
      createAssistantRow();
    }

    // Stream text chunk
    if (kind === 'agent_message_chunk') {
      const text = (update.content && update.content.text) || '';
      currentAssistantText += text;
      renderAssistantBody(currentAssistantText);
      scrollToBottom();
    }
    // Stream thought / reasoning chunk
    else if (kind === 'agent_thought_chunk') {
      const text = (update.content && update.content.text) || '';
      currentThoughtText += text;
      renderThoughtBody(currentThoughtText);
      scrollToBottom();
    }
    // Tool Call started
    else if (kind === 'tool_call') {
      const toolCallId = update.toolCallId || `tc-${Date.now()}`;
      createToolCard(toolCallId, update);
      scrollToBottom();
    }
    // Tool Call update / finished
    else if (kind === 'tool_call_update') {
      const toolCallId = update.toolCallId;
      updateToolCard(toolCallId, update);
      scrollToBottom();
    }
    // Plan update
    else if (kind === 'plan') {
      renderPlanUpdate(update);
      scrollToBottom();
    }
  }

  // --- Tool Permission Dialog ---
  function handlePermissionRequest(msg) {
    const reqId = msg.id;
    const { toolCall, options } = msg.params || {};

    const toolTitle = toolCall?.title || 'System operation';
    const toolKind = toolCall?.kind || 'execute';

    permissionTitle.textContent = `Permission requested: ${toolTitle}`;
    permissionDesc.textContent = `The agent is requesting approval to perform a "${toolKind}" action.`;

    permissionActions.innerHTML = '';
    (options || []).forEach((opt) => {
      const btn = document.createElement('button');
      const isAllow = opt.kind?.includes('allow');
      btn.className = `perm-btn ${isAllow ? 'allow' : 'reject'}`;
      const rawText = opt.name || opt.kind || (isAllow ? 'Allow' : 'Reject');
      btn.textContent = rawText.charAt(0).toUpperCase() + rawText.slice(1).toLowerCase();
      btn.onclick = () => {
        send({
          jsonrpc: '2.0',
          id: reqId,
          result: {
            outcome: {
              outcome: 'selected',
              optionId: opt.optionId
            }
          }
        });
        permissionBanner.classList.add('hidden');
      };
      permissionActions.appendChild(btn);
    });

    permissionBanner.classList.remove('hidden');
    scrollToBottom();
  }

  // --- Rendering Functions ---

  function createAssistantRow() {
    welcomeContainer.classList.add('hidden');

    currentAssistantRow = document.createElement('div');
    currentAssistantRow.className = 'message-row';

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar assistant-avatar';
    avatar.textContent = '⚡';

    const content = document.createElement('div');
    content.className = 'message-content';

    // Thought container (collapsible)
    currentThoughtDetails = document.createElement('details');
    currentThoughtDetails.className = 'thinking-block hidden';
    const summary = document.createElement('summary');
    summary.className = 'thinking-summary';
    summary.innerHTML = '<span>💭 Reasoning process...</span>';
    currentThoughtEl = document.createElement('div');
    currentThoughtEl.className = 'thinking-text';
    currentThoughtDetails.appendChild(summary);
    currentThoughtDetails.appendChild(currentThoughtEl);
    content.appendChild(currentThoughtDetails);

    // Body
    currentBodyEl = document.createElement('div');
    currentBodyEl.className = 'assistant-body';

    currentCursorEl = document.createElement('span');
    currentCursorEl.className = 'cursor-blink';
    currentBodyEl.appendChild(currentCursorEl);

    content.appendChild(currentBodyEl);
    currentAssistantRow.appendChild(avatar);
    currentAssistantRow.appendChild(content);

    messagesList.appendChild(currentAssistantRow);
  }

  function renderAssistantBody(text) {
    if (!currentBodyEl) return;
    currentBodyEl.dataset.raw = text;
    if (window.marked) {
      currentBodyEl.innerHTML = marked.parse(text);
    } else {
      currentBodyEl.textContent = text;
    }
    // Re-attach cursor if still generating
    if (isGenerating && currentCursorEl) {
      currentBodyEl.appendChild(currentCursorEl);
    }
    attachCodeCopyButtons(currentBodyEl);
  }

  function renderThoughtBody(text) {
    if (!currentThoughtDetails || !currentThoughtEl) return;
    currentThoughtDetails.classList.remove('hidden');
    currentThoughtEl.textContent = text;
  }

  function formatStatusBadge(status) {
    if (status === 'completed') {
      return { symbol: '●', label: 'completed', className: 'completed' };
    } else if (status === 'failed') {
      return { symbol: '■', label: 'failed', className: 'failed' };
    } else {
      return { symbol: '▲', label: status || 'running', className: 'in_progress' };
    }
  }

  function extractToolContent(content) {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) {
      if (content.text) return content.text;
      if (content.content && typeof content.content === 'object' && content.content.text) {
        return content.content.text;
      }
      return '';
    }
    const parts = [];
    for (const c of content) {
      if (!c) continue;
      if (typeof c === 'string') {
        parts.push(c);
      } else if (c.text) {
        parts.push(c.text);
      } else if (c.content && typeof c.content === 'object' && c.content.text) {
        parts.push(c.content.text);
      } else if (c.diff) {
        parts.push(c.diff);
      } else if (c.type === 'diff') {
        const path = c.path || 'file';
        parts.push(`--- ${path}\n+++ ${path}\n${c.newText || ''}`);
      } else if (c.type === 'terminal') {
        parts.push(`[Terminal: ${c.terminalId || ''}]`);
      } else if (c.output) {
        parts.push(c.output);
      }
    }
    return parts.join('\n');
  }

  function formatToolInput(rawInput) {
    if (!rawInput) return '';
    if (typeof rawInput === 'string') return rawInput;
    if (rawInput.command) return rawInput.command;
    if (rawInput.path) return rawInput.path;
    if (rawInput.prompt) return rawInput.prompt;
    if (rawInput.name) return rawInput.name;
    try {
      return JSON.stringify(rawInput, null, 2);
    } catch (e) {
      return String(rawInput);
    }
  }

  function createToolCard(toolCallId, data) {
    if (!currentAssistantRow) return;
    const content = currentAssistantRow.querySelector('.message-content');

    const card = document.createElement('div');
    card.className = 'tool-call-card';
    card.id = `tool-${toolCallId}`;

    const title = data.title || data.kind || 'tool';
    const status = data.status || 'in_progress';
    const badgeInfo = formatStatusBadge(status);
    const inputStr = formatToolInput(data.rawInput);

    card.innerHTML = `
      <div class="tool-header" role="button" tabindex="0" aria-expanded="false" title="Click to view tool input and output">
        <div class="tool-title">
          <span class="tool-chevron">▸</span>
          <span class="tool-icon">⚙️</span>
          <span class="tool-name">${escapeHtml(title)}</span>
        </div>
        <span class="tool-status-badge ${badgeInfo.className}">${badgeInfo.symbol} ${badgeInfo.label}</span>
      </div>
      <div class="tool-body hidden">
        <div class="tool-section tool-input-section ${inputStr ? '' : 'hidden'}">
          <div class="tool-section-label">Input</div>
          <pre class="tool-code-pre"><code>${escapeHtml(inputStr)}</code></pre>
        </div>
        <div class="tool-section tool-output-section">
          <div class="tool-section-label">Output</div>
          <pre class="tool-code-pre"><code class="tool-output-code">Starting execution...</code></pre>
        </div>
      </div>
    `;

    // Interactive toggle listener
    const header = card.querySelector('.tool-header');
    const body = card.querySelector('.tool-body');
    const chevron = card.querySelector('.tool-chevron');

    const toggleOpen = () => {
      const isHidden = body.classList.toggle('hidden');
      chevron.textContent = isHidden ? '▸' : '▾';
      header.setAttribute('aria-expanded', String(!isHidden));
    };

    header.addEventListener('click', toggleOpen);
    header.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleOpen();
      }
    });

    // Maintain chronological order: if current text body already has content, append card and start fresh body
    if (currentBodyEl && currentAssistantText.trim().length > 0) {
      if (currentCursorEl && currentCursorEl.parentNode) {
        currentCursorEl.parentNode.removeChild(currentCursorEl);
      }
      attachBodyCopyButtons(currentAssistantRow);
      content.appendChild(card);
      currentBodyEl = document.createElement('div');
      currentBodyEl.className = 'assistant-body';
      if (isGenerating && currentCursorEl) {
        currentBodyEl.appendChild(currentCursorEl);
      }
      content.appendChild(currentBodyEl);
      currentAssistantText = '';
    } else {
      content.insertBefore(card, currentBodyEl);
    }
    activeToolCards.set(toolCallId, card);
  }

  function updateToolCard(toolCallId, data) {
    const card = activeToolCards.get(toolCallId) || document.getElementById(`tool-${toolCallId}`);
    if (!card) return;

    if (data.status) {
      const badge = card.querySelector('.tool-status-badge');
      if (badge) {
        const badgeInfo = formatStatusBadge(data.status);
        badge.className = `tool-status-badge ${badgeInfo.className}`;
        badge.textContent = `${badgeInfo.symbol} ${badgeInfo.label}`;
      }
    }

    if (data.rawInput) {
      const inputSection = card.querySelector('.tool-input-section');
      const inputCode = card.querySelector('.tool-input-section code');
      const inputStr = formatToolInput(data.rawInput);
      if (inputCode && inputStr) {
        inputCode.textContent = inputStr;
        if (inputSection) inputSection.classList.remove('hidden');
      }
    }

    const outputText = extractToolContent(data.content) || (data.rawOutput && data.rawOutput.output) || '';
    const outputCode = card.querySelector('.tool-output-code') || card.querySelector('.tool-output');
    if (outputCode) {
      if (outputText) {
        outputCode.textContent = outputText;
      } else if (data.status === 'completed' && outputCode.textContent === 'Starting execution...') {
        outputCode.textContent = '(Completed with no output)';
      } else if (data.status === 'failed' && outputCode.textContent === 'Starting execution...') {
        outputCode.textContent = '(Command failed with no output)';
      }
    }
  }

  function renderPlanUpdate(update) {
    if (!currentAssistantRow) return;
    const content = currentAssistantRow.querySelector('.message-content');
    let planCard = content.querySelector('.plan-card');
    if (!planCard) {
      planCard = document.createElement('div');
      planCard.className = 'tool-call-card plan-card';
      content.insertBefore(planCard, currentBodyEl);
    }

    const steps = (update.entries || [])
      .map(e => `<li><strong>${escapeHtml(e.status)}:</strong> ${escapeHtml(e.content)}</li>`)
      .join('');

    planCard.innerHTML = `
      <div class="tool-header">
        <div class="tool-title">📋 <span>Execution plan</span></div>
      </div>
      <div class="tool-output"><ul style="padding-left:1.2rem;">${steps}</ul></div>
    `;
  }

  function createErrorCard(text, targetToRemove) {
    const errBox = document.createElement('div');
    errBox.className = 'error-card';
    errBox.innerHTML = `
      <div class="error-card-icon">■</div>
      <div class="error-card-content">${escapeHtml(text)}</div>
      <button type="button" class="error-card-dismiss" title="Dismiss" aria-label="Dismiss error">×</button>
    `;
    const dismissBtn = errBox.querySelector('.error-card-dismiss');
    dismissBtn.addEventListener('click', () => {
      (targetToRemove || errBox).remove();
    });
    return errBox;
  }

  function renderErrorMessage(text) {
    if (currentAssistantRow && currentBodyEl) {
      currentBodyEl.appendChild(createErrorCard(text));
    } else {
      welcomeContainer.classList.add('hidden');
      const row = document.createElement('div');
      row.className = 'message-row';
      const avatar = document.createElement('div');
      avatar.className = 'message-avatar assistant-avatar';
      avatar.textContent = '■';
      const content = document.createElement('div');
      content.className = 'message-content';
      content.appendChild(createErrorCard(text, row));
      row.appendChild(avatar);
      row.appendChild(content);
      messagesList.appendChild(row);
    }
    scrollToBottom();
  }

  function renderNotice(text) {
    if (currentAssistantRow && currentBodyEl) {
      const box = document.createElement('div');
      box.className = 'notice-card';
      box.textContent = text;
      currentBodyEl.appendChild(box);
    }
    scrollToBottom();
  }

  function finishTurn() {
    isGenerating = false;
    currentPromptRequestId = null;
    stopBtn.classList.add('hidden');
    sendBtn.disabled = false;

    if (currentCursorEl && currentCursorEl.parentNode) {
      currentCursorEl.parentNode.removeChild(currentCursorEl);
    }

    attachBodyCopyButtons(messagesList);

    // Reset current references for next turn
    currentAssistantRow = null;
    currentAssistantText = '';
    currentThoughtText = '';
    currentThoughtDetails = null;
    currentThoughtEl = null;
    currentBodyEl = null;
    currentCursorEl = null;
  }

  // --- Attachments ---
  let pendingAttachments = [];

  function isTextDocument(file) {
    if (file.type && file.type.startsWith('text/')) return true;
    return /\.(txt|md|csv|json|xml|yaml|yml|log)$/i.test(file.name);
  }

  function renderAttachmentPreviews() {
    attachmentPreviewList.innerHTML = '';
    if (pendingAttachments.length === 0) {
      attachmentPreviewList.classList.add('hidden');
      return;
    }
    attachmentPreviewList.classList.remove('hidden');

    pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('div');
      chip.className = 'attachment-chip';

      if (att.isImage && att.dataUrl) {
        const img = document.createElement('img');
        img.className = 'attachment-thumb';
        img.src = att.dataUrl;
        img.alt = att.name;
        chip.appendChild(img);
      } else {
        const icon = document.createElement('span');
        icon.textContent = '📄';
        chip.appendChild(icon);
      }

      const nameEl = document.createElement('span');
      nameEl.className = 'attachment-name';
      nameEl.textContent = att.name;
      nameEl.title = att.name;
      chip.appendChild(nameEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'attachment-remove-btn';
      removeBtn.title = 'Remove attachment';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        pendingAttachments.splice(idx, 1);
        renderAttachmentPreviews();
      });
      chip.appendChild(removeBtn);

      attachmentPreviewList.appendChild(chip);
    });
  }

  if (uploadBtn && fileUploadInput) {
    uploadBtn.addEventListener('click', () => {
      fileUploadInput.click();
    });

    fileUploadInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      for (const file of files) {
        const isImage = file.type.startsWith('image/');
        const att = {
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          isImage,
          dataUrl: null,
          base64: null,
          textContent: null
        };

        if (isImage || !isTextDocument(file)) {
          const dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(file);
          });
          att.dataUrl = dataUrl;
          const commaIdx = typeof dataUrl === 'string' ? dataUrl.indexOf(',') : -1;
          att.base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
        } else {
          att.textContent = await file.text();
        }

        pendingAttachments.push(att);
      }
      fileUploadInput.value = '';
      renderAttachmentPreviews();
    });
  }

  // --- User Prompt Submission ---
  async function sendPrompt() {
    const text = promptInput.value.trim();
    if ((!text && pendingAttachments.length === 0) || isGenerating) return;

    if (!sessionId) {
      renderErrorMessage('No active session. Initializing session, please wait...');
      await startNewSession();
      if (!sessionId) {
        renderErrorMessage('Could not establish agent session. Please verify backend connection.');
        return;
      }
    }

    const attachmentsToSend = pendingAttachments.slice();
    pendingAttachments = [];
    renderAttachmentPreviews();

    // Render User Message
    welcomeContainer.classList.add('hidden');
    renderUserMessage(text, attachmentsToSend);

    // Reset Input
    promptInput.value = '';
    promptInput.style.height = 'auto';
    autocompletePopover.classList.add('hidden');

    isGenerating = true;
    sendBtn.disabled = true;
    stopBtn.classList.remove('hidden');

    // Create assistant row for incoming stream
    currentSessionHasMessages = true;
    createAssistantRow();
    userScrolledUp = false;
    scrollToBottom(true);

    const promptParts = [];
    if (text) {
      promptParts.push({ type: 'text', text: text });
    }
    for (const att of attachmentsToSend) {
      if (att.isImage) {
        promptParts.push({ type: 'image', data: att.base64, mimeType: att.mimeType });
      } else if (att.textContent !== null) {
        promptParts.push({ type: 'text', text: `\n\n[Attached file: ${att.name}]\n${att.textContent}` });
      } else {
        promptParts.push({
          type: 'resource',
          resource: { uri: `file://${att.name}`, mimeType: att.mimeType, blob: att.base64 }
        });
      }
    }

    try {
      nextId++;
      currentPromptRequestId = nextId;
      const res = await sendRequest('session/prompt', {
        sessionId: sessionId,
        prompt: promptParts
      });
      if (res && res.stopReason === 'cancelled') {
        renderNotice('Generation stopped by user.');
      }
    } catch (err) {
      console.error('[Prompt Error]', err);
      const errMsg = err.message || (err.data && err.data.error) || JSON.stringify(err);
      renderErrorMessage(`Agent Error: ${errMsg}`);
    } finally {
      finishTurn();
      fetchSessions();
    }

    scrollToBottom();
  }

  function renderUserMessage(text, attachments = []) {
    const row = document.createElement('div');
    row.className = 'message-row';

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar user-avatar';
    avatar.textContent = '👤';

    const content = document.createElement('div');
    content.className = 'message-content';

    const bubble = document.createElement('div');
    bubble.className = 'user-bubble';
    bubble.dataset.raw = text;
    if (text) {
      if (window.marked) {
        bubble.innerHTML = marked.parse(text);
      } else {
        bubble.textContent = text;
      }
      attachCodeCopyButtons(bubble);
    }

    if (attachments.length > 0) {
      const attContainer = document.createElement('div');
      attContainer.className = 'message-attachments';
      for (const att of attachments) {
        if (att.isImage && att.dataUrl) {
          const img = document.createElement('img');
          img.className = 'message-attachment-img';
          img.src = att.dataUrl;
          img.alt = att.name;
          attContainer.appendChild(img);
        } else {
          const doc = document.createElement('div');
          doc.className = 'message-attachment-doc';
          doc.textContent = `📄 ${att.name}`;
          attContainer.appendChild(doc);
        }
      }
      bubble.appendChild(attContainer);
    }

    content.appendChild(bubble);
    row.appendChild(avatar);
    row.appendChild(content);

    messagesList.appendChild(row);
  }

  // --- Stop Generation ---
  function stopGeneration() {
    if (!sessionId || !isGenerating) return;
    sendNotification('session/cancel', { sessionId: sessionId });
    finishTurn();
  }

  // --- Skills Listing & Quick Actions ---
  function renderSkillsList(skills) {
    skillsCount.textContent = skills.length;
    skillsList.innerHTML = '';

    if (skills.length === 0) {
      skillsList.innerHTML = '<div class="loading-state">No skills available</div>';
      return;
    }

    for (const skill of skills) {
      const item = document.createElement('div');
      item.className = 'skill-item';
      item.onclick = () => insertSkillCommand(skill.name);

      const title = document.createElement('div');
      title.className = 'skill-name';
      title.textContent = `/${skill.name}`;

      const desc = document.createElement('div');
      desc.className = 'skill-desc';
      desc.textContent = skill.description || '';
      desc.title = skill.description || '';

      item.appendChild(title);
      item.appendChild(desc);
      skillsList.appendChild(item);
    }
  }

  function renderQuickSkills(skills) {
    quickSkillsGrid.innerHTML = '';
    // Display up to 6 interesting skills as cards
    const featured = skills.slice(0, 6);
    for (const skill of featured) {
      const card = document.createElement('div');
      card.className = 'quick-skill-card';
      card.onclick = () => insertSkillCommand(skill.name);

      card.innerHTML = `
        <div class="quick-skill-title">/${escapeHtml(skill.name)}</div>
        <div class="quick-skill-desc">${escapeHtml(skill.description || 'Activate skill')}</div>
      `;
      quickSkillsGrid.appendChild(card);
    }
  }

  function insertSkillCommand(name) {
    promptInput.value = `/${name} `;
    promptInput.focus();
    autocompletePopover.classList.add('hidden');
    selectedAutocompleteIndex = -1;
  }

  // --- Slash Command Autocomplete ---
  promptInput.addEventListener('input', () => {
    // Auto-grow textarea
    promptInput.style.height = 'auto';
    promptInput.style.height = `${Math.min(promptInput.scrollHeight, 200)}px`;

    const val = promptInput.value;
    if (val.startsWith('/')) {
      const query = val.slice(1).toLowerCase();
      const matches = availableSkills.filter(s => s.name.toLowerCase().includes(query));
      if (matches.length > 0) {
        showAutocomplete(matches);
      } else {
        autocompletePopover.classList.add('hidden');
        selectedAutocompleteIndex = -1;
      }
    } else {
      autocompletePopover.classList.add('hidden');
      selectedAutocompleteIndex = -1;
    }
  });

  function showAutocomplete(matches) {
    popoverList.innerHTML = '';
    selectedAutocompleteIndex = -1;
    matches.slice(0, 8).forEach((skill) => {
      const item = document.createElement('div');
      item.className = 'popover-item';
      item.innerHTML = `
        <span class="popover-cmd">/${escapeHtml(skill.name)}</span>
        <span class="popover-desc">${escapeHtml(skill.description || '')}</span>
      `;
      item.onclick = () => insertSkillCommand(skill.name);
      popoverList.appendChild(item);
    });
    autocompletePopover.classList.remove('hidden');
  }

  function updateAutocompleteHighlight() {
    const items = popoverList.querySelectorAll('.popover-item');
    items.forEach((item, index) => {
      if (index === selectedAutocompleteIndex) {
        item.classList.add('selected');
        item.scrollIntoView({ block: 'nearest' });
      } else {
        item.classList.remove('selected');
      }
    });
  }

  // --- Event Listeners ---
  promptInput.addEventListener('keydown', (e) => {
    const isPopoverVisible = !autocompletePopover.classList.contains('hidden');
    const items = popoverList.querySelectorAll('.popover-item');

    if (isPopoverVisible) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selectedAutocompleteIndex = (selectedAutocompleteIndex + 1) % items.length;
        updateAutocompleteHighlight();
        return;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        selectedAutocompleteIndex = (selectedAutocompleteIndex - 1 + items.length) % items.length;
        updateAutocompleteHighlight();
        return;
      } else if (e.key === 'Tab' || (e.key === 'Enter' && selectedAutocompleteIndex >= 0)) {
        e.preventDefault();
        const target = selectedAutocompleteIndex >= 0 ? items[selectedAutocompleteIndex] : items[0];
        if (target) {
          target.click();
          return;
        }
      } else if (e.key === 'Escape') {
        autocompletePopover.classList.add('hidden');
        selectedAutocompleteIndex = -1;
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  sendBtn.addEventListener('click', sendPrompt);
  stopBtn.addEventListener('click', stopGeneration);
  const cwdInfo = document.getElementById('cwdInfo');
  const folderModalBackdrop = document.getElementById('folderModalBackdrop');
  const folderUpBtn = document.getElementById('folderUpBtn');
  const folderPathInput = document.getElementById('folderPathInput');
  const folderList = document.getElementById('folderList');
  const cancelFolderBtn = document.getElementById('cancelFolderBtn');
  const confirmFolderBtn = document.getElementById('confirmFolderBtn');
  let folderCurrentParent = '';

  async function loadFolderPicker(targetPath) {
    try {
      const res = await fetch(`/api/dirs?path=${encodeURIComponent(targetPath || '')}`);
      if (!res.ok) return;
      const data = await res.json();
      folderPathInput.value = data.path;
      folderCurrentParent = data.parent || data.path;
      folderList.innerHTML = '';

      if (!data.dirs || data.dirs.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'loading-state';
        empty.textContent = 'No subdirectories';
        folderList.appendChild(empty);
        return;
      }

      data.dirs.forEach((dirName) => {
        const item = document.createElement('div');
        item.className = 'folder-item';
        item.textContent = `📁 ${dirName}`;
        item.addEventListener('click', () => {
          const base = data.path.endsWith('/') ? data.path.slice(0, -1) : data.path;
          loadFolderPicker(`${base}/${dirName}`);
        });
        folderList.appendChild(item);
      });
    } catch (err) {
      console.warn('Failed to load directories:', err);
    }
  }

  if (cwdInfo && folderModalBackdrop) {
    cwdInfo.addEventListener('click', () => {
      folderModalBackdrop.classList.remove('hidden');
      loadFolderPicker(serverCwd || '');
    });

    folderUpBtn.addEventListener('click', () => {
      if (folderCurrentParent) loadFolderPicker(folderCurrentParent);
    });

    folderPathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadFolderPicker(folderPathInput.value.trim());
      }
    });

    cancelFolderBtn.addEventListener('click', () => {
      folderModalBackdrop.classList.add('hidden');
    });

    folderModalBackdrop.addEventListener('click', (e) => {
      if (e.target === folderModalBackdrop) folderModalBackdrop.classList.add('hidden');
    });

    confirmFolderBtn.addEventListener('click', async () => {
      const chosen = folderPathInput.value.trim();
      folderModalBackdrop.classList.add('hidden');
      if (!chosen || chosen === serverCwd) return;
      serverCwd = chosen;
      cwdText.textContent = serverCwd;
      cwdText.title = serverCwd;
      await startNewSession(true);
    });
  }

  newChatBtn.addEventListener('click', async () => {
    await startNewSession(true);
  });

  clearChatBtn.addEventListener('click', () => {
    messagesList.innerHTML = '';
    welcomeContainer.classList.remove('hidden');
  });

  // Settings changes
  modelSelect.addEventListener('change', () => {
    const val = modelSelect.value;
    if (val) setSavedPref(STORAGE_KEY_MODEL, val);
    if (sessionId && val) {
      currentModel = val;
      currentModelBadge.textContent = formatModelName(val);
      sendRequest('session/set_config_option', {
        sessionId: sessionId,
        configId: 'model',
        value: val
      }).catch(err => console.error('Failed to set model:', err));
    }
  });

  approvalSelect.addEventListener('change', () => {
    const val = approvalSelect.value;
    if (val) setSavedPref(STORAGE_KEY_APPROVAL, val);
    if (sessionId && val) {
      currentApproval = val;
      sendRequest('session/set_config_option', {
        sessionId: sessionId,
        configId: 'approval',
        value: val
      }).catch(err => console.error('Failed to set approval:', err));
    }
  });

  // Sidebar navigation tabs
  if (tabSessionsBtn && tabSkillsBtn && sessionsPanel && skillsPanel) {
    tabSessionsBtn.addEventListener('click', () => {
      tabSessionsBtn.classList.add('active');
      tabSkillsBtn.classList.remove('active');
      sessionsPanel.classList.remove('hidden');
      skillsPanel.classList.add('hidden');
    });

    tabSkillsBtn.addEventListener('click', () => {
      tabSkillsBtn.classList.add('active');
      tabSessionsBtn.classList.remove('active');
      skillsPanel.classList.remove('hidden');
      sessionsPanel.classList.add('hidden');
    });
  }

  // Refresh sessions list
  if (refreshSessionsBtn) {
    refreshSessionsBtn.addEventListener('click', async () => {
      if (sessionId && !currentSessionHasMessages) {
        await startNewSession(true);
      } else {
        fetchSessions();
      }
    });
  }

  // Sessions search filter
  if (sessionsSearch) {
    sessionsSearch.addEventListener('input', () => {
      renderSessionItems();
    });
  }

  // Delete current session button in top nav
  if (deleteCurrentSessionBtn) {
    deleteCurrentSessionBtn.addEventListener('click', () => {
      if (!sessionId) return;
      const current = sessions.find(s => s.sessionId === sessionId);
      const title = current ? current.title : 'Current conversation';
      promptDeleteSession(sessionId, title);
    });
  }

  // Delete modal actions
  if (cancelDeleteBtn) {
    cancelDeleteBtn.addEventListener('click', hideDeleteModal);
  }
  if (confirmDeleteBtn) {
    confirmDeleteBtn.addEventListener('click', confirmDelete);
  }
  if (deleteModalBackdrop) {
    deleteModalBackdrop.addEventListener('click', (e) => {
      if (e.target === deleteModalBackdrop) hideDeleteModal();
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && deleteModalBackdrop && !deleteModalBackdrop.classList.contains('hidden')) {
      hideDeleteModal();
    }
  });

  // Skills search filter
  skillsSearch.addEventListener('input', (e) => {
    const term = e.target.value.toLowerCase();
    const items = skillsList.querySelectorAll('.skill-item');
    items.forEach((item) => {
      const text = item.textContent.toLowerCase();
      item.style.display = text.includes(term) ? 'flex' : 'none';
    });
  });

  // Sidebar toggle (desktop collapse & mobile drawer)
  const ICON_HAMBURGER = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
    <line x1="3" y1="12" x2="21" y2="12"></line>
    <line x1="3" y1="6" x2="21" y2="6"></line>
    <line x1="3" y1="18" x2="21" y2="18"></line>
  </svg>`;

  const ICON_SIDEBAR_COLLAPSE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
    <line x1="9" y1="3" x2="9" y2="21"></line>
    <path d="m14 9-3 3 3 3"></path>
  </svg>`;

  const ICON_SIDEBAR_EXPAND = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
    <line x1="9" y1="3" x2="9" y2="21"></line>
    <path d="m13 15 3-3-3-3"></path>
  </svg>`;

  function isMobileView() {
    return window.innerWidth <= 768;
  }

  function updateSidebarToggleUI() {
    if (!menuToggle) return;
    const isMobile = isMobileView();
    if (isMobile) {
      menuToggle.innerHTML = ICON_HAMBURGER;
      const isOpen = sidebar && sidebar.classList.contains('open');
      menuToggle.title = isOpen ? 'Close menu' : 'Open menu';
      menuToggle.setAttribute('aria-label', menuToggle.title);
      menuToggle.setAttribute('aria-expanded', String(isOpen));
      if (topNavNewChatBtn) topNavNewChatBtn.classList.add('hidden');
    } else {
      const isCollapsed = sidebar && sidebar.classList.contains('collapsed');
      if (isCollapsed) {
        menuToggle.innerHTML = ICON_SIDEBAR_EXPAND;
        menuToggle.title = 'Expand sidebar';
        menuToggle.setAttribute('aria-label', 'Expand sidebar');
        menuToggle.setAttribute('aria-expanded', 'false');
        if (topNavNewChatBtn) topNavNewChatBtn.classList.remove('hidden');
      } else {
        menuToggle.innerHTML = ICON_SIDEBAR_COLLAPSE;
        menuToggle.title = 'Collapse sidebar';
        menuToggle.setAttribute('aria-label', 'Collapse sidebar');
        menuToggle.setAttribute('aria-expanded', 'true');
        if (topNavNewChatBtn) topNavNewChatBtn.classList.add('hidden');
      }
    }
  }

  function toggleSidebar() {
    if (!sidebar) return;
    if (isMobileView()) {
      sidebar.classList.toggle('open');
      const isOpen = sidebar.classList.contains('open');
      if (sidebarBackdrop) {
        sidebarBackdrop.classList.toggle('hidden', !isOpen);
      }
    } else {
      sidebar.classList.toggle('collapsed');
    }
    updateSidebarToggleUI();
  }

  function closeMobileSidebar() {
    if (sidebar && sidebar.classList.contains('open')) {
      sidebar.classList.remove('open');
      if (sidebarBackdrop) {
        sidebarBackdrop.classList.add('hidden');
      }
      updateSidebarToggleUI();
    }
  }

  if (menuToggle) {
    menuToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSidebar();
    });
  }

  if (topNavNewChatBtn) {
    topNavNewChatBtn.addEventListener('click', async () => {
      await startNewSession(true);
    });
  }

  if (sidebarBackdrop) {
    sidebarBackdrop.addEventListener('click', () => {
      closeMobileSidebar();
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMobileSidebar();
    }
  });

  window.addEventListener('resize', () => {
    updateSidebarToggleUI();
  });

  updateSidebarToggleUI();

  // Ensure all hyperlinks open in target="_blank" with rel="noopener noreferrer"
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (a && a.href) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  });

  // --- Utilities ---
  function clearChatView() {
    messagesList.innerHTML = '';
    welcomeContainer.classList.remove('hidden');
    permissionBanner.classList.add('hidden');
    activeToolCards.clear();
  }

  let userScrolledUp = false;

  if (chatViewport) {
    chatViewport.addEventListener('scroll', () => {
      const distanceFromBottom = chatViewport.scrollHeight - chatViewport.scrollTop - chatViewport.clientHeight;
      userScrolledUp = distanceFromBottom > 80;
    });
  }

  function scrollToBottom(force = false) {
    if (!force && userScrolledUp) return;
    chatViewport.scrollTop = chatViewport.scrollHeight;
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => {
        return fallbackCopyText(text);
      });
    }
    return fallbackCopyText(text);
  }

  function fallbackCopyText(text) {
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const successful = document.execCommand('copy');
        document.body.removeChild(ta);
        if (successful) resolve();
        else reject(new Error('execCommand copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function attachBodyCopyButtons(container) {
    const root = container || messagesList;
    if (!root) return;

    root.querySelectorAll('.assistant-body').forEach((bodyEl) => {
      const textToCopy = (bodyEl.dataset.raw || bodyEl.innerText || '').trim();
      if (!textToCopy) return;

      // Check if already has an actions bar sibling
      if (bodyEl.nextElementSibling && bodyEl.nextElementSibling.classList.contains('assistant-body-actions')) {
        return;
      }

      const actions = document.createElement('div');
      actions.className = 'assistant-body-actions';

      const btn = document.createElement('button');
      btn.className = 'copy-body-btn';
      btn.type = 'button';
      btn.title = 'Copy response to clipboard';
      btn.setAttribute('aria-label', 'Copy response to clipboard');
      btn.innerHTML = `
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
        <span>Copy</span>
      `;

      btn.onclick = () => {
        const text = bodyEl.dataset.raw || bodyEl.innerText || '';
        copyToClipboard(text).then(() => {
          btn.classList.add('copied');
          btn.innerHTML = `
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
            <span>Copied!</span>
          `;
          setTimeout(() => {
            btn.classList.remove('copied');
            btn.innerHTML = `
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
              <span>Copy</span>
            `;
          }, 2000);
        }).catch(err => {
          console.error('Copy failed:', err);
        });
      };

      actions.appendChild(btn);
      bodyEl.parentNode.insertBefore(actions, bodyEl.nextSibling);
    });
  }

  const ICON_COPY = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
  const ICON_CHECK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;

  function attachCodeCopyButtons(container) {
    container.querySelectorAll('pre').forEach((pre) => {
      if (pre.querySelector('.copy-code-btn')) return;

      const code = pre.querySelector('code');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-code-btn';
      btn.title = 'Copy code';
      btn.setAttribute('aria-label', 'Copy code');
      btn.innerHTML = ICON_COPY;
      btn.onclick = () => {
        copyToClipboard(code ? code.innerText : pre.innerText).then(() => {
          btn.innerHTML = ICON_CHECK;
          btn.title = 'Copied!';
          setTimeout(() => {
            btn.innerHTML = ICON_COPY;
            btn.title = 'Copy code';
          }, 2000);
        });
      };

      pre.appendChild(btn);
    });
  }

  // --- Start ---
  connectEvents();
})();
