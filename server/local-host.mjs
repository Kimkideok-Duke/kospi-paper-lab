import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes, scryptSync } from 'node:crypto';
import { join } from 'node:path';
import { createAccounts } from './local-accounts.mjs';
import { createTenants } from './local-tenants.mjs';
import { createPublicWatch } from './public-watch.mjs';
import { createLocalResearch } from './local-research.mjs';
const publicAssets = { '/login': ['login.html', 'text/html'], '/auth.js': ['auth.js', 'text/javascript'], '/auth.css': ['auth.css', 'text/css'] };
import { createMirror } from './mirror.mjs';
export function createLocalHost({ root, masterKey, baseEnv, app, ownerCredentials, researchRead, readMirror }) {
  if (!ownerCredentials) {
    const configPath = process.env.MARKETLAB_OWNER_CONFIG ?? join(process.env.LOCALAPPDATA ?? root, 'MarketLabHost', 'config.json');
    if (existsSync(configPath)) ownerCredentials = JSON.parse(readFileSync(configPath, 'utf8'));
    else if (!existsSync(join(root, 'accounts.sqlite'))) {
      const password = randomBytes(18).toString('base64url'), salt = randomBytes(24).toString('hex');
      ownerCredentials = { username: 'owner', salt, passwordHash: scryptSync(password, salt, 32).toString('hex') };
      writeFileSync(join(root, 'owner-login.txt'), `Username: owner\nPassword: ${password}\n`, { flag: 'wx', mode: 0o600 });
    }
  }
  const accounts = createAccounts(root, ownerCredentials), tenants = createTenants(root, masterKey);
  const userEnv = id => ({ ...baseEnv, ...tenants.get(id) });
  const research=createLocalResearch({root,readPage:researchRead});
  const ownerDb = tenants.get('owner');
  const mirror=createMirror(root,masterKey,(kind,params)=>readMirror(ownerDb,kind,params));
  const watch = createPublicWatch({ db: ownerDb.DB });
  // Reserve the migrated owner's existing key without sending it to the client or issuing a new token.
  const saved = ownerDb.DB.prepare('SELECT secrets FROM campaign WHERE id=1');
  const initialize = async () => {
    const row = await saved.first();
    if (row?.secrets) {
      const [iv, ciphertext] = row.secrets.split('.').map(v => Buffer.from(v, 'base64'));
      const key = await crypto.subtle.importKey('raw', Buffer.from(masterKey, 'hex'), 'AES-GCM', false, ['decrypt']);
      const credentials = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode('toss:keys') }, key, ciphertext)));
      accounts.reserveClient('owner', credentials.id);
    }
  };
  const headers = { 'cache-control': 'no-store', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
  const file = (name, type) => new Response(readFileSync(new URL('../web/' + name, import.meta.url)), { headers: { ...headers, 'content-type': type + '; charset=utf-8' } });
  const connecting = new Set();
  async function fetch(request) {
    const url = new URL(request.url), path = url.pathname;
    const publicView = await watch(request); if (publicView) return publicView;
    if (Object.hasOwn(publicAssets, path) && request.method === 'GET') return file(...publicAssets[path]);
    if (['/app.css', '/mark.svg'].includes(path) && request.method === 'GET') return app.fetch(request, baseEnv);
    const auth = await accounts.handle(request); if (auth) return auth;
    const user = accounts.user(request);
    if (!user) return path.startsWith('/api/') ? Response.json({ error: '로그인이 필요합니다.' }, { status: 401, headers }) : new Response(null, { status: 303, headers: { ...headers, location: path==='/research'?'/login?next=/research':'/login' } });
    if(['/mirror','/mirror-panel','/mirror.js','/mirror.css','/api/mirror'].includes(path)){
      const reply=(body,status=200)=>Response.json(body,{status,headers});
      if(user.id!=='owner')return reply({error:'소유자 전용입니다.'},403);
      if(request.method==='GET' && path!=='/api/mirror'){
        if(path==='/mirror')return file('index.html','text/html');
        if(path==='/mirror-panel')return file('mirror.html','text/html');
        return file(path.slice(1),path.endsWith('.js')?'text/javascript':'text/css');
      }
      try{
        if(path==='/api/mirror' && request.method==='GET')return reply(mirror.view());
        if(path!=='/api/mirror'||request.method!=='POST')return reply({},405);
        if(request.headers.get('origin')!==url.origin||request.headers.get('sec-fetch-site')==='cross-site'||!request.headers.get('content-type')?.startsWith('application/json'))return reply({},403);
        const {action}=await request.json();
        if(!['sync','pause','resume'].includes(action))return reply({},400);
        const ok=await mirror.update(action);
        return reply(mirror.view(),ok?200:409);
      }catch{return reply({error:'저장된 시뮬레이션을 확인할 수 없습니다.'},503);}
    }
    if(path==='/research'&&request.method==='GET')return file('research.html','text/html');
    if(path==='/research.js'&&request.method==='GET')return file('research.js','text/javascript');
    if(path==='/api/research'){
      try{
        if(request.method==='GET')return Response.json(await research.status(user.id,url.searchParams.has('start')||url.searchParams.has('end')?{start:url.searchParams.get('start'),end:url.searchParams.get('end')}:undefined),{headers});
        if(request.method!=='POST')return Response.json({error:'지원하지 않는 요청입니다.'},{status:405,headers});
        if(request.headers.get('origin')!==new URL(request.url).origin||request.headers.get('sec-fetch-site')==='cross-site')return Response.json({error:'이 사이트에서 요청해 주세요.'},{status:403,headers});
        if(!request.headers.get('content-type')?.startsWith('application/json'))return Response.json({error:'요청 형식을 확인해 주세요.'},{status:400,headers});
        const raw=await request.text();if(raw.length>1000)return Response.json({error:'요청이 너무 깁니다.'},{status:413,headers});
        const body=JSON.parse(raw);
        if(body?.action==='stop')return Response.json(research.stop(user.id),{headers});
        if(body?.action!=='start')return Response.json({error:'작업을 확인해 주세요.'},{status:400,headers});
        return Response.json(await research.start(user.id,userEnv(user.id),body),{status:202,headers});
      }catch(e){return Response.json({error:e.status?e.message:'연구 자료 요청을 처리하지 못했습니다.'},{status:e.status??400,headers});}
    }
    if (path === '/account' && request.method === 'GET') return file('account.html', 'text/html');
    const scoped = new Headers(request.headers);
    scoped.set('oai-authenticated-user-id', user.id);
    const authenticated = new Request(request.clone(), { headers: scoped });
    let rollback;
    if (path === '/api/connect' && request.method === 'POST') {
      if (request.headers.get('origin') !== new URL(request.url).origin) return Response.json({ error: '이 사이트에서 요청해 주세요.' }, { status: 403, headers });
      if (connecting.has(user.id)) return Response.json({ error: 'API 연결을 처리 중입니다.' }, { status: 409, headers });
      connecting.add(user.id);
      try {
        const body = await request.clone().json();
        if (typeof body.id === 'string' && body.id.trim() && body.id.length <= 512) rollback = accounts.reserveClient(user.id, body.id.trim());
      } catch (e) { if (e.status) { connecting.delete(user.id); return Response.json({ error: e.message }, { status: e.status, headers }); } }
    }
    try {
      const response = await app.fetch(authenticated, userEnv(user.id));
      if (rollback && !response.ok) rollback();
      return response;
    } catch (e) { if (rollback) rollback(); throw e; }
    finally { if (path === '/api/connect') connecting.delete(user.id); }
  }
  async function runAll(run, time) {
    // Environments are selected on the server, never from a caller-supplied user ID.
    const results = [];
    for (const user of accounts.users()) {
      try { results.push(await run(userEnv(user.id), time)); } catch (e) { results.push({ status: 'error' }); console.error('사용자별 자동 분석 실패:', e.status ?? 'internal'); }
    }
    const status = results.some(r => r?.status === 'error') ? 'error' : results.some(r => r?.status === 'ok') ? 'ok'
      : results.some(r => r?.status === 'duplicate') ? 'duplicate' : results.every(r => r?.status === 'waiting') ? 'waiting' : 'outside';
    return { status, message: status === 'error' ? '일부 사용자의 자동 분석을 완료하지 못했습니다.' : '사용자별 모의 분석을 처리했습니다.', trades: [] };
  }
  return { fetch, initialize, runAll, mirror, close() { const pending=research.close();const finish=()=>{accounts.close();tenants.close();};if(pending)return pending.finally(finish);finish(); } };
}
