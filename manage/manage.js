'use strict';

const { configured, request, revokeSession, loginError, driveVideoLinks, entryVideoUrls } = window.contestApi;
const get = (id) => document.getElementById(id);
const loginFields = get('login-fields');
const entryFields = get('entry-fields');
const entrySelect = get('entry-select');
const entryForm = get('entry-form');
const fieldIds = {
  team_name: 'team-name', title: 'entry-title', drive_url: 'drive-url', report_url: 'report-url'
};
const videoInput = get('video-urls');
const entryFieldsQuery = 'id,team_name,title,drive_url,report_url,video_url,extra_video_urls,revision';
const scoreKeys = ['creativity', 'appropriateness', 'effectiveness', 'reproducibility'];
const scoreLabels = ['창의성·독창성', 'AI 활용의 적절성', '문제해결 효과성', '재현성·확산성'];
const collator = new Intl.Collator('ko');
const judgeNotice = window.createJudgeNoticePanel(get('notice-editor'));
const rankingJudges = get('ranking-judges');
const downloadRankingReviews = get('download-ranking-reviews');
const popupBody = get('popup-body');
const popupFields = {
  title: 'popup-heading', body: 'popup-body', highlight_label: 'popup-highlight-label',
  highlight: 'popup-highlight', detail: 'popup-detail'
};
const popupTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

let loginAttempt;
let session;
let entries = [];
let selected;
let scoreEntry;
let rankingEntry;
let rankingJudgeIds = null;
let completedRankingJudgeIds = [];
let rankingReviewsReady = false;
let downloadingRankingReviews = false;
let busy = false;
let scoreRequest = 0;
let rankRequest = 0;
let popupSettings;
let popupBusy = false;

function status(id, message = '', error = false) {
  get(id).textContent = message;
  get(id).dataset.error = String(error);
}

function clearSession(message = '', focus = false) {
  loginAttempt?.abort();
  loginAttempt = undefined;
  if (session) {
    clearTimeout(session.expiry);
    session.controller.abort();
  }
  session = undefined;
  judgeNotice.clear();
  entries = [];
  rankingEntry = undefined;
  rankingJudgeIds = null;
  completedRankingJudgeIds = [];
  popupSettings = undefined;
  setPopupBusy(false);
  renderPopupSettings();
  status('popup-status');
  rankingReviewsReady = false;
  downloadingRankingReviews = false;
  downloadRankingReviews.disabled = true;
  rankingJudges.replaceChildren();
  get('ranking-filter').hidden = true;
  get('dashboard').hidden = true;
  get('login-panel').hidden = false;
  get('signed-in-as').textContent = '';
  get('password').value = '';
  get('sign-in').textContent = '로그인';
  loginFields.disabled = !configured;
  renderSelect();
  showEntry(undefined);
  clearTable('rankings');
  get('ranking-weight-note').hidden = true;
  status('entries-status');
  status('rankings-status');
  status('ranking-download-status');
  setBusy(false);
  status('login-status', configured ? message : '관리자 로그인 설정을 확인해 주세요.');
  if (focus) get('email').focus();
}

async function hasManagerAccess(options) {
  const response = await request('/rest/v1/contest_managers?select=user_id&limit=1', options);
  return (await response.json()).length === 1;
}

