const overviewContent = document.getElementById("overviewContent");
const takeawaysList = document.getElementById("takeawaysList");
const historyContent = document.getElementById("historyContent");
const historyMeta = document.getElementById("historyMeta");
const refreshBtn = document.getElementById("refreshBtn");
const workflowStatus = document.getElementById("workflowStatus");
const backToLatestBtn = document.getElementById("backToLatestBtn");
const favoritesToggleBtn = document.getElementById("favoritesToggleBtn");
const favoritesDropdownWrap = document.getElementById("favoritesDropdownWrap");
const favoritesSelect = document.getElementById("favoritesSelect");
const startNewSessionBtn = document.getElementById("startNewSessionBtn");
const editRulesBtn = document.getElementById("editRulesBtn");
const recordingToggleBtn = document.getElementById("recordingToggleBtn");
const captureSelectList = document.getElementById("captureSelectList");
const groupsList = document.getElementById("groupsList");
const groupNameInput = document.getElementById("groupNameInput");
const createGroupBtn = document.getElementById("createGroupBtn");

let sessionsCache = [];
let latestSessionCache = null;
let activeSessionCache = null;
let normalizationSettingsCache = {
  queryInsensitiveDomains: []
};
let recordingStateCache = {
  isRecordingEnabled: true
};
const INACTIVITY_SPLIT_MS = 30 * 60 * 1000;
let graphState = {
  selectedSegmentIndex: 0,
  selectedNodeBySegment: {}
};

