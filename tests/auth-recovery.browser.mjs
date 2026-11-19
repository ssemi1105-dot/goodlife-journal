import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const baseline = process.env.AUTH_BASELINE === '1';
const oldHook = baseline ? execFileSync('git', ['show', 'b52dd34:src/hooks/useAuth.js'], { encoding: 'utf8' }) : null;
const html = '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/auth-fixture.js"></script></body></html>';
const server = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 5196, strictPort: false }, plugins: [{
  name: 'isolated-auth-recovery', enforce: 'pre',
  resolveId(id) { if (id === '/auth-fixture.js') return '\0auth-fixture.js'; },
  load(id) {
    if (id === '\0auth-fixture.js') return `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {useAuth} from '/src/hooks/useAuth.js'; import AuthScreen from '/src/components/AuthScreen.jsx'; import AuthRecovery from '/src/components/AuthRecovery.jsx'; import '/src/styles.css';
      function Screen(){const auth=useAuth();window.fixtureAuth=auth;
        if(auth.loading)return React.createElement('div',{role:'status'},'불러오는 중');
        if(auth.recoveryError&&!auth.session)return React.createElement(AuthRecovery,{error:auth.recoveryError});
        if(!auth.session)return React.createElement(AuthScreen,{configured:true,onSignIn:auth.signIn,onSignUp:auth.signUp});
        return React.createElement('main',{},'홈 '+auth.userId+' '+(auth.profile?.display_name||''));}
      createRoot(document.getElementById('root')).render(React.createElement(Screen));`;
    const path = id.replaceAll('\\', '/');
    if (baseline && path.endsWith('/src/hooks/useAuth.js')) return oldHook;
    if (path.endsWith('/src/lib/supabaseClient.js')) return `
      import {createAuthDiagnosticFetch} from '/src/services/authDiagnostics.mjs';
      export const SUPABASE_AUTH_STORAGE_KEY='sb-fixture-auth-token'; export const isSupabaseConfigured=true;
      const diagnosticFetch=createAuthDiagnosticFetch({origin:'https://auth-fixture.invalid'});
      const mode=new URLSearchParams(location.search).get('mode');
      window.authCalls={profile:0,signOut:0}; let listener;
      let resolveSession; const pending=new Promise(resolve=>{resolveSession=resolve});
      window.fixtureResolve=session=>resolveSession({data:{session},error:null});
      window.fixtureEmit=(event,session)=>listener(event,session);
      window.profileResolvers=[];
      export const supabase={auth:{
        getSession(){if(mode==='error')return Promise.resolve({data:{session:null},error:new Error('SECRET session error')});
          if(mode==='http-error')return diagnosticFetch('https://auth-fixture.invalid/auth/v1/token?secret=SECRET',{method:'POST',body:'SECRET fixture token'}).then(response=>({data:{session:null},error:{name:'AuthApiError',status:response.status,code:'refresh_token_not_found',message:'SECRET'}}));
          if(!localStorage.getItem(SUPABASE_AUTH_STORAGE_KEY))return Promise.resolve({data:{session:null},error:null}); return pending;},
        onAuthStateChange(fn){listener=fn;return {data:{subscription:{unsubscribe(){}}}}},
        signOut(){window.authCalls.signOut++;return Promise.resolve({})}
      },from(){window.authCalls.profile++;const q={select(){return q},eq(){return q},maybeSingle(){return new Promise(resolve=>window.profileResolvers.push(resolve))}};return q;}};`;
  },
  configureServer(vite) { vite.middlewares.use(async (req, res, next) => {
    if (!req.url?.startsWith('/auth-test.html')) return next();
    res.setHeader('Content-Type', 'text/html');res.end(await vite.transformIndexHtml(req.url, html));
  }); },
}] });
let browser;
try {
  await server.listen(); browser = await chromium.launch({ channel: 'msedge', headless: true });
  await mkdir('test-results', { recursive: true });
  for (const width of baseline ? [390] : [320, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage(), errors = [], external = [];
    page.on('pageerror', error => errors.push(error.message));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1') return route.continue();
      if (url.hostname === 'auth-fixture.invalid') return route.fulfill({status:401,json:{error:'SECRET'}});
      if (url.hostname === 'cdn.jsdelivr.net' && route.request().resourceType() === 'stylesheet') return route.fulfill({ body: '', contentType: 'text/css' });
      external.push(url.origin); return route.abort();
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.fixtureCopiedLog=text;}}});
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('sb-fixture-auth-token','stale fixture');
        localStorage.setItem('sb-fixture-auth-token-code-verifier','pkce');
        localStorage.setItem('sb-other-auth-token','other project');
        localStorage.setItem('goodlife-settings-user','settings');
        sessionStorage.setItem('goodlife-tutor-draft-user','unsent draft');
        sessionStorage.setItem('seeded','yes');
      }
    });
    await page.clock.install();
    const url = `${server.resolvedUrls.local[0]}auth-test.html`;
    await page.goto(url); await page.getByRole('status').waitFor();
    await page.clock.fastForward(13000);
    if (baseline) {
      assert.equal(await page.getByRole('status').innerText(), '불러오는 중');
      assert.equal(await page.locator('.auth-recovery').count(),0);
      console.log('Baseline reproduced: an unresolved session restore leaves the original hook on loading indefinitely. No real account used.');
      await context.close(); continue;
    }
    await page.getByRole('heading', { name: '로그인 확인이 지연되고 있어요' }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('sb-fixture-auth-token')), 'stale fixture', 'timeout never logs out automatically');
    assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('goodlife-auth-diagnostics-v1')).some(e => e.step === 'restore_timeout')));
    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('button',{name:'파일 받기',exact:true}).click();
    const download=await downloadPromise;
    const file=`test-results/auth-diagnostics-${width}.json`;
    await download.saveAs(file);
    const report=JSON.parse(await readFile(file,'utf8'));
    assert.ok(report.events.some(e=>e.step==='restore_timeout'));
    assert.ok(report.events.every(e=>!('userId' in e)&&!('token' in e)));
    await page.getByRole('button',{name:'기록 복사',exact:true}).click();
    assert.ok(await page.evaluate(()=>JSON.parse(fixtureCopiedLog).events.some(e=>e.step==='restore_timeout')));
    await page.screenshot({ path: `test-results/auth-recovery-${width}.png`, fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth>innerWidth+1),false);
    await page.setViewportSize({width,height:568});
    const recoveryScroll = await page.locator('.auth-recovery-page').evaluate(element => {
      element.scrollTop = element.scrollHeight;
      return { top: element.scrollTop, height: element.scrollHeight, client: element.clientHeight };
    });
    assert.ok(recoveryScroll.height <= recoveryScroll.client || recoveryScroll.top > 0, 'short screen recovery must scroll');
    await page.getByRole('button',{name:'기록 복사',exact:true}).click();
    const copyBox=await page.getByRole('button',{name:'기록 복사',exact:true}).boundingBox();
    assert.ok(copyBox.y>=0&&copyBox.y+copyBox.height<=568,'diagnostic actions remain reachable');
    await page.screenshot({path:`test-results/auth-recovery-short-${width}.png`});
    await page.setViewportSize({width,height:844});
    page.once('dialog', dialog=>dialog.dismiss());
    await page.getByRole('button', { name: '이 기기에서 다시 로그인', exact:true }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem('sb-fixture-auth-token')), 'stale fixture');
    page.once('dialog', dialog=>dialog.accept());
    await page.getByRole('button', { name: '이 기기에서 다시 로그인', exact:true }).click();
    await page.getByRole('button', { name: '로그인', exact:true }).waitFor();
    assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('goodlife-auth-diagnostics-v1')).some(e => e.step === 'reset_finished')),'diagnostics survive explicit login reset and reload');
    assert.deepEqual(await page.evaluate(() => ({token:localStorage.getItem('sb-fixture-auth-token'),pkce:localStorage.getItem('sb-fixture-auth-token-code-verifier'),other:localStorage.getItem('sb-other-auth-token'),settings:localStorage.getItem('goodlife-settings-user'),draft:sessionStorage.getItem('goodlife-tutor-draft-user'),signOut:authCalls.signOut})),
      {token:null,pkce:null,other:'other project',settings:'settings',draft:'unsent draft',signOut:0});
    await page.evaluate(()=>localStorage.setItem('sb-fixture-auth-token','delayed session'));
    await page.goto(url); await page.getByRole('status').waitFor(); await page.clock.fastForward(13000);
    await page.getByRole('heading', { name: '로그인 확인이 지연되고 있어요' }).waitFor();
    await page.evaluate(()=>fixtureResolve({user:{id:'first'}})); await page.getByText('홈 first',{exact:true}).waitFor();
    await page.evaluate(()=>fixtureEmit('SIGNED_OUT',null)); await page.getByRole('button',{name:'로그인',exact:true}).waitFor();
    await page.evaluate(()=>profileResolvers[0]({data:{id:'first',display_name:'old owner'},error:null}));
    assert.equal(await page.evaluate(()=>fixtureAuth.profile),null,'old profile cannot return after sign-out');
    await page.evaluate(()=>fixtureEmit('SIGNED_IN',{user:{id:'second'}}));
    await page.getByText('홈 second',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>fixtureAuth.profile),null);
    await page.goto(url+'?mode=error');
    await page.getByRole('heading',{name:'로그인 정보를 확인하지 못했어요'}).waitFor();
    await page.goto(url+'?mode=http-error');
    await page.getByRole('heading',{name:'로그인 정보를 확인하지 못했어요'}).waitFor();
    const networkLog=await page.evaluate(()=>JSON.parse(localStorage.getItem('goodlife-auth-diagnostics-v1')));
    assert.ok(networkLog.some(e=>e.step==='http_finished'&&e.httpStatus===401));
    assert.ok(networkLog.some(e=>e.step==='restore_failed'&&e.errorCode==='refresh_token_not_found'));
    assert.equal(JSON.stringify(networkLog).includes('SECRET'),false);
    page.once('dialog',dialog=>dialog.accept());
    await page.getByRole('button',{name:'로그인 진단 기록 지우기',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('goodlife-auth-diagnostics-v1'))),[]);
    assert.equal(await page.evaluate(()=>localStorage.getItem('sb-fixture-auth-token')),'delayed session','clearing diagnostics never clears login');
    assert.deepEqual(errors,[]); assert.deepEqual(external,[]);
    console.log(`${width}px: recovery, isolated reset, late success, profile isolation, HTTP diagnostics, download/copy/clear and redaction passed.`);
    await context.close();
  }
} finally { await browser?.close(); await server.close(); }
