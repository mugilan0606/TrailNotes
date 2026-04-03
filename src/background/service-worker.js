const STORAGE_KEY = "trailNotesData";
const HISTORY_CACHE_KEY = "trailNotesHistoryCache";
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const DUPLICATE_VISIT_WINDOW_MS = 45 * 1000;
const CONTEXT_MENU_ID = "trailnotes-save-selection";
const CONTEXT_MENU_IMAGE_ID = "trailnotes-save-image";
const CONTEXT_MENU_SNIP_ID = "trailnotes-capture-region";

function getInitialData() {
  return {
    sessions: [],
    captures: [],
    pageVisits: [],
    groups: [],
    activeSessionId: null,
    lastActivityAt: 0,
    settings: {
      sessionTimeoutMs: SESSION_TIMEOUT_MS,
      queryInsensitiveDomains: ["linkedin.com"],
      isRecordingEnabled: true
    }
  };
}

function normalizeData(raw) {
  const initial = getInitialData();
  const mergedSettings = {
    ...initial.settings,
    ...(raw?.settings || {})
  };
  const normalizedDomains = Array.isArray(mergedSettings.queryInsensitiveDomains)
    ? mergedSettings.queryInsensitiveDomains
        .map((domain) => sanitizeDomainRule(domain))
        .filter(Boolean)
    : [...initial.settings.queryInsensitiveDomains];
  mergedSettings.queryInsensitiveDomains = [...new Set(normalizedDomains)];

  const normalizedSessions = Array.isArray(raw?.sessions)
    ? raw.sessions.map((session) => ({
        ...session,
        customName: typeof session?.customName === "string" ? session.customName : "",
        isFavorite: Boolean(session?.isFavorite)
      }))
    : [];
  const normalizedVisits = Array.isArray(raw?.pageVisits)
    ? raw.pageVisits.map((visit) => ({
        ...visit,
        visitKey:
          typeof visit?.visitKey === "string" ? visit.visitKey : createVisitKey(visit?.url, mergedSettings)
      }))
    : [];
  return {
    ...initial,
    ...raw,
    settings: mergedSettings,
    sessions: normalizedSessions,
    captures: Array.isArray(raw?.captures) ? raw.captures : [],
    pageVisits: normalizedVisits,
    groups: Array.isArray(raw?.groups) ? raw.groups : []
  };
}

function buildHistoryCache(data) {
  const cacheCaptures = (data.captures || []).map((capture) => ({
    id: capture.id,
    sessionId: capture.sessionId,
    type: capture.type,
    content:
      capture.type === "screenshot"
        ? `Screenshot from ${capture.pageTitle || "Untitled page"}`
        : (capture.content || "").slice(0, 1200),
    pageTitle: capture.pageTitle,
    url: capture.url,
    timestamp: capture.timestamp
  }));

  return {
    sessions: data.sessions || [],
    pageVisits: data.pageVisits || [],
    captures: cacheCaptures,
    groups: data.groups || [],
    lastCachedAt: Date.now()
  };
}

function restoreDataFromHistoryCache(cache) {
  const initial = getInitialData();
  return normalizeData({
    ...initial,
    sessions: cache.sessions || [],
    pageVisits: cache.pageVisits || [],
    captures: cache.captures || [],
    groups: cache.groups || [],
    activeSessionId: null,
    lastActivityAt: Date.now()
  });
}

async function getHistoryCache() {
  const existing = await chrome.storage.local.get(HISTORY_CACHE_KEY);
  return existing[HISTORY_CACHE_KEY] || null;
}

async function getData() {
  const existing = await chrome.storage.local.get(STORAGE_KEY);
  if (existing[STORAGE_KEY]) {
    const normalized = normalizeData(existing[STORAGE_KEY]);
    if (JSON.stringify(normalized) !== JSON.stringify(existing[STORAGE_KEY])) {
      await saveData(normalized);
    }
    return normalized;
  }

  const cache = await getHistoryCache();
  if (cache?.sessions?.length) {
    const restored = restoreDataFromHistoryCache(cache);
    await saveData(restored);
    return restored;
  }

  const initial = getInitialData();
  await saveData(initial);
  return initial;
}