function formatDate(ts) {
  return new Date(ts).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatDateShort(ts) {
  return new Date(ts).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

function formatDateGroup(ts) {
  return new Date(ts).toLocaleDateString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

function dateGroupKey(ts) {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function truncate(text, max = 160) {
  if (!text) {
    return "";
  }
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function summarizeCapture(capture, maxText = 170) {
  if (!capture) {
    return "";
  }
  if (capture.type === "screenshot") {
    return `Screenshot from ${capture.pageTitle || "Untitled page"}`;
  }
  if (capture.type === "image") {
    return `Image from ${capture.pageTitle || "Untitled page"}`;
  }
  return truncate(capture.content, maxText);
}

function extractHostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function createEmptyMessage(text) {
  const p = document.createElement("p");
  p.className = "empty";
  p.textContent = text;
  return p;
}

function isHttpUrl(url) {
  return typeof url === "string" && (url.startsWith("https://") || url.startsWith("http://"));
}

function createExternalLink(url, label, className = "") {
  if (!isHttpUrl(url)) {
    const fallback = document.createElement("span");
    fallback.textContent = label || "unknown";
    if (className) {
      fallback.className = className;
    }
    return fallback;
  }
  const link = document.createElement("a");
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = label || url;
  if (className) {
    link.className = className;
  }
  return link;
}

function createSourceTag(url) {
  return createExternalLink(url, extractHostname(url), "source-tag");
}

function getWorkflowDisplayName(session) {
  if (!session) {
    return "Untitled workflow";
  }
  const customName = (session.customName || "").trim();
  if (customName) {
    return customName;
  }
  return `${formatDateShort(session.startedAt)}`;
}

function resetGraphState() {
  graphState = {
    selectedSegmentIndex: 0,
    selectedNodeBySegment: {}
  };
}

function setActiveWorkflow(sessionData) {
  activeSessionCache = sessionData || null;
  resetGraphState();
  renderOverview(activeSessionCache);
  renderTakeaways(activeSessionCache);
  renderCaptureSelector(activeSessionCache);
  renderGroups(activeSessionCache);

  const hasActive = Boolean(activeSessionCache?.session?.id);
  const isLatest = hasActive && activeSessionCache.session.id === latestSessionCache?.session?.id;
  if (!recordingStateCache.isRecordingEnabled) {
    workflowStatus.textContent = "Recording paused. Resume to continue building workflows.";
  } else {
    workflowStatus.textContent = hasActive
      ? `Current workflow: ${getWorkflowDisplayName(activeSessionCache.session)}${isLatest ? " (latest)" : " (history)"}`
      : "Current workflow: none";
  }
  backToLatestBtn.hidden = !hasActive || isLatest;
}

function renderRecordingToggle() {
  recordingToggleBtn.textContent = recordingStateCache.isRecordingEnabled
    ? "Stop recording"
    : "Start recording";
}

function renderFavoritesDropdown(sessions) {
  const favoriteSessions = (sessions || [])
    .filter((sessionData) => sessionData?.session?.isFavorite)
    .sort((a, b) => b.session.endedAt - a.session.endedAt);

  favoritesSelect.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = favoriteSessions.length
    ? "Select a favorite workflow"
    : "No favorite workflows yet";
  favoritesSelect.append(placeholder);

  favoriteSessions.forEach((sessionData) => {
    const option = document.createElement("option");
    option.value = sessionData.session.id;
    option.textContent = `${getWorkflowDisplayName(sessionData.session)} - ${formatDate(sessionData.session.startedAt)}`;
    favoritesSelect.append(option);
  });
}

function segmentVisitsByInactivity(visits, thresholdMs = INACTIVITY_SPLIT_MS) {
  if (!visits.length) {
    return [];
  }

  const segments = [];
  let current = [visits[0]];
  for (let i = 1; i < visits.length; i += 1) {
    const gap = visits[i].visitedAt - visits[i - 1].visitedAt;
    if (gap > thresholdMs) {
      segments.push(current);
      current = [visits[i]];
    } else {
      current.push(visits[i]);
    }
  }
  segments.push(current);

  return segments.map((segment, index) => ({
    id: `segment-${index}`,
    visits: segment,
    startedAt: segment[0].visitedAt,
    endedAt: segment[segment.length - 1].visitedAt
  }));
}

function buildGraphSvg(visits, selectedIndex) {
  const height = 220;
  const leftPadding = 56;
  const rightPadding = 36;
  const xSpacing = 170;
  const y = 88;
  const width = Math.max(760, leftPadding + rightPadding + xSpacing * (visits.length - 1));

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "path-graph");
  svg.setAttribute("aria-label", "Learning path graph");

  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
  marker.setAttribute("id", "trailArrow");
  marker.setAttribute("viewBox", "0 0 10 10");
  marker.setAttribute("refX", "9");
  marker.setAttribute("refY", "5");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("orient", "auto-start-reverse");
  const markerPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  markerPath.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
  markerPath.setAttribute("fill", "#94a3b8");
  marker.append(markerPath);
  defs.append(marker);
  svg.append(defs);

  visits.forEach((visit, index) => {
    const x = leftPadding + index * xSpacing;
    if (index < visits.length - 1) {
      const nx = leftPadding + (index + 1) * xSpacing;
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", String(x + 24));
      line.setAttribute("x2", String(nx - 24));
      line.setAttribute("y1", String(y));
      line.setAttribute("y2", String(y));
      line.setAttribute("class", "graph-edge");
      svg.append(line);
    }

    const node = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    node.setAttribute("cx", String(x));
    node.setAttribute("cy", String(y));
    node.setAttribute("r", "20");
    node.setAttribute("class", `graph-node${index === selectedIndex ? " graph-node--active" : ""}`);
    node.setAttribute("role", "button");
    node.setAttribute("tabindex", "0");
    node.dataset.index = String(index);
    svg.append(node);

    const orderText = document.createElementNS("http://www.w3.org/2000/svg", "text");
    orderText.setAttribute("x", String(x));
    orderText.setAttribute("y", String(y + 5));
    orderText.setAttribute("text-anchor", "middle");
    orderText.setAttribute("class", "graph-label");
    orderText.textContent = String(index + 1);
    svg.append(orderText);

    const hostText = document.createElementNS("http://www.w3.org/2000/svg", "text");
    hostText.setAttribute("x", String(x));
    hostText.setAttribute("y", String(y + 42));
    hostText.setAttribute("text-anchor", "middle");
    hostText.setAttribute("class", `graph-label${index === selectedIndex ? " graph-label--active" : ""}`);
    hostText.textContent = truncate(extractHostname(visit.url), 20);
    svg.append(hostText);
  });

  return svg;
}

function createGraphDetail(visit, index, total) {
  const detail = document.createElement("div");
  detail.className = "graph-detail";

  const title = document.createElement("h3");
  title.className = "graph-detail__title";
  title.textContent = `Node ${index + 1} of ${total}: ${visit.pageTitle || "Untitled page"}`;
  detail.append(title);
  detail.append(createSourceTag(visit.url));

  const meta = document.createElement("p");
  meta.className = "graph-detail__meta";
  meta.textContent = `Visited: ${formatDate(visit.visitedAt)}`;
  detail.append(meta);

  const urlLink = createExternalLink(visit.url, visit.url, "source-link");
  detail.append(urlLink);
  return detail;
}

function createSegmentSelector(segments) {
  const wrapper = document.createElement("div");
  wrapper.className = "segment-selector";

  const hint = document.createElement("p");
  hint.className = "muted";
  hint.textContent = "Path is automatically split when inactivity exceeds 30 minutes.";
  wrapper.append(hint);

  const list = document.createElement("div");
  list.className = "segment-list";
  segments.forEach((segment, index) => {
    const button = document.createElement("button");
    button.className = `segment-pill${index === graphState.selectedSegmentIndex ? " segment-pill--active" : ""}`;
    button.type = "button";
    button.textContent = `${formatDate(segment.startedAt)} (${segment.visits.length} pages)`;
    button.addEventListener("click", () => {
      graphState.selectedSegmentIndex = index;
      renderOverview(latestSessionCache);
    });
    list.append(button);
  });
  wrapper.append(list);
  return wrapper;
}

function renderOverview(latest) {
  overviewContent.innerHTML = "";
  if (!latest) {
    overviewContent.append(createEmptyMessage("No learning session yet. Start capturing as you browse."));
    return;
  }

  const visits = latest.visits || [];
  if (!visits.length) {
    overviewContent.append(createEmptyMessage("No trackable page path in this session yet."));
    return;
  }

  const segments = segmentVisitsByInactivity(visits);
  graphState.selectedSegmentIndex = Math.min(graphState.selectedSegmentIndex, segments.length - 1);
  const activeSegment = segments[graphState.selectedSegmentIndex];

  if (segments.length > 1) {
    overviewContent.append(createSegmentSelector(segments));
  }

  const segmentNodeIndex = graphState.selectedNodeBySegment[graphState.selectedSegmentIndex] || 0;
  const selectedIndex = Math.min(segmentNodeIndex, activeSegment.visits.length - 1);
  graphState.selectedNodeBySegment[graphState.selectedSegmentIndex] = selectedIndex;

  const graphShell = document.createElement("div");
  graphShell.className = "graph-shell";
  const graphSvg = buildGraphSvg(activeSegment.visits, selectedIndex);

  graphSvg.addEventListener("click", (event) => {
    const target = event.target;
    if (!target || !target.dataset?.index) {
      return;
    }
    graphState.selectedNodeBySegment[graphState.selectedSegmentIndex] = Number(target.dataset.index);
    renderOverview(latestSessionCache);
  });

  graphSvg.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!target || !target.dataset?.index) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      graphState.selectedNodeBySegment[graphState.selectedSegmentIndex] = Number(target.dataset.index);
      renderOverview(latestSessionCache);
    }
  });

  graphShell.append(graphSvg);
  overviewContent.append(graphShell);
  overviewContent.append(
    createGraphDetail(activeSegment.visits[selectedIndex], selectedIndex, activeSegment.visits.length)
  );
}

