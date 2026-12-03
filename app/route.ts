/**
 * Entrada HTTP principal autenticada. Entrega HTML e módulos estáticos; a interface de negócio é controlada por public/app.js, e não por uma árvore React de páginas.
 * Referências: docs/DOCUMENTACAO_TECNICA.md.
 */
import { env } from 'cloudflare:workers';
import { renewSession, salonIdentity } from '../lib/salon-auth.mjs';
import { pageHeaders } from '../lib/security-headers.mjs';
export const dynamic = 'force-dynamic';
/**
 * GET — Autentica o acesso e entrega a página HTML do sistema.
 */
export async function GET(request: Request) {
    const user = await salonIdentity(request, env.DB);
    // salonIdentity só devolve contas existentes e ativas (um salão desativado volta para o login).
    if (!user)
        return Response.redirect(new URL('/login', request.url), 302);
    // Abrir o sistema renova o prazo da sessão (30 dias a partir do último uso).
    const renewed = await renewSession(request, env.DB);
    return new Response(`<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#f7f1f1"><meta name="description" content="Atendimentos pelo WhatsApp, tarefas e lista de compras do ateliê em uma rotina simples."><title>Hanne · Atendimento do ateliê</title><link rel="icon" href="/favicon.svg"><script src="/theme-boot.js?v=essencial-7"></script><link rel="stylesheet" href="/style.css?v=essencial-7"><link rel="stylesheet" href="/theme.css?v=essencial-7"><link rel="stylesheet" href="/atelier.css?v=essencial-7"><link rel="stylesheet" href="/glass.css?v=essencial-7"><link rel="stylesheet" href="/refino.css?v=essencial-7"><link rel="stylesheet" href="/conversas.css?v=essencial-7"></head><body><div id="app"><main class="boot"><div class="brand-name">hanne.</div><p>Preparando seu espaço privado…</p></main></div><div id="overlay-root"></div><div id="toast" role="status" aria-live="polite"></div><script type="module" src="/app.js?v=essencial-7"></script></body></html>`, { headers: pageHeaders(request, renewed ? { 'Set-Cookie': renewed } : {}) });
}