async function saveData(data) {
  await chrome.storage.local.set({ [STORAGE_KEY]: data });
  const historyCache = buildHistoryCache(data);
  await chrome.storage.local.set({ [HISTORY_CACHE_KEY]: historyCache });
}

function makeId(prefix) {
  if (crypto && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function isTrackableUrl(url) {
  if (!url || typeof url !== "string") {
    return false;
  }
  return (
    !url.startsWith("chrome://") &&
    !url.startsWith("chrome-extension://") &&
    !url.startsWith("edge://") &&
    !url.startsWith("about:")
  );
}

function getSessionById(data, sessionId) {
  return data.sessions.find((session) => session.id === sessionId) || null;
}

function getLastVisitForSession(data, session) {
  if (!session.visitIds.length) {
    return null;
  }
  const lastVisitId = session.visitIds[session.visitIds.length - 1];
  return data.pageVisits.find((visit) => visit.id === lastVisitId) || null;
}

function isOpenableWebUrl(url) {
  return typeof url === "string" && (url.startsWith("https://") || url.startsWith("http://"));
}

function hostMatchesDomain(host, domainRule) {
  return host === domainRule || host.endsWith(`.${domainRule}`);
}

function sanitizeDomainRule(domain) {
  if (!domain || typeof domain !== "string") {
    return "";
  }
  const trimmed = domain.trim().toLowerCase();
  if (!trimmed) {
    return "";
  }

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  return trimmed.split("/")[0];
}

function normalizeUrlForSession(url, settings = null) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    const host = parsed.hostname.toLowerCase();
    let path = parsed.pathname.replace(/\/+$/, "") || "/";
    const queryInsensitiveDomains = settings?.queryInsensitiveDomains || ["linkedin.com"];
    const shouldIgnoreQuery = queryInsensitiveDomains.some((domainRule) =>
      hostMatchesDomain(host, domainRule)
    );

    // Domain-specific collapsing for noisy result pages.
    if (host.endsWith("linkedin.com")) {
      if (path.startsWith("/search/results")) {
        path = "/search/results";
      } else if (path.startsWith("/jobs/search")) {
        path = "/jobs/search";
      } else if (path.startsWith("/feed")) {
        path = "/feed";
      }
    }

    // Remove common tracking/pagination params from all sites.
    const removeParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "gclid",
      "fbclid",
      "trk",
      "trkInfo",
      "trackingId",
      "lipi",
      "page",
      "start"
    ];
    for (const key of removeParams) {
      parsed.searchParams.delete(key);
    }

    if (host.endsWith("linkedin.com") && path === "/search/results") {
      const keep = new URLSearchParams();
      const q = parsed.searchParams.get("keywords");
      const origin = parsed.searchParams.get("origin");
      const type = parsed.searchParams.get("sid");
      if (q) keep.set("keywords", q.trim().toLowerCase());
      if (origin) keep.set("origin", origin);
      if (type) keep.set("sid", type);
      parsed.search = keep.toString() ? `?${keep.toString()}` : "";
    } else if (shouldIgnoreQuery) {
      parsed.search = "";
    } else {
      const entries = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
      const stable = new URLSearchParams(entries);
      parsed.search = stable.toString() ? `?${stable.toString()}` : "";
    }

    return `${parsed.origin}${path}${parsed.search}`;
  } catch {
    return url || "";
  }
}

function createVisitKey(url, settings = null) {
  return normalizeUrlForSession(url, settings);
}

