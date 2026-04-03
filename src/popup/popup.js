const captureSelectionBtn = document.getElementById("captureSelectionBtn");
const captureScreenshotBtn = document.getElementById("captureScreenshotBtn");
const captureRegionBtn = document.getElementById("captureRegionBtn");
const statusText = document.getElementById("statusText");
const sessionCount = document.getElementById("sessionCount");
const captureCount = document.getElementById("captureCount");
const recentList = document.getElementById("recentList");

function setStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.style.color = isError ? "#b91c1c" : "#6b7280";
}

function truncate(text, max = 110) {
  if (!text) {
    return "";
  }
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function extractHostname(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url || "unknown";
  }
}

function createSourceLink(url) {
  if (!url || (!url.startsWith("https://") && !url.startsWith("http://"))) {
    const span = document.createElement("span");
    span.className = "source-tag";
    span.textContent = extractHostname(url);
    return span;
  }

  const link = document.createElement("a");
  link.className = "source-tag";
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = extractHostname(url);
  return link;
}

function canRenderImage(url) {
  return (
    typeof url === "string" &&
    (url.startsWith("data:image/") || url.startsWith("https://") || url.startsWith("http://"))
  );
}

function getActiveTab() {
  return chrome.tabs.query({ active: true, currentWindow: true }).then((tabs) => tabs[0] || null);
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Unable to load screenshot image."));
    img.src = dataUrl;
  });
}

function cropScreenshot(dataUrl, rect) {
  return loadImage(dataUrl).then((img) => {
    const dpr = rect.devicePixelRatio || 1;
    const sx = Math.max(0, Math.round(rect.x * dpr));
    const sy = Math.max(0, Math.round(rect.y * dpr));
    const sw = Math.max(1, Math.round(rect.width * dpr));
    const sh = Math.max(1, Math.round(rect.height * dpr));

    const canvas = document.createElement("canvas");
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL("image/png");
  });
}

async function requestRegionSelection(tabId) {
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

async function refreshSummary() {
  const response = await chrome.runtime.sendMessage({ type: "get-latest-session" });
  if (!response.ok) {
    throw new Error(response.error || "Unable to fetch session data.");
  }

  sessionCount.textContent = String(response.totalSessions || 0);
  const latest = response.latest;
  const captureTotal = latest?.captures?.length || 0;
  captureCount.textContent = String(captureTotal);

  recentList.innerHTML = "";
  if (!latest || !captureTotal) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No captures yet. Highlight text and save it.";
    recentList.append(empty);
    return;
  }

  const recentCaptures = [...latest.captures].slice(-3).reverse();
  for (const capture of recentCaptures) {
    const item = document.createElement("li");
    item.className = "recent__item";

    const metaRow = document.createElement("div");
    metaRow.className = "recent__meta-row";

    const meta = document.createElement("div");
    meta.className = "recent__meta";
    meta.textContent = `${capture.type} - ${formatTime(capture.timestamp)}`;

    const source = createSourceLink(capture.url);
    metaRow.append(meta, source);

    const content = document.createElement("p");
    content.className = "recent__content";
    content.textContent = capture.type === "screenshot" || capture.type === "image"
      ? `${capture.type === "image" ? "Image" : "Screenshot"} captured on ${capture.pageTitle}`
      : truncate(capture.content);

    item.append(metaRow, content);

    if ((capture.type === "screenshot" || capture.type === "image") && canRenderImage(capture.content)) {
      const preview = document.createElement("img");
      preview.className = "recent__thumb";
      preview.src = capture.content;
      preview.alt = `${capture.type} preview`;
      item.append(preview);
    }
    recentList.append(item);
  }
}

async function captureSelection() {
  const tab = await getActiveTab();
  if (!tab?.id || !tab.url) {
    setStatus("No active page available.", true);
    return;
  }

  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => window.getSelection()?.toString().trim() || ""
  });

  if (!result) {
    setStatus("Select text on the page first.", true);
    return;
  }

  const response = await chrome.runtime.sendMessage({
    type: "capture-selection",
    text: result,
    pageTitle: tab.title || "Untitled page",
    url: tab.url
  });

  if (!response.ok) {
    setStatus(response.error || "Could not save selection.", true);
    return;
  }

  setStatus("Saved selected text to TrailNotes.");
  await refreshSummary();
}

async function captureScreenshot() {
  const tab = await getActiveTab();
  if (!tab?.windowId || !tab.url) {
    setStatus("No active page available.", true);
    return;
  }

  const response = await chrome.runtime.sendMessage({
    type: "capture-screenshot",
    pageTitle: tab.title || "Untitled page",
    url: tab.url,
    windowId: tab.windowId
  });

  if (!response.ok) {
    setStatus(response.error || "Could not save screenshot.", true);
    return;
  }

  setStatus("Saved screenshot to TrailNotes.");
  await refreshSummary();
}

async function captureSelectedArea() {
  const tab = await getActiveTab();
  if (!tab?.id || !tab?.windowId || !tab.url) {
    setStatus("No active page available.", true);
    return;
  }

  setStatus("Draw a box on the page to capture.");

  const rect = await requestRegionSelection(tab.id);
  if (!rect) {
    return;
  }

  const screenshotResponse = await chrome.runtime.sendMessage({
    type: "get-visible-screenshot",
    windowId: tab.windowId
  });
  if (!screenshotResponse.ok || !screenshotResponse.imageDataUrl) {
    throw new Error(screenshotResponse.error || "Unable to capture screen.");
  }

  const croppedDataUrl = await cropScreenshot(screenshotResponse.imageDataUrl, rect);
  const saveResponse = await chrome.runtime.sendMessage({
    type: "save-region-capture",
    imageDataUrl: croppedDataUrl,
    pageTitle: tab.title || "Untitled page",
    url: tab.url
  });
  if (!saveResponse.ok) {
    throw new Error(saveResponse.error || "Unable to save selected area.");
  }

  setStatus("Saved selected area to TrailNotes.");
  await refreshSummary();
}

async function withButtonLock(action) {
  captureSelectionBtn.disabled = true;
  captureScreenshotBtn.disabled = true;
  captureRegionBtn.disabled = true;
  try {
    await action();
  } catch (error) {
    setStatus(error?.message || "Unexpected error.", true);
  } finally {
    captureSelectionBtn.disabled = false;
    captureScreenshotBtn.disabled = false;
    captureRegionBtn.disabled = false;
  }
}

captureSelectionBtn.addEventListener("click", () => withButtonLock(captureSelection));
captureScreenshotBtn.addEventListener("click", () => withButtonLock(captureScreenshot));
captureRegionBtn.addEventListener("click", () => withButtonLock(captureSelectedArea));

refreshSummary().catch((error) => {
  setStatus(error?.message || "Unable to load summary.", true);
});
