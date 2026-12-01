"use strict";

const { models, efforts, defaults, rateTrend } = KiroContinue;
const byId = id => document.getElementById(id);
const fields = ["enabled", "mode", "mix", "model", "maxRetries", "adaptiveCooldown"];
const groups = new Map();
const status = byId("status");

async function initialise() {
  const settings = await chrome.storage.local.get(defaults);
  for (const field of fields) {
    if (byId(field).type === "checkbox") byId(field).checked = settings[field];
    else byId(field).value = settings[field];
  }

  for (const model of models) {
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    const choices = document.createElement("div");
    legend.textContent = model + " 推理档位";
    choices.className = "effort-options";
    for (const [index, effort] of efforts.entries()) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = index;
      box.checked = settings.efforts?.[model]?.includes(index) ?? false;
      label.append(box, effort);
      choices.append(label);
    }
    group.append(legend, choices);
    byId("efforts").append(group);
    groups.set(model, group);
  }

  showMode();
  document.querySelector("main").addEventListener("change", save);
  byId("retryMessage").value = settings.retryMessage;
  byId("retryMessage").addEventListener("change", saveMessage);
  byId("save-message").addEventListener("click", async () => {
    if (!await saveMessage()) return;
    const tab = await chrome.tabs?.getCurrent();
    if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
    else window.close();
  });
  for (const button of document.querySelectorAll("[data-message]")) {
    button.addEventListener("click", () => {
      byId("retryMessage").value = button.dataset.message;
      void saveMessage();
    });
  }
  const key = KiroDiagnostics.key;
  function renderDiagnostics(rows) {
    const trend = rateTrend(rows);
    byId("diagnostic-trend").textContent = trend.samples < 3
      ? "最近 30 分钟已确认 " + trend.samples + " 个结果，至少需要 3 个。"
      : "最近 30 分钟已确认 " + trend.samples + " 个结果，连续限流 " + trend.consecutiveRates +
        " 次，限流指数 " + Math.round(trend.score * 100) + " / 100。";
    const summaryFor = input => {
      const finished = input.filter(row => ["ok", "rate", "quota", "other"].includes(row.outcome));
      const rate = finished.filter(row => row.outcome === "rate").length;
      const gaps = finished.map(row => row.gapMs).filter(gap => Number.isFinite(gap) && gap >= 0);
      const averageGap = gaps.length ? Math.round(gaps.reduce((total, gap) => total + gap, 0) / gaps.length / 1000) : null;
      return { total: finished.length, rate, averageGap };
    };
    const format = value => value.averageGap === null
      ? `${value.rate} / ${value.total}`
      : `${value.rate} / ${value.total}，平均间隔 ${value.averageGap} 秒`;
    byId("diagnostic-summary").textContent = "已确认结果中的限流次数｜手动 " + format(summaryFor(rows.filter(row => row.source === "manual"))) + "，自动 " + format(summaryFor(rows.filter(row => row.source === "auto")));
    const modelsSummary = models.map(model => {
      const value = summaryFor(rows.filter(row => row.model === model));
      return model + " " + format(value);
    });
    byId("diagnostic-models").textContent = "按模型｜" + modelsSummary.join("；");
    byId("export-diagnostics").disabled = !rows.length;
  }
  const readDiagnostics = async () => (await chrome.storage.local.get({ [key]: [] }))[key];
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[key]) renderDiagnostics(changes[key].newValue ?? []);
  });
  renderDiagnostics(await readDiagnostics());
  byId("export-diagnostics").addEventListener("click", async () => {
    const rows = await readDiagnostics();
    const data = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(data);
    const link = document.createElement("a");
    link.href = url;
    link.download = "kiro-rate-diagnostics.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function showMode() {
  const single = byId("mode").value === "single";
  const selected = byId("model").value;
  byId("mixed-settings").hidden = single;
  byId("single-settings").hidden = !single;
  for (const [model, group] of groups) {
    group.hidden = single && selected !== "current" && selected !== model;
  }
}

async function save(event) {
  if (event.target.id === "retryMessage") return;
  showMode();
  const settings = Object.fromEntries(fields.map(field => [
    field, byId(field).type === "checkbox" ? byId(field).checked : field === "maxRetries"
      ? Math.min(30, Math.max(1, Number(byId(field).value) || defaults.maxRetries))
      : byId(field).value,
  ]));
  settings.efforts = Object.fromEntries([...groups].map(([model, group]) => [
    model, [...group.querySelectorAll(":checked")].map(input => Number(input.value)),
  ]));
  try {
    await chrome.storage.local.set(settings);
    status.textContent = "已保存";
  } catch {
    status.textContent = "保存失败，请重新打开扩展。";
  }
}

async function saveMessage() {
  const retryMessage = byId("retryMessage").value.trim();
  try {
    await chrome.storage.local.set({ retryMessage });
    status.textContent = "续跑消息已保存";
    return true;
  } catch {
    status.textContent = "保存失败，请重新打开扩展。";
    return false;
  }
}

initialise().catch(() => { status.textContent = "无法读取扩展设置。"; });
