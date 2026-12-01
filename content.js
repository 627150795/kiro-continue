"use strict";

const { defaults, efforts, chooseModel, chooseEffort, failure, retryDelay, retryLimitReached, rateTrend, adaptiveRetryDelay } = KiroContinue;
const diagnostics = KiroDiagnostics;
const COMPOSER = "textarea[data-chat-composer]";
const SEND = 'button[aria-label="Send message"]';
const MODEL = 'button[aria-label^="Model:"]';
const SLIDER = '[role="slider"][aria-label="Effort level"]';
const LOG = '[data-testid="agent-conversation-scroll-area"] [role="log"][aria-label="Chat messages"]';
const BUBBLE = '[data-testid="user-message-bubble"]';
const SESSION = /^\/session\/[^/]+\/?$/;
const PAUSE_PREFIX = "kiro-continue:paused:";
const normalise = text => text.trim().replace(/\s+/g, " ");
const isVisible = element => Boolean(element?.isConnected && element.getClientRects().length);
const editor = () => document.querySelector(COMPOSER);
const modelButton = () => document.querySelector(MODEL);
const currentModel = () => modelButton()?.getAttribute("aria-label").slice("Model: ".length);
const setDraft = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;

let settings = { ...defaults, enabled: false };
let recentResults = [];
let watched;
let scanTimer;
let notice;
let noticeTimer;
let sessionAction;
let skippedError;
let shownEffort;

function visibleEffort(model) {
  const value = document.querySelector(SLIDER)?.getAttribute("aria-valuenow");
  if (value !== null && value !== undefined && efforts[Number(value)]) {
    shownEffort = { model, effort: efforts[Number(value)] };
  }
  return shownEffort?.model === model ? shownEffort.effort : null;
}

function createSessionAction() {
  const bar = document.createElement("div");
  bar.className = "kiro-continue-control";

  const status = document.createElement("div");
  const heading = document.createElement("strong");
  const detail = document.createElement("span");
  detail.className = "kiro-continue-detail";
  status.append(heading, detail);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "kiro-continue-toggle";
  button.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const turn = timeline();
    if (watched) {
      if (turn.rateKey) localStorage.setItem(PAUSE_PREFIX + location.pathname, turn.rateKey);
      stop(watched, "本次自动续跑已暂停。");
    } else {
      localStorage.removeItem(PAUSE_PREFIX + location.pathname);
      skippedError = undefined;
      adoptCurrentError(turn);
    }
    updateSessionAction();
  });

  const icon = document.createElement("span");
  icon.className = "kiro-continue-icon";
  icon.setAttribute("aria-hidden", "true");
  const caption = document.createElement("span");
  caption.className = "kiro-continue-caption";
  button.append(icon, caption);
  bar.append(status, button);
  return { bar, heading, detail, button, caption };
}

function show(text) {
  if (!notice?.isConnected) {
    notice = document.createElement("div");
    notice.setAttribute("role", "status");
    Object.assign(notice.style, {
      position: "fixed", right: "18px", bottom: "18px", zIndex: "2147483647",
      maxWidth: "330px", padding: "9px 12px", borderRadius: "7px",
      background: "#251d3a", color: "white", font: "13px/1.5 system-ui, sans-serif",
      boxShadow: "0 2px 12px #0003", pointerEvents: "none",
    });
    document.body.append(notice);
  }
  notice.textContent = "Kiro 续跑 · " + text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.remove(), 9000);
}

