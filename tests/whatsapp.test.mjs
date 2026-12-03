/** Regras comuns do canal de WhatsApp (independentes do provedor). Fluxos completos: meta-cloud.test.mjs e baileys.test.mjs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { handleWhatsApp } from '../lib/whatsapp-handler.mjs';
import { encrypt,decrypt,windowOpen,validateMedia,peerOf,phone } from '../lib/whatsapp-domain.mjs';
const master=btoa('1'.repeat(32)), origin='https://hanne.test';
function database() {
  const sqlite=new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('../drizzle/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
  const db={sqlite,prepare(sql){ return {bind(...args){return {sql,args,async first(){return sqlite.prepare(sql).get(...args);},async all(){return {results:sqlite.prepare(sql).all(...args)};},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};}};}};},async batch(ss){sqlite.exec('BEGIN IMMEDIATE');try {const r=ss.map(s=>({meta:{changes:Number(sqlite.prepare(s.sql).run(...s.args).changes)}}));sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
  return {DB:db,WHATSAPP_ENCRYPTION_KEY:master};
}
const req=(path,method='GET',body=null,user='a',extra={})=>new Request(origin+'/api/whatsapp/'+path,{method,headers:{...(user?{'oai-authenticated-user-id':user}:{}),Origin:origin,...(body?{'Content-Type':'application/json'}:{}),...extra},...(body?{body:JSON.stringify(body)}:{})});
test('segredos usam AES-GCM por conta; janela de 24 h não aceita datas futuras',async()=>{const cipher=await encrypt('segredo',master,'a');assert.equal(await decrypt(cipher,master,'a'),'segredo');await assert.rejects(()=>decrypt(cipher,master,'b'));assert.equal(windowOpen(new Date(Date.now()-86400000).toISOString()),false);assert.equal(windowOpen(new Date(Date.now()-60000).toISOString()),true);assert.equal(windowOpen(new Date(Date.now()+10000).toISOString()),false);});
test('APIs exigem identidade e origem; demonstração não envia nem conecta',async()=>{const env=database();assert.equal((await handleWhatsApp(req('connection','GET',null,null),env)).status,401);assert.equal((await handleWhatsApp(req('connection','POST',{},'a',{Origin:'https://evil.test'}),env)).status,403);assert.equal((await handleWhatsApp(req('connection','POST',{},'a',{'X-Atelier-Dataset':'example'}),env)).status,403);assert.equal((await handleWhatsApp(req('connection','GET'),env)).status,200);});
test('provedor desconhecido é recusado sem criar canal',async()=>{const env=database();const r=await handleWhatsApp(req('connection','POST',{provider:'outro',apiKey:'x'.repeat(20)}),env);assert.equal(r.status,400);assert.equal(env.DB.sqlite.prepare('SELECT count(*) n FROM wa_connections').get().n,0);});
test('mídia valida bytes, MIME e limites; telefone e BSUID são normalizados sem adivinhação',async()=>{assert.equal(await validateMedia(new File([new Uint8Array([137,80,78,71,13,10,26,10])],'x.png',{type:'image/png'})),'image');await assert.rejects(()=>validateMedia(new File(['fake'],'x.png',{type:'image/png'})));await assert.rejects(()=>validateMedia(new File(['OggS fake'],'x.ogg',{type:'audio/ogg'})));assert.equal(peerOf({fromUserId:'US.123'}),'US.123');assert.equal(phone('+55 (11) 99999-9999'),'+5511999999999');assert.equal(phone('123'),'');});

test('filtros da caixa: sem resposta, em andamento, pendentes, não lidas, resolvidas e todas', async () => {
  const { matchesFilter, WA_FILTERS } = await import('../public/whatsapp.js');
  const novo = { resolved: 0, unread: 1, last_inbound: '2026-12-02T10:00:00.000Z', last_reply: null };
  const respondida = { resolved: 0, unread: 0, last_inbound: '2026-12-02T10:00:00.000Z', last_reply: '2026-12-02T10:05:00.000Z' };
  const voltouAEscrever = { resolved: 0, unread: 1, last_inbound: '2026-12-02T11:00:00.000Z', last_reply: '2026-12-02T10:05:00.000Z' };
  const iniciadaPeloAtelie = { resolved: 0, unread: 0, last_inbound: null, last_reply: '2026-12-02T09:00:00.000Z' };
  const resolvida = { resolved: 1, unread: 0, last_inbound: '2026-12-02T10:00:00.000Z', last_reply: '2026-12-02T10:05:00.000Z' };
  const all = [novo, respondida, voltouAEscrever, iniciadaPeloAtelie, resolvida], pick = f => all.filter(t => matchesFilter(t, f));
  assert.deepEqual(WA_FILTERS.map(([k]) => k), ['open', 'unanswered', 'progress', 'unread', 'all', 'resolved']);
  assert.deepEqual(pick('unanswered'), [novo, voltouAEscrever]);
  assert.deepEqual(pick('progress'), [respondida, iniciadaPeloAtelie]);
  assert.deepEqual(pick('open'), [novo, respondida, voltouAEscrever, iniciadaPeloAtelie]);
  assert.deepEqual(pick('unread'), [novo, voltouAEscrever]);
  assert.deepEqual(pick('resolved'), [resolvida]);
  assert.equal(pick('all').length, 5);
});

test('resposta que falhou ou automática não tira a conversa de "Sem resposta"; pelo celular ou na fila conta', async () => {
  const { matchesFilter } = await import('../public/whatsapp.js');
  const env = database(), sql = env.DB.sqlite;
  sql.prepare("INSERT INTO wa_connections (user_id,id,phone,phone_id,waba_id,status,provider_status,updated_at,provider) VALUES ('a','ch','5511999990000','pull','','ready','READY',1,'baileys')").run();
  const thread = id => sql.prepare("INSERT INTO wa_threads (id,channel_id,peer,name,last_inbound,last_at,resolved) VALUES (?,'ch',?,?,'2026-12-02T10:00:00.000Z','2026-12-02T10:10:00.000Z',0)").run(id, id, id);
  const msg = (thread, direction, status, at, auto = null) => sql.prepare("INSERT INTO wa_messages (id,channel_id,thread_id,direction,type,body,status,at,auto) VALUES (?,'ch',?,?,'text','x',?,?,?)").run(crypto.randomUUID(), thread, direction, status, at, auto);
  for (const id of ['falhou', 'automatica', 'nota', 'celular', 'fila']) { thread(id); msg(id, 'in', 'received', '2026-12-02T10:00:00.000Z'); }
  msg('falhou', 'out', 'failed', '2026-12-02T10:10:00.000Z');
  msg('automatica', 'out', 'sent', '2026-12-02T10:01:00.000Z', 'busy');
  msg('nota', 'note', 'note', '2026-12-02T10:05:00.000Z');
  msg('celular', 'out', 'sent', '2026-12-02T10:10:00.000Z');
  msg('fila', 'out', 'queued', '2026-12-02T10:10:00.000Z');
  const { threads } = await (await handleWhatsApp(req('threads'), env)).json();
  const by = Object.fromEntries(threads.map(t => [t.id, t]));
  for (const id of ['falhou', 'automatica', 'nota']) assert.equal(matchesFilter(by[id], 'unanswered'), true, id);
  for (const id of ['celular', 'fila']) assert.equal(matchesFilter(by[id], 'progress'), true, id);
  // A conversa aberta sozinha também traz last_reply, para não "voltar" de filtro ao abrir.
  const one = await (await handleWhatsApp(req('thread/celular'), env)).json();
  assert.equal(one.thread.last_reply, '2026-12-02T10:10:00.000Z');
});