get('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!configured || loginAttempt || session) return;
  const attempt = new AbortController();
  loginAttempt = attempt;
  const email = get('email').value.trim();
  const password = get('password').value;
  get('password').value = '';
  loginFields.disabled = true;
  get('sign-in').textContent = '로그인 중…';
  status('login-status');

  let token;
  try {
    const response = await request('/auth/v1/token?grant_type=password', {
      method: 'POST', body: { email, password }, signal: attempt.signal
    });
    const { access_token, expires_in } = await response.json();
    if (typeof access_token !== 'string' || !access_token ||
        !Number.isFinite(expires_in) || expires_in <= 0) {
      throw new Error('Missing access token or expiration');
    }
    token = access_token;
    const allowed = await hasManagerAccess({ token, signal: attempt.signal });
    if (attempt.signal.aborted) return;
    if (!allowed) {
      status('login-status', '이 계정에는 공모전 관리자 권한이 없습니다.', true);
      return;
    }
    session = {
      token,
      controller: new AbortController(),
      expiry: setTimeout(() => clearSession('로그인 시간이 만료되었습니다. 다시 로그인해 주세요.', true),
        Math.min(expires_in * 1000, 2_147_483_647))
    };
    get('signed-in-as').textContent = email;
    get('login-panel').hidden = true;
    get('dashboard').hidden = false;
    showPanel('entries');
    get('entries-title').focus();
    loadEntries();
  } catch (error) {
    if (attempt.signal.aborted) return;
    const message = error.code === 'PGRST205' ?
      '관리자 설정이 아직 적용되지 않았습니다.' : '관리자 권한을 확인하지 못했습니다.';
    status('login-status', token ? message : loginError(error), true);
  } finally {
    if (token && session?.token !== token) revokeSession(token);
    if (loginAttempt === attempt) {
      loginAttempt = undefined;
      loginFields.disabled = false;
      get('sign-in').textContent = '로그인';
      if (!session) get('password').focus();
    }
  }
});

function credentials(activeSession) {
  return { token: activeSession.token, signal: activeSession.controller.signal };
}

async function reportError(error, activeSession, id, message, isCurrent = () => true) {
  if (activeSession !== session) return;
  if (error.status === 401) {
    clearSession('로그인 시간이 만료되었습니다. 다시 로그인해 주세요.', true);
    return;
  }
  if (error.status === 403) {
    try {
      if (!await hasManagerAccess(credentials(activeSession)) && activeSession === session) {
        clearSession('관리자 권한이 종료되었습니다.', true);
        return;
      }
    } catch {
      // Keep the original operation error if the account check fails.
    }
  }
  if (activeSession === session && isCurrent()) status(id, message, true);
}

function setBusy(value) {
  busy = value;
  for (const id of ['entry-select', 'entry-fields', 'reload-entries', 'entries-tab', 'rankings-tab', 'popup-tab', 'sign-out']) {
    get(id).disabled = value;
  }
}

function showPanel(name) {
  for (const panel of ['entries', 'rankings', 'popup']) {
    get(`${panel}-panel`).hidden = panel !== name;
    get(`${panel}-tab`).setAttribute('aria-pressed', String(panel === name));
  }
  get(`${name}-score-slot`)?.append(get('scores-panel'));
  showScores(name === 'entries' ? selected : undefined);
}

function renderSelect(id = '') {
  entries.sort((a, b) => collator.compare(a.team_name, b.team_name) || collator.compare(a.title, b.title));
  entrySelect.replaceChildren(new Option('새 작품 등록', ''), ...entries.map((entry) =>
    new Option(`${entry.team_name} · ${entry.title}`, entry.id)));
  entrySelect.value = id;
}

function showEntry(entry) {
  selected = entry;
  if (entry && session) judgeNotice.load('ai-cases-2026', entry.id, credentials(session), true);
  else judgeNotice.clear();
  for (const [key, id] of Object.entries(fieldIds)) get(id).value = entry?.[key] ?? '';
  videoInput.value = entryVideoUrls(entry).join('\n');
  get('entry-legend').textContent = entry ? '작품 수정' : '새 작품 등록';
  get('save-entry').textContent = entry ? '변경사항 저장' : '작품 등록';
  status('save-status');
  showScores(entry);
}

function showScores(entry) {
  scoreEntry = entry;
  get('scores-panel').hidden = !entry;
  get('scores-title').textContent = entry ? `심사위원별 점수 · ${entry.title}` : '심사위원별 점수';
  status('scores-status');
  clearTable('scores');
  if (entry) loadScores();
}