function renderTakeaways(latest) {
  takeawaysList.innerHTML = "";
  if (!latest) {
    takeawaysList.append(createEmptyMessage("Capture key snippets to build takeaways."));
    return;
  }

  const textCaptures = (latest.captures || [])
    .filter((capture) => capture.type === "text")
    .slice(-6)
    .reverse();

  if (!textCaptures.length) {
    takeawaysList.append(createEmptyMessage("No text captures in the latest session yet."));
    return;
  }

  for (const capture of textCaptures) {
    const li = document.createElement("li");
    li.className = "list-item";
    const text = document.createElement("p");
    text.className = "list-item__text";
    text.textContent = truncate(capture.content);
    li.append(text);
    li.append(createSourceTag(capture.url));
    takeawaysList.append(li);
  }
}

function createSessionDetail(sessionData) {
  const detail = document.createElement("div");
  detail.className = "session-detail";

  const pagesHeading = document.createElement("h3");
  pagesHeading.textContent = "Pages visited";
  detail.append(pagesHeading);

  const pagesList = document.createElement("ul");
  pagesList.className = "history-list";
  (sessionData.visits || []).forEach((visit) => {
    const item = document.createElement("li");
    item.className = "history-item";
    const link = createExternalLink(visit.url, visit.pageTitle || visit.url, "source-link");
    const time = document.createElement("span");
    time.className = "history-item__time";
    time.textContent = formatDate(visit.visitedAt);
    item.append(link, time, createSourceTag(visit.url));
    pagesList.append(item);
  });
  if (!pagesList.children.length) {
    pagesList.append(createEmptyMessage("No pages captured for this session."));
  }
  detail.append(pagesList);

  const capturesHeading = document.createElement("h3");
  capturesHeading.textContent = "Captured information";
  detail.append(capturesHeading);

  const capturesList = document.createElement("ul");
  capturesList.className = "history-list";
  (sessionData.captures || []).forEach((capture) => {
    const item = document.createElement("li");
    item.className = "history-item history-item--capture";
    const text = document.createElement("p");
    text.className = "history-item__text";
    text.textContent = summarizeCapture(capture, 400);
    const time = document.createElement("span");
    time.className = "history-item__time";
    time.textContent = formatDate(capture.timestamp);
    item.append(text, time, createSourceTag(capture.url));
    capturesList.append(item);
  });
  if (!capturesList.children.length) {
    capturesList.append(createEmptyMessage("No captures saved for this session."));
  }
  detail.append(capturesList);

  return detail;
}

