/**
 * Atalhos de mensagem: ao digitar "/" na caixa de resposta aparece a lista de mensagens prontas;
 * escolher uma só COLOCA o texto na caixa (nunca envia). A pessoa confere, completa e envia.
 * Os textos ficam em settings.quickReplies e são editados em Configurações; contas antigas usam os padrões.
 * Funções puras (testadas em tests/quick-replies.test.mjs) + attachQuickReplies para o navegador.
 */

export const QUICK_REPLY_LIMIT = 50;
export const QUICK_REPLY_TEXT_MAX = 4000;
const KEY = /^[a-z0-9-]{1,20}$/;

/** Mensagens iniciais do ateliê (fornecidas pela titular). */
export const DEFAULT_REPLIES = [
    { id: 'qr-avaliacao', key: 'avaliacao', title: 'Avaliação capilar online', text: `Avaliação Capilar Online ✨
Para sua segurança e um resultado impecável, responda essas perguntinhas:


1️⃣ Cor e Tom: Você possui alguma coloração ou tonalizante? Se sim, qual cor e quando foi a última aplicação?

2️⃣ Químicas de Alisamento: Já fez progressiva, selagem ou botox? Sabe me dizer se a base era formol ou ácida? (Aproximadamente quanto tempo faz a última vez?)

3️⃣ Descoloração: Possui mechas ou algum tipo de descoloração nos fios?

4️⃣ Volume: Você considera que tem pouco, muito ou uma quantidade normal de cabelo?

5️⃣ Foto Real: Por favor, me envie uma foto atual do seu cabelo (de costas e na luz natural, se possível) para eu analisar o comprimento e densidade. 📸` },
    { id: 'qr-sinal', key: 'sinal', title: 'Sinal e PIX', text: `Perfeito! Já pré -reservei esse horário aqui para você. 🖤
Para garantir a sua vaga na agenda, trabalhamos com um sinal de R$ 70,00, que depois é descontado do valor total do seu procedimento no dia.

🔑 Chave PIX: 41995683624

👤 Nome: Aline Schmidt de Camargo

_Apenas um detalhe: se precisar cancelar ou remarcar, nos avise com pelo menos 48h de antecedência para não perder o sinal, combinado?_

Assim que fizer o PIX, me manda o comprovante aqui! ✂️✨` },
    { id: 'qr-agendado', key: 'agendado', title: 'Agendamento confirmado', text: `Uhul! Tudo certo e agendado! ✂️🌈

Anota aí para não esquecer:

🗓️ Data:
⏰ Horário:
📍 Local: Youfree — Alameda Cabral, 423 - Centro

🚗 *Estacionamento Conveniado:*

Temos parceria com o estacionamento na Alameda Cabral, 349.

* *Valor:* R$ 15,00 por até 3 horas.

* *Período:* R$ 18,00.

* ⚠️ Importante: Lembre-se de pedir o carimbo na nossa recepção para garantir esse valor especial!

Dica das Gurias: Venha com o cabelo lavado de no máximo 48h e seco. Ah, traga também uma blusa ou camiseta reserva! Acidentes acontecem e assim garantimos que você saia com o look impecável. Mal podemos esperar para te atender! Até lá! 🖤

(Caso precise desmarcar ou atrasar, nos avise com pelo menos 48h de antecedência, por favor!)` },
    { id: 'qr-valores', key: 'valores', title: 'Valores de corte', text: `💇🏻‍♀️ Seguem os valores de corte:

* *Corte Manutenção (Pontas):* R$ 130,00

* *Corte Mudança (Design/Camadas):* R$ 160,00

* *Corte Cacheado (Especializado):* R$ 180,00
_(Incluso lavagem e finalização nas três opções! )_

💆🏻‍♀️*Combos de Corte + Tratamento:*

* *Combo Red Iron + Ozonioterapia:* R$ 350,00
_(Inclui: Corte + Shampoo de tratamento + Nutrição ou Hidratação + Acidificação Red Iron + Ozonioterapia)_

* *Combo Ritual Kérastase:* R$ 395,00
_(Inclui: Corte + Tratamento de Luxo Kérastase personalizado)_

💵 *Pagamento:* Valores válidos para Pix ou dinheiro. No cartão de crédito, há o acréscimo da taxa da maquininha.

Qual das opções você prefere agendar?` },
    { id: 'qr-boasvindas', key: 'boasvindas', title: 'Boas-vindas (estamos atendendo)', text: `Olá! Que bom ter você por aqui! 🖤

Aqui é a Hanne e a Aline! Somos cabeleireiras alternativas. No momento estamos atendendo, mas já queremos adiantar o seu contato.


Por favor, nos envie:

* *Seu nome:*

* *Serviço desejado:*

* *Foto de inspiração do seu objetivo*

Assim que liberarmos as mãos, já te respondemos! ✨✂️` }
];

/** Lista em uso: a salva nas configurações ou, se nunca foi salva, a padrão. */
export const quickRepliesOf = settings => Array.isArray(settings?.quickReplies) ? settings.quickReplies : DEFAULT_REPLIES;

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
        const found = slashQuery(area.value, area.selectionStart);
        if (!found) { if (state?.area === area) close(); return; }
        const items = matchReplies(getReplies(), found.query);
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
