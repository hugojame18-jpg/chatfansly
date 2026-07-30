/* Single-page UI, no framework.
   Rule number one: nothing is ever sent to Fansly. Copy, then paste by hand. */

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backEl = document.getElementById('back');
const pillEl = document.getElementById('topPill');
const toastEl = document.getElementById('toast');

/* --------------------------------- Helpers -------------------------------- */

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2200);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Error ${res.status}`);
    err.hint = data.hint;
    err.providerError = data.provider_error;
    throw err;
  }
  return data;
}

/* The modern clipboard API needs HTTPS or localhost. On a phone over local wifi
   we are on plain http, hence the fallback. */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fall through */ }

  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  document.body.removeChild(ta);
  return ok;
}

const initials = (s) => String(s || '?').replace(/^@/, '').slice(0, 2).toUpperCase();

function money(n, cur = 'USD') {
  const sym = { USD: '$', EUR: '€', GBP: '£' }[cur] || '';
  return cur === 'USD' || cur === 'GBP' ? `${sym}${Number(n || 0).toFixed(0)}` : `${Number(n || 0).toFixed(0)}${sym}`;
}

function ago(days) {
  if (days === null || days === undefined) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days}d ago`;
}

/* ---------------------------------- State --------------------------------- */

let config = {};

function setHeader(title, { back = false, pill = '' } = {}) {
  titleEl.textContent = title;
  backEl.hidden = !back;
  pillEl.textContent = pill;
  pillEl.style.display = pill ? '' : 'none';
}

function setTab(name) {
  document.querySelectorAll('.tabbar a').forEach((a) => {
    a.classList.toggle('active', a.dataset.tab === name);
  });
}

/* ------------------------------- View: Fans -------------------------------- */

async function viewFans() {
  setHeader('Fans');
  setTab('fans');
  view.innerHTML = '<div class="loading">Loading…</div>';

  const [fans, dash] = await Promise.all([api('/fans'), api('/dashboard')]);
  const cur = config.currency;

  const waiting = fans.filter((f) => f.waiting_reply && !f.blocked);
  const others = fans.filter((f) => !f.waiting_reply || f.blocked);

  const item = (f) => `
    <a class="fan-item ${f.waiting_reply && !f.blocked ? 'waiting' : ''}" href="#/fan/${f.id}">
      <div class="avatar">${esc(initials(f.display_name || f.handle))}</div>
      <div class="grow">
        <div class="row between">
          <strong class="truncate">${esc(f.display_name || f.handle)}</strong>
          <span class="pill stage" style="background:${f.stage_color}">${esc(f.stage_label)}</span>
        </div>
        <div class="tiny truncate">
          ${f.blocked ? '🚫 blocked · ' : ''}${esc(f.last_message || 'no messages yet')}
        </div>
        <div class="tiny">${money(f.total_spent, cur)} · ${f.message_count} msg · ${esc(ago(f.silent_days))}</div>
      </div>
      ${f.waiting_reply && !f.blocked ? '<span class="dot"></span>' : ''}
    </a>`;

  view.innerHTML = `
    <div class="stat-grid" style="margin-bottom:14px">
      <div class="stat"><b>${dash.waiting}</b><span class="tiny">waiting</span></div>
      <div class="stat"><b>${dash.total_fans}</b><span class="tiny">fans</span></div>
      <div class="stat"><b>${dash.whales}</b><span class="tiny">whales</span></div>
      <div class="stat"><b>${money(dash.revenue, cur)}</b><span class="tiny">total</span></div>
    </div>

    <div class="card">
      <div class="row" style="gap:8px">
        <input id="newFan" class="grow" placeholder="Fan handle (e.g. @mike92)" />
        <button class="primary" id="addFan">+</button>
      </div>
    </div>

    ${waiting.length ? `<h2 class="muted" style="font-size:13px;margin:16px 0 9px">WAITING ON YOU</h2>${waiting.map(item).join('')}` : ''}
    ${others.length ? `<h2 class="muted" style="font-size:13px;margin:16px 0 9px">ALL FANS</h2>${others.map(item).join('')}` : ''}
    ${!fans.length ? '<div class="empty">No fans yet.<br>Add one above to get started.</div>' : ''}
  `;

  const input = document.getElementById('newFan');
  const add = async () => {
    const handle = input.value.trim();
    if (!handle) return;
    const fan = await api('/fans', { method: 'POST', body: { handle } });
    location.hash = `#/fan/${fan.id}`;
  };
  document.getElementById('addFan').onclick = add;
  input.onkeydown = (e) => { if (e.key === 'Enter') add(); };
}