function renderCaptureSelector(latest) {
  captureSelectList.innerHTML = "";
  if (!latest || !latest.captures.length) {
    captureSelectList.append(createEmptyMessage("Add captures to create your first group."));
    return;
  }

  latest.captures.forEach((capture) => {
    const item = document.createElement("article");
    item.className = "capture-select-item";

    const head = document.createElement("div");
    head.className = "capture-select-head";
    head.append(createSourceTag(capture.url));

    const type = document.createElement("span");
    type.className = "badge";
    type.textContent = capture.type;
    head.append(type);

    const row = document.createElement("label");
    row.className = "capture-select-row";

    const check = document.createElement("input");
    check.type = "checkbox";
    check.value = capture.id;
    check.className = "capture-selector";
    row.append(check);

    const text = document.createElement("p");
    text.className = "capture-select-text";
    text.textContent = summarizeCapture(capture, 170);
    row.append(text);

    item.append(head, row);
    captureSelectList.append(item);
  });
}

function renderGroups(latest) {
  groupsList.innerHTML = "";
  if (!latest || !(latest.groups || []).length) {
    groupsList.append(createEmptyMessage("No groups yet in the latest session."));
    return;
  }

  const captureMap = new Map((latest.captures || []).map((capture) => [capture.id, capture]));

  latest.groups.forEach((group) => {
    const groupCard = document.createElement("article");
    groupCard.className = "group-card";

    const title = document.createElement("h4");
    title.className = "group-card__title";
    title.textContent = group.name;

    const meta = document.createElement("p");
    meta.className = "group-card__meta";
    meta.textContent = `${group.captureIds.length} item${group.captureIds.length === 1 ? "" : "s"} - created ${formatDate(group.createdAt)}`;

    const capturesList = document.createElement("ul");
    capturesList.className = "group-captures";

    group.captureIds.forEach((captureId) => {
      const capture = captureMap.get(captureId);
      if (!capture) {
        return;
      }
      const captureItem = document.createElement("li");
      captureItem.className = "group-capture";
      const source = createSourceTag(capture.url);
      const text = document.createElement("p");
      text.textContent = summarizeCapture(capture, 125);
      captureItem.append(source, text);
      capturesList.append(captureItem);
    });

    groupCard.append(title, meta, capturesList);
    groupsList.append(groupCard);
  });
}

