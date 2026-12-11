const students = Array.from({ length: 40 }, (_, index) => `3A${String(index + 1).padStart(2, '0')}`);
const studentSelect = document.getElementById('edit_student_id');
const unplayedOnly = document.getElementById('unplayedOnly');
const showAllRequests = document.getElementById('showAllRequests');
const searchInput = document.getElementById('searchInput');
const editForm = document.getElementById('editForm');
const editPlayed = document.getElementById('edit_played');
const messageEl = document.getElementById('message');
const listEl = document.getElementById('list');
const statsEl = document.getElementById('stats');
const listCountEl = document.getElementById('listCount');
const editMetaEl = document.getElementById('editMeta');
const saveBtn = document.getElementById('saveBtn');
const deleteBtn = document.getElementById('deleteBtn');
const notConfiguredPanel = document.getElementById('notConfiguredPanel');
const loginPanel = document.getElementById('loginPanel');
const loginForm = document.getElementById('loginForm');
const loginPassword = document.getElementById('loginPassword');
const loginMessageEl = document.getElementById('loginMessage');
const adminUi = document.getElementById('adminUi');
const logoutBtn = document.getElementById('logoutBtn');
const queueListEl = document.getElementById('queueList');
const queueMessageEl = document.getElementById('queueMessage');
const shuffleBtn = document.getElementById('shuffleBtn');

let requests = [];
let filteredRequests = [];
let selectedId = null;
const jstDateTimeFormatter = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

studentSelect.insertAdjacentHTML('beforeend', '<option value="" selected disabled>番号を選択してください</option>');
for (const studentId of students) {
  studentSelect.insertAdjacentHTML('beforeend', `<option value="${studentId}">${studentId}</option>`);
}

unplayedOnly.addEventListener('change', () => {
  selectedId = null;
  resetEditor();
  loadRequests();
});

if (showAllRequests) {
  showAllRequests.addEventListener('change', () => {
    selectedId = null;
    resetEditor();
    loadRequests();
  });
}

