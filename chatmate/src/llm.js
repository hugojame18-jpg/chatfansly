// Adaptateur moteur IA.
// Changer de fournisseur = changer 'llmProvider' dans les reglages, rien d'autre.
//
//   mock       : mode demo, aucune cle requise. Sert a tester l'interface.
//   openrouter : https://openrouter.ai (une cle, des dizaines de modeles)
//   custom     : n'importe quelle API compatible OpenAI (modele local, LM Studio,
//                Ollama, ou tout autre fournisseur). On renseigne juste l'URL de base.

const TIMEOUT_MS = 60000;

class LlmError extends Error {
  constructor(message, { status = 0, hint = '' } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.hint = hint;
  }
}

/* --------------------------- Mode demo (sans cle) -------------------------- */

function mockCompletion({ fan, strategy, incoming }) {
  const who = fan.display_name || fan.handle;
  const media = strategy.suggestedMedia;
  const short = incoming.length > 60 ? `${incoming.slice(0, 60)}...` : incoming;

  const canSell = !strategy.sellBlocked && media;

  return {
    lecture:
      `[DEMO MODE - no AI engine connected] Stage "${strategy.stageLabel}". ` +
      `Goal: ${strategy.play.objectif}`,
    move: canSell ? 'sell' : 'tease',
    raison: canSell
      ? 'Demo: selling is allowed here.'
      : 'Demo: selling is blocked here, so tease instead.',
    texte: canSell
      ? `[DEMO] Here the AI would offer "${media.title}" at ${Number(media.price).toFixed(2)} to ${who}.`
      : `[DEMO] Reply to ${who} about "${short}". Connect an API key in Settings for real text.`,
    demo: true
  };
}

/* ------------------------------ Appel reel -------------------------------- */

function extractJson(raw) {
  const text = String(raw || '').trim();
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch { /* on tente l'extraction ci-dessous */ }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch { /* echec definitif */ }
  }
  return null;
}

const VALID_MOVES = new Set(['chat', 'tease', 'sell']);

function normalise(parsed, raw) {
  const text = String(parsed?.texte ?? parsed?.text ?? '').trim();

  // If the model ignored the JSON format, fall back to its raw output rather
  // than losing the generation entirely.
  if (!parsed || !text) {
    // Older shape, or a model that still returned a list: take the first entry.
    const fromList = Array.isArray(parsed?.reponses)
      ? String(parsed.reponses[0]?.texte ?? parsed.reponses[0]?.text ?? '').trim()
      : '';
    if (fromList) {
      return {
        lecture: String(parsed.lecture || '').trim(),
        move: VALID_MOVES.has(parsed?.move) ? parsed.move : 'chat',
        raison: String(parsed?.raison || '').trim(),
        texte: fromList
      };
    }

    const fallback = String(raw || '').trim();
    if (!fallback) throw new LlmError('The model returned an empty response.');
    return {
      lecture: 'The model did not follow the expected format, here is its raw output.',
      move: 'chat',
      raison: '',
      texte: fallback.slice(0, 1200),
      malformed: true
    };
  }

  return {
    lecture: String(parsed.lecture || '').trim(),
    move: VALID_MOVES.has(parsed.move) ? parsed.move : 'chat',
    raison: String(parsed.raison || '').trim(),
    texte: text
  };
}

async function chatCompletion({ config, messages }) {
  const baseUrl = (config.llmBaseUrl || '').trim().replace(/\/+$/, '');
  const model = (config.llmModel || '').trim();
  const apiKey = (config.llmApiKey || '').trim();

  if (!baseUrl) throw new LlmError('Provider URL is missing.', { hint: 'Settings > AI engine' });
  if (!model) throw new LlmError('No model selected.', { hint: 'Settings > AI engine' });
  if (!apiKey && config.llmProvider === 'openrouter') {
    throw new LlmError('API key is missing.', { hint: 'Paste your OpenRouter key in Settings.' });
  }

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (config.llmProvider === 'openrouter') {
    headers['HTTP-Referer'] = 'http://localhost';
    headers['X-Title'] = 'chatmate';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let res;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({ model, messages, temperature: 0.9, max_tokens: 900 })
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new LlmError('The model took too long to respond.');
    throw new LlmError(`Could not reach the provider: ${err.message}`, {
      hint: 'Check your connection and the base URL in Settings.'
    });
  }
  clearTimeout(timer);

  const bodyText = await res.text();

  if (!res.ok) {
    let detail = bodyText.slice(0, 300);
    try {
      detail = JSON.parse(bodyText)?.error?.message || detail;
    } catch { /* on garde le texte brut */ }

    const hints = {
      401: 'API key is invalid or expired.',
      402: 'Not enough credit with the provider.',
      403: 'This model refuses this kind of content. Try a less filtered open-weight model.',
      404: 'Model name not found. Check the exact identifier.',
      429: 'Too many requests, wait a few seconds.'
    };
    throw new LlmError(`Error ${res.status}: ${detail}`, { status: res.status, hint: hints[res.status] || '' });
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    throw new LlmError('Unreadable response from the provider.');
  }

  const raw = payload?.choices?.[0]?.message?.content;
  if (!raw) throw new LlmError('The provider returned no content.');

  return normalise(extractJson(raw), raw);
}

/**
 * Point d'entree unique. Retourne { lecture, reponses[], demo?, malformed? }.
 */
export async function generateSuggestions({ config, fan, strategy, messages, incoming }) {
  if (!config.llmProvider || config.llmProvider === 'mock') {
    return mockCompletion({ fan, strategy, incoming });
  }
  return chatCompletion({ config, messages });
}

export { LlmError };