/* ----------------------------- View: Follow-ups ---------------------------- */

async function viewRelances() {
  setHeader('Follow-ups');
  setTab('relances');
  view.innerHTML = '<div class="loading">Loading…</div>';

  const dash = await api('/dashboard');
  const cur = config.currency;

  view.innerHTML = `
    <div class="alert info">
      <strong>Fans quiet for ${config.silentDays}+ days</strong>
      Sorted by how much they have spent. Something light brings more back than a sales pitch.
    </div>
    ${dash.relances.map((f) => `
      <a class="fan-item" href="#/fan/${f.id}">
        <div class="avatar">${esc(initials(f.display_name || f.handle))}</div>
        <div class="grow">
          <div class="row between">
            <strong class="truncate">${esc(f.display_name || f.handle)}</strong>
            <span class="pill stage" style="background:${f.stage_color}">${esc(f.stage_label)}</span>
          </div>
          <div class="tiny">${money(f.total_spent, cur)} spent · quiet for ${f.silent_days}d</div>
        </div>
      </a>`).join('') || '<div class="empty">Nobody to follow up with. All caught up 👌</div>'}
  `;
}

/* --------------------------- View: Conversation ---------------------------- */

async function viewFan(id) {
  setTab('fans');
  view.innerHTML = '<div class="loading">Loading…</div>';

  const [data, media] = await Promise.all([api(`/fans/${id}`), api('/media')]);
  const { fan, messages, strategy, media_sent: mediaSent, purchases } = data;
  const cur = config.currency;

  setHeader(fan.display_name || fan.handle, { back: true, pill: fan.stage_label });
  pillEl.style.background = fan.stage_color;
  pillEl.style.color = '#fff';

  view.innerHTML = `
    ${fan.blocked ? `
      <div class="alert block">
        <strong>🚫 Fan blocked — ${esc(fan.block_reason)}</strong>
        No replies will be generated. If this was a false alarm, unblock him below.
      </div>` : ''}

    <div class="card">
      <h2>Conversation</h2>
      <div class="thread" id="thread">
        ${messages.map((m) => `<div class="bubble ${m.role}">${esc(m.content)}</div>`).join('')
          || '<div class="tiny">No history yet. Paste his message below, or import the existing conversation.</div>'}
      </div>
    </div>

    <div class="card">
      <h2>His message</h2>
      <textarea id="incoming" placeholder="Paste what he just wrote…"></textarea>
      <div class="row" style="margin-top:10px;gap:8px">
        <button class="primary grow" id="generate">✨ Write the reply</button>
      </div>
      <div class="tiny" style="margin-top:8px">
        Stage "${esc(strategy.stage_label)}" · ${esc(strategy.objectif)}
      </div>
    </div>

    <div id="output"></div>

    <div class="card">
      <h2>Reply you wrote yourself</h2>
      <textarea id="manual" placeholder="If you wrote your own, paste it here to keep the history complete."></textarea>
      <button class="sm" id="saveManual" style="margin-top:9px">Save to history</button>
    </div>

    <details class="card">
      <summary>Fan card · ${money(fan.total_spent, cur)} · ${purchases.length} purchase(s)</summary>
      <div class="stack">
        <div><label>His name — fill this in, or the AI will invent one</label><input id="fDisplay" value="${esc(fan.display_name)}" /></div>
        <div><label>What he likes (fed into every generation)</label><textarea id="fKinks" style="min-height:64px">${esc(fan.kinks)}</textarea></div>
        <div><label>Free notes</label><textarea id="fNotes" style="min-height:64px">${esc(fan.notes)}</textarea></div>
        <div><label>Timezone / when he is around</label><input id="fTz" value="${esc(fan.timezone)}" placeholder="e.g. EST, writes at night" /></div>
        <button class="sm primary" id="saveFan">Save fan card</button>

        <hr style="border:0;border-top:1px solid var(--line)" />

        <label>Log a purchase</label>
        <div class="row" style="gap:8px">
          <input id="pAmount" type="number" inputmode="decimal" placeholder="Amount" style="max-width:110px" />
          <input id="pLabel" class="grow" placeholder="What for? (optional)" />
          <button class="sm" id="addPurchase">+</button>
        </div>
        ${purchases.length ? `<div class="tiny">${purchases.slice(0, 6).map((p) => `${money(p.amount, cur)} ${esc(p.label)}`).join(' · ')}</div>` : ''}

        <hr style="border:0;border-top:1px solid var(--line)" />

        <label>Mark content as sent (prevents duplicates)</label>
        <div class="chips">
          ${media.filter((m) => !mediaSent.some((s) => s.media_id === m.id))
            .map((m) => `<button class="chip" data-media="${m.id}" data-price="${m.price}">${esc(m.title)} · ${money(m.price, cur)}</button>`)
            .join('') || '<span class="tiny">He has received the whole library, or the library is empty.</span>'}
        </div>
        ${mediaSent.length ? `<div class="tiny">Already received: ${mediaSent.map((m) => esc(m.title)).join(', ')}</div>` : ''}

        <hr style="border:0;border-top:1px solid var(--line)" />

        <label>Import an existing conversation</label>
        <textarea id="importText" style="min-height:70px" placeholder="him: hey how are you&#10;me: hey you 😘&#10;him: what are you up to"></textarea>
        <button class="sm" id="doImport">Import</button>

        <hr style="border:0;border-top:1px solid var(--line)" />
        <div class="row" style="gap:8px">
          ${fan.blocked
            ? '<button class="sm" id="unblock">Unblock this fan</button>'
            : '<button class="sm" id="block">Block this fan</button>'}
          <button class="sm danger" id="delFan">Delete</button>
        </div>
      </div>
    </details>
  `;

  const thread = document.getElementById('thread');
  thread.scrollTop = thread.scrollHeight;

  /* -- Generation -- */
  const incoming = document.getElementById('incoming');
  const output = document.getElementById('output');
  const genBtn = document.getElementById('generate');

  genBtn.onclick = async () => {
    const message = incoming.value.trim();
    if (!message) return toast('Paste his message first');

    genBtn.disabled = true;
    genBtn.textContent = '⏳ Thinking…';
    output.innerHTML = '';

    try {
      const res = await api(`/fans/${id}/suggest`, { method: 'POST', body: { message } });
      incoming.value = '';
      renderReply(output, res, id, message);
      await refreshThread(id, thread);
    } catch (err) {
      output.innerHTML = `
        <div class="alert block">
          <strong>${esc(err.message)}</strong>
          ${err.hint ? esc(err.hint) : 'Check the AI engine settings.'}
          ${err.providerError ? '<div class="tiny" style="margin-top:8px">His message was still saved to the history.</div>' : ''}
        </div>`;
      await refreshThread(id, thread);
    } finally {
      genBtn.disabled = false;
      genBtn.textContent = '✨ Write the reply';
    }
  };

  /* -- Manual reply -- */
  document.getElementById('saveManual').onclick = async () => {
    const content = document.getElementById('manual').value.trim();
    if (!content) return;
    await api(`/fans/${id}/sent`, { method: 'POST', body: { content } });
    document.getElementById('manual').value = '';
    await refreshThread(id, thread);
    toast('Saved');
  };

  /* -- Fan card -- */
  document.getElementById('saveFan').onclick = async () => {
    await api(`/fans/${id}`, {
      method: 'PATCH',
      body: {
        display_name: document.getElementById('fDisplay').value,
        kinks: document.getElementById('fKinks').value,
        notes: document.getElementById('fNotes').value,
        timezone: document.getElementById('fTz').value
      }
    });
    toast('Fan card saved');
  };

  document.getElementById('addPurchase').onclick = async () => {
    const amount = Number(document.getElementById('pAmount').value);
    if (!amount) return toast('Amount missing');
    await api(`/fans/${id}/purchases`, {
      method: 'POST',
      body: { amount, label: document.getElementById('pLabel').value }
    });
    toast('Purchase logged');
    viewFan(id);
  };

  view.querySelectorAll('[data-media]').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/fans/${id}/media-sent`, {
        method: 'POST',
        body: { media_id: Number(btn.dataset.media), price: Number(btn.dataset.price) }
      });
      toast('Marked as sent');
      viewFan(id);
    };
  });

  document.getElementById('doImport').onclick = async () => {
    const text = document.getElementById('importText').value.trim();
    if (!text) return;
    const res = await api(`/fans/${id}/import`, { method: 'POST', body: { text } });
    toast(`${res.imported} messages imported`);
    viewFan(id);
  };

  const blockBtn = document.getElementById('block');
  if (blockBtn) blockBtn.onclick = async () => {
    await api(`/fans/${id}`, { method: 'PATCH', body: { blocked: 1, block_reason: 'Blocked manually' } });
    viewFan(id);
  };
  const unblockBtn = document.getElementById('unblock');
  if (unblockBtn) unblockBtn.onclick = async () => {
    await api(`/fans/${id}`, { method: 'PATCH', body: { blocked: 0, block_reason: '' } });
    viewFan(id);
  };

  document.getElementById('delFan').onclick = async () => {
    if (!confirm('Delete this fan and their entire history?')) return;
    await api(`/fans/${id}`, { method: 'DELETE' });
    location.hash = '#/fans';
  };
}

async function refreshThread(id, thread) {
  const data = await api(`/fans/${id}`);
  thread.innerHTML = data.messages
    .map((m) => `<div class="bubble ${m.role}">${esc(m.content)}</div>`).join('');
  thread.scrollTop = thread.scrollHeight;
}

const MOVE_STYLE = {
  chat:  { label: 'JUST TALKING', color: '#7c8aa5' },
  tease: { label: 'TEASING',      color: '#e0a63a' },
  sell:  { label: 'SELLING',      color: '#c9459f' },
  block: { label: 'BLOCKED',      color: '#e05252' }
};

function renderReply(container, res, fanId, incomingText) {
  const parts = [];

  for (const b of res.blocks || []) {
    parts.push(`
      <div class="alert block">
        <strong>⛔ ${esc(b.label)}</strong>
        ${esc(b.advice)}
        ${b.matched ? `<div class="tiny" style="margin-top:6px">Detected: "${esc(b.matched)}"</div>` : ''}
      </div>`);
  }

  for (const w of res.warnings || []) {
    parts.push(`
      <div class="alert warn">
        <strong>⚠️ ${esc(w.label)}</strong>
        ${esc(w.advice)}
      </div>`);
  }

  if (res.demo) {
    parts.push(`
      <div class="alert warn">
        <strong>Demo mode</strong>
        No AI engine is connected, the text below is a placeholder.
        Go to Settings to connect a model.
      </div>`);
  }

  if (res.missed_sale) {
    parts.push(`
      <div class="alert warn">
        <strong>⚠️ He asked to buy and it dodged</strong>
        He asked a direct buying question but the reply names no item and no price.
        Hit Another take, or add the price yourself before sending.
      </div>`);
  }

  if (res.sold_anyway) {
    parts.push(`
      <div class="alert warn">
        <strong>⚠️ It pitched when it should not have</strong>
        Selling was blocked for this message (you offered recently, or he turned one down).
        Strip the price out before sending, or hit Another take.
      </div>`);
  }

  if (res.texte) {
    const move = MOVE_STYLE[res.move] || MOVE_STYLE.chat;
    parts.push(`
      <div class="suggestion">
        <div class="row between" style="margin-bottom:9px">
          <span class="pill stage" style="background:${move.color}">${move.label}</span>
          ${res.strategy?.sell_blocked ? '<span class="tiny">selling locked</span>' : ''}
        </div>
        ${res.raison ? `<div class="tiny" style="margin-bottom:9px">${esc(res.raison)}</div>` : ''}
        <div class="text" id="reply" style="font-size:16px">${esc(res.texte)}</div>
        ${res.leaked ? `<div class="alert block" style="margin-bottom:10px"><strong>Personal info detected</strong>Contains: ${esc(res.leaked.join(', '))}. Fix before sending.</div>` : ''}
        <div class="row" style="gap:8px">
          <button class="primary grow" id="copyReply">📋 Copy</button>
          <button class="sm" id="editReply">✏️</button>
        </div>
        <button class="sm ghost" id="regen" style="width:100%;margin-top:8px">🔄 Another take</button>
      </div>`);

    if (res.lecture) {
      parts.push(`<div class="alert info"><strong>What he wants</strong>${esc(res.lecture)}</div>`);
    }
  } else if (!(res.blocks || []).length) {
    parts.push('<div class="empty">No reply generated.</div>');
  }

  container.innerHTML = parts.join('');

  const copyBtn = document.getElementById('copyReply');
  if (copyBtn) copyBtn.onclick = async () => {
    const text = document.getElementById('reply').textContent;
    const done = await copyText(text);
    if (!done) return toast('Copy failed — select the text manually');
    // Copying means she is about to send it, so archive it right away.
    await api(`/fans/${fanId}/sent`, { method: 'POST', body: { content: text } });
    toast('Copied and saved — paste it into Fansly');
    const thread = document.getElementById('thread');
    if (thread) refreshThread(fanId, thread);
  };

  const editBtn = document.getElementById('editReply');
  if (editBtn) editBtn.onclick = () => {
    const el = document.getElementById('reply');
    el.contentEditable = 'true';
    el.style.outline = '2px solid var(--accent)';
    el.focus();
    toast('Edit it, then hit Copy');
  };

  const regenBtn = document.getElementById('regen');
  if (regenBtn) regenBtn.onclick = async () => {
    regenBtn.disabled = true;
    regenBtn.textContent = '⏳ Rewriting…';
    try {
      // save:false so his message is not logged a second time.
      const next = await api(`/fans/${fanId}/suggest`, {
        method: 'POST',
        body: { message: incomingText, save: false }
      });
      renderReply(container, next, fanId, incomingText);
    } catch (err) {
      toast(err.message);
      regenBtn.disabled = false;
      regenBtn.textContent = '🔄 Another take';
    }
  };
}

/* ------------------------------ View: Content ------------------------------ */

async function viewMedia() {
  setHeader('Content');
  setTab('media');
  view.innerHTML = '<div class="loading">Loading…</div>';

  const media = await api('/media');
  const cur = config.currency;

  view.innerHTML = `
    <div class="alert info">
      <strong>PPV library</strong>
      The AI only offers what is listed here, and never sends the same item to the same fan twice.
    </div>

    <div class="card stack">
      <input id="mTitle" placeholder="Content title" />
      <input id="mTags" placeholder="Tags (e.g. lingerie, shower, solo)" />
      <div class="row" style="gap:8px">
        <input id="mPrice" type="number" inputmode="decimal" placeholder="Price" class="grow" />
        <button class="primary" id="addMedia">Add</button>
      </div>
    </div>

    ${media.map((m) => `
      <div class="card">
        <div class="row between">
          <div class="grow">
            <strong>${esc(m.title)}</strong>
            <div class="tiny">${esc(m.tags || 'no tags')} · ${money(m.price, cur)}</div>
          </div>
          <button class="sm danger" data-del="${m.id}">✕</button>
        </div>
      </div>`).join('') || '<div class="empty">Library is empty.<br>Add your content so the AI can offer it.</div>'}
  `;

  document.getElementById('addMedia').onclick = async () => {
    const title = document.getElementById('mTitle').value.trim();
    if (!title) return toast('Title missing');
    await api('/media', {
      method: 'POST',
      body: {
        title,
        tags: document.getElementById('mTags').value,
        price: Number(document.getElementById('mPrice').value) || 0
      }
    });
    viewMedia();
  };

  view.querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = async () => {
      await api(`/media/${btn.dataset.del}`, { method: 'DELETE' });
      viewMedia();
    };
  });
}

/* ----------------------------- View: Settings ------------------------------ */

async function viewReglages() {
  setHeader('Settings');
  setTab('reglages');
  const cfg = await api('/config');

  view.innerHTML = `
    <div class="card stack">
      <h2>Her voice</h2>
      <div><label>Stage name</label><input id="cName" value="${esc(cfg.personaName)}" /></div>
      <div><label>Tone</label><textarea id="cTone" style="min-height:60px">${esc(cfg.tone)}</textarea></div>
      <div>
        <label>Real messages she has sent — one per line</label>
        <textarea id="cSamples" style="min-height:110px" placeholder="Paste 20 to 50 of her real one-liners. This is what makes the AI sound like her instead of a bot.">${esc(cfg.styleSamples)}</textarea>
      </div>
      <div>
        <label>Real conversations she has already had — the strongest training signal</label>
        <textarea id="cConvos" style="min-height:170px" placeholder="him: hey gorgeous&#10;me: hey you 😘&#10;him: what are you wearing&#10;me: ...&#10;&#10;--- next conversation ---&#10;&#10;him: ...">${esc(cfg.exampleConversations)}</textarea>
        <div class="tiny" style="margin-top:6px">
          Paste 3 to 10 full conversations, best ones first — especially the ones that ended in a sale.
          Use <b>him:</b> and <b>me:</b> at the start of each line, and separate conversations with a blank
          line. The AI copies not just her wording but <b>when and how she moves to a sale</b>.
        </div>
      </div>
      <div class="row" style="gap:8px">
        <div class="grow">
          <label>Level</label>
          <select id="cExplicit">
            <option value="doux"   ${cfg.explicitness === 'doux' ? 'selected' : ''}>Soft — suggestive only</option>
            <option value="moyen"  ${cfg.explicitness === 'moyen' ? 'selected' : ''}>Medium — openly flirty</option>
            <option value="direct" ${cfg.explicitness === 'direct' ? 'selected' : ''}>Direct — explicit, no filter</option>
          </select>
        </div>
        <div class="grow">
          <label>Reply language</label>
          <select id="cLang">
            <option value="en" ${cfg.language === 'en' ? 'selected' : ''}>English</option>
            <option value="fr" ${cfg.language === 'fr' ? 'selected' : ''}>French</option>
          </select>
        </div>
      </div>
      <div><label>Hard limits, never cross these</label><textarea id="cLimits" style="min-height:60px" placeholder="e.g. no scat, never mention family, no face">${esc(cfg.hardLimits)}</textarea></div>
    </div>

    <div class="card stack">
      <h2>Safety</h2>
      <div>
        <label>Banned words in output — real first name, city, school, employer…</label>
        <input id="cForbidden" value="${esc((cfg.forbiddenWords || []).join(', '))}" placeholder="Emily, Austin, Riverside High" />
      </div>
      <div class="tiny">
        Any generated reply containing one of these is flagged in red before you copy it.
        These words stay on this machine and are never sent to the model.
      </div>
    </div>

    <div class="card stack">
      <h2>Money</h2>
      <div class="row" style="gap:8px">
        <div class="grow"><label>Currency</label>
          <select id="cCurrency">
            ${['USD', 'EUR', 'GBP'].map((c) => `<option ${cfg.currency === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="grow"><label>Whale threshold</label><input id="cWhale" type="number" value="${cfg.whaleThreshold}" /></div>
        <div class="grow"><label>Follow up after (d)</label><input id="cSilent" type="number" value="${cfg.silentDays}" /></div>
      </div>
      <div><label>Price list</label><textarea id="cPrices" style="min-height:70px" placeholder="Solo photo 10&#10;5 min video 35&#10;10 min custom 120">${esc(cfg.priceList)}</textarea></div>
    </div>

    <div class="card stack">
      <h2>AI engine</h2>
      <div>
        <label>Provider</label>
        <select id="cProvider">
          <option value="mock"       ${cfg.llmProvider === 'mock' ? 'selected' : ''}>Demo mode — no key, placeholder text</option>
          <option value="openrouter" ${cfg.llmProvider === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
          <option value="custom"     ${cfg.llmProvider === 'custom' ? 'selected' : ''}>Other / local model (OpenAI-compatible)</option>
        </select>
      </div>
      <div><label>Base URL</label><input id="cBaseUrl" value="${esc(cfg.llmBaseUrl)}" /></div>
      <div><label>Model</label><input id="cModel" value="${esc(cfg.llmModel)}" placeholder="exact model identifier" /></div>
      <div><label>API key ${cfg.hasKey ? '(already saved)' : ''}</label><input id="cKey" type="password" value="${esc(cfg.llmApiKey)}" placeholder="${cfg.hasKey ? 'leave as is to keep the current key' : 'paste your key here'}" /></div>
      <div class="tiny">
        The key stays in the local database on this machine. On OpenRouter, not every model allows
        adult content: if you get a 403 error, try an open-weight model.
      </div>
    </div>

    <button class="primary" id="saveCfg" style="width:100%">Save settings</button>

    <div class="alert info" style="margin-top:14px">
      <strong>Reminder</strong>
      This app has no connection to Fansly. It cannot send, read, or post anything.
      Everything goes through manual copy and paste.
    </div>
  `;

  document.getElementById('saveCfg').onclick = async () => {
    const body = {
      personaName: document.getElementById('cName').value,
      tone: document.getElementById('cTone').value,
      styleSamples: document.getElementById('cSamples').value,
      exampleConversations: document.getElementById('cConvos').value,
      explicitness: document.getElementById('cExplicit').value,
      language: document.getElementById('cLang').value,
      hardLimits: document.getElementById('cLimits').value,
      forbiddenWords: document.getElementById('cForbidden').value,
      currency: document.getElementById('cCurrency').value,
      whaleThreshold: Number(document.getElementById('cWhale').value) || 200,
      silentDays: Number(document.getElementById('cSilent').value) || 5,
      priceList: document.getElementById('cPrices').value,
      llmProvider: document.getElementById('cProvider').value,
      llmBaseUrl: document.getElementById('cBaseUrl').value,
      llmModel: document.getElementById('cModel').value
    };
    const key = document.getElementById('cKey').value;
    if (key && key !== '••••••••') body.llmApiKey = key;

    config = await api('/config', { method: 'POST', body });
    toast('Settings saved');
  };

  document.getElementById('cProvider').onchange = (e) => {
    const urls = { openrouter: 'https://openrouter.ai/api/v1', custom: 'http://localhost:1234/v1' };
    if (urls[e.target.value]) document.getElementById('cBaseUrl').value = urls[e.target.value];
  };
}

/* --------------------------------- Router ---------------------------------- */

async function router() {
  const hash = location.hash || '#/fans';
  pillEl.style.background = '';
  pillEl.style.color = '';

  try {
    const fanMatch = hash.match(/^#\/fan\/(\d+)$/);
    if (fanMatch) return await viewFan(Number(fanMatch[1]));
    if (hash.startsWith('#/relances')) return await viewRelances();
    if (hash.startsWith('#/media')) return await viewMedia();
    if (hash.startsWith('#/reglages')) return await viewReglages();
    return await viewFans();
  } catch (err) {
    view.innerHTML = `<div class="alert block"><strong>Error</strong>${esc(err.message)}</div>`;
  }
}

backEl.onclick = () => { location.hash = '#/fans'; };
window.addEventListener('hashchange', router);

(async () => {
  try {
    config = await api('/config');
  } catch { /* fall back to defaults */ }
  router();
})();
