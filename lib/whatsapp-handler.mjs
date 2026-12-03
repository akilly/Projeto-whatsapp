/** Canal de WhatsApp por conta. Provedores: Baileys (conector no computador do ateliê) e Meta Cloud API (oficial).
 * Configuração cifrada, caixa de conversas persistente e eventos deduplicados.
 * Não importa nem altera snapshots, agendamentos, pagamentos ou clientes.
 */
import { ChannelError, EVENTS, phone, peerOf, windowOpen, encrypt, decrypt, validateMedia, mediaMime } from './whatsapp-domain.mjs';
import { classify as aiClassify, takeQuota } from './ai.mjs';
import { GAP_HOURS, normalizeConfig, mergeConfig, renderTemplate, isGreetingOnly, dueRule, priorityFor, TEMPLATES } from './automation.mjs';
import { metaRequest, metaErrorReason, numericID, safeMetaMediaURL, verifyMetaSignature, normalizeMetaEvents } from './meta-cloud.mjs';
const MAX_BODY = 17 * 1024 * 1024;
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const one = (db, sql, ...args) => stmt(db, sql, ...args).first();
const all = async (db, sql, ...args) => (await stmt(db, sql, ...args).all()).results;
const run = (db, sql, ...args) => stmt(db, sql, ...args).run();
const channel = (db, user) => one(db, 'SELECT * FROM wa_connections WHERE user_id = ?', user);
const cleanMessage = m => ({ id: m.id, direction: m.direction, type: m.type, body: m.body, status: m.status === 'sending' && Date.now() - Date.parse(m.at) > 60000 ? 'uncertain' : m.status, error: m.error, at: m.at, hasMedia: !!m.media, auto: m.auto || null, quoteId: m.quote_id || null, quoteBody: m.quote_body || null });
/** Toda novidade aumenta a revisão do canal; a tela espera por ela (/updates) e atualiza na hora. */
const bump = (db, channelId) => stmt(db, 'UPDATE wa_connections SET rev=rev+1 WHERE id=?', channelId);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Prévia da última mensagem na lista de conversas, como no WhatsApp. */
const previewOf = (type, body) => String(type === 'image' ? '📷 ' + (body || 'Foto') : type === 'audio' ? '🎤 Áudio' : body || 'Mensagem').replace(/\s+/g, ' ').slice(0, 140);
/** Limita inclusive corpos chunked; não confia só no Content-Length. */
async function readBounded(request, max = MAX_BODY) {
  if (Number(request.headers.get('content-length')) > max) throw new ChannelError('Arquivo ou requisição excedeu o limite.', 413);
  const reader = request.body?.getReader(); if (!reader) return new Uint8Array();
  const chunks = []; let length = 0;
  while (true) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > max) { await reader.cancel(); throw new ChannelError('Arquivo ou requisição excedeu o limite.', 413); } chunks.push(value); }
  const result = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; } return result;
}
async function bodyJSON(request) { try { return JSON.parse(new TextDecoder().decode(await readBounded(request, 20000))); } catch (e) { if (e instanceof ChannelError) throw e; throw new ChannelError('Dados inválidos. Confira os campos.'); } }
/** Retorna apenas informações operacionais; nunca valores cifrados ou chaves. */
function publicConnection(c, master) {
  // Provedor removido (YCloud): o histórico continua visível, mas a conexão aparece desconectada.
  if (c && !['baileys','meta'].includes(c.provider)) c = { ...c, status:'disconnected' };
  return { available: !!master, hasSavedKey: c?.provider === 'baileys' && !!c?.api_key, connected: c?.status === 'ready', status: c?.status || 'disconnected', phone: c?.phone && !c.phone.startsWith('pending:') ? c.phone : '', provider: c?.provider || 'meta', providerStatus: c?.provider_status || '', lastWebhook: c?.last_webhook || null };
}
/** Mostra etapas reais. O verifyToken só verifica callback; não autoriza mensagens. */
async function describeConnection(request,env,c){
  if(c?.provider==='baileys')return describeBaileys(env,c);
  const result=publicConnection(c,env.WHATSAPP_ENCRYPTION_KEY);
  if(c?.provider==='meta'&&c.api_key){
    Object.assign(result,{callbackURL:new URL('/api/whatsapp/meta-webhook/'+c.id,request.url).href,verifyToken:c.verify_token?await decrypt(c.verify_token,env.WHATSAPP_ENCRYPTION_KEY,c.user_id):'',phoneId:c.phone_id,wabaId:c.waba_id,webhookVerifiedAt:c.webhook_verified_at,subscribedAt:c.subscribed_at,lastInbound:c.meta_last_inbound,setupError:c.connection_error||'',credentialsVerified:true});
  }
  return result;
}
/* ---------- Baileys no computador do ateliê: o conector chama o site (sem túnel nem domínio) ----------
 * O conector faz POST /api/whatsapp/bridge/sync a cada poucos segundos com status, QR, eventos e resultados de envio,
 * e recebe confirmações, a fila de envio e comandos (pair/logout). A chave só fica guardada como hash (wa_bridge)
 * e cifrada em api_key. Anexos ficam no Workers KV (binding MEDIA), por 30 dias. */