async function deleteSession(sessionId) {
  const confirmed = window.confirm("Delete this learning session and all its captures?");
  if (!confirmed) {
    return;
  }

  const response = await chrome.runtime.sendMessage({
    type: "delete-session",
    sessionId
  });

  if (!response.ok) {
    throw new Error(response.error || "Unable to delete session.");
  }
  await loadData();
}

async function startNewSession() {
  const response = await chrome.runtime.sendMessage({ type: "start-new-session" });
  if (!response.ok) {
    throw new Error(response.error || "Unable to start a new session.");
  }
  await loadData();
}

async function refreshNormalizationSettings() {
  const response = await chrome.runtime.sendMessage({ type: "get-normalization-settings" });
  if (!response.ok) {
    throw new Error(response.error || "Unable to load URL rules.");
  }
  normalizationSettingsCache = {
    queryInsensitiveDomains: response.queryInsensitiveDomains || []
  };
}

async function refreshRecordingState() {
  const response = await chrome.runtime.sendMessage({ type: "get-recording-state" });
  if (!response.ok) {
    throw new Error(response.error || "Unable to load recording state.");
  }
  recordingStateCache = {
    isRecordingEnabled: Boolean(response.isRecordingEnabled)
  };
  renderRecordingToggle();
}

function renderHistory(sessions) {
  historyContent.innerHTML = "";
  const uniqueDateCount = new Set(sessions.map((item) => dateGroupKey(item.session.startedAt))).size;
  historyMeta.textContent = `${sessions.length} session${sessions.length === 1 ? "" : "s"} across ${uniqueDateCount} date${uniqueDateCount === 1 ? "" : "s"}`;

  if (!sessions.length) {
    historyContent.append(createEmptyMessage("No session history available yet."));
    return;
  }

  const byDate = new Map();
  sessions.forEach((sessionData) => {
    const key = dateGroupKey(sessionData.session.startedAt);
    if (!byDate.has(key)) {
      byDate.set(key, []);
    }
    byDate.get(key).push(sessionData);
  });

  const sortedDateKeys = [...byDate.keys()].sort((a, b) => (a < b ? 1 : -1));
  sortedDateKeys.forEach((dateKey) => {
    const section = document.createElement("section");
    section.className = "history-section";

    const heading = document.createElement("h3");
    heading.className = "history-section__date";
    heading.textContent = formatDateGroup(byDate.get(dateKey)[0].session.startedAt);
    section.append(heading);

    const grid = document.createElement("div");
    grid.className = "history-grid";

    const sessionsForDate = byDate
      .get(dateKey)
      .sort((a, b) => {
        if (Boolean(a.session.isFavorite) !== Boolean(b.session.isFavorite)) {
          return a.session.isFavorite ? -1 : 1;
        }
        return b.session.endedAt - a.session.endedAt;
      });

    sessionsForDate.forEach((sessionData) => {
    const { session, captures, visits } = sessionData;
    const isActive = session.id === activeSessionCache?.session?.id;

    const card = document.createElement("article");
    card.className = `session-card${isActive ? " session-card--active" : ""}`;
    card.addEventListener("click", () => {
      setActiveWorkflow(sessionData);
      renderHistory(sessionsCache);
    });

    const iconActions = document.createElement("div");
    iconActions.className = "session-card__icon-actions";

    const renameIconBtn = document.createElement("button");
    renameIconBtn.className = "icon-btn";
    renameIconBtn.type = "button";
    renameIconBtn.title = "Rename workflow";
    renameIconBtn.setAttribute("aria-label", "Rename workflow");
    renameIconBtn.textContent = "✎";
    renameIconBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      const current = (session.customName || "").trim();
      const input = window.prompt(
        "Enter workflow name. Leave empty to reset to date-based default:",
        current
      );
      if (input === null) {
        return;
      }
      try {
        const response = await chrome.runtime.sendMessage({
          type: "rename-session",
          sessionId: session.id,
          customName: input
        });
        if (!response.ok) {
          throw new Error(response.error || "Unable to rename workflow.");
        }
        await loadData();
      } catch (error) {
        window.alert(error?.message || "Rename failed.");
      }
    });

    const favoriteIconBtn = document.createElement("button");
    favoriteIconBtn.className = `icon-btn icon-btn--favorite${session.isFavorite ? " icon-btn--favorite-active" : ""}`;
    favoriteIconBtn.type = "button";
    favoriteIconBtn.title = session.isFavorite ? "Remove from favorites" : "Add to favorites";
    favoriteIconBtn.setAttribute("aria-label", session.isFavorite ? "Remove from favorites" : "Add to favorites");
    favoriteIconBtn.textContent = session.isFavorite ? "♥" : "♡";
    favoriteIconBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        const response = await chrome.runtime.sendMessage({
          type: "toggle-session-favorite",
          sessionId: session.id
        });
        if (!response.ok) {
          throw new Error(response.error || "Unable to update favorite.");
        }
        await loadData();
      } catch (error) {
        window.alert(error?.message || "Favorite update failed.");
      }
    });

    iconActions.append(renameIconBtn, favoriteIconBtn);

    const title = document.createElement("h3");
    title.className = "session-card__title";
    title.textContent = getWorkflowDisplayName(session);

    const period = document.createElement("p");
    period.className = "session-card__period";
    period.textContent = `${formatDate(session.startedAt)} -> ${formatDate(session.endedAt)}`;

    const meta = document.createElement("p");
    meta.className = "session-card__meta";
    meta.textContent = "Primary source:";
    meta.append(createSourceTag(visits[0]?.url || "unknown"));

    const stats = document.createElement("div");
    stats.className = "session-card__stats";

    const capturesBadge = document.createElement("span");
    capturesBadge.className = "badge";
    capturesBadge.textContent = `${captures.length} captures`;
    stats.append(capturesBadge);

    const visitsBadge = document.createElement("span");
    visitsBadge.className = "badge";
    visitsBadge.textContent = `${visits.length} pages`;
    stats.append(visitsBadge);

    const actions = document.createElement("div");
    actions.className = "session-card__actions";

    const openBtn = document.createElement("button");
    openBtn.className = "btn";
    openBtn.textContent = isActive ? "Current" : "Open";
    openBtn.disabled = isActive;
    openBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      setActiveWorkflow(sessionData);
      renderHistory(sessionsCache);
    });

    const loadSitesBtn = document.createElement("button");
    loadSitesBtn.className = "btn";
    loadSitesBtn.textContent = "Load sites";
    loadSitesBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      loadSitesBtn.disabled = true;
      try {
        const response = await chrome.runtime.sendMessage({
          type: "load-session-sites",
          sessionId: session.id
        });
        if (!response.ok) {
          throw new Error(response.error || "Unable to load sites.");
        }
      } catch (error) {
        window.alert(error?.message || "Load sites failed.");
      } finally {
        loadSitesBtn.disabled = false;
      }
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "btn btn--danger";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      try {
        await deleteSession(session.id);
      } catch (error) {
        window.alert(error?.message || "Delete failed.");
      }
    });
    actions.append(openBtn, loadSitesBtn, deleteBtn);

    card.append(iconActions, title, period, meta, stats, actions);
    grid.append(card);
  });
    section.append(grid);
    historyContent.append(section);
  });
}