function timeline() {
  const log = document.querySelector(LOG);
  const bubbles = [...(log?.querySelectorAll(BUBBLE) ?? [])];
  const latest = bubbles.at(-1);
  const after = node => latest && Boolean(latest.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
  const assistantRow = [...(log?.querySelectorAll('[class*="_assistantMessageWrapper_"]') ?? [])].filter(after).at(-1);
  const alerts = [...((assistantRow ?? log)?.querySelectorAll('[role="alert"]') ?? [])].filter(alert =>
    after(alert) && isVisible(alert)
  );
  const lastAlert = alerts.at(-1);
  const lastError = failure(lastAlert?.innerText ?? "");
  const requestId = lastAlert?.innerText.match(/Request ID:\s*([\w-]+)/i)?.[1];
  return {
    latest,
    count: bubbles.length,
    key: latest?.closest("[data-history-scroll-anchor-id]")?.getAttribute("data-history-scroll-anchor-id"),
    text: normalise(latest?.innerText ?? ""),
    errors: alerts.map(alert => failure(alert.innerText)).filter(Boolean),
    lastAlert,
    lastError,
    progressed: Boolean(assistantRow?.querySelector('button[aria-expanded], [class*="_markdown"]')),
    rateKey: lastError?.kind === "rate" ? (requestId ?? String(bubbles.length)) : undefined,
    finished: [...(assistantRow?.querySelectorAll('[class*="_turnUsageText_"]') ?? [])].some(
      node => /^(?:Elapsed Time|耗时)\s*[:：]/i.test(node.innerText),
    ),
  };
}

function stop(attempt, text) {
  if (watched !== attempt) return;
  clearTimeout(attempt.acceptTimer);
  clearTimeout(attempt.retryTimer);
  attempt.finishDiagnostic?.("unconfirmed");
  attempt.releaseLock?.();
  if (attempt.rateKey) skippedError = { path: attempt.path, key: attempt.rateKey };
  watched = undefined;
  if (text) show(text);
  scheduleScan();
}

function claimSession(attempt) {
  navigator.locks.request("kiro-continue:" + attempt.path, { ifAvailable: true }, lock => {
    if (watched !== attempt) return;
    if (!lock) return stop(attempt, "另一个标签页正在跟进此会话。");
    return new Promise(resolve => {
      attempt.releaseLock = resolve;
      scheduleScan();
    });
  }).catch(() => stop(attempt, "无法确认此会话只有一个续跑标签页。"));
}

function adoptCurrentError(turn) {
  const path = location.pathname;
  const input = editor();
  if (!settings.enabled || watched || !SESSION.test(path) || !turn.latest ||
      !isVisible(input) || input.disabled || input.readOnly || input.value.trim() ||
      !turn.rateKey || turn.errors.some(error => error.kind === "quota") ||
      localStorage.getItem(PAUSE_PREFIX + path) === turn.rateKey ||
      (skippedError?.path === path && skippedError.key === turn.rateKey)) return;
  const attempt = { path, draft: turn.text, count: turn.count, phase: "watching", sentCount: 0, rateKey: turn.rateKey };
  watched = attempt;
  claimSession(attempt);
}

function updateSessionAction() {
  const turn = settings.enabled && SESSION.test(location.pathname) ? timeline() : null;
  const rate = turn?.rateKey && !turn.errors.some(error => error.kind === "quota");
  if (!rate || (!watched && editor()?.value.trim())) {
    sessionAction?.bar.remove();
    return;
  }
  sessionAction ??= createSessionAction();
  const { bar, heading, detail, button, caption } = sessionAction;
  const playing = Boolean(watched);
  const state = playing ? "playing" : "ready";
  const description = playing
    ? "冷却后自动发送续跑消息"
    : "点播放，开始等待冷却";
  if (bar.dataset.state !== state) {
    const label = playing ? "暂停本次续跑" : "接续这次限流";
    bar.dataset.state = state;
    heading.textContent = playing ? "自动续跑中" : "等待接续";
    detail.textContent = description;
    caption.textContent = playing ? "暂停" : "续跑";
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  if (turn.lastAlert.nextElementSibling !== bar) turn.lastAlert.after(bar);
}

function start() {
  const path = location.pathname;
  const draft = editor()?.value.trim();
  if (!settings.enabled || !draft || (path !== "/home" && !SESSION.test(path))) return;
  if (watched) stop(watched);
  const shared = diagnostics.sharedWait();
  if (shared) show("共享冷却还剩约 " + Math.ceil(shared / 1000) + " 秒。");
  const previous = timeline();
  const model = currentModel();
  const attachments = editor().closest('[class*="_composer"], form')?.querySelector('[class*="attachmentChip"], [data-testid*="attachment-chip"]');
  const attempt = { startPath: path, draft: normalise(draft), previous, phase: "submit", sentCount: 0,
    finishDiagnostic: diagnostics.begin(draft, "manual", model, visibleEffort(model), attachments ? true : null),
  };
  watched = attempt;
  attempt.acceptTimer = setTimeout(() => {
    if (watched === attempt && attempt.phase === "submit") {
      const retained = normalise(editor()?.value ?? "") === attempt.draft;
      stop(attempt, retained ? "原任务未进入会话，原文仍在输入框。" : "未确认原任务进入会话，请检查发送结果。");
    }
  }, 30_000);
  scheduleScan();
}

function sameTurn(attempt, turn) {
  return location.pathname === attempt.path && turn.count === attempt.count && turn.text === attempt.draft;
}

function inspect() {
  const attempt = watched;
  if (!attempt || !settings.enabled) return;
  const path = location.pathname;
  const turn = timeline();
  if (attempt.phase === "submit") {
    if (path !== attempt.startPath && (attempt.startPath !== "/home" || !SESSION.test(path))) {
      stop(attempt);
      return;
    }
    const previous = attempt.previous;
    const newBubble = path !== attempt.startPath || turn.count > previous.count ||
      Boolean(turn.key && turn.key !== previous.key);
    if (!SESSION.test(path) || !newBubble || turn.text !== attempt.draft) return;
    clearTimeout(attempt.acceptTimer);
    Object.assign(attempt, { path, count: turn.count, phase: "watching" });
    delete attempt.previous;
    claimSession(attempt);
    return;
  }
  if (attempt.phase === "sent") {
    if (path !== attempt.path) return stop(attempt);
    if (turn.count > attempt.count && turn.text === normalise(attempt.retryMessage)) {
      clearTimeout(attempt.acceptTimer);
      show("已提交第 " + attempt.sentCount + " 次续跑消息" + (attempt.usedModel ? " · " + attempt.usedModel : "") +
        (attempt.usedEffort ? " · " + attempt.usedEffort : ""));
      Object.assign(attempt, { draft: turn.text, count: turn.count, phase: "watching", draftEdited: false, rateKey: undefined });
    } else if (turn.count > attempt.count) {
      return stop(attempt);
    } else {
      return;
    }
  }
  if (!sameTurn(attempt, turn)) return stop(attempt);
  if (!attempt.releaseLock) return;
  if (turn.errors.some(error => error.kind === "quota")) {
    attempt.finishDiagnostic?.("quota");
    return stop(attempt, "Kiro 提示额度或用量限制，请检查账号。");
  }
  const rate = turn.lastError;
  if (rate?.kind !== "rate") {
    if (turn.lastAlert || turn.finished) {
      attempt.finishDiagnostic?.(turn.lastAlert ? "other" : "ok");
      return stop(attempt, attempt.sentCount ? (turn.lastAlert ? "Kiro 返回其他错误，续跑已停止。" : "Kiro 本轮已正常结束，续跑已停止。") : "");
    }
    return;
  }
  if (!["watching", "cooldown"].includes(attempt.phase)) return;
  const freshError = attempt.phase !== "cooldown" || attempt.rateKey !== turn.rateKey;
  if (freshError) {
    attempt.finishDiagnostic?.("rate", turn.progressed ? "activity" : "no-visible-activity");
  }
  attempt.rateKey = turn.rateKey;
  if (retryLimitReached(attempt.sentCount, settings.maxRetries)) {
    localStorage.setItem(PAUSE_PREFIX + path, turn.rateKey);
    return stop(attempt, "已达到自动续跑上限，请检查任务后手动继续。");
  }
  const baseDelay = retryDelay(rate.delay, attempt.sentCount);
  // Extend a pending retry only if Kiro raises its minimum wait.
  if (!freshError && baseDelay <= attempt.delay) return;
  const delay = settings.adaptiveCooldown
    ? adaptiveRetryDelay(baseDelay, rateTrend(recentResults), rateTrend(recentResults, currentModel()))
    : baseDelay;
  attempt.phase = "cooldown";
  attempt.delay = delay;
  clearTimeout(attempt.retryTimer);
  if (delay > 2_147_483_647) return stop(attempt, "Kiro 要求稍后重试，请手动处理。");
  void diagnostics.deferShared(attempt.path, turn.rateKey, delay).catch(() => {});
  show("检测到临时限流，等待 " + Math.ceil(delay / 1000) + " 秒后发送续跑消息。");
  const retryAt = attempt.retryAt = Date.now() + delay;
  attempt.retryTimer = setTimeout(() => queueRetry(attempt, retryAt), delay);
}

function queueRetry(attempt, retryAt) {
  void navigator.locks.request(diagnostics.retryLock, async () => {
    const stillQueued = () => watched === attempt && attempt.phase === "cooldown" && attempt.retryAt === retryAt;
    if (!stillQueued()) return;
    const active = await diagnostics.turnRunning();
    if (!stillQueued()) return;
    const shared = diagnostics.sharedWait();
    if (shared || active) {
      const waiting = Math.max(shared, active ? 5000 : 0);
      // Spread out lock checks when several tabs are waiting on the same cooldown.
      const stagger = shared ? Math.floor(Math.random() * 3001) : 0;
      attempt.retryTimer = setTimeout(() => queueRetry(attempt, retryAt), waiting + stagger);
      return;
    }
    await resume(attempt);
  }).catch(() => stop(attempt, "无法排定自动续跑。"));
}

function scheduleScan() {
  if ((!watched && !SESSION.test(location.pathname) && !sessionAction?.bar.isConnected) || scanTimer !== undefined) return;
  scanTimer = setTimeout(() => {
    scanTimer = undefined;
    const model = currentModel();
    if (shownEffort && shownEffort.model !== model) shownEffort = undefined;
    visibleEffort(model);
    inspect();
    if (!watched && settings.enabled && SESSION.test(location.pathname)) adoptCurrentError(timeline());
    updateSessionAction();
  }, 60);
}

function safeToResume(attempt, expectedDraft = "") {
  const turn = timeline();
  const input = editor();
  return settings.enabled && attempt === watched && sameTurn(attempt, turn) &&
    turn.rateKey && turn.rateKey === attempt.rateKey && turn.lastError.delay <= attempt.delay &&
    localStorage.getItem(PAUSE_PREFIX + attempt.path) !== turn.rateKey &&
    !turn.errors.some(error => error.kind === "quota") &&
    isVisible(input) && !input.disabled && !input.readOnly && input.value.trim() === expectedDraft;
}

async function waitFor(check, timeout = 1600) {
  const end = performance.now() + timeout;
  do {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 35));
  } while (performance.now() < end);
  return null;
}