const BRIDGE_ONLINE_MS = 45000, BRIDGE_MIMES = ['image/jpeg','image/png','audio/aac','audio/amr','audio/mpeg','audio/mp4','audio/ogg'];
const hexOf = buffer => Array.from(new Uint8Array(buffer), x => x.toString(16).padStart(2,'0')).join('');
export const bridgeKeyHash = async key => hexOf(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('hanne-bridge:' + key)));
const BRIDGE_KEY = /^[A-Za-z0-9_-]{32,160}$/;
/** Identifica o conector pela chave (Bearer). Só canais Baileys. */
async function bridgeAuth(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{32,160})$/.exec(request.headers.get('authorization') || '');
  if (!match) return null;
  const b = await one(env.DB, 'SELECT * FROM wa_bridge WHERE key_hash=?', await bridgeKeyHash(match[1]));
  const c = b && await one(env.DB, 'SELECT * FROM wa_connections WHERE id=?', b.channel_id);
  return c?.provider === 'baileys' ? { b, c } : null;
}
async function connectBaileys(request,env,user,input){
  if(!env.WHATSAPP_ENCRYPTION_KEY)throw new ChannelError('Configuração segura do servidor indisponível.',503);
  const old=await channel(env.DB,user);
  let key=String(input.bridgeKey||'').trim();
  // Sem chave digitada: reaproveita a que já está guardada (cifrada) deste salão. Assim reconectar não pede a chave de novo.
  if(!key&&old?.provider==='baileys'&&old.api_key)key=await decrypt(old.api_key,env.WHATSAPP_ENCRYPTION_KEY,user).catch(()=>'');
  if(!BRIDGE_KEY.test(key))throw new ChannelError('Cole a chave mostrada pelo instalador do conector (32 a 160 letras, números, - ou _).');
  const hash=await bridgeKeyHash(key),id=old?.id||crypto.randomUUID();
  const taken=await one(env.DB,'SELECT channel_id FROM wa_bridge WHERE key_hash=?',hash);
  if(taken&&taken.channel_id!==id)throw new ChannelError('Esta chave já está em uso por outra conta. Gere outra chave reinstalando o conector.',409);
  const cipher=await encrypt(key,env.WHATSAPP_ENCRYPTION_KEY,user);
  // A conexão nasce aguardando o conector; ele recebe o comando de gerar o QR na próxima sincronização.
  await env.DB.batch([
    stmt(env.DB,`INSERT INTO wa_connections (user_id,id,phone,phone_id,waba_id,api_key,webhook_secret,provider,status,provider_status,updated_at)
      VALUES (?,?,?,'pull','',?,NULL,'baileys','pairing','QR_PENDING',?) ON CONFLICT(user_id) DO UPDATE SET phone_id='pull',waba_id='',api_key=excluded.api_key,webhook_secret=NULL,verify_token=NULL,provider='baileys',status='pairing',provider_status='QR_PENDING',connection_error=NULL,updated_at=excluded.updated_at`,user,id,old?.phone||'pending:'+id,cipher,Date.now()),
    stmt(env.DB,`INSERT INTO wa_bridge (channel_id,key_hash,status,command) VALUES (?,?,'offline','pair')
      ON CONFLICT(channel_id) DO UPDATE SET key_hash=excluded.key_hash,command='pair',qr=NULL,qr_until=NULL`,id,hash)
  ]);
  return json(await describeBaileys(env,await channel(env.DB,user)));
}
/** Trocar de número (só com o WhatsApp desconectado): guarda as conversas do número atual e abre um canal novo, vazio, para o próximo. */
async function switchLine(env,user,c){
  if(c?.provider!=='baileys'||c.status!=='disconnected')throw new ChannelError('Desconecte o WhatsApp antes de trocar de número.',409);
  if(!c.api_key)throw new ChannelError('Cadastre a chave do conector em Configurações primeiro.',409);
  if(c.phone.startsWith('pending:'))return;
  const id=crypto.randomUUID();
  await env.DB.batch([
    stmt(env.DB,'INSERT INTO wa_lines (user_id,phone,channel_id,archived_at) VALUES (?,?,?,?) ON CONFLICT(user_id,phone) DO UPDATE SET channel_id=excluded.channel_id,archived_at=excluded.archived_at',user,c.phone,c.id,Date.now()),
    stmt(env.DB,"UPDATE wa_bridge SET channel_id=?,command='pair',qr=NULL,qr_until=NULL WHERE channel_id=?",id,c.id),
    stmt(env.DB,"UPDATE wa_connections SET id=?,phone=?,status='pairing',provider_status='QR_PENDING',connection_error=NULL,rev=rev+1,updated_at=? WHERE user_id=?",id,'pending:'+id,Date.now(),user)
  ]);
}
/** Estado lido do banco: o site nunca chama o computador. */
async function describeBaileys(env,c){
  const result=publicConnection(c,env.WHATSAPP_ENCRYPTION_KEY);
  // Números anteriores cujas conversas ficaram guardadas (voltam se esse número for reconectado).
  result.savedLines=c?(await all(env.DB,'SELECT phone FROM wa_lines WHERE user_id=? ORDER BY archived_at DESC',c.user_id)).map(r=>r.phone):[];
  result.lineId=c?.id||'';
  if(!c||c.status==='disconnected'){
    // Desconectado: o número não é mais "o número da conexão"; fica só como último número, para reconectar ou trocar.
    return Object.assign(result,{phone:'',lastPhone:result.phone});
  }
  const b=await one(env.DB,'SELECT * FROM wa_bridge WHERE channel_id=?',c.id),now=Date.now();
  const online=!!b?.seen_at&&now-b.seen_at<BRIDGE_ONLINE_MS;
  Object.assign(result,{bridgeOnline:online,bridgeSeenAt:b?.seen_at?new Date(b.seen_at).toISOString():null,mediaAvailable:!!env.MEDIA,phone:c.phone.startsWith('pending:')?'':c.phone,
    connected:c.status==='ready'&&online,qr:online&&c.status==='pairing'&&b.qr&&b.qr_until>now?b.qr:null});
  if(c.status==='wrong_number')result.setupError=c.connection_error||'O QR foi lido por outro número. Use o número já vinculado, ou desconecte e use Trocar de número em Configurações.';
  else if(!b?.seen_at)result.setupError='Aguardando o conector do computador. Confira se o instalador terminou e se o computador está ligado.';
  else if(!online)result.setupError='O conector do computador não se comunica desde '+new Date(b.seen_at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'})+'. Confira se o computador está ligado e com internet.';
  return result;
}
/** Sincronização: estado do conector, eventos recebidos, resultados de envio → confirmações, fila e comandos. */
async function bridgeSync(request,env){
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  const auth=await bridgeAuth(request,env);
  if(!auth)return json({error:'Chave do conector não cadastrada no ateliê.'},401);
  const {b}=auth;let {c}=auth;
  let input;try{input=JSON.parse(new TextDecoder().decode(await readBounded(request,1024*1024)));}catch(e){if(e instanceof ChannelError)throw e;throw new ChannelError('Sincronização inválida.');}
  const now=Date.now();
  if(c.status==='disconnected'){
    if(b.command||now-(b.seen_at||0)>20000)await run(env.DB,'UPDATE wa_bridge SET command=NULL,seen_at=?,status=? WHERE channel_id=?',now,'disconnected',c.id);
    return json({ack:[],resultsAck:[],outbox:[],command:b.command==='logout'?'logout':null,disconnected:true,interval:15});
  }
  const reported=['disconnected','pairing','reconnecting','ready','wrong_number'].includes(input.status)?input.status:'reconnecting';
  const actual=phone(input.phone)||'';
  const qr=reported==='pairing'&&typeof input.qr==='string'&&input.qr.length<100000&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(input.qr)?input.qr:null;
  let command=b.command||null,problem=null;
  // Um número por canal: não mistura históricos de números diferentes.
  if(actual&&!c.phone.startsWith('pending:')&&actual!==c.phone){command='logout';problem='O QR foi lido por outro número. Use o número já vinculado, ou desconecte e use Trocar de número em Configurações.';}
  else if(actual&&c.phone.startsWith('pending:')){
    try{
      const line=await one(env.DB,'SELECT channel_id FROM wa_lines WHERE user_id=? AND phone=?',c.user_id,actual);
      if(line&&line.channel_id!==c.id){
        // Número que já teve conversas aqui: volta para o canal guardado (as conversas reaparecem) e descarta o canal vazio.
        await env.DB.batch([
          stmt(env.DB,'DELETE FROM wa_contacts WHERE channel_id=?',c.id),
          stmt(env.DB,'UPDATE wa_bridge SET channel_id=? WHERE channel_id=?',line.channel_id,c.id),
          stmt(env.DB,'UPDATE wa_connections SET id=?,phone=?,rev=rev+1 WHERE user_id=? AND id=? AND phone=?',line.channel_id,actual,c.user_id,c.id,c.phone),
          stmt(env.DB,'DELETE FROM wa_lines WHERE user_id=? AND phone=?',c.user_id,actual)
        ]);
        c={...c,id:line.channel_id,phone:actual};
      }else{await run(env.DB,'UPDATE wa_connections SET phone=? WHERE id=? AND phone=?',actual,c.id,c.phone);c={...c,phone:actual};}
    }
    catch{command='logout';problem='Este número já está vinculado a outra conta do sistema.';}
  }
  // O próprio conector também recusa número diferente (sem informar qual); o aviso permanece até novo QR.
  if(!problem&&reported==='wrong_number')problem='O QR foi lido por outro número. Use o número já vinculado, ou desconecte e use Trocar de número em Configurações.';
  const status=problem?'wrong_number':reported==='ready'&&actual?'ready':reported==='pairing'?'pairing':c.status==='wrong_number'?'wrong_number':'reconnecting';
  if(c.status!==status||(problem&&c.connection_error!==problem))await run(env.DB,"UPDATE wa_connections SET status=?,provider_status=?,connection_error=?,rev=rev+1 WHERE id=? AND status!='disconnected'",status,status.toUpperCase(),problem,c.id);
  c={...c,status};
  // Eventos: mesmo processamento atômico e deduplicado dos webhooks.
  const ack=[];
  for(const event of Array.isArray(input.events)?input.events.slice(0,50):[]){
    if(typeof event?.id!=='string'||!event.id||event.id.length>200)continue;
    const sender=phone(event.whatsappInboundMessage?.to||event.whatsappMessage?.from);
    if(!sender||sender!==c.phone){ack.push(event.id);continue;}
    try{await processChannelEvent(env,c,event);ack.push(event.id);}
    catch(error){if(error instanceof ChannelError){ack.push(event.id);continue;}break;}
  }
  // Resultados do envio feito pelo conector. read/delivered nunca regridem.
  const resultsAck=[];
  for(const result of Array.isArray(input.results)?input.results.slice(0,50):[]){
    const requestId=String(result?.requestId||'');if(!/^[\w-]{16,100}$/.test(requestId))continue;
    const state=result.status==='accepted'?'accepted':result.status==='failed'?'failed':'uncertain';
    const providerId=typeof result.providerId==='string'&&result.providerId&&result.providerId.length<=512?result.providerId:null;
    const error=state==='failed'?String(result.error||'O WhatsApp recusou a mensagem.').slice(0,300):state==='uncertain'?'Sem confirmação do conector. Confira no celular antes de reenviar.':null;
    const apply=id=>env.DB.batch([
      stmt(env.DB,"UPDATE wa_messages SET provider_id=COALESCE(?,provider_id),status=CASE WHEN status IN ('queued','sending','uncertain') THEN ? ELSE status END,error=CASE WHEN status IN ('queued','sending','uncertain') THEN ? ELSE error END WHERE channel_id=? AND request_id=?",id,state,error,c.id,requestId),
      stmt(env.DB,"UPDATE wa_threads SET last_status=? WHERE channel_id=? AND last_direction='out' AND id=(SELECT thread_id FROM wa_messages WHERE channel_id=? AND request_id=?)",state==='accepted'?'sent':state,c.id,c.id,requestId),
      stmt(env.DB,'DELETE FROM wa_outbox WHERE channel_id=? AND request_id=?',c.id,requestId),
      bump(env.DB,c.id)
    ]);
    // Se o id do WhatsApp já existir (ex.: eco registrado antes), grava o resultado sem ele: um item nunca trava a sincronização.
    try{await apply(providerId);}catch{await apply(null);}
    resultsAck.push(requestId);
  }
  // Nomes dos contatos: o salvo na agenda do celular e o do perfil do WhatsApp (conector versão 3 em diante).
  const contacts=Array.isArray(input.contacts)?input.contacts.slice(0,500):[];
  const contactRows=[];
  for(const k of contacts){
    const peer=phone(k?.phone),name=cleanName(k?.name),push=cleanName(k?.notify);
    if(peer&&(name||push))contactRows.push(stmt(env.DB,'INSERT INTO wa_contacts (channel_id,peer,name,push_name,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(channel_id,peer) DO UPDATE SET name=COALESCE(excluded.name,wa_contacts.name),push_name=COALESCE(excluded.push_name,wa_contacts.push_name),updated_at=excluded.updated_at',c.id,peer,name,push,now));
  }
  for(let i=0;i<contactRows.length;i+=100)await env.DB.batch([...contactRows.slice(i,i+100),bump(env.DB,c.id)]);
  // Automação (solicitação da cliente, boas-vindas e "estou ocupada") e fila de envio.
  if(status==='ready'&&command!=='logout')await automationTick(env,c).catch(e=>console.error('automação',e?.message||e));
  let outbox=status==='ready'&&command!=='logout'?await claimOutbox(env,c,now):[];
  // Grava o estado do conector só quando muda (ou a cada ~10 s), poupando gravações do plano gratuito.
  if(b.status!==reported||(b.phone||'')!==actual||(b.qr||null)!==qr||!b.seen_at||now-b.seen_at>10000||b.command)
    await run(env.DB,'UPDATE wa_bridge SET status=?,phone=?,qr=?,qr_until=?,seen_at=?,command=NULL WHERE channel_id=?',reported,actual,qr,qr?now+55000:null,now,c.id);
  // Conector versão 3: espera aqui (até ~20 s) por uma mensagem a enviar ou um comando, para a resposta sair na hora.
  if(input.wait===true&&status==='ready'&&command!=='logout'&&!outbox.length&&!problem){
    const until=Date.now()+(env.BRIDGE_WAIT_MS??20000);
    for(let round=1;Date.now()<until&&!request.signal?.aborted;round++){
      await sleep(env.BRIDGE_POLL_MS??1000);
      const due=await one(env.DB,'SELECT (SELECT command FROM wa_bridge WHERE channel_id=?) command,EXISTS(SELECT 1 FROM wa_outbox WHERE channel_id=? AND (claimed_at IS NULL OR claimed_at<?)) due',c.id,c.id,Date.now()-120000);
      if(due?.command){command=due.command;await run(env.DB,'UPDATE wa_bridge SET command=NULL WHERE channel_id=?',c.id);break;}
      if(round%5===0)await automationTick(env,c).catch(e=>console.error('automação',e?.message||e));
      if(due?.due||round%5===0){outbox=await claimOutbox(env,c,Date.now());if(outbox.length)break;}
    }
  }
  const pending=status==='ready'&&(await one(env.DB,'SELECT count(*) n FROM wa_outbox WHERE channel_id=?',c.id)).n>outbox.length;
  return json({ack,resultsAck,contactsAck:contacts.length,outbox,command,expectedPhone:c.phone.startsWith('pending:')?'':c.phone,mediaAvailable:!!env.MEDIA,interval:input.wait===true&&status==='ready'?0:2,...(pending?{pending:true}:{})});
}
const cleanName=value=>{const v=String(value??'').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,120);return v&&!/^\+?\d[\d\s()-]*$/.test(v)?v:null;};
/** Fila: entregue de novo após 2 min sem resultado (o diário do conector impede envio duplicado). */
async function claimOutbox(env,c,now){
  const rows=await all(env.DB,'SELECT request_id,peer,body,mime,quote FROM wa_outbox WHERE channel_id=? AND (claimed_at IS NULL OR claimed_at<?) ORDER BY created_at LIMIT 5',c.id,now-120000);
  if(!rows.length)return [];
  const claimed=await env.DB.batch(rows.map(r=>stmt(env.DB,'UPDATE wa_outbox SET claimed_at=? WHERE channel_id=? AND request_id=? AND (claimed_at IS NULL OR claimed_at<?)',now,c.id,r.request_id,now-120000)));
  const mine=rows.filter((r,i)=>claimed[i]?.meta?.changes);
  if(mine.length)await env.DB.batch([...mine.map(r=>stmt(env.DB,"UPDATE wa_messages SET status='sending' WHERE channel_id=? AND request_id=? AND status='queued'",c.id,r.request_id)),bump(env.DB,c.id)]);
  return mine.map(r=>{let quote=null;try{quote=r.quote?JSON.parse(r.quote):null;}catch{/* citação inválida é ignorada */}return {requestId:r.request_id,to:r.peer,text:r.body,...(r.mime?{mime:r.mime,media:'/api/whatsapp/bridge/outbox/'+r.request_id}:{}),...(quote?{quote}:{})};});
}
/** Anexo recebido: o conector envia os bytes antes do evento que o referencia. */
async function bridgeMediaUpload(request,env,id){
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  const auth=await bridgeAuth(request,env);if(!auth)return json({error:'Chave do conector não cadastrada no ateliê.'},401);
  if(!env.MEDIA)return json({error:'Armazenamento de anexos indisponível.'},503);
  const mime=(request.headers.get('content-type')||'').split(';')[0];
  if(!BRIDGE_MIMES.includes(mime))return json({error:'Formato não permitido.'},415);
  const bytes=await readBounded(request,(mime.startsWith('image/')?5:16)*1024*1024);
  await env.MEDIA.put('m:'+auth.c.id+':'+id,bytes,{expirationTtl:30*86400,metadata:{mime}});
  return json({stored:true,ref:'baileys:'+id});
}
/** Anexo a enviar: o conector busca os bytes guardados na hora do envio. */
async function bridgeOutboxMedia(request,env,requestId){
  if(request.method!=='GET')return json({error:'Método não permitido.'},405);
  const auth=await bridgeAuth(request,env);if(!auth)return json({error:'Chave do conector não cadastrada no ateliê.'},401);
  const item=await one(env.DB,'SELECT mime FROM wa_outbox WHERE channel_id=? AND request_id=?',auth.c.id,requestId);
  const stored=item?.mime&&env.MEDIA?await env.MEDIA.get('o:'+auth.c.id+':'+requestId,{type:'arrayBuffer'}):null;
  if(!stored)return json({error:'Anexo indisponível.'},404);
  return new Response(stored,{headers:{'Content-Type':item.mime,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
/** Registra o callback exclusivo da WABA. Falha mantém etapas e orientação de ajuste manual. */
async function subscribeMeta(request,env,c,key,verifyToken,fetcher){
  let issue='',subscribed=null;
  try{
    const callback=new URL('/api/whatsapp/meta-webhook/'+c.id,request.url).href;
    const result=await metaRequest(key,'/'+c.waba_id+'/subscribed_apps',{method:'POST',body:JSON.stringify({override_callback_uri:callback,verify_token:verifyToken})},fetcher);
    if(result.success!==true)throw new ChannelError('A Meta não confirmou a inscrição. Confira a configuração de Webhooks no painel.',502);
    subscribed=new Date().toISOString();
  }catch(e){issue=e instanceof ChannelError?e.message:'Não foi possível confirmar a inscrição. Configure o callback no painel da Meta.';}
  await run(env.DB,"UPDATE wa_connections SET subscribed_at=?,connection_error=?,status=CASE WHEN meta_last_inbound IS NOT NULL THEN 'ready' ELSE ? END WHERE user_id=? AND updated_at=? AND provider='meta' AND status!='disconnected'",subscribed,issue,issue?'needs_webhook':'awaiting_message',c.user_id,c.updated_at);
  return json(await describeConnection(request,env,await channel(env.DB,c.user_id)));
}
/** Verifica token + vínculo WABA/número; não registra nem migra números no Business. */
async function connectMeta(request,env,user,fetcher,input){
  if(!env.WHATSAPP_ENCRYPTION_KEY)throw new ChannelError('A configuração segura do servidor está indisponível.',503);
  const token=String(input.accessToken||'').trim(),secret=String(input.appSecret||'').trim(),phoneId=String(input.phoneId||'').trim(),wabaId=String(input.wabaId||'').trim();
  if(token.length<15||token.length>3000||/[\r\n]/.test(token))throw new ChannelError('Cole o token de acesso do painel WhatsApp → Configuração da API.');
  if(!/^[a-f\d]{32}$/i.test(secret))throw new ChannelError('Cole o Segredo do aplicativo (App secret), encontrado em Configurações do app → Básico.');
  if(!numericID(phoneId)||!numericID(wabaId))throw new ChannelError('Use os IDs numéricos do número e da conta WhatsApp. Não use o telefone com DDD nesses campos.');
  const numbers=await metaRequest(token,'/'+wabaId+'/phone_numbers?fields=id,display_phone_number,verified_name&limit=100',{},fetcher);
  const number=numbers.data?.find(x=>String(x.id)===phoneId),sender=phone(number?.display_phone_number);
  if(!number||!sender)throw new ChannelError('Este ID do número não pertence à conta WhatsApp informada. Confira os dois IDs no mesmo painel.',422);
  const existing=await channel(env.DB,user);
  if(existing&&existing.phone!==sender&&(await one(env.DB,'SELECT count(*) n FROM wa_messages WHERE channel_id=?',existing.id)).n)throw new ChannelError('Esta conta já possui histórico de outro número. Use o mesmo número para preservar a associação ou configure o teste em outra conta do sistema.',409);
  const id=existing?.id||crypto.randomUUID(),now=Date.now(),verifyToken=crypto.randomUUID()+crypto.randomUUID();
  const values=await Promise.all([encrypt(token,env.WHATSAPP_ENCRYPTION_KEY,user),encrypt(secret,env.WHATSAPP_ENCRYPTION_KEY,user),encrypt(verifyToken,env.WHATSAPP_ENCRYPTION_KEY,user)]);
  let claim;
  try{claim=await run(env.DB,`INSERT INTO wa_connections (user_id,id,phone,phone_id,waba_id,api_key,webhook_secret,verify_token,provider,status,provider_status,updated_at)
    VALUES (?,?,?,?,?,?,?,?,'meta','configuring','API_VERIFIED',?) ON CONFLICT(user_id) DO UPDATE SET phone=excluded.phone,phone_id=excluded.phone_id,waba_id=excluded.waba_id,api_key=excluded.api_key,webhook_secret=excluded.webhook_secret,verify_token=excluded.verify_token,provider='meta',status='configuring',provider_status='API_VERIFIED',updated_at=excluded.updated_at,webhook_verified_at=NULL,subscribed_at=NULL,meta_last_inbound=NULL,connection_error=NULL,webhook_id=NULL
    WHERE wa_connections.status!='configuring' OR wa_connections.updated_at<?`,user,id,sender,phoneId,wabaId,...values,now,now-120000);}
  catch{throw new ChannelError('Este número já está vinculado a outra conta do sistema.',409);}
  if(!claim.meta.changes)throw new ChannelError('A configuração já está em andamento. Aguarde e atualize.',409);
  return subscribeMeta(request,env,await channel(env.DB,user),token,verifyToken,fetcher);
}
/** Conversa de um número digitado. No Brasil, procura também com/sem o 9 do celular (contas antigas do WhatsApp). */
async function threadForNumber(env,c,raw,name){
  const peer=phone(raw);
  if(!peer)throw new ChannelError('Confira o telefone, com DDD.');
  const variants=[peer];
  const br=/^\+55(\d{2})(\d{8,9})$/.exec(peer);
  if(br)variants.push(br[2].length===9&&br[2][0]==='9'?'+55'+br[1]+br[2].slice(1):br[2].length===8?'+55'+br[1]+'9'+br[2]:peer);
  const found=await one(env.DB,`SELECT * FROM wa_threads WHERE channel_id=? AND peer IN (${variants.map(()=>'?').join(',')}) ORDER BY last_at DESC LIMIT 1`,c.id,...variants);
  if(found)return found;
  const id=hexOf(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(c.id+':'+peer))),at=new Date().toISOString();
  // Conversa começada pelo ateliê: não é pendência até a cliente responder (a resposta reabre).
  await run(env.DB,'INSERT OR IGNORE INTO wa_threads (id,channel_id,peer,name,last_at,resolved,last_direction) VALUES (?,?,?,?,?,1,?)',id,c.id,peer,String(name||'').trim().slice(0,120)||peer,at,'out');
  return one(env.DB,'SELECT * FROM wa_threads WHERE channel_id=? AND peer=?',c.id,peer);
}
/** Envio de resposta. Baileys: vai para a fila do conector. Meta: só dentro da janela de 24h após a última mensagem da cliente. */
async function send(request, env, c, user, fetcher) {
  if (c?.status !== 'ready' || !['baileys','meta'].includes(c.provider)) throw new ChannelError('Conecte o WhatsApp antes de enviar.',409);
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data;')) throw new ChannelError('Envie a resposta pelo formulário da conversa.');
  const bytes = await readBounded(request);
  const form = await new Request(request.url,{ method:'POST',headers:{'Content-Type':request.headers.get('content-type') || ''},body:bytes }).formData();
  const threadId = String(form.get('threadId') || ''), requestId = String(form.get('requestId') || ''), text = String(form.get('text') || '').trim(), file = form.get('file'), quoteId = String(form.get('quoteId') || '');
  if (!/^[\w-]{16,100}$/.test(requestId) || text.length > 4096 || (!text && !file) || (!threadId && !form.get('to'))) throw new ChannelError('Escreva uma mensagem ou escolha um arquivo. Texto: até 4.096 caracteres.');
  // Envio para um número (ex.: perguntas do orçamento): usa a conversa existente ou começa uma nova.
  const thread = threadId ? await one(env.DB,'SELECT * FROM wa_threads WHERE id=? AND channel_id=?',threadId,c.id) : await threadForNumber(env,c,String(form.get('to')||''),String(form.get('name')||''));
  if (!thread) throw new ChannelError('Conversa não encontrada.',404);
  const threadKey = thread.id;
  const type = file ? await validateMedia(file) : 'text';
  if (type === 'audio' && text) throw new ChannelError('Envie o áudio sem legenda; o texto pode ser enviado separadamente.');
  if (type === 'image' && text.length > 1024) throw new ChannelError('A legenda da imagem deve ter até 1.024 caracteres.');
  const payload = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([threadKey,text,type,file?.name,file?.size, file ? btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())))) : '']))));
  const fingerprint = Array.from(payload,x=>x.toString(16).padStart(2,'0')).join('');
  const previous = await one(env.DB,'SELECT * FROM wa_messages WHERE channel_id=? AND request_id=?',c.id,requestId);
  if (previous) { if (previous.fingerprint !== fingerprint) throw new ChannelError('Esta tentativa já pertence a outra mensagem.',409); return json({ message:cleanMessage(previous), duplicate:true }); }
  if (c.provider!=='baileys' && !windowOpen(thread.last_inbound)) throw new ChannelError('O prazo de 24 horas terminou. Aguarde uma nova mensagem da cliente ou responda no aplicativo WhatsApp Business.',422,'window_closed');
  const id = crypto.randomUUID(), at = new Date().toISOString(), pull = c.provider==='baileys';
  // Responder a uma mensagem: o conector monta a citação com o id do WhatsApp da mensagem original.
  const quoted = quoteId ? await one(env.DB,"SELECT id,provider_id,direction,type,body FROM wa_messages WHERE id=? AND thread_id=? AND channel_id=? AND type!='deleted'",quoteId,threadKey,c.id) : null;
  const quoteBody = quoted ? previewOf(quoted.type,quoted.body).slice(0,300) : null;
  const quote = quoted?.provider_id && pull ? JSON.stringify({id:quoted.provider_id,fromMe:quoted.direction==='out',text:String(quoted.body||'').slice(0,500)}) : null;
  if (pull && file && !env.MEDIA) throw new ChannelError('O envio de anexos ainda não está ativo neste servidor. Envie só o texto ou mande o arquivo pelo celular.',422);
  const claimed = await run(env.DB,"INSERT OR IGNORE INTO wa_messages (id,channel_id,thread_id,request_id,fingerprint,direction,type,body,status,at,quote_id,quote_body) VALUES (?,?,?,?,?,'out',?,?,?,?,?,?)",id,c.id,threadKey,requestId,fingerprint,type,text,pull?'queued':'sending',at,quoted?.id||null,quoteBody);
  if (!claimed.meta.changes) {
    const duplicate = await one(env.DB,'SELECT * FROM wa_messages WHERE channel_id=? AND request_id=?',c.id,requestId);
    if (duplicate.fingerprint !== fingerprint) throw new ChannelError('Esta tentativa já pertence a outra mensagem.',409);
    return json({message:cleanMessage(duplicate),duplicate:true});
  }
  let dispatching = false;
  try {
    const key = await decrypt(c.api_key,env.WHATSAPP_ENCRYPTION_KEY,user);
    let media;
    if(pull){
      // Vai para a fila; o conector do computador busca e envia na próxima sincronização (alguns segundos).
      const mime=file?mediaMime(file.type):null;
      if(file)await env.MEDIA.put('o:'+c.id+':'+requestId,await file.arrayBuffer(),{expirationTtl:7*86400,metadata:{mime}});
      await env.DB.batch([
        stmt(env.DB,'INSERT OR IGNORE INTO wa_outbox (channel_id,request_id,message_id,peer,body,mime,created_at,quote) VALUES (?,?,?,?,?,?,?,?)',c.id,requestId,id,thread.peer,text,mime,Date.now(),quote),
        stmt(env.DB,"UPDATE wa_threads SET last_at=MAX(last_at,?),last_preview=?,last_direction='out',last_status='queued',unread=0 WHERE id=?",at,previewOf(type,text),threadKey),
        bump(env.DB,c.id)
      ]);
      return json({message:cleanMessage(await one(env.DB,'SELECT * FROM wa_messages WHERE id=?',id))});
    }
    if (file) {
      const upload = new FormData(); upload.set('file',new File([file],file.name,{type:mediaMime(file.type)}),file.name);
      upload.set('messaging_product','whatsapp');upload.set('type',mediaMime(file.type));
      media=await metaRequest(key,'/'+c.phone_id+'/media',{method:'POST',body:upload},fetcher);
      if (!media.id) throw new ChannelError('O provedor não confirmou o arquivo. Confira a conversa.',502,'uncertain');
    }
    // Upload pode levar tempo; verifica novamente imediatamente antes do despacho.
    const fresh = await channel(env.DB,user);
    if (fresh?.status !== 'ready' || fresh.updated_at !== c.updated_at || !windowOpen((await one(env.DB,'SELECT last_inbound FROM wa_threads WHERE id=?',threadKey)).last_inbound)) throw new ChannelError('A conexão ou o prazo mudou. Atualize a conversa.',409,'rejected');
    const data = { messaging_product:'whatsapp',recipient_type:'individual',biz_opaque_callback_data:requestId, ...(thread.peer.startsWith('US.') ? {recipient:thread.peer} : {to:thread.peer}), type, [type]:type === 'text' ? {body:text} : {id:String(media.id),...(type === 'image' && text ? {caption:text} : {})} };
    dispatching = true;
    const response = await metaRequest(key,'/'+c.phone_id+'/messages',{method:'POST',body:JSON.stringify(data)},fetcher);
    const sent = { id:response.messages?.[0]?.id };
    if (!sent.id) throw new ChannelError('O envio ficou sem confirmação. Atualize a conversa antes de decidir reenviar.',502,'uncertain');
    await run(env.DB,"UPDATE wa_messages SET provider_id=?,status=CASE WHEN status IN ('sending','uncertain') THEN ? ELSE status END,error=? WHERE id=?",String(sent.id),sent.status === 'failed' ? 'failed' : 'accepted',sent.status === 'failed' ? 'O provedor recusou a mensagem. Confira o painel do provedor.' : null,id);
    await env.DB.batch([stmt(env.DB,"UPDATE wa_threads SET last_at=MAX(last_at,?),last_preview=?,last_direction='out',last_status='sent',unread=0 WHERE id=?",at,previewOf(type,text),threadKey),bump(env.DB,c.id)]);
  } catch (error) {
    const uncertain = dispatching && (!(error instanceof ChannelError) || error.code === 'uncertain');
    await run(env.DB,"UPDATE wa_messages SET status=?,error=? WHERE id=? AND status IN ('queued','sending','uncertain')",uncertain?'uncertain':'failed',uncertain?'Sem confirmação. Confira o histórico e o painel do provedor antes de reenviar.':error.message,id);
    if(pull)await run(env.DB,'DELETE FROM wa_outbox WHERE channel_id=? AND request_id=?',c.id,requestId);
  }
  return json({message:cleanMessage(await one(env.DB,'SELECT * FROM wa_messages WHERE id=?',id))});
}
/** Evento autenticado e normalizado. Compartilha atomicidade e regras entre provedores. */
async function processChannelEvent(env,c,event){
  const eventId = c.id + ':' + event.id, now = new Date().toISOString(), sqls = [], guard = 'NOT EXISTS (SELECT 1 FROM wa_events WHERE id=?)';
  const inbound = event.type === EVENTS[0], echo = event.type === EVENTS[2], m = inbound ? event.whatsappInboundMessage : event.whatsappMessage;
  if (EVENTS.includes(event.type) && m) {
    if (phone(inbound ? m.to : m.from) !== c.phone || (m.wabaId && String(m.wabaId) !== c.waba_id)) throw new ChannelError('Evento de outro número.',403);
    // Sinais internos do WhatsApp vindos do próprio celular (troca de chaves, sincronização) não são mensagens.
    if (echo && !['text','image','audio'].includes(m.type)) return;
    const peer = peerOf(m,inbound), providerId = String(m.id || '').slice(0,512);
    if (!providerId) throw new ChannelError('Mensagem sem identificador.');
    if ((inbound || echo) && peer) {
      const existing = await one(env.DB,'SELECT id,last_at,episode_at FROM wa_threads WHERE channel_id=? AND peer=?',c.id,peer);
      // ID determinístico evita duas threads em notificações simultâneas do mesmo contato.
      const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(c.id+':'+peer));
      const threadId = existing?.id || Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
      const at = Number.isFinite(Date.parse(m.sendTime)) ? new Date(Math.min(Date.parse(m.sendTime),Date.now())).toISOString() : now;
      const serviceMessage = inbound && m.type !== 'system';
      const profile = String(m.customerProfile?.name || m.customerProfile?.username || '').trim().slice(0,120);
      // Nome do perfil do WhatsApp só vem das mensagens da cliente; o eco do celular não troca o nome da conversa.
      const pushName = inbound && profile && profile !== peer && !/^\+?\d[\d\s()-]*$/.test(profile) ? profile : null;
      const name = pushName || peer;
      // Novo atendimento quando a cliente volta a escrever depois de GAP_HOURS sem conversa.
      const episodeAt = inbound && (!existing || !existing.episode_at || Date.parse(at) - Date.parse(existing.last_at) > GAP_HOURS * 3600000) ? at : null;
      const type = ['text','image','audio'].includes(m.type) ? m.type : 'unsupported';
      const body = String(m.text?.body || m.image?.caption || (type === 'unsupported' ? 'Mensagem de outro formato. Consulte no WhatsApp Business.' : '')).slice(0,10000);
      // Só referências do próprio provedor; nunca um link externo vindo no evento.
      const ref = String(m[type]?.mediaRef || ''), media = (c.provider==='baileys' && /^baileys:[a-zA-Z0-9_-]{16,100}$/.test(ref)) || (c.provider==='meta' && /^meta:\d{5,30}$/.test(ref)) ? ref : null;
      const preview = previewOf(type, body);
      // Resposta citada (a cliente respondeu a uma mensagem específica).
      const quotedProvider = String(m.context?.id || '').slice(0,512), quoteBody = String(m.context?.text || '').slice(0,300) || null;
      const quoted = quotedProvider ? await one(env.DB,'SELECT id FROM wa_messages WHERE channel_id=? AND provider_id=?',c.id,quotedProvider) : null;
      sqls.push(stmt(env.DB,`INSERT INTO wa_threads (id,channel_id,peer,name,push_name,last_inbound,last_at,resolved,unread,last_preview,last_direction,last_status,episode_at) SELECT ?,?,?,?,?,?,?,0,?,?,?,?,? WHERE ${guard}
        ON CONFLICT(channel_id,peer) DO UPDATE SET name=CASE WHEN excluded.push_name IS NOT NULL THEN excluded.name ELSE wa_threads.name END,push_name=COALESCE(excluded.push_name,wa_threads.push_name),
        last_inbound=CASE WHEN excluded.last_inbound IS NULL THEN wa_threads.last_inbound ELSE MAX(COALESCE(wa_threads.last_inbound,''),excluded.last_inbound) END,
        resolved=CASE WHEN ?=1 AND excluded.last_at >= wa_threads.last_at THEN 0 ELSE wa_threads.resolved END,
        unread=CASE WHEN ?=1 THEN wa_threads.unread+1 ELSE 0 END,
        last_preview=CASE WHEN excluded.last_at >= wa_threads.last_at THEN excluded.last_preview ELSE wa_threads.last_preview END,
        last_direction=CASE WHEN excluded.last_at >= wa_threads.last_at THEN excluded.last_direction ELSE wa_threads.last_direction END,
        last_status=CASE WHEN excluded.last_at >= wa_threads.last_at THEN excluded.last_status ELSE wa_threads.last_status END,
        episode_at=COALESCE(excluded.episode_at,wa_threads.episode_at),
        last_at=MAX(wa_threads.last_at,excluded.last_at)`,threadId,c.id,peer,name,pushName,serviceMessage?at:null,at,inbound?1:0,preview,inbound?'in':'out',inbound?null:'sent',episodeAt,eventId,serviceMessage?1:0,inbound?1:0));
      sqls.push(stmt(env.DB,`INSERT OR IGNORE INTO wa_messages (id,channel_id,thread_id,provider_id,direction,type,body,media,status,at,quote_id,quote_body) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${guard}`,crypto.randomUUID(),c.id,threadId,providerId,inbound?'in':'out',type,body,media,inbound?'received':'sent',at,quoted?.id||null,quoteBody,eventId));
    } else if (event.type === EVENTS[1]) {
      const status = ['sent','delivered','read','failed'].includes(m.status) ? m.status : 'accepted';
      const failure=c.provider==='meta'&&m.errorCode?metaErrorReason(m.errorCode):'Envio recusado pelo WhatsApp. Confira o painel do provedor antes de enviar outra mensagem.';
      // SQL resolve ordem concorrente; read/delivered nunca regridem para sent/failed.
      sqls.push(stmt(env.DB,`UPDATE wa_threads SET last_status=? WHERE channel_id=? AND last_direction='out' AND id=(SELECT thread_id FROM wa_messages WHERE channel_id=? AND direction='out' AND (provider_id=? OR (request_id=? AND ?!='')) LIMIT 1) AND ${guard}`,status,c.id,c.id,providerId,String(m.externalId||''),String(m.externalId||''),eventId));
      sqls.push(stmt(env.DB,`UPDATE wa_messages SET provider_id=?, status=CASE WHEN status='read' THEN 'read' WHEN status='delivered' AND ?!='read' THEN 'delivered' WHEN status='failed' AND ? NOT IN ('read','delivered') THEN 'failed' ELSE ? END,error=CASE WHEN ?='failed' AND status NOT IN ('read','delivered') THEN ? ELSE NULL END WHERE channel_id=? AND direction='out' AND (provider_id=? OR (request_id=? AND ?!='')) AND ${guard}`,providerId,status,status,status,status,failure,c.id,providerId,String(m.externalId||''),String(m.externalId||''),eventId));
    }
  }
  sqls.push(stmt(env.DB,`UPDATE wa_connections SET last_webhook=? WHERE id=? AND ${guard}`,now,c.id,eventId));
  if(c.provider==='meta'&&inbound&&m.type!=='system'&&peerOf(m,true))sqls.push(stmt(env.DB,`UPDATE wa_connections SET meta_last_inbound=MAX(COALESCE(meta_last_inbound,''),?),status='ready',connection_error=NULL WHERE id=? AND provider='meta' AND status!='disconnected' AND ${guard}`,now,c.id,eventId));
  sqls.push(stmt(env.DB,`UPDATE wa_connections SET rev=rev+1 WHERE id=? AND ${guard}`,c.id,eventId));
  sqls.push(stmt(env.DB,'INSERT OR IGNORE INTO wa_events (id,channel_id,at) VALUES (?,?,?)',eventId,c.id,now));
  await env.DB.batch(sqls);
  return json({received:true});
}
/** Handshake oficial GET e recepção POST com X-Hub-Signature-256. */
async function metaWebhook(request,env,id){
  const c=await one(env.DB,'SELECT * FROM wa_connections WHERE id=?',id);
  if(c?.provider!=='meta'||!c.webhook_secret||!c.verify_token||c.status==='disconnected'||!env.WHATSAPP_ENCRYPTION_KEY)return json({error:'Canal indisponível.'},404);
  if(request.method==='GET'){
    const query=new URL(request.url).searchParams,verify=await decrypt(c.verify_token,env.WHATSAPP_ENCRYPTION_KEY,c.user_id),challenge=query.get('hub.challenge');
    if(query.get('hub.mode')!=='subscribe'||query.get('hub.verify_token')!==verify||!challenge||challenge.length>1000)return json({error:'Verificação inválida.'},403);
    await run(env.DB,"UPDATE wa_connections SET webhook_verified_at=? WHERE id=? AND status!='disconnected'",new Date().toISOString(),c.id);
    return new Response(challenge,{headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }
  if(request.method!=='POST')return json({error:'Método não permitido.'},405);
  const raw=await readBounded(request,1024*1024),secret=await decrypt(c.webhook_secret,env.WHATSAPP_ENCRYPTION_KEY,c.user_id);
  if(!await verifyMetaSignature(raw,request.headers.get('X-Hub-Signature-256'),secret))return json({error:'Assinatura inválida.'},401);
  let payload;try{payload=JSON.parse(new TextDecoder().decode(raw));}catch{throw new ChannelError('Evento da Meta inválido.');}
  const events=await normalizeMetaEvents(payload,c);
  for(const event of events)await processChannelEvent(env,c,event);
  return json({received:true});
}
/* ---------- Automação do atendimento (painel Automação) ----------
 * Roda no servidor durante a sincronização do conector, então funciona com o site fechado.
 * 1) Lê a solicitação da cliente (IA, ou regra simples sem IA) alguns segundos depois da última mensagem dela.
 * 2) Envia a boas-vindas ou o "estou ocupada" quando a regra de dueAutomation (lib/automation.mjs) pedir. */
export async function automationConfig(env,user){
  const row=await one(env.DB,'SELECT config FROM wa_automation WHERE user_id=?',user);
  try{return normalizeConfig(row?JSON.parse(row.config):{});}catch{return normalizeConfig({});}
}
async function automationTick(env,c,now=Date.now()){
  if(c.provider!=='baileys'||c.status!=='ready')return false;
  const recent=new Date(now-86400000).toISOString();
  const threads=await all(env.DB,'SELECT * FROM wa_threads WHERE channel_id=? AND last_at>? AND resolved=0 AND last_inbound>? ORDER BY last_at DESC LIMIT 20',c.id,recent,recent);
  if(!threads.length)return false;
  const config=await automationConfig(env,c.user_id);
  // Só olha regras para quem escreveu há pouco (a maior espera + 15 min): poupa o banco no plano gratuito.
  const window=(Math.max(0,...config.rules.filter(r=>r.enabled).map(r=>r.delay))+900)*1000;
  let changed=false,reads=0;
  for(const t of threads){
    // Espera 6 s depois da última mensagem: quem manda várias seguidas é lida de uma vez só.
    if((!t.ai_at||t.ai_at<t.last_inbound)&&now-Date.parse(t.last_inbound)>=6000&&reads<2){reads++;await readRequest(env,c,t,config,now);changed=true;}
    if(t.last_direction!=='in'||now-Date.parse(t.last_inbound)>window||!config.rules.some(r=>r.enabled))continue;
    const episode=t.episode_at||t.last_inbound;
    const manual=await one(env.DB,"SELECT max(at) at FROM wa_messages WHERE thread_id=? AND channel_id=? AND direction='out' AND auto IS NULL AND type!='deleted' AND at>=?",t.id,c.id,episode);
    // Depois da sua resposta, palavras-chave olham só o que a cliente escreveu depois dela.
    const replyAt=manual?.at||null;
    const [sentRows,texts,before]=await Promise.all([
      all(env.DB,'SELECT rule_id,at FROM wa_auto_sent WHERE thread_id=?',t.id),
      replyAt?all(env.DB,"SELECT body FROM wa_messages WHERE thread_id=? AND channel_id=? AND direction='in' AND at>? ORDER BY at DESC LIMIT 20",t.id,c.id,replyAt)
        :all(env.DB,"SELECT body FROM wa_messages WHERE thread_id=? AND channel_id=? AND direction='in' AND at>=? ORDER BY at DESC LIMIT 20",t.id,c.id,episode),
      one(env.DB,"SELECT count(*) n FROM wa_messages WHERE thread_id=? AND channel_id=? AND direction IN ('in','out') AND at<?",t.id,c.id,episode)
    ]);
    const rule=dueRule(t,config,now,{manualReply:!!replyAt,replyAt,sent:Object.fromEntries(sentRows.map(r=>[r.rule_id,r.at])),texts:texts.map(m=>m.body||''),first:!before.n});
    if(rule&&await sendAutomatic(env,c,t,rule))changed=true;
  }
  return changed;
}
/** Atualiza assunto, prioridade e a solicitação atual da cliente. Assunto escolhido à mão não é trocado. */
async function readRequest(env,c,t,config,now=Date.now()){
  const rows=(await all(env.DB,"SELECT direction,type,body,at FROM wa_messages WHERE thread_id=? AND channel_id=? AND type!='deleted' AND direction IN ('in','out') ORDER BY at DESC,id DESC LIMIT 12",t.id,c.id)).reverse();
  const episode=rows.filter(m=>m.direction==='in'&&m.at>=(t.episode_at||''));
  // Foto ou áudio já é um assunto; texto só com saudação não é.
  const greetingOnly=!episode.some(m=>m.type!=='text')&&isGreetingOnly(episode.map(m=>m.body));
  let result=null;
  if(config.classify.enabled&&env.AI&&!greetingOnly&&await takeQuota(env.DB,c.user_id,'classify').catch(()=>false)){
    try{result=await aiClassify(env,rows.map(m=>({who:m.direction==='in'?'cliente':'ateliê',text:m.body||(m.type==='image'?'[imagem]':m.type==='audio'?'[áudio]':'')})),{categories:config.categories,now});}
    catch{/* sem IA agora: segue com a regra simples */}
  }
  const intent=greetingOnly?0:result?(result.intent?1:0):1;
  const request=intent?(result?.request||t.ai_request||null):null;
  const category=t.category_manual?t.ai_category:(result?.category||t.ai_category);
  const priority=category?priorityFor(config,category,result?.priority||t.ai_priority):(result?.priority||t.ai_priority||null);
  await env.DB.batch([
    stmt(env.DB,'UPDATE wa_threads SET ai_category=CASE WHEN category_manual=1 THEN ai_category ELSE COALESCE(?,ai_category) END,ai_priority=?,ai_reason=COALESCE(?,ai_reason),ai_request=?,ai_intent=?,ai_at=? WHERE id=? AND channel_id=?',result?.category||null,priority,result?.reason||null,request,intent,t.last_inbound,t.id,c.id),
    bump(env.DB,c.id)
  ]);
  Object.assign(t,{ai_category:category,ai_priority:priority,ai_request:request,ai_intent:intent,ai_at:t.last_inbound});
}
/** Coloca a mensagem automática na fila do conector. A marcação por regra garante uma por atendimento. */
async function sendAutomatic(env,c,t,rule){
  const at=new Date().toISOString(),episode=t.episode_at||t.last_inbound;
  const claim=await run(env.DB,'INSERT INTO wa_auto_sent (thread_id,rule_id,at) VALUES (?,?,?) ON CONFLICT(thread_id,rule_id) DO UPDATE SET at=excluded.at WHERE wa_auto_sent.at<?',t.id,rule.id,at,episode);
  if(!claim.meta.changes)return false;
  const still=await run(env.DB,"UPDATE wa_threads SET last_direction='out' WHERE id=? AND channel_id=? AND last_direction='in'",t.id,c.id);
  if(!still.meta.changes)return false;
  const saved=await one(env.DB,'SELECT name,push_name FROM wa_contacts WHERE channel_id=? AND peer=?',c.id,t.peer);
  const text=renderTemplate(rule.text,saved?.name||saved?.push_name||t.push_name||'').slice(0,4096);
  const id=crypto.randomUUID(),requestId='auto-'+crypto.randomUUID();
  const fingerprint=hexOf(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([t.id,text,'auto',rule.id,at]))));
  const column=rule.id==='greeting'?'auto_greeted':rule.id==='busy'?'auto_busy':null;
  await env.DB.batch([
    stmt(env.DB,"INSERT INTO wa_messages (id,channel_id,thread_id,request_id,fingerprint,direction,type,body,status,at,auto) VALUES (?,?,?,?,?,'out','text',?,'queued',?,?)",id,c.id,t.id,requestId,fingerprint,text,at,rule.id),
    stmt(env.DB,'INSERT INTO wa_outbox (channel_id,request_id,message_id,peer,body,mime,created_at) VALUES (?,?,?,?,?,NULL,?)',c.id,requestId,id,t.peer,text,Date.now()),
    stmt(env.DB,`UPDATE wa_threads SET last_at=MAX(last_at,?),last_preview=?,last_status='queued'${column?`,${column}=?`:''} WHERE id=? AND channel_id=?`,at,previewOf('text',text),...(column?[at]:[]),t.id,c.id),
    bump(env.DB,c.id)
  ]);
  Object.assign(t,{last_direction:'out',...(column?{[column]:at}:{})});
  return true;
}
/** Nome mostrado: o salvo na agenda do celular, senão o do perfil do WhatsApp, senão o número. */
function threadView(t){
  const saved=t.saved_name||null,profile=t.contact_push||t.push_name||null;
  const rest={...t};delete rest.saved_name;delete rest.contact_push;
  return {...rest,name:saved||profile||(t.name&&t.name!==t.peer?t.name:'')||t.peer,savedName:saved,profileName:profile};
}
/** Caminhos de webhook dos provedores: o caminho inteiro precisa coincidir, sem prefixos que levem a outras rotas. */
export const isWebhookPath = pathname => /^\/api\/whatsapp\/(meta-webhook\/[^/]+|bridge\/sync|bridge\/(media|outbox)\/[\w-]{16,100})$/.test(pathname);
/** Único despachante. Autorização da conta é exigida em cada consulta e mutação. */
export async function handleWhatsApp(request, env, fetcher = fetch) {
  try {
    if (!env.DB) return json({error:'Armazenamento indisponível.'},503);
    const path = new URL(request.url).pathname.replace(/^\/api\/whatsapp\//,'').split('/');
    if(path[0]==='bridge'&&path[1]==='sync'&&path.length===2)return await bridgeSync(request,env);
    if(path[0]==='bridge'&&path[1]==='media'&&/^[\w-]{16,100}$/.test(path[2]||'')&&path.length===3)return await bridgeMediaUpload(request,env,path[2]);
    if(path[0]==='bridge'&&path[1]==='outbox'&&/^[\w-]{16,100}$/.test(path[2]||'')&&path.length===3)return await bridgeOutboxMedia(request,env,path[2]);
    if(path[0]==='meta-webhook'&&path.length===2)return await metaWebhook(request,env,path[1]);
    const user = request.headers.get('oai-authenticated-user-id');
    if (!user) return json({error:'Sua sessão terminou. Entre novamente para continuar.'},401);
    if (request.method !== 'GET' && (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('X-Atelier-Dataset') === 'example')) return json({error:'Operação não permitida nesta origem ou demonstração.'},403);
    if(path[0]==='connection'&&path.length===1&&request.method==='POST'){
      const input=await bodyJSON(request.clone());
      if(input.provider==='baileys')return await connectBaileys(request,env,user,input);
      if(input.provider==='meta')return await connectMeta(request,env,user,fetcher,input);
      throw new ChannelError('Escolha como conectar o WhatsApp.');
    }
    const c = await channel(env.DB,user);
    if (path[0] === 'connection' && request.method === 'GET') return json(await describeConnection(request,env,c));
    if(path[0]==='connection'&&path[1]==='switch'&&request.method==='POST'){
      await switchLine(env,user,c);
      return json(await describeBaileys(env,await channel(env.DB,user)));
    }
    if(path[0]==='connection'&&path[1]==='retry'&&request.method==='POST'){
      if(c?.provider==='baileys'&&c.status!=='disconnected'){
        // Novo QR: o conector recebe o comando na próxima sincronização.
        await run(env.DB,'UPDATE wa_bridge SET command=?,qr=NULL,qr_until=NULL WHERE channel_id=?','pair',c.id);
        return json(await describeBaileys(env,c));
      }
      if(c?.provider!=='meta'||!c.api_key||c.status==='disconnected')throw new ChannelError('Informe as credenciais da Meta primeiro.',409);
      const key=await decrypt(c.api_key,env.WHATSAPP_ENCRYPTION_KEY,user),verify=await decrypt(c.verify_token,env.WHATSAPP_ENCRYPTION_KEY,user);
      return await subscribeMeta(request,env,c,key,verify,fetcher);
    }
    if (path[0] === 'connection' && request.method === 'DELETE') {
      // O conector encerra a sessão do WhatsApp quando receber o comando; envios na fila são descartados.
      if(c?.provider==='baileys')await env.DB.batch([stmt(env.DB,"UPDATE wa_bridge SET command='logout',qr=NULL,qr_until=NULL WHERE channel_id=?",c.id),stmt(env.DB,"UPDATE wa_messages SET status='failed',error='Desconectado antes do envio.' WHERE channel_id=? AND status='queued'",c.id),stmt(env.DB,'DELETE FROM wa_outbox WHERE channel_id=?',c.id)]);
      // Desconexão local imediata. Não revoga o número nem encerra o app Business.
      // Credenciais da Meta são apagadas. A chave do conector (Baileys) continua guardada, cifrada, para reconectar com um toque.
      await run(env.DB,`UPDATE wa_connections SET api_key=${c?.provider==='baileys'?'api_key':'NULL'},webhook_secret=NULL,verify_token=NULL,status='disconnected',updated_at=? WHERE user_id=?`,Date.now(),user);
      return json({disconnected:true});
    }
    // A tela fica esperando aqui (até ~25 s) e volta assim que houver novidade no canal.
    if (path[0] === 'updates' && path.length === 1 && request.method === 'GET') {
      const since = Number(new URL(request.url).searchParams.get('rev')), until = Date.now() + (env.UPDATES_WAIT_MS ?? 25000);
      for (;;) {
        const rev = (await one(env.DB,'SELECT rev FROM wa_connections WHERE user_id=?',user))?.rev ?? 0;
        if (rev !== since || Date.now() >= until || request.signal?.aborted) return json({rev});
        await sleep(env.UPDATES_POLL_MS ?? 1000);
      }
    }
    if (path[0] === 'automation' && path.length === 1) {
      if (request.method === 'GET') return json({config:await automationConfig(env,user),templates:TEMPLATES});
      if (request.method === 'POST') {
        const config = mergeConfig(await automationConfig(env,user), await bodyJSON(request));
        await run(env.DB,'INSERT INTO wa_automation (user_id,config,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET config=excluded.config,updated_at=excluded.updated_at',user,JSON.stringify(config),Date.now());
        return json({config});
      }
    }
    if (path[0] === 'threads' && request.method === 'GET') {
      const before = new URL(request.url).searchParams.get('before') || '9999';
      // last_reply: última resposta sua que não falhou (pelo sistema ou pelo celular; automáticas e notas não contam).
      // Base dos filtros "Sem resposta" e "Em andamento".
      const threads = c ? await all(env.DB,"SELECT t.*,k.name AS saved_name,k.push_name AS contact_push,(SELECT MAX(m.at) FROM wa_messages m WHERE m.thread_id=t.id AND m.direction='out' AND m.status!='failed' AND m.auto IS NULL) AS last_reply FROM wa_threads t LEFT JOIN wa_contacts k ON k.channel_id=t.channel_id AND k.peer=t.peer WHERE t.channel_id=? AND (t.last_at || t.id) < ? ORDER BY t.last_at DESC,t.id DESC LIMIT 101",c.id,before) : [];
      const pending = c ? (await one(env.DB,'SELECT count(*) n FROM wa_threads WHERE channel_id=? AND resolved=0',c.id)).n : 0;
      return json({threads:threads.slice(0,100).map(threadView),pending,rev:c?.rev||0,older:threads.length > 100 ? threads[99].last_at+threads[99].id : null});
    }
    if (['erase-thread','erase-message'].includes(path[0]) && path[1] && request.method==='DELETE') {
      const input=await bodyJSON(request);if(input.confirmed!==true)throw new ChannelError('Confirme a exclusão.');
      if(!c)throw new ChannelError('Conexão não encontrada.',404);
      const isThread=path[0]==='erase-thread', item=await one(env.DB,isThread?'SELECT * FROM wa_threads WHERE id=? AND channel_id=?':"SELECT * FROM wa_messages WHERE id=? AND channel_id=? AND type != 'deleted'",path[1],c.id);
      if(!item)throw new ChannelError('Registro não encontrado.',404);
      const active=await one(env.DB,`SELECT count(*) n FROM wa_messages WHERE ${isThread?'thread_id':'id'}=? AND channel_id=? AND status IN ('sending','uncertain')`,path[1],c.id);
      if(active.n)throw new ChannelError('Confira primeiro o envio sem confirmação para evitar duplicação. Depois você poderá excluir.',409);
      // Apaga conteúdo local; guarda só IDs técnicos para não repetir um envio ou evento.
      const redact=stmt(env.DB,`UPDATE wa_messages SET body='',media=NULL,error=NULL,type='deleted'${isThread?",thread_id=''":''} WHERE ${isThread?'thread_id':'id'}=? AND channel_id=?`,path[1],c.id);
      await env.DB.batch(isThread?[redact,stmt(env.DB,'DELETE FROM wa_threads WHERE id=? AND channel_id=?',path[1],c.id),bump(env.DB,c.id)]:[redact,bump(env.DB,c.id)]);
      return json({deleted:true});
    }
    if (path[0] === 'send' && request.method === 'POST') return await send(request,env,c,user,fetcher);
    if (path[0] === 'thread' && path[1]) {
      const thread = c && await one(env.DB,'SELECT * FROM wa_threads WHERE id=? AND channel_id=?',path[1],c.id);
      if (!thread) return json({error:'Conversa não encontrada.'},404);
      if (request.method === 'POST') {
        const input=await bodyJSON(request), changes=[];
        // Nota interna: fica só no sistema, dentro da conversa. Nunca vai para a fila do conector.
        if ('note' in input) {
          const note=String(input.note||'').replace(/\r\n/g,'\n').trim();
          if (!note||note.length>3000) throw new ChannelError('Escreva a nota (até 3.000 caracteres).');
          const id=crypto.randomUUID(),at=new Date().toISOString();
          await env.DB.batch([stmt(env.DB,"INSERT INTO wa_messages (id,channel_id,thread_id,direction,type,body,status,at) VALUES (?,?,?,'note','text',?,'note',?)",id,c.id,thread.id,note,at),bump(env.DB,c.id)]);
          return json({message:cleanMessage(await one(env.DB,'SELECT * FROM wa_messages WHERE id=?',id))});
        }
        if (typeof input.resolved === 'boolean') changes.push(stmt(env.DB,'UPDATE wa_threads SET resolved=? WHERE id=? AND channel_id=?',input.resolved?1:0,thread.id,c.id));
        // Aberta no sistema: zera as não lidas (não marca como lida no celular da cliente).
        if (input.seen === true) changes.push(stmt(env.DB,'UPDATE wa_threads SET unread=0 WHERE id=? AND channel_id=?',thread.id,c.id));
        // Categoria escolhida à mão (null devolve a escolha para a IA).
        if ('category' in input) {
          const names=(await automationConfig(env,user)).categories.map(x=>x.name), category=input.category===null?null:String(input.category);
          if (category!==null && !names.includes(category)) throw new ChannelError('Categoria inválida. Confira a lista no painel Automação.');
          changes.push(stmt(env.DB,'UPDATE wa_threads SET ai_category=COALESCE(?,ai_category),category_manual=?,ai_at=CASE WHEN ? IS NULL THEN NULL ELSE ai_at END WHERE id=? AND channel_id=?',category,category===null?0:1,category,thread.id,c.id));
        }
        if (!changes.length) throw new ChannelError('Nada para alterar.');
        await env.DB.batch([...changes,bump(env.DB,c.id)]);
        return json({saved:true});
      }
      if (request.method === 'GET') {
        const before = new URL(request.url).searchParams.get('before') || '9999';
        const messages = await all(env.DB,"SELECT * FROM wa_messages WHERE thread_id=? AND channel_id=? AND type != 'deleted' AND (at || id) < ? ORDER BY at DESC,id DESC LIMIT 51",thread.id,c.id,before);
        return json({thread:threadView({...thread,...(await one(env.DB,'SELECT name AS saved_name,push_name AS contact_push FROM wa_contacts WHERE channel_id=? AND peer=?',c.id,thread.peer)||{}),...(await one(env.DB,"SELECT (SELECT MAX(m.at) FROM wa_messages m WHERE m.thread_id=? AND m.direction='out' AND m.status!='failed' AND m.auto IS NULL) AS last_reply",thread.id))}),canReply:c.status === 'ready' && (c.provider==='baileys'||windowOpen(thread.last_inbound)),messages:messages.slice(0,50).reverse().map(cleanMessage),older:messages.length > 50 ? messages[49].at+messages[49].id : null});
      }
    }
    if (path[0] === 'media' && path[1] && request.method === 'GET') {
      const message = c && await one(env.DB,'SELECT * FROM wa_messages WHERE id=? AND channel_id=?',path[1],c.id);
      if(!message||!['image','audio'].includes(message.type))return json({error:'Arquivo indisponível. Consulte a conversa no WhatsApp.'},404);
      if(c.provider==='baileys'){
        const stored=/^baileys:[a-zA-Z0-9_-]{16,100}$/.test(message.media||'')&&env.MEDIA?await env.MEDIA.getWithMetadata('m:'+c.id+':'+message.media.slice(8),{type:'arrayBuffer'}):null;
        const mime=stored?.metadata?.mime||'';
        if(!stored?.value||!BRIDGE_MIMES.includes(mime))return json({error:'Anexo expirado ou indisponível. Consulte a conversa no WhatsApp.'},410);
        return new Response(stored.value,{headers:{'Content-Type':mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'}});
      }
      if(!c.api_key)return json({error:'Arquivo indisponível. Consulte a conversa no WhatsApp.'},404);
      const key=await decrypt(c.api_key,env.WHATSAPP_ENCRYPTION_KEY,user);
      if(c.provider!=='meta'||!/^meta:\d{5,30}$/.test(message.media||''))return json({error:'Arquivo da conexão anterior indisponível. Consulte a conversa no WhatsApp.'},410);
      const media=await metaRequest(key,'/'+message.media.slice(5)+'?phone_number_id='+c.phone_id,{},fetcher);
      const url=safeMetaMediaURL(media.url),headers={Authorization:'Bearer '+key};
      if(!url)return json({error:'Endereço de arquivo não permitido.'},415);
      const response = await fetcher(url,{headers,redirect:'manual',signal:AbortSignal.timeout(18000)});
      if (!response.ok) return json({error:'Arquivo expirado ou indisponível no provedor. Consulte no WhatsApp Business.'},410);
      const mime = response.headers.get('content-type')?.split(';')[0] || '';
      if (!(message.type === 'image' ? ['image/jpeg','image/png'] : ['audio/aac','audio/amr','audio/mpeg','audio/mp4','audio/ogg']).includes(mime)) return json({error:'Formato do arquivo não permitido.'},415);
      const bytes = await readBounded(response,16*1024*1024);
      return new Response(bytes,{headers:{'Content-Type':mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'}});
    }
    return json({error:'Operação não encontrada.'},404);
  } catch (error) {
    return json({error:error instanceof ChannelError ? error.message : 'Não foi possível concluir. Atualize o estado antes de tentar novamente.',code:error instanceof ChannelError ? error.code : 'unavailable'},error instanceof ChannelError ? error.status : 503);
  }
}
