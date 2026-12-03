/** Atalhos de mensagem: "/" abre a lista, escolher só coloca o texto na caixa, textos editáveis e validados. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { quickRepliesOf, quickRepliesIssue, slashQuery, matchReplies, applyReply, toKey } from '../public/quick-replies.js';
import { quickReplyDefaults } from '../lib/owner-replies.mjs';
import { blankState, validateState } from '../public/domain.js';

const TITULAR = { owner_id: 'x', role: 'admin', disabled: 0 }, ALINE = quickReplyDefaults(TITULAR, false);

test('a conta titular (Aline) começa com as 5 mensagens do ateliê, com atalhos únicos e válidos', () => {
    assert.deepEqual(ALINE.map(r => r.key), ['avaliacao', 'sinal', 'agendado', 'valores', 'boasvindas']);
    assert.equal(quickRepliesIssue(ALINE), '');
    assert.match(ALINE[1].text, /Chave PIX: 41995683624/);
    assert.match(ALINE[3].text, /Combo Ritual Kérastase:\* R\$ 395,00/);
    assert.ok(ALINE.every(r => !/^\s|\s$/.test(r.text)), 'sem linhas em branco sobrando no começo ou no fim');
});

test('textos da Aline só na conta dela: outro salão e a demonstração começam sem atalhos', () => {
    assert.deepEqual(quickReplyDefaults({ owner_id: 'y', role: 'member', disabled: 0 }, false), [], 'salão convidado');
    assert.deepEqual(quickReplyDefaults(TITULAR, true), [], 'demonstração da titular também não traz PIX real');
    assert.deepEqual(quickReplyDefaults(null, false), []);
    // Cada chamada devolve uma cópia: mexer numa não muda a próxima conta.
    ALINE[0].title = 'mexido';
    assert.equal(quickReplyDefaults(TITULAR, false)[0].title, 'Avaliação capilar online');
});

test('o código público (navegador) não traz PIX, nome nem endereço da Aline', () => {
    for (const file of readdirSync(new URL('../public/', import.meta.url)).filter(f => /\.(js|html|css)$/.test(f))) {
        const source = readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
        for (const secret of ['41995683624', 'Schmidt de Camargo', 'Alameda Cabral']) assert.equal(source.includes(secret), false, `${secret} em public/${file}`);
    }
});

test('conta que nunca editou usa a lista inicial da conta; lista salva (mesmo vazia) é respeitada', () => {
    assert.equal(quickRepliesOf(blankState().settings, ALINE), ALINE);
    assert.deepEqual(quickRepliesOf(blankState().settings), [], 'sem lista inicial, nenhum atalho');
    assert.deepEqual(quickRepliesOf({ quickReplies: [] }, ALINE), []);
});

test('a barra só abre a lista no começo do texto ou depois de espaço', () => {
    assert.deepEqual(slashQuery('/', 1), { start: 0, query: '' });
    assert.deepEqual(slashQuery('Oi! /val', 8), { start: 4, query: 'val' });
    assert.deepEqual(slashQuery('linha\n/si', 9), { start: 6, query: 'si' });
    assert.equal(slashQuery('1/2', 3), null);
    assert.equal(slashQuery('https://x.com/a', 15), null);
    assert.equal(slashQuery('/valores agora', 14), null, 'depois de um espaço a lista fecha');
});

test('busca pelo atalho e pelo nome, sem acento', () => {
    assert.deepEqual(matchReplies(quickReplyDefaults(TITULAR, false), 'va').map(r => r.key), ['valores', 'avaliacao'], 'quem começa com o texto vem primeiro');
    assert.deepEqual(matchReplies(quickReplyDefaults(TITULAR, false), 'pix').map(r => r.key), ['sinal']);
    assert.deepEqual(matchReplies(quickReplyDefaults(TITULAR, false), 'AVALIAÇÃO').map(r => r.key), ['avaliacao']);
    assert.equal(matchReplies(quickReplyDefaults(TITULAR, false), '').length, 5);
    assert.deepEqual(matchReplies(quickReplyDefaults(TITULAR, false), 'xyz'), []);
});

test('escolher substitui só o "/palavra" e mantém o resto do texto', () => {
    const r = applyReply('Oi Ana! /val obrigada', 8, 12, 'TEXTO');
    assert.deepEqual(r, { value: 'Oi Ana! TEXTO obrigada', caret: 13 });
});

test('atalho cria chave a partir do nome', () => {
    assert.equal(toKey('Pós-procedimento Ç!'), 'pos-procedimento-c');
    assert.equal(toKey('   '), '');
});

test('validação recusa atalho repetido, vazio ou longo demais — no navegador e no servidor', () => {
    const base = blankState(), ok = structuredClone(base);
    ok.settings.quickReplies = [{ id: 'a', key: 'oi', title: 'Oi', text: 'Olá!' }];
    assert.doesNotThrow(() => validateState(ok));
    const cases = [
        [{ id: 'a', key: 'oi', title: 'Oi', text: 'x' }, { id: 'b', key: 'oi', title: 'Oi 2', text: 'y' }],
        [{ id: 'a', key: 'Com Espaço', title: 'Oi', text: 'x' }],
        [{ id: 'a', key: 'oi', title: '', text: 'x' }],
        [{ id: 'a', key: 'oi', title: 'Oi', text: '   ' }],
        [{ id: 'a', key: 'oi', title: 'Oi', text: 'x'.repeat(4001) }],
        'texto'
    ];
    for (const list of cases) { const s = structuredClone(base); s.settings.quickReplies = list; assert.throws(() => validateState(s)); }
});
