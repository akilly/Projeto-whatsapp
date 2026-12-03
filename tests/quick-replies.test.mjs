/** Atalhos de mensagem: "/" abre a lista, escolher só coloca o texto na caixa, textos editáveis e validados. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_REPLIES, quickRepliesOf, quickRepliesIssue, slashQuery, matchReplies, applyReply, toKey } from '../public/quick-replies.js';
import { blankState, validateState } from '../public/domain.js';

test('vem com as 5 mensagens do ateliê, com atalhos únicos e válidos', () => {
    assert.deepEqual(DEFAULT_REPLIES.map(r => r.key), ['avaliacao', 'sinal', 'agendado', 'valores', 'boasvindas']);
    assert.equal(quickRepliesIssue(DEFAULT_REPLIES), '');
    assert.match(DEFAULT_REPLIES[1].text, /Chave PIX: 41995683624/);
    assert.match(DEFAULT_REPLIES[3].text, /Combo Ritual Kérastase:\* R\$ 395,00/);
    assert.ok(DEFAULT_REPLIES.every(r => !/^\s|\s$/.test(r.text)), 'sem linhas em branco sobrando no começo ou no fim');
});

test('conta que nunca editou usa os padrões; lista salva (mesmo vazia) é respeitada', () => {
    assert.equal(quickRepliesOf(blankState().settings), DEFAULT_REPLIES);
    assert.deepEqual(quickRepliesOf({ quickReplies: [] }), []);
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
    assert.deepEqual(matchReplies(DEFAULT_REPLIES, 'va').map(r => r.key), ['valores', 'avaliacao'], 'quem começa com o texto vem primeiro');
    assert.deepEqual(matchReplies(DEFAULT_REPLIES, 'pix').map(r => r.key), ['sinal']);
    assert.deepEqual(matchReplies(DEFAULT_REPLIES, 'AVALIAÇÃO').map(r => r.key), ['avaliacao']);
    assert.equal(matchReplies(DEFAULT_REPLIES, '').length, 5);
    assert.deepEqual(matchReplies(DEFAULT_REPLIES, 'xyz'), []);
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