function readForm() {
  return Object.fromEntries(Object.entries(fieldIds).map(([key, id]) => [key, get(id).value.trim()]));
}

function hasChanges() {
  return videoInput.value.trim() !== entryVideoUrls(selected).join('\n') ||
    Object.entries(readForm()).some(([key, value]) => value !== (selected?.[key] ?? ''));
}

function allowDiscard(includePopup = false) {
  const unsaved = hasChanges() || (includePopup && hasPopupChanges());
  return judgeNotice.canLeave() && (!unsaved || window.confirm('저장하지 않은 변경사항을 버리시겠습니까?'));
}

async function loadEntries() {
  if (!session || busy) return;
  const activeSession = session;
  const options = credentials(activeSession);
  const selectedId = selected?.id;
  setBusy(true);
  status('entries-status', '작품을 불러오는 중입니다…');
  try {
    if (!await hasManagerAccess(options)) {
      if (session === activeSession) clearSession('관리자 권한이 종료되었습니다.', true);
      return;
    }
    const list = [];
    const limit = 100;
    let page;
    do {
      const query = new URLSearchParams({ select: entryFieldsQuery, order: 'id.asc', limit, offset: list.length });
      const response = await request(`/rest/v1/contest_entries?${query}`, options);
      page = await response.json();
      list.push(...page);
    } while (page.length === limit);
    if (activeSession !== session) return;
    entries = list;
    renderSelect(selectedId);
    showEntry(entries.find(({ id }) => id === selectedId));
    status('entries-status', `등록 작품 ${entries.length}건`);
  } catch (error) {
    await reportError(error, activeSession, 'entries-status', '작품을 불러오지 못했습니다.');
  } finally {
    if (activeSession === session) setBusy(false);
  }
}

function validateDriveLink(value) {
  try {
    const url = new URL(value);
    return /^https:\/\/(drive|docs)\.google\.com\/\S+$/u.test(value) && url.pathname !== '/';
  } catch {
    return false;
  }
}

entryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!session || busy || !entryForm.reportValidity()) return;
  const data = readForm();
  if (!data.team_name || !data.title) {
    status('save-status', '팀명과 작품명을 입력해 주세요.', true);
    return;
  }
  if (!validateDriveLink(data.drive_url) || (data.report_url && !validateDriveLink(data.report_url))) {
    status('save-status', 'https://drive.google.com 또는 https://docs.google.com 공유 링크를 입력해 주세요.', true);
    return;
  }
  const videoUrls = videoInput.value.split('\n').map((line) => line.trim()).filter(Boolean);
  if (videoUrls.length > 10) {
    status('save-status', '시연 영상은 작품당 최대 10개까지 등록할 수 있습니다.', true);
    return;
  }
  const videos = videoUrls.map(driveVideoLinks);
  const invalidVideo = videos.findIndex((video) => !video);
  if (invalidVideo !== -1) {
    status('save-status', `영상 ${invalidVideo + 1}번에 Google Drive 개별 파일 공유 링크를 입력해 주세요.`, true);
    return;
  }
  const [firstVideo, ...extraVideos] = videos.map(({ view }) => view);
  const activeSession = session;
  const updating = selected;
  const query = new URLSearchParams({ select: entryFieldsQuery });
  if (updating) {
    query.set('id', `eq.${updating.id}`);
    query.set('revision', `eq.${updating.revision}`);
  }
  setBusy(true);
  status('save-status', '작품을 저장하는 중입니다…');
  try {
    const response = await request(`/rest/v1/contest_entries?${query}`, {
      ...credentials(activeSession), method: updating ? 'PATCH' : 'POST',
      prefer: 'return=representation',
      body: {
        ...data, report_url: data.report_url || null,
        video_url: firstVideo ?? null, extra_video_urls: extraVideos
      }
    });
    const [entry] = await response.json();
    if (activeSession !== session) return;
    if (!entry) {
      if (!await hasManagerAccess(credentials(activeSession))) {
        if (session === activeSession) clearSession('관리자 권한이 종료되었습니다.', true);
      } else if (session === activeSession) {
        status('save-status', '다른 곳에서 작품 정보가 변경되었습니다. 목록을 새로고침한 뒤 다시 수정해 주세요.', true);
      }
      return;
    }
    entries = [...entries.filter(({ id }) => id !== entry.id), entry];
    renderSelect(entry.id);
    showEntry(entry);
    status('entries-status', `등록 작품 ${entries.length}건`);
    status('save-status', updating ? '작품 변경사항을 저장했습니다.' : '작품을 등록했습니다.');
  } catch (error) {
    await reportError(error, activeSession, 'save-status', '작품을 저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.');
  } finally {
    if (activeSession === session) setBusy(false);
  }
});