async function prepareModel(attempt, selected) {
  const configured = selected && (settings.efforts?.[selected]?.length ?? 0);
  if (selected === currentModel() && !configured) return { model: selected };
  let ownsPicker = false;
  const openPicker = async () => {
    const button = modelButton();
    if (!safeToResume(attempt) || !isVisible(button) || button.disabled || button.dataset.open === "true") {
      throw new Error("无法打开模型选择器。");
    }
    button.click();
    ownsPicker = true;
    if (!await waitFor(() => modelButton()?.dataset.open === "true")) throw new Error("模型选择器未打开。");
  };
  try {
    await openPicker();
    if (selected !== currentModel()) {
      const option = [...document.querySelectorAll('button[role="option"]')].find(node =>
        isVisible(node) && !node.disabled && node.getAttribute("aria-disabled") !== "true" &&
        node.querySelector('[class*="_modelName"]')?.textContent.trim() === selected
      );
      if (!option || !safeToResume(attempt)) throw new Error("指定模型当前不可选。");
      option.click();
      if (!await waitFor(() => currentModel() === selected)) throw new Error("指定模型未切换成功。");
    }
    if (!configured) return { model: selected };
    if (modelButton()?.dataset.open !== "true") await openPicker();
    const slider = await waitFor(() => {
      const node = document.querySelector(SLIDER);
      return isVisible(node) ? node : null;
    });
    if (!slider) throw new Error("当前模型的推理档位不可用。");
    const min = Number(slider.getAttribute("aria-valuemin"));
    const max = Number(slider.getAttribute("aria-valuemax"));
    if (min !== 0 || max !== efforts.length - 1) throw new Error("Kiro 的档位范围已变化。");
    const target = chooseEffort(settings, selected, min, max);
    if (target === null) return { model: selected };
    let level = Number(slider.getAttribute("aria-valuenow"));
    while (level !== target) {
      if (!safeToResume(attempt) || currentModel() !== selected || !isVisible(slider) ||
          !Number.isInteger(level) || level < min || level > max) {
        throw new Error("推理档位未切换成功。");
      }
      const step = target > level ? 1 : -1;
      const key = step === 1 ? "ArrowRight" : "ArrowLeft";
      slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      if (!await waitFor(() => Number(slider.getAttribute("aria-valuenow")) === level + step)) {
        throw new Error("推理档位未切换成功。");
      }
      level += step;
    }
    return { model: selected, effort: efforts[target] };
  } finally {
    if (ownsPicker && attempt.path === location.pathname && modelButton()?.dataset.open === "true") {
      modelButton().click();
    }
  }
}

