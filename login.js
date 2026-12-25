// Login, lesson loading and progress sync for the BDS study library.
// This file is public and holds nothing secret. Supabase decides who may read the lessons.
(() => {
  const C = window.BDS_CONFIG || {}, URL0 = (C.url || '').trim().replace(/\/(rest|auth|storage)\/v1.*$/, '').replace(/\/+$/, ''), KEY = (C.key || '').trim();
  const $ = id => document.getElementById(id), SKEY = 'bds-session', PKEY = 'bds-progress', WHO = 'bds-user';
  const store = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v) } catch {} } };
  let S = null; try { S = JSON.parse(store.get(SKEY)) } catch {}
  class Err extends Error { constructor(m, status, code) { super(m); this.status = status; this.code = code } }

  const msg = (t, bad) => { $('lmsg').textContent = t; $('lmsg').className = bad ? 'bad' : '' };
  async function raw(path, { method = 'GET', body, token, headers = {}, text } = {}) {
    let r; try { r = await fetch(URL0 + path, { method, cache: 'no-cache', headers: { apikey: KEY, ...(token && { Authorization: 'Bearer ' + token }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }) }
    catch { throw new Err('offline', 0) }
    const t = await r.text(); let j = null; if (!text || !r.ok) try { j = JSON.parse(t) } catch {}
    if (!r.ok) throw new Err(j?.msg || j?.message || j?.error_description || t.slice(0, 120), r.status, j?.error_code || j?.code || j?.error);
    return text ? t : j;
  }
  const save = s => { S = { access: s.access_token, refresh: s.refresh_token, exp: Date.now() + (s.expires_in || 3600) * 1000, email: s.user?.email || S?.email }; store.set(SKEY, JSON.stringify(S)) };

  // One refresh at a time. Another tab may have refreshed already, so look in storage first.
  let busy = null;
  function token(force) {
    if (!force && S && S.exp - Date.now() > 60000) return Promise.resolve(S.access);
    return busy ??= (async () => {
      try { const o = JSON.parse(store.get(SKEY)); if (o && o.access !== S?.access && o.exp - Date.now() > 60000) { S = o; return S.access } } catch {}
      if (!S?.refresh) throw new Err('signed out', 401);
      try { save(await raw('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: S.refresh } })) }
      catch (e) { if (e.status >= 400 && e.status < 500 && e.status !== 429) { S = null; store.set(SKEY, null); e.status = 401 } throw e }
      return S.access;
    })().finally(() => busy = null);
  }
  async function api(path, o = {}) { try { return await raw(path, { ...o, token: await token() }) } catch (e) { if (e.status !== 401 || !S) throw e; return raw(path, { ...o, token: await token(true) }) } }

  // The app was written for a small database helper. This gives it the same shape on Supabase.
  const rows = async () => { const out = []; for (let n = 0; ; n += 1000) { const r = await api(`/rest/v1/progress?select=k,v&order=k&limit=1000&offset=${n}`); out.push(...r); if (r.length < 1000) return out } };
  let last = 0;
  const db = {
    collection: () => ({ onSnapshot(ok, bad) {
      const pull = async () => { last = Date.now(); try { const r = await rows(); ok({ docs: r.map(x => ({ id: x.k, data: () => x.v })), metadata: {} }) } catch (e) { if (e.status === 401) location.reload(); else bad?.(e) } };
      pull(); document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - last > 60000) pull() });
    } }),
    doc: p => ({ set: v => api('/rest/v1/progress?on_conflict=email,k', { method: 'POST', body: { k: p.split('/').pop(), v }, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, text: true }) })
  };

  // The Ask box. Answers come from the "ask" function in Supabase. If that isn't set up, the button stays hidden.
  let asker; const sample = () => asker ??= (async () => {
    try { if (!(await api('/functions/v1/ask'))?.ready) return null } catch { asker = null; return null }
    const f = async (messages, o = {}) => {
      const go = async force => { const t = await token(force), r = await fetch(URL0 + '/functions/v1/ask', { method: 'POST', signal: o.signal, headers: { apikey: KEY, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }) }); return [r.status, await r.json().catch(() => ({}))] };
      let [st, j] = await go(); if (st === 401) [st, j] = await go(true);
      if (st !== 200) throw { code: j.code || 'failed' };
      return j;
    };
    f.site = true; return f;
  })();

  const show = id => { for (const x of ['login', 'ask', 'wait']) $(x).hidden = x !== id };
  let up = false, code0 = '';
  // An invite link looks like .../#join=CODE. Fill the code in and tidy the address.
  const inv = location.hash.match(/^#join=([\w-]+)/); if (inv) { code0 = inv[1]; history.replaceState(null, '', location.pathname + location.search) }
  const mode = v => { up = v; msg(''); $('lh').textContent = v ? 'Make your account. Use a new password, at least 10 characters.' : 'Sign in to see the lessons.'; $('lgo').textContent = v ? 'Make my account' : 'Sign in'; $('swap').textContent = v ? 'I already have an account' : 'I\'m new: make an account'; $('codef').hidden = !v; $('lco').required = v; $('lpw').autocomplete = v ? 'new-password' : 'current-password'; $('forgot').hidden = v };
  const join = c => api('/rest/v1/rpc/join_library', { method: 'POST', body: { invite: c.trim() } });

  async function open() {
    show('wait');
    try {
      const code = await api('/storage/v1/object/authenticated/lessons/lessons.js', { text: true });
      // Someone else used this browser: don't mix their progress with this person's.
      const w = store.get(WHO); if (w && w !== S.email) store.set(PKEY, null); store.set(WHO, S.email);
      window.claude = { use: async n => n === 'db' ? db : n === 'sample' ? sample() : { id: async () => S.email } };
      $('gate').remove(); $('app').hidden = false; $('foot').hidden = false; $('me').textContent = S.email;
      const s = document.createElement('script'); s.textContent = code; document.body.append(s);
    } catch (e) {
      if (S && [400, 403, 404].includes(e.status)) { show('ask'); $('ask2').value = code0; $('askme').textContent = S.email; msg(code0 ? 'That code didn\'t work. Check the link you were sent.' : '', true); return }
      show('login');
      msg(e.status === 401 ? 'Please sign in again.' : e.status === 0 || e.status >= 500 ? 'Can\'t reach the library. Check your internet. If that is fine, it may be asleep: the owner can wake it in Supabase.' : 'Something went wrong: ' + e.message, true);
    }
  }

  const DOWN = 'Can\'t reach the library. Check your internet. If that is fine, it may be asleep: the owner can wake it in Supabase.';
  $('lform').addEventListener('submit', async e => {
    e.preventDefault(); const b = $('lgo'), body = { email: $('lem').value.trim(), password: $('lpw').value };
    if (up && body.password.length < 10) return msg('Use a password with at least 10 characters.', true);
    b.disabled = true; msg(up ? 'Making your account…' : 'Signing in…');
    try {
      const r = await raw(up ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { method: 'POST', body });
      if (!r?.access_token) throw new Err('', 400, 'email_not_confirmed');
      save(r); $('lpw').value = ''; if (up) { code0 = $('lco').value; await join(code0).catch(() => {}) } msg(''); await open();
    } catch (x) {
      msg(x.status === 0 || x.status >= 500 ? DOWN : x.status === 429 ? 'Too many tries. Wait a few minutes.' : x.status === 401 ? 'The key in config.js is wrong. (Owner: check it.)'
        : x.code === 'email_not_confirmed' ? 'Nearly: accounts are waiting for a confirmation email. (Owner: turn off "Confirm email" in Supabase.)' : x.code === 'signup_disabled' ? 'New accounts are switched off. (Owner: turn on "Allow new users to sign up".)'
        : x.code === 'user_already_exists' || x.code === 'email_exists' ? 'That email already has an account. Press "I already have an account".' : x.code === 'weak_password' ? 'That password is too easy to guess. Try a longer one.' : x.code === 'email_address_invalid' || x.code === 'validation_failed' ? 'Check that email address.' : up ? 'That didn\'t work. Check the email and try again.' : 'Wrong email or password.', true);
    }
    b.disabled = false;
  });
  $('swap').onclick = () => mode(!up);
  $('askf').addEventListener('submit', async e => {
    e.preventDefault(); msg('Checking…'); $('askgo').disabled = true;
    try { if (await join($('ask2').value)) { try { await api('/storage/v1/object/info/authenticated/lessons/lessons.js') } catch (x) { if (x.status !== 0 && x.status < 500) { msg('The code is right, but the lessons file isn\'t there yet. (Owner: upload lessons.js to the lessons bucket.)', true); $('askgo').disabled = false; return } } msg(''); await open() } else msg('That code isn\'t right. Check the link you were sent.', true) }
    catch (x) { msg(x.status === 404 ? 'Setup isn\'t finished. (Owner: run the newest setup.sql.)' : x.status === 401 ? 'Please sign out and sign in again.' : DOWN, true) }
    if ($('askgo')) $('askgo').disabled = false;
  });
  $('out').onclick = $('askout').onclick = async () => { try { await raw('/auth/v1/logout?scope=local', { method: 'POST', token: await token() }) } catch {} store.set(SKEY, null); location.hash = ''; location.reload() };
  $('pwb').onclick = () => { $('pwf').hidden = !$('pwf').hidden; if (!$('pwf').hidden) $('npw').focus() };
  $('pwf').addEventListener('submit', async e => {
    e.preventDefault(); const m = $('pmsg'), v = $('npw').value; if (v.length < 10) { m.textContent = 'Use at least 10 characters.'; return }
    try { await api('/auth/v1/user', { method: 'PUT', body: { password: v } }); $('npw').value = ''; m.textContent = 'Password changed.' }
    catch (x) { m.textContent = x.code === 'same_password' ? 'That is already your password.' : x.code === 'weak_password' ? 'Too easy to guess. Try a longer one.' : x.code === 'reauthentication_needed' ? 'Sign out, sign in again, then try.' : 'That didn\'t work. Try again.' }
  });

  mode(!!inv); $('lco').value = code0;
  if (!/^https:\/\/.+/.test(URL0) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(URL0) || !KEY || /PASTE/.test(URL0 + KEY)) { msg('Not set up yet. (Owner: fill in config.js.)', true); $('lgo').disabled = true }
  else if (/^sb_secret_/.test(KEY)) { msg('Stop: config.js holds the SECRET key. Replace it with the publishable key, and make a new secret key in Supabase.', true); $('lgo').disabled = true }
  else if (S) open();
})();