function clearTable(name) {
  get(`${name}-table`).hidden = true;
  get(`${name}-body`).replaceChildren();
}

function renderTable(name, rows) {
  const elements = rows.map((values) => {
    const row = document.createElement('tr');
    for (const value of values) {
      const cell = document.createElement('td');
      cell.append(value instanceof Node ? value : String(value ?? '—'));
      row.append(cell);
    }
    return row;
  });
  get(`${name}-body`).replaceChildren(...elements);
  get(`${name}-table`).hidden = elements.length === 0;
}

async function loadScores() {
  if (!session || !scoreEntry) return;
  const activeSession = session;
  const entry = scoreEntry;
  const sequence = ++scoreRequest;
  clearTable('scores');
  status('scores-status', '점수를 불러오는 중입니다…');
  try {
    const response = await request('/rest/v1/rpc/contest_manager_typed_scores', {
      ...credentials(activeSession), method: 'POST', body: { p_entry_id: entry.id }
    });
    const scores = await response.json();
    if (activeSession !== session || scoreEntry !== entry || sequence !== scoreRequest) return;
    renderTable('scores', scores.map((score) => {
      const profile = window.contestJudgeScoring.profile(score.judge_type);
      const judge = `${score.judge} (${profile.label}${score.converted ? ' · 이전 배점에서 환산' : ''})`;
      return [judge, ...scoreKeys.map((key) => {
        if (score[key] == null) return '—';
        const cell = document.createElement('div');
        cell.className = 'judge-mark';
        const raw = document.createElement('span');
        raw.textContent = `원점수 ${score[key]} / ${profile.maxima[key]}`;
        const weighted = document.createElement('small');
        weighted.textContent = `반영 ${score.weighted_marks[key]} / ${profile.weightedMaxima[key]} (×${profile.weights[key]})`;
        cell.append(raw, weighted);
        return cell;
      }), score.total ?? '미채점', score.weighted_total ?? '미채점',
        window.contestScoreComments.text(score.review_comment)];
    }));
    const completed = scores.filter((score) => score.total !== null).length;
    status('scores-status', scores.length ? `채점 완료 ${completed} / ${scores.length}명` : '등록된 심사위원이 없습니다.');
  } catch (error) {
    if (scoreEntry === entry && sequence === scoreRequest) {
      await reportError(error, activeSession, 'scores-status', '심사위원별 점수를 불러오지 못했습니다.');
    }
  }
}

function tieDetails(result) {
  if (!result.pairs?.length) return result.note;
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = result.note ?? '동점 작품 비교';
  const list = document.createElement('ul');
  for (const { team_name, title, wins, losses } of result.pairs) {
    const item = document.createElement('li');
    item.textContent = `${team_name} · ${title} · 이 작품 ${wins}표 / 상대 ${losses}표`;
    list.append(item);
  }
  details.append(summary, list);
  return details;
}