function writeDraft(input, text) {
  setDraft.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function resume(attempt) {
  if (!safeToResume(attempt) || !isVisible(document.querySelector(SEND))) {
    stop(attempt, location.pathname === attempt.path ? "会话或输入框状态已变，请手动续跑。" : "");
    return;
  }
  attempt.phase = "preparing";
  let input;
  let retryMessage;
  try {
    const chosen = chooseModel(settings, currentModel());
    const applied = await prepareModel(attempt, chosen);
    if (!safeToResume(attempt) || (chosen && currentModel() !== chosen)) {
      throw new Error("会话状态已变，请手动续跑。");
    }
    input = editor();
    retryMessage = settings.retryMessage.trim() || defaults.retryMessage;
    writeDraft(input, retryMessage);
    const send = await waitFor(() => {
      const button = document.querySelector(SEND);
      return isVisible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true" ? button : null;
    });
    if (!send || !safeToResume(attempt, retryMessage) || (chosen && currentModel() !== chosen)) {
      throw new Error("未确认发送条件，请手动续跑。");
    }
    Object.assign(attempt, { phase: "sent", retryMessage, usedModel: applied.model, usedEffort: applied.effort });
    attempt.sentCount += 1;
    attempt.finishDiagnostic = diagnostics.begin(retryMessage, "auto", applied.model, applied.effort ?? visibleEffort(applied.model), false);
    diagnostics.extendCooldown(60_000);
    send.click();
    attempt.acceptTimer = setTimeout(() => stop(attempt, "未确认续跑消息进入会话，请检查发送结果。"), 30_000);
    scheduleScan();
  } catch (error) {
    if (attempt.phase === "preparing" && attempt.path === location.pathname &&
        input === editor() && input?.value === retryMessage && !attempt.draftEdited) {
      writeDraft(input, "");
    }
    stop(attempt, error.message);
  }
}

document.addEventListener("click", event => {
  if (event.isTrusted && event.target instanceof Element && event.target.closest(SEND)) start();
}, true);
document.addEventListener("keydown", event => {
  if (event.isTrusted && event.key === "Enter" && !event.shiftKey && !event.altKey &&
      !event.isComposing && !event.repeat && event.target === editor()) start();
}, true);
document.addEventListener("input", event => {
  if (event.isTrusted && event.target === editor()) {
    if (watched) watched.draftEdited = true;
    scheduleScan();
  }
}, true);
new MutationObserver(scheduleScan).observe(document.body, {
  subtree: true, childList: true, characterData: true,
});
window.addEventListener("popstate", scheduleScan);
window.addEventListener("storage", event => {
  if (event.key !== PAUSE_PREFIX + location.pathname) return;
  if (watched && event.newValue && event.newValue === watched.rateKey) stop(watched);
  scheduleScan();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[diagnostics.key]) recentResults = changes[diagnostics.key].newValue ?? [];
  for (const key of Object.keys(defaults)) {
    if (changes[key]) settings[key] = changes[key].newValue ?? defaults[key];
  }
  if (watched && !settings.enabled) stop(watched, "自动续跑已关闭。");
  scheduleScan();
});
chrome.storage.local.get({ ...defaults, [diagnostics.key]: [] }).then(saved => {
  const { [diagnostics.key]: results, ...savedSettings } = saved;
  recentResults = results;
  settings = savedSettings;
  scheduleScan();
}).catch(() => {});
