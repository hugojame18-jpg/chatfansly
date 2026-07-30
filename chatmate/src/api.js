// Routes de l'API. Aucune connexion sortante vers Fansly : le seul appel reseau
// possible est celui vers le moteur IA choisi dans les reglages.

import * as db from './db.js';
import { buildStrategy, computeStage, daysSince, looksLikeOffer, STAGES } from './strategy.js';
import { buildMessagesPayload } from './prompt.js';
import { generateSuggestions, LlmError } from './llm.js';
import { screenIncoming, screenOutgoing } from './safety.js';

const ok = (data) => ({ status: 200, body: data });
const bad = (message, status = 400) => ({ status, body: { error: message } });

function decorateFan(fan, config) {
  const lastFanMsg = db.db
    .prepare("SELECT created_at FROM messages WHERE fan_id = ? AND role = 'fan' ORDER BY id DESC LIMIT 1")
    .get(fan.id);
  const lastReply = db.db
    .prepare("SELECT created_at FROM messages WHERE fan_id = ? AND role = 'creator' ORDER BY id DESC LIMIT 1")
    .get(fan.id);

  const stage = computeStage(fan, config);
  const waiting =
    !!lastFanMsg && (!lastReply || new Date(lastFanMsg.created_at) > new Date(lastReply.created_at));

  return {
    ...fan,
    stage,
    stage_label: STAGES[stage].label,
    stage_color: STAGES[stage].color,
    silent_days: daysSince(lastFanMsg?.created_at || fan.last_activity),
    waiting_reply: waiting
  };
}

/* -------------------------------------------------------------------------- */