function rankingTeam(entry) {
  const wrapper = document.createElement('div');
  wrapper.className = 'ranking-team';
  const label = document.createElement('span');
  label.textContent = `${entry.team_name} · ${entry.title}`;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button review-secondary compact';
  button.textContent = '점수 보기';
  button.setAttribute('aria-label', `${entry.title} 심사위원별 점수 보기`);
  button.setAttribute('aria-controls', 'scores-panel');
  button.addEventListener('click', () => {
    rankingEntry = entry;
    showScores(entry);
    get('scores-title').focus();
  });
  wrapper.append(label, button);
  return wrapper;
}

function renderRankingJudges(judges, entryCount) {
  const focused = rankingJudges.contains(document.activeElement) ? document.activeElement.value : undefined;
  const roster = judges.map((judge) => {
    const label = document.createElement('label');
    label.className = 'ranking-judge';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = judge.id;
    input.checked = rankingJudgeIds === null || rankingJudgeIds.includes(judge.id);
    const name = document.createElement('span');
    name.textContent = judge.judge;
    const detail = document.createElement('small');
    const profile = window.contestJudgeScoring.profile(judge.judge_type);
    detail.textContent = `${profile.label} · 채점 ${judge.scored}/${entryCount}건${judge.can_review ? '' : ' · 채점 권한 꺼짐'}`;
    name.append(detail);
    label.append(input, name);
    return { input, label };
  });
  completedRankingJudgeIds = judges.filter(({ scored }) => entryCount > 0 && scored === entryCount).map(({ id }) => id);
  get('select-completed-judges').disabled = completedRankingJudgeIds.length === 0;
  get('ranking-filter').hidden = roster.length === 0;
  rankingJudges.replaceChildren(...roster.map(({ label }) => label));
  roster.find(({ input }) => input.value === focused)?.input.focus();
}

function reportRankingProgress(judges, entryCount) {
  if (judges.length === 0) return '등록된 심사위원이 없습니다.';
  if (entryCount === 0) return '등록된 작품이 없습니다.';
  const included = judges.filter(({ id }) => rankingJudgeIds === null || rankingJudgeIds.includes(id));
  if (included.length === 0) return '집계에 포함할 심사위원을 한 명 이상 선택해 주세요.';
  const remaining = included.filter(({ scored }) => scored < entryCount).length;
  const scope = included.length === judges.length ? '전체 집계' : '선택 집계';
  return `${scope} · 심사위원 ${included.length}명${remaining ? ` · 전 작품 채점 대기 ${remaining}명` : ''}`;
}

function selectRankingJudges(ids) {
  rankingJudgeIds = ids;
  for (const checkbox of rankingJudges.querySelectorAll('input')) {
    checkbox.checked = ids === null || ids.includes(checkbox.value);
  }
  loadRankings();
}

function checkedRankingJudgeIds() {
  return Array.from(rankingJudges.querySelectorAll('input:checked'), ({ value }) => value);
}

function csvCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  const content = String(value);
  // Excel can interpret text cells as formulas even when the CSV quotes them.
  const prefix = /^(?:[\s\u0000-\u001f\u200b-\u200f\ufeff]*[=+\-@＝＋－＠]|[\t\r\n])/u.test(content) ? "'" : '';
  return `"${prefix}${content.replaceAll('"', '""')}"`;
}

