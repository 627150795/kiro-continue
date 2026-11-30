"use strict";

globalThis.KiroDiagnostics = (() => {
  const key = "rateDiagnostics";
  const activePrefix = "kiro-continue:turn:";
  const cooldownKey = "kiro-continue:shared-until";
  const retryLock = "kiro-continue:shared-retry";
  const gapKey = "kiro-continue:last-send";
  const limit = 200;

  function begin(text, source, model, effort, attachment) {
    const sentAt = Date.now();
    const previous = Number(localStorage.getItem(gapKey));
    localStorage.setItem(gapKey, String(sentAt));
    const row = {
      sentAt, source, model: model || null, effort: effort || null, length: [...text].length,
      link: /https?:\/\//i.test(text), attachment,
      resume: source === "auto" || /^(?:继续|接着|continue|lanjut(?:kan)?)[。.!！]?$/i.test(text),
      gapMs: previous > 0 && sentAt >= previous ? sentAt - previous : null,
    };
    let release;
    let completed = false;
    const measure = navigator.locks.query().then(({ held }) => ({
      concurrent: held.filter(lock => lock.name.startsWith(activePrefix)).length,
    })).catch(() => ({ concurrent: null }));
    void navigator.locks.request(activePrefix + crypto.randomUUID(), () => {
      if (!completed) return new Promise(resolve => { release = resolve; });
    }).catch(() => {});
    return (outcome, phase = null) => {
      if (completed) return;
      completed = true;
      release?.();
      const elapsedMs = Math.max(0, Date.now() - sentAt);
      void measure.then(metadata => navigator.locks.request("kiro-continue:diagnostics", async () => {
        const saved = await chrome.storage.local.get({ [key]: [] });
        const rows = [...saved[key], { ...row, ...metadata, outcome, phase, elapsedMs }];
        await chrome.storage.local.set({ [key]: rows.slice(-limit) });
      })).catch(() => {});
    };
  }

  function sharedWait() {
    return Math.max(0, Number(localStorage.getItem(cooldownKey)) - Date.now());
  }

  function extendCooldown(delay) {
    const until = Date.now() + delay;
    if (until > Number(localStorage.getItem(cooldownKey))) {
      localStorage.setItem(cooldownKey, String(until));
    }
  }

  function deferShared(path, errorKey, delay) {
    const until = Date.now() + delay;
    return navigator.locks.request(retryLock, () => {
      const key = "kiro-continue:last-rate:" + path;
      const saved = localStorage.getItem(key);
      const prefix = errorKey + ":";
      if (saved?.startsWith(prefix) && Number(saved.slice(prefix.length)) >= delay) return;
      localStorage.setItem(key, prefix + delay);
      if (until > Number(localStorage.getItem(cooldownKey))) {
        localStorage.setItem(cooldownKey, String(until));
      }
    });
  }

  const turnRunning = async () => (await navigator.locks.query()).held.some(
    lock => lock.name.startsWith(activePrefix),
  );

  return { key, begin, sharedWait, deferShared, extendCooldown, turnRunning, retryLock };
})();