async function createGroupFromSelection() {
  if (!activeSessionCache) {
    throw new Error("No active workflow available.");
  }

  const selectedCaptureIds = [...document.querySelectorAll(".capture-selector:checked")].map(
    (input) => input.value
  );

  const name = groupNameInput.value.trim();
  if (!name) {
    throw new Error("Enter a group name first.");
  }
  if (!selectedCaptureIds.length) {
    throw new Error("Select at least one capture.");
  }

  createGroupBtn.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "create-capture-group",
      sessionId: activeSessionCache.session.id,
      name,
      captureIds: selectedCaptureIds
    });
    if (!response.ok) {
      throw new Error(response.error || "Could not create group.");
    }
    groupNameInput.value = "";
    await loadData();
  } finally {
    createGroupBtn.disabled = false;
  }
}

async function loadData() {
  refreshBtn.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({ type: "get-all-sessions" });
    if (!response.ok) {
      throw new Error(response.error || "Could not load sessions.");
    }

    sessionsCache = response.sessions || [];
    await refreshNormalizationSettings();
    await refreshRecordingState();
    const latest = sessionsCache.length ? sessionsCache[0] : null;
    latestSessionCache = latest;

    if (!activeSessionCache?.session?.id) {
      setActiveWorkflow(latest);
    } else {
      const matchedActive = sessionsCache.find(
        (sessionData) => sessionData.session.id === activeSessionCache.session.id
      );
      setActiveWorkflow(matchedActive || latest);
    }

    renderHistory(sessionsCache);
    renderFavoritesDropdown(sessionsCache);
  } catch (error) {
    activeSessionCache = null;
    overviewContent.innerHTML = "";
    takeawaysList.innerHTML = "";
    captureSelectList.innerHTML = "";
    groupsList.innerHTML = "";
    historyContent.innerHTML = "";
    const msg = createEmptyMessage(error?.message || "Failed to load TrailNotes data.");
    overviewContent.append(msg);
    takeawaysList.append(createEmptyMessage("Unavailable right now."));
    captureSelectList.append(createEmptyMessage("Unavailable right now."));
    groupsList.append(createEmptyMessage("Unavailable right now."));
    historyContent.append(createEmptyMessage("Unavailable right now."));
    workflowStatus.textContent = "Current workflow: unavailable";
    backToLatestBtn.hidden = true;
    favoritesDropdownWrap.hidden = true;
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", () => {
  loadData();
});