function upsertSessionVisit(data, session, { pageTitle, url, visitedAt, source }) {
  const visitKey = createVisitKey(url, data.settings);
  const matchingIds = session.visitIds.filter((visitId) => {
    const visit = data.pageVisits.find((candidate) => candidate.id === visitId);
    return (visit?.visitKey || createVisitKey(visit?.url, data.settings)) === visitKey;
  });

  if (matchingIds.length) {
    const canonicalId = matchingIds[matchingIds.length - 1];
    const canonicalVisit = data.pageVisits.find((visit) => visit.id === canonicalId);
    if (canonicalVisit) {
      canonicalVisit.pageTitle = pageTitle || canonicalVisit.pageTitle || "Untitled page";
      canonicalVisit.url = url;
      canonicalVisit.visitKey = visitKey;
      canonicalVisit.visitedAt = visitedAt;
      canonicalVisit.source = source || canonicalVisit.source;
    }

    // Keep only one visit entry per URL in a session and move it to the end.
    session.visitIds = session.visitIds.filter((visitId) => !matchingIds.includes(visitId));
    session.visitIds.push(canonicalId);

    // Remove stale duplicate visit rows for the same URL in this session.
    data.pageVisits = data.pageVisits.filter(
      (visit) =>
        !(
          visit.sessionId === session.id &&
          (visit.visitKey || createVisitKey(visit.url, data.settings)) === visitKey &&
          visit.id !== canonicalId
        )
    );
    return;
  }

  const visit = {
    id: makeId("visit"),
    sessionId: session.id,
    pageTitle: pageTitle || "Untitled page",
    url,
    visitKey,
    visitedAt,
    source
  };
  data.pageVisits.push(visit);
  session.visitIds.push(visit.id);
}

function ensureActiveSession(data, timestamp) {
  if (!data.settings?.isRecordingEnabled) {
    return null;
  }
  const timeoutMs = data.settings?.sessionTimeoutMs || SESSION_TIMEOUT_MS;
  const current = data.activeSessionId ? getSessionById(data, data.activeSessionId) : null;
  const hasExpired =
    !data.lastActivityAt || timestamp - data.lastActivityAt > timeoutMs || !current;

  if (hasExpired) {
    const newSession = {
      id: makeId("session"),
      startedAt: timestamp,
      endedAt: timestamp,
      customName: "",
      isFavorite: false,
      captureIds: [],
      visitIds: []
    };
    data.sessions.push(newSession);
    data.activeSessionId = newSession.id;
    return newSession;
  }

  current.endedAt = Math.max(current.endedAt, timestamp);
  return current;
}

async function recordPageVisit(tab, source = "navigation") {
  if (!tab || !isTrackableUrl(tab.url)) {
    return;
  }

  const now = Date.now();
  const data = await getData();
  const session = ensureActiveSession(data, now);
  if (!session) {
    return;
  }
  const lastVisit = getLastVisitForSession(data, session);

  if (
    lastVisit &&
    lastVisit.url === tab.url &&
    now - lastVisit.visitedAt < DUPLICATE_VISIT_WINDOW_MS
  ) {
    data.lastActivityAt = now;
    await saveData(data);
    return;
  }

  upsertSessionVisit(data, session, {
    pageTitle: tab.title || "Untitled page",
    url: tab.url,
    visitedAt: now,
    source
  });
  session.endedAt = now;
  data.lastActivityAt = now;
  await saveData(data);
}

async function addCapture({ type, content, pageTitle, url, timestamp }) {
  if (!content || !url || !isTrackableUrl(url)) {
    throw new Error("Missing required capture fields.");
  }

  const data = await getData();
  const eventTime = timestamp || Date.now();
  const session = ensureActiveSession(data, eventTime);
  if (!session) {
    throw new Error("Recording is currently paused.");
  }
  const lastVisit = getLastVisitForSession(data, session);

  if (!lastVisit || lastVisit.url !== url) {
    upsertSessionVisit(data, session, {
      pageTitle: pageTitle || "Untitled page",
      url,
      visitedAt: eventTime,
      source: "capture"
    });
  }

  const capture = {
    id: makeId("capture"),
    sessionId: session.id,
    type,
    content,
    pageTitle: pageTitle || "Untitled page",
    url,
    timestamp: eventTime
  };

  data.captures.push(capture);
  session.captureIds.push(capture.id);
  session.endedAt = Math.max(session.endedAt, eventTime);
  data.lastActivityAt = eventTime;
  await saveData(data);
  return capture;
}

function getSessionDetails(data, sessionId) {
  const session = getSessionById(data, sessionId);
  if (!session) {
    return null;
  }
  const captures = data.captures
    .filter((capture) => capture.sessionId === session.id)
    .sort((a, b) => a.timestamp - b.timestamp);
  const visits = data.pageVisits
    .filter((visit) => visit.sessionId === session.id)
    .sort((a, b) => a.visitedAt - b.visitedAt);
  const groups = data.groups
    .filter((group) => group.sessionId === session.id)
    .sort((a, b) => a.createdAt - b.createdAt);

  return { session, captures, visits, groups };
}

