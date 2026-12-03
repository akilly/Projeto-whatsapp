/**
 * Atalhos de mensagem: ao digitar "/" na caixa de resposta aparece a lista de mensagens prontas;
 * escolher uma só COLOCA o texto na caixa (nunca envia). A pessoa confere, completa e envia.
 * Os textos ficam em settings.quickReplies e são editados em Configurações. Enquanto a conta nunca editou,
 * vale a lista inicial que o servidor manda (lib/owner-replies.mjs: só a conta titular tem textos; as outras começam vazias).
 * Funções puras (testadas em tests/quick-replies.test.mjs) + attachQuickReplies para o navegador.
 */

export const QUICK_REPLY_LIMIT = 50;
export const QUICK_REPLY_TEXT_MAX = 4000;
const KEY = /^[a-z0-9-]{1,20}$/;

/**
 * Lista em uso: a salva nas configurações ou, se nunca foi salva, as mensagens iniciais da conta.
 * As iniciais vêm do servidor (só a conta titular tem textos próprios; as outras começam vazias).
 */
export const quickRepliesOf = (settings, defaults = []) => Array.isArray(settings?.quickReplies) ? settings.quickReplies : defaults;

/** Transforma um título em atalho válido: minúsculas, sem acento, só letras, números e hífen. */
export function toKey(value) {
    return String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/, '');
}

/** Problema na lista de atalhos ('' quando válida). Usada no navegador e no servidor. */
export function quickRepliesIssue(list) {
    if (list === undefined) return '';
    if (!Array.isArray(list) || list.length > QUICK_REPLY_LIMIT) return 'Lista de atalhos inválida.';
    const ids = new Set(), keys = new Set();
    for (const r of list) {
        if (!r || typeof r.id !== 'string' || !r.id || r.id.length > 100 || ids.has(r.id)) return 'Atalho com identificador inválido ou repetido.';
        if (typeof r.key !== 'string' || !KEY.test(r.key)) return 'O atalho deve ter até 20 letras minúsculas, números ou hífen.';
        if (keys.has(r.key)) return `O atalho /${r.key} está repetido.`;
        if (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 60) return 'Dê um nome de até 60 caracteres ao atalho.';
        if (typeof r.text !== 'string' || !r.text.trim() || r.text.length > QUICK_REPLY_TEXT_MAX) return `A mensagem do atalho precisa ter de 1 a ${QUICK_REPLY_TEXT_MAX} caracteres.`;
        ids.add(r.id); keys.add(r.key);
    }
    return '';
}

/**
 * slashQuery — Se o cursor está logo depois de "/palavra" (no começo do texto ou após espaço/quebra de linha),
 * devolve { start, query }; senão null. Assim "1/2" ou um link com barra não abrem a lista.
 */
export function slashQuery(value, caret) {
    const before = String(value).slice(0, caret), match = /(^|\s)\/([^\s/]{0,30})$/.exec(before);
    return match ? { start: caret - match[2].length - 1, query: match[2] } : null;
}

const fold = v => String(v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Atalhos que combinam com o que foi digitado após a barra: primeiro os que começam pelo atalho, depois por nome. */
export function matchReplies(list, query) {
    const q = fold(query).replace(/[^a-z0-9-]/g, '');
    if (!q) return [...list];
    const starts = list.filter(r => r.key.startsWith(q)), named = list.filter(r => !r.key.startsWith(q) && (r.key.includes(q) || fold(r.title).replace(/[^a-z0-9]/g, '').includes(q)));
    return [...starts, ...named];
}

/** Troca "/palavra" pelo texto do atalho e devolve o novo valor e a posição do cursor (fim do texto inserido). */
export function applyReply(value, start, caret, text) {
    const next = String(value).slice(0, start) + text + String(value).slice(caret);
    return { value: next, caret: start + text.length };
}

/* ---------- Navegador ---------- */
let menu = null, state = null;
const escape = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function close() {
    if (state?.area) { state.area.removeAttribute('aria-activedescendant'); state.area.setAttribute('aria-expanded', 'false'); }
    menu?.remove(); menu = null; state = null;
}
function paint() {
    if (!menu) {
        menu = document.createElement('div');
        menu.className = 'quick-replies'; menu.id = 'quick-replies'; menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', 'Mensagens prontas');
        // mousedown evita que a caixa perca o foco antes do clique ser tratado.
        menu.addEventListener('mousedown', event => event.preventDefault());
        menu.addEventListener('click', event => { const option = event.target.closest('[data-reply]'); if (option) choose(Number(option.dataset.reply)); });
    }
    const { area, items, active } = state;
    menu.innerHTML = items.length
        ? `<p class="quick-replies-hint">Mensagens prontas · toque (ou ↑↓ e Enter) para colocar na caixa</p>` + items.map((r, i) => `<div role="option" id="qr-${i}" data-reply="${i}" class="quick-reply ${i === active ? 'active' : ''}" aria-selected="${i === active}"><strong>/${escape(r.key)}</strong><span>${escape(r.title)}</span><small>${escape(r.text.replace(/\s+/g, ' ').slice(0, 90))}</small></div>`).join('')
        : `<p class="quick-replies-hint">Nenhum atalho com esse nome. Crie novos em Configurações → Atalhos de mensagem.</p>`;
    area.parentElement.style.position = 'relative';
    if (menu.parentElement !== area.parentElement) area.insertAdjacentElement('afterend', menu);
    area.setAttribute('aria-expanded', 'true'); area.setAttribute('aria-controls', 'quick-replies');
    if (items.length) { area.setAttribute('aria-activedescendant', 'qr-' + active); menu.querySelector('.active')?.scrollIntoView({ block: 'nearest' }); }
    else area.removeAttribute('aria-activedescendant');
}
function choose(index) {
    const { area, items, start } = state || {}, reply = items?.[index];
    if (!reply) return;
    const caret = area.selectionStart, next = applyReply(area.value, start, caret, reply.text);
    const max = Number(area.getAttribute('maxlength')) || Infinity;
    close();
    if (next.value.length > max) { area.dispatchEvent(new CustomEvent('quick-reply-too-long', { bubbles: true })); return; }
    area.value = next.value;
    area.setSelectionRange(next.caret, next.caret);
    // Mesmo evento da digitação: o rascunho e a altura da caixa se atualizam como se a pessoa tivesse escrito.
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
}

/**
 * attachQuickReplies — Liga os atalhos em toda <textarea data-quick-replies> da página (por delegação).
 * getReplies() devolve a lista atual (das configurações).
 */
export function attachQuickReplies(getReplies) {
    document.addEventListener('input', event => {
        const area = event.target;
        if (!(area instanceof HTMLTextAreaElement) || !area.hasAttribute('data-quick-replies')) return;
        const found = slashQuery(area.value, area.selectionStart), all = getReplies();
        // Conta sem nenhum atalho: a barra é só uma barra.
        if (!found || !all.length) { if (state?.area === area) close(); return; }
        const items = matchReplies(all, found.query);
        state = { area, items, start: found.start, active: 0 };
        paint();
    });
    document.addEventListener('keydown', event => {
        if (!state || event.target !== state.area) return;
        const { items } = state;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
        if (!items.length) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            state.active = (state.active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            paint();
        } else if (event.key === 'Enter' || event.key === 'Tab') {
            // Enter escolhe o atalho; nunca envia a mensagem.
            event.preventDefault(); event.stopPropagation();
            choose(state.active);
        }
    }, true);
    document.addEventListener('focusout', event => { if (state && event.target === state.area) close(); });
    document.addEventListener('click', event => { if (state && event.target !== state.area && !menu?.contains(event.target)) close(); });
}
