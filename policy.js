"use strict";

globalThis.KiroContinue = (() => {
  const models = ["Claude Opus 5.5", "Claude Sonnet 5.5"];
  const efforts = ["Low", "Medium", "High", "xHigh", "Max"];
  const defaults = { enabled: true, mode: "mixed", mix: "alternate", model: "current", efforts: {}, retryMessage: "继续", maxRetries: 8, adaptiveCooldown: true };
  const cooldown = 60_000;

  function choose(items, random) {
    return items[Math.floor(random() * items.length)];
  }

  function chooseModel(settings, current, random = Math.random) {
    if (settings.mode === "single") return models.includes(settings.model) ? settings.model : current;
    if (settings.mix === "alternate" && models.includes(current)) {
      return models.find(model => model !== current);
    }
    return choose(models, random);
  }

  function chooseEffort(settings, model, min, max, random = Math.random) {
    const candidates = (settings.efforts?.[model] ?? [])
      .filter(index => Number.isInteger(index) && index >= min && index <= max && efforts[index]);
    return candidates.length ? choose(candidates, random) : null;
  }

  function failure(text) {
    if (/out of credits|credit[s]? (?:are )?(?:exhausted|depleted)|(?:quota|usage limit|credit limit) (?:has been )?(?:reached|exceeded)|(?:exceeded|reached) (?:your )?(?:quota|usage limit|credit limit)|upgrade your (?:plan|subscription)|额度(?:已用完|耗尽)|用量上限/i.test(text)) {
      return { kind: "quota" };
    }
    if (!/faster than your rate limit allows|too many requests|\brate[ -]limit(?:ed|ing| exceeded| reached)?\b|\bHTTP\s+429\b|请求过于频繁|请求太快|限流/i.test(text)) {
      return null;
    }
    const wait = text.match(/\b(?:wait|try again|retry)\s+(?:in\s+|after\s+|for\s+)?(\d+)\s*(seconds?|minutes?|hours?)\b/i);
    const unit = wait?.[2].toLowerCase()[0];
    const requested = wait ? Number(wait[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[unit] : 0;
    return { kind: "rate", delay: Math.max(cooldown, requested) };
  }

  function retryDelay(minimum, sentCount) {
    return Math.max(minimum, Math.min(300_000, cooldown * 2 ** sentCount));
  }

  function retryLimitReached(sentCount, maxRetries) {
    return sentCount >= Math.max(1, Number(maxRetries) || defaults.maxRetries);
  }

  function rateTrend(rows, model, now = Date.now()) {
    const recent = rows.filter(row =>
      (model === undefined || row.model === model) &&
      (row.outcome === "ok" || row.outcome === "rate") &&
      Number.isFinite(row.sentAt) && row.sentAt <= now && row.sentAt >= now - 30 * 60_000
    ).sort((a, b) => a.sentAt - b.sentAt);
    let score = 0;
    let consecutiveRates = 0;
    for (const row of recent) {
      const limited = row.outcome === "rate";
      score = 0.35 * Number(limited) + 0.65 * score;
      consecutiveRates = limited ? consecutiveRates + 1 : 0;
    }
    return { samples: recent.length, score, consecutiveRates };
  }

  function adaptiveRetryDelay(baseDelay, ...trends) {
    let delay = baseDelay;
    for (const trend of trends) {
      if (trend.samples < 3) continue;
      const adjusted = Math.ceil(baseDelay * (1 + 2 * trend.score) / 1000) * 1000;
      const protection = trend.consecutiveRates >= 3 ? 300_000 : 0;
      delay = Math.max(delay, Math.min(600_000, adjusted), protection);
    }
    return delay;
  }

  return { models, efforts, defaults, chooseModel, chooseEffort, failure, retryDelay, retryLimitReached, rateTrend, adaptiveRetryDelay };
})();