async function getLatestSessionPayload() {
  let data = await getData();
  if (!data.sessions.length) {
    const cache = await getHistoryCache();
    if (cache?.sessions?.length) {
      data = restoreDataFromHistoryCache(cache);
    }
  }
  if (!data.sessions.length) {
    return { totalSessions: 0, latest: null };
  }
  const latest = [...data.sessions].sort((a, b) => b.endedAt - a.endedAt)[0];
  return {
    totalSessions: data.sessions.length,
    latest: getSessionDetails(data, latest.id)
  };
}

async function getAllSessionsPayload() {
  let data = await getData();
  if (!data.sessions.length) {
    const cache = await getHistoryCache();
    if (cache?.sessions?.length) {
      data = restoreDataFromHistoryCache(cache);
    }
  }
  const sessions = [...data.sessions].sort((a, b) => b.endedAt - a.endedAt);
  return {
    totalSessions: sessions.length,
    sessions: sessions.map((session) => getSessionDetails(data, session.id))
  };
}

async function deleteSession(sessionId) {
  const data = await getData();
  data.sessions = data.sessions.filter((session) => session.id !== sessionId);
  data.captures = data.captures.filter((capture) => capture.sessionId !== sessionId);
  data.pageVisits = data.pageVisits.filter((visit) => visit.sessionId !== sessionId);
  data.groups = data.groups.filter((group) => group.sessionId !== sessionId);
  if (data.activeSessionId === sessionId) {
    data.activeSessionId = null;
  }
  await saveData(data);
}

async function createCaptureGroup({ sessionId, name, captureIds }) {
  const safeName = (name || "").trim();
  if (!safeName) {
    throw new Error("Group name is required.");
  }
  if (!sessionId) {
    throw new Error("Session is required.");
  }

  const data = await getData();
  const session = getSessionById(data, sessionId);
  if (!session) {
    throw new Error("Session not found.");
  }

  const uniqueCaptureIds = [...new Set((captureIds || []).filter(Boolean))];
  const validCaptureIds = uniqueCaptureIds.filter((captureId) =>
    data.captures.some((capture) => capture.id === captureId && capture.sessionId === sessionId)
  );

  if (!validCaptureIds.length) {
    throw new Error("Select at least one capture to group.");
  }

  const group = {
    id: makeId("group"),
    sessionId,
    name: safeName,
    captureIds: validCaptureIds,
    createdAt: Date.now()
  };
  data.groups.push(group);
  await saveData(data);
  return group;
}

async function renameSession(sessionId, customName) {
  if (!sessionId) {
    throw new Error("Session is required.");
  }
  const safeName = (customName || "").trim();
  const data = await getData();
  const session = getSessionById(data, sessionId);
  if (!session) {
    throw new Error("Session not found.");
  }
  session.customName = safeName;
  await saveData(data);
  return session;
}

async function toggleSessionFavorite(sessionId) {
  if (!sessionId) {
    throw new Error("Session is required.");
  }
  const data = await getData();
  const session = getSessionById(data, sessionId);
  if (!session) {
    throw new Error("Session not found.");
  }
  session.isFavorite = !Boolean(session.isFavorite);
  await saveData(data);
  return session;
}

async function loadSessionSites(sessionId) {
  if (!sessionId) {
    throw new Error("Session is required.");
  }
  const data = await getData();
  const session = getSessionById(data, sessionId);
  if (!session) {
    throw new Error("Session not found.");
  }

  const orderedUrls = session.visitIds
    .map((visitId) => data.pageVisits.find((visit) => visit.id === visitId))
    .filter(Boolean)
    .map((visit) => visit.url)
    .filter(isOpenableWebUrl)
    .filter((url, index, list) => list.indexOf(url) === index);

  if (!orderedUrls.length) {
    throw new Error("No openable URLs found for this session.");
  }

  await chrome.windows.create({ url: orderedUrls });
  return { count: orderedUrls.length };
}