if (searchInput) {
  searchInput.addEventListener('input', () => {
    applyFilter();
  });
}

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();

  if (!selectedId) {
    messageEl.textContent = '先に曲を選択してください。';
    return;
  }

  const payload = {
    student_id: document.getElementById('edit_student_id').value,
    title: document.getElementById('edit_title').value,
    recommendation: document.getElementById('edit_recommendation').value,
    youtube_url: document.getElementById('edit_youtube_url').value,
    played: editPlayed?.checked ? 1 : 0
  };

  messageEl.textContent = '保存中...';

  try {
    const response = await fetch(`/api/requests/${selectedId}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    messageEl.textContent = data.message || data.error || '保存しました。';

    if (response.status === 401) {
      showView('login');
      return;
    }
    if (!response.ok) {
      return;
    }

    await Promise.all([loadRequests(), loadQueue()]);
    selectRequest(selectedId);
  } catch (error) {
    console.error(error);
    messageEl.textContent = '保存中に通信エラーが発生しました。';
  }
});

deleteBtn.addEventListener('click', async () => {
  if (!selectedId) {
    messageEl.textContent = '先に曲を選択してください。';
    return;
  }

  const selectedRequest = requests.find((request) => request.id === selectedId);
  const title = selectedRequest?.title || '選択中の曲';
  if (!window.confirm(`「${title}」を削除します。この操作は取り消せません。`)) {
    return;
  }

  messageEl.textContent = '削除中...';
  deleteBtn.disabled = true;
  saveBtn.disabled = true;

  try {
    const response = await fetch(`/api/requests/${selectedId}`, {
      method: 'DELETE'
    });
    const data = await response.json();
    messageEl.textContent = data.message || data.error || '削除しました。';

    if (response.status === 401) {
      showView('login');
      return;
    }
    if (!response.ok) {
      deleteBtn.disabled = false;
      saveBtn.disabled = false;
      return;
    }

    selectedId = null;
    resetEditor('曲を削除しました。');
    await Promise.all([loadRequests(), loadQueue()]);
  } catch (error) {
    console.error(error);
    messageEl.textContent = '削除中に通信エラーが発生しました。';
    deleteBtn.disabled = false;
    saveBtn.disabled = false;
  }
});

async function loadRequests() {
  const params = new URLSearchParams();
  if (unplayedOnly.checked) params.set('unplayedOnly', '1');
  if (showAllRequests?.checked) params.set('all', '1');
  const query = params.toString() ? `?${params.toString()}` : '';

  const response = await fetch(`/api/requests${query}`);
  const data = await response.json();

  requests = data.requests || [];
  statsEl.textContent = `総投稿数: ${data.stats.total_requests ?? 0} / 本日再生済み: ${data.stats.today_played ?? 0} / 未再生: ${data.stats.unplayed_count ?? 0}`;

  applyFilter();
}

function applyFilter() {
  const query = (searchInput?.value || '').trim().toLowerCase();
  if (!query) {
    filteredRequests = [...requests];
  } else {
    filteredRequests = requests.filter((r) => {
      const titleMatch = (r.title || '').toLowerCase().includes(query);
      const studentMatch = (r.student_id || '').toLowerCase().includes(query);
      const recoMatch = (r.recommendation || '').toLowerCase().includes(query);
      return titleMatch || studentMatch || recoMatch;
    });
  }

  listCountEl.textContent = `${filteredRequests.length}件を表示中 (全${requests.length}件)`;
  renderList();

  if (!filteredRequests.some((request) => request.id === selectedId)) {
    selectedId = filteredRequests[0]?.id ?? null;
  }

  if (selectedId) {
    selectRequest(selectedId);
  } else {
    resetEditor('表示できる曲がありません。');
  }
}

function renderList() {
  listEl.innerHTML = filteredRequests.map((request) => {
    const status = Number(request.played) === 1 ? 'played' : 'waiting';
    const recommendation = request.recommendation ? `<p>${escapeHtml(request.recommendation)}</p>` : '';
    const selectedClass = request.id === selectedId ? ' selected' : '';

    return `
      <article class="request-card status-${status}${selectedClass}" data-id="${request.id}">
        <div class="request-card-head">
          <div>
            <b>${escapeHtml(request.title)}</b>
            <small>${escapeHtml(request.student_id)}</small>
          </div>
          <span class="status-pill">${Number(request.played) === 1 ? '再生済み' : '未再生'}</span>
        </div>
        ${recommendation}
        <dl class="request-meta">
          <div><dt>投稿</dt><dd>${escapeHtml(formatJstDateTime(request.created_at))}</dd></div>
          <div><dt>YouTube</dt><dd>${escapeHtml(`https://youtu.be/${request.youtube_id}`)}</dd></div>
          <div><dt>再生回数</dt><dd>${escapeHtml(String(request.play_count ?? 0))}</dd></div>
        </dl>
        <button type="button" class="mini-button" data-edit-id="${request.id}">この曲を編集</button>
      </article>
    `;
  }).join('');

  listEl.querySelectorAll('[data-edit-id]').forEach((button) => {
    button.addEventListener('click', () => {
      const nextId = Number(button.getAttribute('data-edit-id'));
      selectRequest(nextId);
    });
  });
}

function selectRequest(requestId) {
  const request = requests.find((item) => item.id === requestId);
  if (!request) {
    return;
  }

  selectedId = request.id;
  renderList();

  document.getElementById('edit_id').value = String(request.id);
  document.getElementById('edit_student_id').value = request.student_id;
  document.getElementById('edit_title').value = request.title;
  document.getElementById('edit_recommendation').value = request.recommendation || '';
  document.getElementById('edit_youtube_url').value = `https://youtu.be/${request.youtube_id}`;
  if (editPlayed) {
    editPlayed.checked = Number(request.played) === 1;
  }
  editMetaEl.textContent = `ID ${request.id} / ${Number(request.played) === 1 ? '再生済み' : '未再生'} / 最終再生: ${formatJstDateTime(request.last_played_at)}`;
  saveBtn.disabled = false;
  deleteBtn.disabled = false;
}

function resetEditor(metaText = '曲を選択すると詳細を表示します。') {
  editForm.reset();
  document.getElementById('edit_id').value = '';
  if (editPlayed) {
    editPlayed.checked = false;
  }
  editMetaEl.textContent = metaText;
  saveBtn.disabled = true;
  deleteBtn.disabled = true;
  studentSelect.selectedIndex = 0;
}

function formatJstDateTime(value) {
  if (!value) {
    return 'なし';
  }

  const normalizedValue = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${String(value).replace(' ', 'T')}Z`;
  const date = new Date(normalizedValue);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return `${jstDateTimeFormatter.format(date)} JST`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;'
  }[char]));
}

// --- Admin gate -----------------------------------------------------------
// The manage page is only for whoever knows the admin password (ADMIN_KEY).
// Until the session check passes, nothing but the login form is shown.

function showView(view) {
  notConfiguredPanel.hidden = view !== 'not-configured';
  loginPanel.hidden = view !== 'login';
  adminUi.hidden = view !== 'admin';
  logoutBtn.hidden = view !== 'admin';
  statsEl.hidden = view !== 'admin';
}

async function init() {
  try {
    const response = await fetch('/api/admin/session');
    const data = await response.json();
    if (!data.configured) {
      showView('not-configured');
      return;
    }
    if (!data.authenticated) {
      showView('login');
      return;
    }
    showView('admin');
    await Promise.all([loadRequests(), loadQueue()]);
  } catch (error) {
    console.error(error);
    showView('login');
    loginMessageEl.textContent = '通信エラーが発生しました。';
  }
}

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  loginMessageEl.textContent = 'ログイン中...';

  try {
    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: loginPassword.value })
    });
    const data = await response.json();

    if (!response.ok) {
      loginMessageEl.textContent = data.error || 'ログインに失敗しました。';
      return;
    }

    loginPassword.value = '';
    loginMessageEl.textContent = '';
    showView('admin');
    await Promise.all([loadRequests(), loadQueue()]);
  } catch (error) {
    console.error(error);
    loginMessageEl.textContent = '通信エラーが発生しました。';
  }
});

logoutBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/admin/logout', { method: 'POST' });
  } catch (error) {
    console.error(error);
  }
  showView('login');
});

// --- Playback queue -------------------------------------------------------

async function loadQueue() {
  try {
    const response = await fetch('/api/admin/queue');
    if (response.status === 401) {
      showView('login');
      return;
    }
    const data = await response.json();
    if (!response.ok) {
      queueMessageEl.textContent = data.error || '再生順の取得に失敗しました。';
      return;
    }
    queueMessageEl.textContent = '';
    renderQueue(data);
  } catch (error) {
    console.error(error);
    queueMessageEl.textContent = '通信エラーが発生しました。';
  }
}

async function queueAction(payload) {
  queueMessageEl.textContent = '更新中...';
  try {
    const response = await fetch('/api/admin/queue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (response.status === 401) {
      showView('login');
      return;
    }
    const data = await response.json();
    if (!response.ok) {
      queueMessageEl.textContent = data.error || '更新に失敗しました。';
      return;
    }
    queueMessageEl.textContent = '';
    renderQueue(data);
  } catch (error) {
    console.error(error);
    queueMessageEl.textContent = '通信エラーが発生しました。';
  }
}

function renderQueue(data) {
  const rows = [];

  if (data.current) {
    rows.push(`
      <div class="queue-row is-current">
        <span class="queue-rank">▶</span>
        <span class="queue-title"><b>${escapeHtml(data.current.title)}</b> <small>${escapeHtml(data.current.student_id)}</small></span>
        <span class="queue-badge badge-current">再生中</span>
      </div>
    `);
  }

  (data.queue || []).forEach((song, index) => {
    const badges = [
      song.queue_pinned ? '<span class="queue-badge badge-pinned">割り込み予約</span>' : '',
      song.queue_locked && !song.queue_pinned ? '<span class="queue-badge badge-locked">固定</span>' : ''
    ].join('');
    const releaseButton = song.queue_pinned || song.queue_locked
      ? `<button type="button" class="mini-button" data-queue-action="unpin" data-id="${song.id}">解除</button>`
      : '';

    rows.push(`
      <div class="queue-row${song.queue_pinned ? ' is-pinned' : ''}">
        <span class="queue-rank">${index + 1}</span>
        <span class="queue-title"><b>${escapeHtml(song.title)}</b> <small>${escapeHtml(song.student_id)}</small></span>
        ${badges}
        <span class="queue-actions">
          <button type="button" class="mini-button" data-queue-action="pin-next" data-id="${song.id}">次に流す</button>
          <button type="button" class="mini-button" data-queue-action="move-up" data-id="${song.id}" aria-label="上へ">↑</button>
          <button type="button" class="mini-button" data-queue-action="move-down" data-id="${song.id}" aria-label="下へ">↓</button>
          ${releaseButton}
        </span>
      </div>
    `);
  });

  queueListEl.innerHTML = rows.length > 0
    ? rows.join('')
    : '<p class="queue-empty">未再生の曲はありません。</p>';

  queueListEl.querySelectorAll('[data-queue-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const requestId = Number(button.getAttribute('data-id'));
      const action = button.getAttribute('data-queue-action');
      if (action === 'move-up' || action === 'move-down') {
        queueAction({ action: 'move', request_id: requestId, direction: action === 'move-up' ? 'up' : 'down' });
      } else {
        queueAction({ action, request_id: requestId });
      }
    });
  });
}

shuffleBtn.addEventListener('click', () => {
  queueAction({ action: 'shuffle' });
});

init();