function saveReviewsCsv(reviews) {
  const headers = [
    '팀명', '작품명', '심사위원', '심사위원 유형', '채점 상태',
    ...scoreLabels.map((label) => `${label} 원점수`), '원점수 총점',
    ...scoreLabels.map((label) => `${label} 가중 점수`), '가중 총점', '심사평'
  ];
  const rows = reviews.map((review) => {
    const profile = window.contestJudgeScoring.profile(review.judge_type);
    return [
      review.team_name, review.title, review.judge,
      `${profile.label}${review.converted ? ' · 이전 배점에서 환산' : ''}`,
      review.total == null ? '미채점' : '채점 완료',
      ...scoreKeys.map((key) => review[key]), review.total,
      ...scoreKeys.map((key) => review[`weighted_${key}`]), review.weighted_total, review.review_comment
    ];
  });
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv, '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  link.href = url;
  link.download = `공모전_심사점수_심사평_${date}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function loadRankingReviews() {
  if (!session || downloadRankingReviews.disabled) return;
  const activeSession = session;
  const sequence = rankRequest;
  const isCurrent = () => activeSession === session && sequence === rankRequest;
  const judgeIds = checkedRankingJudgeIds();
  if (judgeIds.length === 0) return;

  downloadingRankingReviews = true;
  downloadRankingReviews.disabled = true;
  status('ranking-download-status', '점수와 심사평을 불러오는 중입니다…');
  try {
    const response = await request('/rest/v1/rpc/contest_manager_selected_reviews', {
      ...credentials(activeSession), method: 'POST', body: { p_judge_ids: judgeIds }
    });
    const reviews = await response.json();
    if (!isCurrent()) return;
    if (!reviews.length) {
      status('ranking-download-status', '내려받을 작품이 없습니다. 순위를 새로고침해 주세요.');
      return;
    }
    saveReviewsCsv(reviews);
    status('ranking-download-status', `심사위원 ${judgeIds.length}명의 점수와 심사평을 CSV로 내려받았습니다.`);
  } catch (error) {
    if (!isCurrent()) return;
    const message = error.code === '22023' ? '심사위원 명단이 변경되었습니다. 순위를 새로고침해 주세요.' : '점수와 심사평을 내려받지 못했습니다.';
    await reportError(error, activeSession, 'ranking-download-status', message, isCurrent);
  } finally {
    if (activeSession === session) {
      downloadingRankingReviews = false;
      downloadRankingReviews.disabled = !rankingReviewsReady;
    }
  }
}

async function loadRankings() {
  if (!session) return;
  const activeSession = session;
  const sequence = ++rankRequest;
  rankingReviewsReady = false;
  downloadRankingReviews.disabled = true;
  status('ranking-download-status');
  clearTable('rankings');
  get('ranking-weight-note').hidden = true;
  status('rankings-status', '순위를 불러오는 중입니다…');
  try {
    const response = await request('/rest/v1/rpc/contest_manager_ranking_selection', {
      ...credentials(activeSession), method: 'POST', body: { p_judge_ids: rankingJudgeIds }
    });
    const { judges, rankings, entry_count: entryCount } = await response.json();
    if (activeSession !== session || sequence !== rankRequest) return;
    const removed = rankingJudgeIds?.some((id) => !judges.some((judge) => judge.id === id));
    renderRankingJudges(judges, entryCount);
    if (removed) {
      rankingJudgeIds = rankingJudgeIds.filter((id) => judges.some((judge) => judge.id === id));
      rankingEntry = undefined;
      if (!get('rankings-panel').hidden) showScores(undefined);
      status('rankings-status', '심사위원 명단이 변경되었습니다. 집계 대상을 확인하고 순위를 새로고침해 주세요.');
      return;
    }
    const rows = judges.length ? rankings : [];
    rankingReviewsReady = rows.length > 0;
    downloadRankingReviews.disabled = !rankingReviewsReady || downloadingRankingReviews;
    get('ranking-weight-note').hidden = rows.length === 0;
    renderTable('rankings', rows.map((row) => [
      row.rank, rankingTeam(row), `${row.scored} / ${row.expected}`,
      row.average, row.total, tieDetails(row)
    ]));
    if (!get('rankings-panel').hidden && rankingEntry) {
      rankingEntry = rows.find(({ id }) => id === rankingEntry.id);
      showScores(rankingEntry);
    }
    status('rankings-status', reportRankingProgress(judges, entryCount));
  } catch (error) {
    if (sequence !== rankRequest) return;
    const message = error.code === 'PGRST202' ? '심사위원 선택 기능을 사용하려면 집계 설정을 업데이트해 주세요.' : '순위를 불러오지 못했습니다.';
    await reportError(error, activeSession, 'rankings-status', message, () => sequence === rankRequest);
  }
}

function popupEndValue() {
  return popupSettings?.ends_at ? popupTime.format(new Date(popupSettings.ends_at)).replace(' ', 'T') : '';
}

function renderPopupSettings() {
  for (const [key, id] of Object.entries(popupFields)) get(id).value = popupSettings?.[key] ?? '';
  renderPopupBodyPreview();
  get('popup-enabled').checked = popupSettings?.enabled ?? false;
  get('popup-ends-at').value = popupEndValue();
  let message = '';
  if (popupSettings) {
    if (!popupSettings.enabled) message = '현재 비공개';
    else if (popupSettings.ends_at && Date.parse(popupSettings.ends_at) <= Date.now()) message = '현재 표시 종료';
    else message = '현재 공개 중';
  }
  status('popup-state', message);
}

function renderPopupBodyPreview() {
  const preview = get('popup-body-preview');
  const text = popupBody.value.trim();
  if (text && window.contestPopupBody) window.contestPopupBody.render(preview, text);
  else preview.textContent = text || '본문을 입력하면 여기에 표시됩니다.';
}

function insertPopupTable(table) {
  const { value, maxLength, selectionStart, selectionEnd } = popupBody;
  const before = value.slice(0, selectionStart);
  const after = value.slice(selectionEnd);
  const prefix = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : '';
  const suffix = after && !after.startsWith('\n\n') ? (after.startsWith('\n') ? '\n' : '\n\n') : '';
  const insertion = `${prefix}${table}${suffix}`;
  if (before.length + insertion.length + after.length > maxLength) {
    status('popup-status', `표를 포함한 본문을 ${maxLength}자 이내로 입력해 주세요.`, true);
    return;
  }
  popupBody.setRangeText(insertion, selectionStart, selectionEnd, 'end');
  popupBody.focus();
  renderPopupBodyPreview();
  status('popup-status');
}

function pastedPopupTable(html) {
  if (!html) return '';
  // Parse detached template content. Only cell text is copied into the editor.
  const template = document.createElement('template');
  template.innerHTML = html;
  const [table, extra] = template.content.querySelectorAll('table');
  if (!table || extra) return '';
  const rows = Array.from(table.rows, (row) => Array.from(row.cells));
  const width = rows[0]?.length;
  if (!width || rows.some((row) => row.length !== width || row.some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1))) return '';

  const values = rows.map((row) => row.map((cell) => {
    cell.querySelectorAll('br').forEach((lineBreak) => lineBreak.replaceWith(' '));
    return cell.textContent.trim().replace(/[\r\n]+/g, ' ').replace(/[\\|]/g, '\\$&');
  }));
  values.splice(1, 0, Array(width).fill('---'));
  return values.map((row) => `| ${row.join(' | ')} |`).join('\n');
}

get('insert-popup-table').addEventListener('click', () => {
  insertPopupTable('| 항목 | 내용 |\n| --- | --- |\n|  |  |');
});
popupBody.addEventListener('input', renderPopupBodyPreview);
popupBody.addEventListener('paste', (event) => {
  const table = pastedPopupTable(event.clipboardData?.getData('text/html'));
  if (!table) return;
  event.preventDefault();
  insertPopupTable(table);
});

function readPopupFields() {
  return Object.fromEntries(Object.entries(popupFields).map(([key, id]) => [key, get(id).value.trim()]));
}

function hasPopupChanges() {
  return Boolean(popupSettings && (get('popup-enabled').checked !== popupSettings.enabled ||
    get('popup-ends-at').value !== popupEndValue() ||
    Object.entries(readPopupFields()).some(([key, value]) => value !== popupSettings[key])));
}

function setPopupBusy(value) {
  popupBusy = value;
  get('popup-fields').disabled = value || !popupSettings;
  get('reload-popup').disabled = value;
}

async function requestPopup(body) {
  if (!session || popupBusy) return;
  const activeSession = session;
  const operation = body ? '저장' : '불러오기';
  setPopupBusy(true);
  status('popup-status', `팝업 설정 ${operation} 중…`);
  try {
    const path = body ? 'contest_manager_save_home_popup' : 'contest_manager_home_popup';
    const response = await request(`/rest/v1/rpc/${path}`, {
      ...credentials(activeSession), method: body ? 'POST' : 'GET', body
    });
    const settings = await response.json();
    if (activeSession !== session) return;
    if (!settings?.revision) throw new Error('Missing popup settings');
    popupSettings = settings;
    renderPopupSettings();
    status('popup-status', body ? '팝업 설정을 저장했습니다. 방문자가 페이지를 열거나 새로고침하면 반영됩니다.' : '');
  } catch (error) {
    let message = `팝업 설정 ${operation}에 실패했습니다.`;
    if (error.status === 409) message = '다른 곳에서 설정이 변경되었습니다. 입력 내용을 복사한 뒤 설정을 새로고침해 주세요.';
    if (error.code === '22023') message = '표시 종료 시각은 현재보다 이후로 입력하거나 비워 주세요.';
    await reportError(error, activeSession, 'popup-status', message);
  } finally {
    if (activeSession === session) setPopupBusy(false);
  }
}

get('popup-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!popupSettings || popupBusy || !get('popup-form').reportValidity()) return;
  if (!hasPopupChanges()) {
    status('popup-status', '변경사항이 없습니다.');
    return;
  }
  const fields = readPopupFields();
  if (!fields.title || !fields.body) {
    status('popup-status', '제목과 본문을 입력해 주세요.', true);
    return;
  }
  const end = get('popup-ends-at').value;
  requestPopup({
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [`p_${key}`, value])),
    p_revision: popupSettings.revision,
    p_enabled: get('popup-enabled').checked,
    p_ends_at: end ? `${end}:00+09:00` : null
  });
});

entrySelect.addEventListener('change', () => {
  if (allowDiscard()) showEntry(entries.find(({ id }) => id === entrySelect.value));
  else entrySelect.value = selected?.id ?? '';
});
get('reload-entries').addEventListener('click', () => { if (allowDiscard()) loadEntries(); });
get('reload-scores').addEventListener('click', loadScores);
get('reload-rankings').addEventListener('click', loadRankings);
get('select-all-judges').addEventListener('click', () => selectRankingJudges(null));
get('select-completed-judges').addEventListener('click', () => selectRankingJudges(completedRankingJudgeIds));
get('clear-judge-selection').addEventListener('click', () => selectRankingJudges([]));
downloadRankingReviews.addEventListener('click', loadRankingReviews);
rankingJudges.addEventListener('change', () => {
  rankingJudgeIds = checkedRankingJudgeIds();
  loadRankings();
});
get('entries-tab').addEventListener('click', () => showPanel('entries'));
get('rankings-tab').addEventListener('click', () => {
  showPanel('rankings');
  loadRankings();
});
get('popup-tab').addEventListener('click', () => {
  showPanel('popup');
  get('popup-title').focus();
  if (!popupSettings) requestPopup();
});
get('reload-popup').addEventListener('click', () => {
  if (!hasPopupChanges() || window.confirm('저장하지 않은 팝업 변경사항을 버리시겠습니까?')) requestPopup();
});
get('sign-out').addEventListener('click', () => {
  if (!allowDiscard(true)) return;
  const token = session?.token;
  clearSession('로그아웃했습니다.', true);
  if (token) revokeSession(token);
});
window.addEventListener('beforeunload', (event) => {
  if (session && (hasChanges() || hasPopupChanges())) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('pagehide', () => clearSession());
clearSession();