async function startNewSession() {
  const data = await getData();
  const now = Date.now();
  const currentSession = data.activeSessionId ? getSessionById(data, data.activeSessionId) : null;
  if (currentSession) {
    currentSession.endedAt = Math.max(currentSession.endedAt, now);
  }

  const newSession = {
    id: makeId("session"),
    startedAt: now,
    endedAt: now,
    customName: "",
    isFavorite: false,
    captureIds: [],
    visitIds: []
  };
  data.sessions.push(newSession);
  data.activeSessionId = newSession.id;
  data.lastActivityAt = now;
  data.settings.isRecordingEnabled = true;
  await saveData(data);
  return getSessionDetails(data, newSession.id);
}

async function getRecordingStatePayload() {
  const data = await getData();
  return {
    isRecordingEnabled: Boolean(data.settings?.isRecordingEnabled)
  };
}

async function setRecordingState(isEnabled) {
  const data = await getData();
  const enabled = Boolean(isEnabled);
  const now = Date.now();

  if (!enabled) {
    const currentSession = data.activeSessionId ? getSessionById(data, data.activeSessionId) : null;
    if (currentSession) {
      currentSession.endedAt = Math.max(currentSession.endedAt, now);
    }
    // Keep activeSessionId so resume can continue reliably.
    data.settings.isRecordingEnabled = false;
    await saveData(data);
    return getRecordingStatePayload();
  }

  data.settings.isRecordingEnabled = true;
  const currentSession = data.activeSessionId ? getSessionById(data, data.activeSessionId) : null;
  if (!currentSession) {
    const newSession = {
      id: makeId("session"),
      startedAt: now,
      endedAt: now,
      customName: "",
      isFavorite: false,
      captureIds: [],
      visitIds: []
    };
    data.sessions.push(newSession);
    data.activeSessionId = newSession.id;
  } else {
    currentSession.endedAt = Math.max(currentSession.endedAt, now);
  }
  data.lastActivityAt = now;
  await saveData(data);
  return getRecordingStatePayload();
}

async function requestRegionSelectionInTab(tabId) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () =>
      new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.style.position = "fixed";
        overlay.style.inset = "0";
        overlay.style.zIndex = "2147483647";
        overlay.style.cursor = "crosshair";
        overlay.style.background = "rgba(15, 23, 42, 0.12)";
        overlay.style.userSelect = "none";

        const selection = document.createElement("div");
        selection.style.position = "fixed";
        selection.style.border = "2px solid #2563eb";
        selection.style.background = "rgba(37, 99, 235, 0.15)";
        selection.style.pointerEvents = "none";
        selection.style.display = "none";
        overlay.append(selection);

        const hint = document.createElement("div");
        hint.textContent = "Drag to select area • Esc to cancel";
        hint.style.position = "fixed";
        hint.style.top = "10px";
        hint.style.left = "50%";
        hint.style.transform = "translateX(-50%)";
        hint.style.padding = "6px 10px";
        hint.style.background = "#111827";
        hint.style.color = "#fff";
        hint.style.borderRadius = "999px";
        hint.style.fontSize = "12px";
        hint.style.fontFamily = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
        overlay.append(hint);

        document.documentElement.append(overlay);

        let startX = 0;
        let startY = 0;
        let dragging = false;

        const cleanup = (payload) => {
          window.removeEventListener("keydown", onKeyDown, true);
          overlay.removeEventListener("mousedown", onMouseDown, true);
          overlay.removeEventListener("mousemove", onMouseMove, true);
          overlay.removeEventListener("mouseup", onMouseUp, true);
          overlay.remove();
          resolve(payload);
        };

        const onKeyDown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cleanup(null);
          }
        };

        const onMouseDown = (event) => {
          event.preventDefault();
          dragging = true;
          startX = event.clientX;
          startY = event.clientY;
          selection.style.display = "block";
          selection.style.left = `${startX}px`;
          selection.style.top = `${startY}px`;
          selection.style.width = "0px";
          selection.style.height = "0px";
        };

        const onMouseMove = (event) => {
          if (!dragging) {
            return;
          }
          const x = Math.min(startX, event.clientX);
          const y = Math.min(startY, event.clientY);
          const width = Math.abs(event.clientX - startX);
          const height = Math.abs(event.clientY - startY);
          selection.style.left = `${x}px`;
          selection.style.top = `${y}px`;
          selection.style.width = `${width}px`;
          selection.style.height = `${height}px`;
        };

        const onMouseUp = (event) => {
          if (!dragging) {
            return;
          }
          dragging = false;
          const x = Math.min(startX, event.clientX);
          const y = Math.min(startY, event.clientY);
          const width = Math.abs(event.clientX - startX);
          const height = Math.abs(event.clientY - startY);
          if (width < 8 || height < 8) {
            cleanup(null);
            return;
          }
          cleanup({
            x,
            y,
            width,
            height,
            devicePixelRatio: window.devicePixelRatio || 1
          });
        };

        window.addEventListener("keydown", onKeyDown, true);
        overlay.addEventListener("mousedown", onMouseDown, true);
        overlay.addEventListener("mousemove", onMouseMove, true);
        overlay.addEventListener("mouseup", onMouseUp, true);
      })
  });
  return result || null;
}