favoritesToggleBtn.addEventListener("click", () => {
  favoritesDropdownWrap.hidden = !favoritesDropdownWrap.hidden;
});

favoritesSelect.addEventListener("change", () => {
  const selectedId = favoritesSelect.value;
  if (!selectedId) {
    return;
  }
  const selected = sessionsCache.find((sessionData) => sessionData.session.id === selectedId);
  if (!selected) {
    return;
  }
  setActiveWorkflow(selected);
  renderHistory(sessionsCache);
});

startNewSessionBtn.addEventListener("click", async () => {
  try {
    await startNewSession();
  } catch (error) {
    window.alert(error?.message || "Unable to start new session.");
  }
});

recordingToggleBtn.addEventListener("click", async () => {
  const nextState = !recordingStateCache.isRecordingEnabled;
  recordingToggleBtn.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "set-recording-state",
      isRecordingEnabled: nextState
    });
    if (!response.ok) {
      throw new Error(response.error || "Unable to update recording state.");
    }
    recordingStateCache.isRecordingEnabled = Boolean(response.isRecordingEnabled);
    await loadData();
  } catch (error) {
    window.alert(error?.message || "Unable to update recording state.");
    renderRecordingToggle();
  } finally {
    recordingToggleBtn.disabled = false;
  }
});

editRulesBtn.addEventListener("click", async () => {
  const current = normalizationSettingsCache.queryInsensitiveDomains.join("\n");
  const input = window.prompt(
    "Domains where query params should be ignored (one per line).\nExample:\nlinkedin.com\ngoogle.com",
    current
  );
  if (input === null) {
    return;
  }
  const domains = input
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  try {
    const response = await chrome.runtime.sendMessage({
      type: "update-normalization-settings",
      queryInsensitiveDomains: domains
    });
    if (!response.ok) {
      throw new Error(response.error || "Unable to update URL rules.");
    }
    normalizationSettingsCache.queryInsensitiveDomains = response.queryInsensitiveDomains || [];
    window.alert("URL rules updated.");
  } catch (error) {
    window.alert(error?.message || "URL rules update failed.");
  }
});

backToLatestBtn.addEventListener("click", () => {
  setActiveWorkflow(latestSessionCache);
  renderHistory(sessionsCache);
});

createGroupBtn.addEventListener("click", async () => {
  try {
    await createGroupFromSelection();
  } catch (error) {
    window.alert(error?.message || "Unable to create group.");
  }
});

loadData();
