const { withCodex } = require("./codex-chat");

async function modelChoices(rpc) {
  const models = new Map();
  let cursor;
  do {
    const page = await rpc("model/list", { limit: 100, cursor });
    for (const entry of page.data) {
      if (entry.hidden || (entry.inputModalities && !entry.inputModalities.includes("image"))) continue;
      models.set(entry.model, { id: entry.model, name: entry.displayName || entry.model,
        defaultEffort: entry.defaultReasoningEffort,
        efforts: (entry.supportedReasoningEfforts || []).map(option => option.reasoningEffort),
        isDefault: Boolean(entry.isDefault) });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return [...models.values()];
}

async function refineModels() {
  return withCodex(async rpc => {
    const { config } = await rpc("config/read", { includeLayers: false });
    const models = await modelChoices(rpc);
    const defaultModel = config.model || models.find(option => option.isDefault)?.id;
    return { models, defaultModel, defaultEffort: config.model_reasoning_effort, reviewerLimit: reviewerLimit(config) };
  });
}

function reviewerLimit(config) {
  if (config.agents?.enabled === false) return 0;
  const limit = config.agents?.max_concurrent_threads_per_session ?? config.agents?.max_threads;
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : null;
}

async function resolveRefineModel(rpc, directory, opened, requested, { config, models } = {}) {
  const { model, effort } = requested || {};
  if ((model != null && (typeof model !== "string" || model.length > 128)) ||
      (effort != null && (typeof effort !== "string" || effort.length > 32))) {
    throw new Error("Choose a model and reasoning effort from the Refine options.");
  }
  config ||= (await rpc("config/read", { cwd: directory, includeLayers: false })).config;
  const defaultModel = config.model || opened.model;
  const defaultEffort = config.model_reasoning_effort || opened.reasoningEffort;
  if (!model && !effort) return { model: defaultModel, effort: defaultEffort };
  const option = (models || await modelChoices(rpc)).find(choice => choice.id === (model || defaultModel));
  if (!option) throw new Error("That model is unavailable for image review. Choose another Refine model.");
  if (effort && !option.efforts.includes(effort)) throw new Error("That reasoning effort is unavailable for this model.");
  const configuredEffort = option.id === defaultModel && option.efforts.includes(defaultEffort) ? defaultEffort : null;
  return { model: option.id, effort: effort || configuredEffort || option.defaultEffort };
}

module.exports = { refineModels, resolveRefineModel, modelChoices, reviewerLimit };