async function cropRegionInTab(tabId, screenshotDataUrl, rect) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [screenshotDataUrl, rect],
    func: (imageDataUrl, region) =>
      new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const dpr = region.devicePixelRatio || 1;
          const sx = Math.max(0, Math.round(region.x * dpr));
          const sy = Math.max(0, Math.round(region.y * dpr));
          const sw = Math.max(1, Math.round(region.width * dpr));
          const sh = Math.max(1, Math.round(region.height * dpr));
          const canvas = document.createElement("canvas");
          canvas.width = sw;
          canvas.height = sh;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
          resolve(canvas.toDataURL("image/png"));
        };
        img.onerror = () => reject(new Error("Failed to crop selected region."));
        img.src = imageDataUrl;
      })
  });
  return result || null;
}

async function getNormalizationSettingsPayload() {
  const data = await getData();
  return {
    queryInsensitiveDomains: data.settings?.queryInsensitiveDomains || []
  };
}

async function updateNormalizationSettings(queryInsensitiveDomains) {
  const data = await getData();
  const normalized = Array.isArray(queryInsensitiveDomains)
    ? queryInsensitiveDomains.map((domain) => sanitizeDomainRule(domain)).filter(Boolean)
    : [];
  data.settings.queryInsensitiveDomains = [...new Set(normalized)];
  await saveData(data);
  return getNormalizationSettingsPayload();
}

async function createContextMenu() {
  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: "Save selection to TrailNotes",
      contexts: ["selection"]
    });
    chrome.contextMenus.create({
      id: CONTEXT_MENU_IMAGE_ID,
      title: "Save image to TrailNotes",
      contexts: ["image"]
    });
    chrome.contextMenus.create({
      id: CONTEXT_MENU_SNIP_ID,
      title: "Capture selected area with TrailNotes",
      contexts: ["page", "selection", "image"]
    });
  } catch (error) {
    console.error("Failed to initialize context menu:", error);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await createContextMenu();
  await getData();
});