export const routes = {
  'GET /api/config': () => {
    const cfg = db.getConfig();
    // La cle n'est jamais renvoyee en clair au navigateur.
    return ok({ ...cfg, llmApiKey: cfg.llmApiKey ? '••••••••' : '', hasKey: !!cfg.llmApiKey });
  },

  'POST /api/config': ({ body }) => {
    const patch = { ...body };
    if (patch.llmApiKey === '••••••••' || patch.llmApiKey === undefined) delete patch.llmApiKey;
    if (typeof patch.forbiddenWords === 'string') {
      patch.forbiddenWords = patch.forbiddenWords.split(',').map((s) => s.trim()).filter(Boolean);
    }
    const saved = db.saveConfig(patch);
    return ok({ ...saved, llmApiKey: saved.llmApiKey ? '••••••••' : '', hasKey: !!saved.llmApiKey });
  },

  'GET /api/dashboard': () => {
    const config = db.getConfig();
    const fans = db.listFans().map((f) => decorateFan(f, config));
    return ok({
      total_fans: fans.length,
      waiting: fans.filter((f) => f.waiting_reply && !f.blocked).length,
      whales: fans.filter((f) => f.stage === 'whale').length,
      revenue: fans.reduce((sum, f) => sum + Number(f.total_spent || 0), 0),
      relances: fans
        .filter((f) => !f.blocked && f.silent_days !== null && f.silent_days >= Number(config.silentDays || 5))
        .sort((a, b) => b.total_spent - a.total_spent)
        .slice(0, 15)
    });
  },

  'GET /api/fans': () => {
    const config = db.getConfig();
    return ok(db.listFans().map((f) => decorateFan(f, config)));
  },

  'POST /api/fans': ({ body }) => {
    const handle = String(body?.handle || '').trim();
    if (!handle) return bad('Fan handle is required.');

    const config = db.getConfig();
    return ok(decorateFan(db.createFan({ ...body, handle }), config));
  },

  'GET /api/fans/:id': ({ params }) => {
    const config = db.getConfig();
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);

    const messages = db.listMessages(fan.id);
    const mediaSent = db.listMediaSent(fan.id);
    const lastFanMsg = [...messages].reverse().find((m) => m.role === 'fan');
    const strategy = buildStrategy({
      fan,
      config,
      mediaLibrary: db.listMedia(),
      mediaSent,
      history: messages,
      lastFanMessageAt: lastFanMsg?.created_at
    });

    return ok({
      fan: decorateFan(fan, config),
      messages,
      purchases: db.listPurchases(fan.id),
      media_sent: mediaSent,
      strategy: {
        stage: strategy.stage,
        stage_label: strategy.stageLabel,
        objectif: strategy.play.objectif,
        faire: strategy.play.faire,
        eviter: strategy.play.eviter,
        flags: strategy.flags,
        sell_blocked: strategy.sellBlocked,
        suggested_media: strategy.suggestedMedia,
        available_count: strategy.available.length
      }
    });
  },

  'PATCH /api/fans/:id': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);
    return ok(decorateFan(db.updateFan(fan.id, body), db.getConfig()));
  },

  'DELETE /api/fans/:id': ({ params }) => {
    db.deleteFan(params.id);
    return ok({ deleted: true });
  },

  'POST /api/fans/:id/messages': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);
    const role = body?.role === 'creator' ? 'creator' : 'fan';
    const content = String(body?.content || '').trim();
    if (!content) return bad('Empty message.');

    return ok(db.addMessage(fan.id, role, content));
  },

  'DELETE /api/messages/:id': ({ params }) => {
    db.deleteMessage(params.id);
    return ok({ deleted: true });
  },

  // Import en masse : elle colle une conversation existante d'un coup.
  // Formats reconnus en debut de ligne : "lui:", "moi:", "fan:", "elle:", "him:", "me:".
  'POST /api/fans/:id/import': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);

    const raw = String(body?.text || '').trim();
    if (!raw) return bad('Nothing to import.');

    const FAN_PREFIX = /^\s*(lui|fan|him|he|client|l)\s*[:\-–]\s*/i;
    const HER_PREFIX = /^\s*(moi|elle|me|she|i)\s*[:\-–]\s*/i;

    const parsed = [];
    let current = null;

    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let role = null;
      let text = line;

      if (FAN_PREFIX.test(line)) {
        role = 'fan';
        text = line.replace(FAN_PREFIX, '');
      } else if (HER_PREFIX.test(line)) {
        role = 'creator';
        text = line.replace(HER_PREFIX, '');
      }

      if (role) {
        if (current) parsed.push(current);
        current = { role, content: text.trim() };
      } else if (current) {
        current.content += `\n${line.trim()}`;
      } else {
        // Pas de prefixe du tout : on considere que c'est lui qui parle.
        current = { role: 'fan', content: line.trim() };
      }
    }
    if (current) parsed.push(current);

    const kept = parsed.filter((p) => p.content);
    for (const p of kept) db.addMessage(fan.id, p.role, p.content);

    return ok({ imported: kept.length, messages: db.listMessages(fan.id) });
  },

  // Coeur du produit : elle colle le message du fan, on renvoie 3 propositions.
  'POST /api/fans/:id/suggest': async ({ params, body }) => {
    const config = db.getConfig();
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);

    const incoming = String(body?.message || '').trim();
    if (!incoming) return bad('Paste his message first.');

    const screen = screenIncoming(incoming);

    // On enregistre le message meme s'il declenche une alerte : la trace compte.
    if (body?.save !== false) db.addMessage(fan.id, 'fan', incoming);

    if (screen.blocked) {
      const primary = screen.blocks[0];
      if (primary.code === 'minor') {
        db.updateFan(fan.id, { blocked: 1, block_reason: primary.label });
      }
      return ok({
        blocked: true,
        blocks: screen.blocks,
        warnings: screen.warnings,
        move: 'block',
        texte: primary.scripted || null
      });
    }

    if (fan.blocked) {
      return ok({
        blocked: true,
        blocks: [{
          code: 'manual',
          label: 'This fan is blocked',
          advice: fan.block_reason || 'Unblock him from his fan card if this was a mistake.'
        }],
        warnings: [],
        move: 'block',
        texte: null
      });
    }

    const messages = db.listMessages(fan.id);
    const history = messages.slice(0, -1); // le dernier est le message qu'on traite
    const mediaSent = db.listMediaSent(fan.id);
    const strategy = buildStrategy({
      fan,
      config,
      mediaLibrary: db.listMedia(),
      mediaSent,
      history,
      incoming,
      lastFanMessageAt: [...history].reverse().find((m) => m.role === 'fan')?.created_at
    });

    const payload = buildMessagesPayload({ config, fan, strategy, history, incoming });

    let result;
    try {
      result = await generateSuggestions({ config, fan, strategy, messages: payload, incoming });
    } catch (err) {
      if (err instanceof LlmError) {
        return { status: 502, body: { error: err.message, hint: err.hint, provider_error: true } };
      }
      throw err;
    }

    // Outgoing filter: nothing containing a banned word passes without a flag.
    const leakCheck = screenOutgoing(result.texte, config.forbiddenWords);

    // Backstop: if selling was blocked but the model priced something anyway, say so.
    const soldAnyway = strategy.sellBlocked && looksLikeOffer(result.texte);
    // And the opposite: he asked to buy but the model dodged the question.
    const missedSale = strategy.sellForced && !looksLikeOffer(result.texte);

    return ok({
      blocked: false,
      warnings: screen.warnings,
      lecture: result.lecture,
      move: result.move,
      raison: result.raison,
      texte: result.texte,
      leaked: leakCheck.clean ? null : leakCheck.leaked,
      sold_anyway: soldAnyway,
      missed_sale: missedSale,
      demo: !!result.demo,
      malformed: !!result.malformed,
      strategy: {
        stage_label: strategy.stageLabel,
        objectif: strategy.play.objectif,
        flags: strategy.flags,
        sell_blocked: strategy.sellBlocked,
        sell_forced: strategy.sellForced,
        suggested_media: strategy.suggestedMedia
      }
    });
  },

  // Elle a copie une reponse et l'a envoyee sur Fansly : on l'archive.
  'POST /api/fans/:id/sent': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);
    const content = String(body?.content || '').trim();
    if (!content) return bad('Empty reply.');
    return ok(db.addMessage(fan.id, 'creator', content));
  },

  'POST /api/fans/:id/purchases': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);
    const amount = Number(body?.amount);
    if (!Number.isFinite(amount) || amount <= 0) return bad('Invalid amount.');
    const updated = db.addPurchase(fan.id, amount, String(body?.label || '').trim());
    return ok(decorateFan(updated, db.getConfig()));
  },

  'GET /api/media': () => ok(db.listMedia()),

  'POST /api/media': ({ body }) => {
    const title = String(body?.title || '').trim();
    if (!title) return bad('Title is required.');

    return ok(db.createMedia({
      title,
      tags: String(body?.tags || '').trim(),
      price: Number(body?.price) || 0,
      notes: String(body?.notes || '').trim()
    }));
  },

  'DELETE /api/media/:id': ({ params }) => {
    db.deleteMedia(params.id);
    return ok({ deleted: true });
  },

  'POST /api/fans/:id/media-sent': ({ params, body }) => {
    const fan = db.getFan(params.id);
    if (!fan) return bad('Fan not found.', 404);
    const mediaId = Number(body?.media_id);
    if (!mediaId) return bad('Invalid content item.');
    return ok(db.markMediaSent(fan.id, mediaId, Number(body?.price) || 0));
  }
};
