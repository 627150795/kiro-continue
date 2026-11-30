"use strict";

globalThis.KiroContinue = (() => {
  const models = ["Claude Opus 5.5", "Claude Sonnet 5.5"];
  const efforts = ["Low", "Medium", "High", "xHigh", "Max"];
  const defaults = { enabled: true, mode: "mixed", mix: "alternate", model: "current", efforts: {}, retryMessage: "继续", maxRetries: 8 };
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

  return { models, efforts, defaults, chooseModel, chooseEffort, failure, retryDelay, retryLimitReached };
})();