chrome.runtime.onStartup.addListener(async () => {
  await createContextMenu();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info.menuItemId === CONTEXT_MENU_ID) {
      const selectedText = (info.selectionText || "").trim();
      if (!selectedText || !tab?.url) {
        return;
      }
      await addCapture({
        type: "text",
        content: selectedText,
        pageTitle: tab.title || "Untitled page",
        url: tab.url,
        timestamp: Date.now()
      });
      return;
    }

    if (info.menuItemId === CONTEXT_MENU_IMAGE_ID) {
      const imageUrl = (info.srcUrl || "").trim();
      if (!imageUrl || !tab?.url) {
        return;
      }
      await addCapture({
        type: "image",
        content: imageUrl,
        pageTitle: tab.title || "Untitled page",
        url: tab.url,
        timestamp: Date.now()
      });
      return;
    }

    if (info.menuItemId === CONTEXT_MENU_SNIP_ID) {
      if (!tab?.id || !tab?.windowId || !tab?.url) {
        return;
      }
      const rect = await requestRegionSelectionInTab(tab.id);
      if (!rect) {
        return;
      }
      const fullScreenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const cropped = await cropRegionInTab(tab.id, fullScreenshot, rect);
      if (!cropped) {
        throw new Error("Unable to capture selected area.");
      }
      await addCapture({
        type: "screenshot",
        content: cropped,
        pageTitle: tab.title || "Untitled page",
        url: tab.url,
        timestamp: Date.now()
      });
    }
  } catch (error) {
    console.error("Context-menu capture failed:", error);
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.url) {
      await recordPageVisit(tab, "activation");
    }
  } catch (error) {
    console.error("Failed to record activated tab visit:", error);
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab?.active) {
    return;
  }
  try {
    await recordPageVisit(tab, "updated");
  } catch (error) {
    console.error("Failed to record updated tab visit:", error);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (!message || typeof message !== "object") {
      sendResponse({ ok: false, error: "Invalid message." });
      return;
    }

    if (message.type === "capture-selection") {
      const text = (message.text || "").trim();
      if (!text) {
        sendResponse({ ok: false, error: "No text selected." });
        return;
      }

      const capture = await addCapture({
        type: "text",
        content: text,
        pageTitle: message.pageTitle || sender.tab?.title || "Untitled page",
        url: message.url || sender.tab?.url,
        timestamp: Date.now()
      });
      sendResponse({ ok: true, capture });
      return;
    }

    if (message.type === "capture-screenshot") {
      const windowId = message.windowId || sender.tab?.windowId;
      const imageDataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      const capture = await addCapture({
        type: "screenshot",
        content: imageDataUrl,
        pageTitle: message.pageTitle || sender.tab?.title || "Untitled page",
        url: message.url || sender.tab?.url,
        timestamp: Date.now()
      });
      sendResponse({ ok: true, capture });
      return;
    }

    if (message.type === "get-visible-screenshot") {
      const windowId = message.windowId || sender.tab?.windowId;
      const imageDataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
      sendResponse({ ok: true, imageDataUrl });
      return;
    }

    if (message.type === "save-region-capture") {
      const capture = await addCapture({
        type: "screenshot",
        content: message.imageDataUrl,
        pageTitle: message.pageTitle || sender.tab?.title || "Untitled page",
        url: message.url || sender.tab?.url,
        timestamp: Date.now()
      });
      sendResponse({ ok: true, capture });
      return;
    }

    if (message.type === "get-latest-session") {
      const payload = await getLatestSessionPayload();
      sendResponse({ ok: true, ...payload });
      return;
    }

    if (message.type === "get-all-sessions") {
      const payload = await getAllSessionsPayload();
      sendResponse({ ok: true, ...payload });
      return;
    }

    if (message.type === "delete-session") {
      await deleteSession(message.sessionId);
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "create-capture-group") {
      const group = await createCaptureGroup({
        sessionId: message.sessionId,
        name: message.name,
        captureIds: message.captureIds
      });
      sendResponse({ ok: true, group });
      return;
    }

    if (message.type === "rename-session") {
      const session = await renameSession(message.sessionId, message.customName);
      sendResponse({ ok: true, session });
      return;
    }

    if (message.type === "toggle-session-favorite") {
      const session = await toggleSessionFavorite(message.sessionId);
      sendResponse({ ok: true, session });
      return;
    }

    if (message.type === "load-session-sites") {
      const result = await loadSessionSites(message.sessionId);
      sendResponse({ ok: true, ...result });
      return;
    }

    if (message.type === "start-new-session") {
      const sessionDetails = await startNewSession();
      sendResponse({ ok: true, sessionDetails });
      return;
    }

    if (message.type === "get-normalization-settings") {
      const payload = await getNormalizationSettingsPayload();
      sendResponse({ ok: true, ...payload });
      return;
    }

    if (message.type === "get-recording-state") {
      const payload = await getRecordingStatePayload();
      sendResponse({ ok: true, ...payload });
      return;
    }

    if (message.type === "set-recording-state") {
      const payload = await setRecordingState(message.isRecordingEnabled);
      sendResponse({ ok: true, ...payload });
      return;
    }

    if (message.type === "update-normalization-settings") {
      const payload = await updateNormalizationSettings(message.queryInsensitiveDomains);
      sendResponse({ ok: true, ...payload });
      return;
    }

    sendResponse({ ok: false, error: "Unknown message type." });
  })().catch((error) => {
    console.error("Message handling failed:", error);
    sendResponse({
      ok: false,
      error: error?.message || "Unexpected error."
    });
  });

  return true;
});
