/**
 * cxxi · QQ 音乐扫码服务 —— Netlify Functions 版（无状态，不需要绑卡）
 * 入口：/.netlify/functions/qq
 * 登录态不落在服务端：扫码会话的 Cookie 编码进 key 交给浏览器，登录成功后整段 Cookie 回给浏览器。
 */
const https = require('https');

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/* ---------- cookie jar ---------- */
function jar() { return new Map(); }
function jarGet(j, n) { return j.get(n) || ''; }
function jarStr(j) { return Array.from(j.entries()).map(function (e) { return e[0] + '=' + e[1]; }).join('; '); }
function jarFromStr(str) {
  const j = jar();
  String(str || '').split(';').forEach(function (p) {
    const i = p.indexOf('=');
    if (i > 0) { const n = p.slice(0, i).trim(), v = p.slice(i + 1).trim(); if (n && v) j.set(n, v); }
  });
  return j;
}
function absorb(j, res) {
  const sc = res.headers['set-cookie'] || [];
  sc.forEach(function (line) {
    const p = String(line).split(';')[0];
    const i = p.indexOf('=');
    if (i > 0) { const n = p.slice(0, i).trim(), v = p.slice(i + 1).trim(); if (n && v && v !== 'deleted') j.set(n, v); }
  });
}

/* ---------- http ---------- */
function request(url, opt) {
  opt = opt || {};
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const headers = Object.assign({ 'User-Agent': UA, 'Accept': '*/*' }, opt.headers || {});
    if (opt.jar && opt.jar.size) headers.Cookie = jarStr(opt.jar);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: opt.method || 'GET', headers: headers }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        if (opt.jar) absorb(opt.jar, res);
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, buf: buf, text: buf.toString('utf8') });
      });
    });
    req.on('error', reject);
    req.setTimeout(opt.timeout || 8000, function () { req.destroy(new Error('请求超时')); });
    if (opt.body) req.write(opt.body);
    req.end();
  });
}
async function follow(url, opt) {
  let cur = url, hops = 0;
  const maxHops = (opt && opt.maxHops) || 8;
  while (hops++ < maxHops) {
    const r = await request(cur, opt);
    const loc = r.headers.location;
    if (r.status >= 300 && r.status < 400 && loc) { cur = new URL(loc, cur).href; continue; }
    r.url = cur;
    return r;
  }
  throw new Error('跳转过多');
}
function parseLoose(text) {
  let t = String(text || '').trim();
  if (t[0] === '{' || t[0] === '[') { try { return JSON.parse(t); } catch (e) { return null; } }
  const i = t.indexOf('('), j2 = t.lastIndexOf(')');
  if (i >= 0 && j2 > i) { try { return JSON.parse(t.slice(i + 1, j2)); } catch (e) { return null; } }
  return null;
}

/* ---------- 无状态 key ---------- */
function b64u(s) { return Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64u(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); return Buffer.from(s, 'base64').toString('utf8'); }
function h33(s) { let h = 0; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) & 0x7fffffff; return h; }
function uinOf(j) {
  const raw = jarGet(j, 'uin') || jarGet(j, 'qm_uin') || jarGet(j, 'p_uin') || '';
  return String(raw).replace(/\D/g, '').replace(/^0+/, '');
}

/* ---------- 扫码 ---------- */
/* Netlify 实例常被复用：把最近的成功结果记在内存里，前端超时重试也能捡回来 */
const LAST_OK = new Map();
function remember(key, val) {
  const now = Date.now();
  if (LAST_OK.size > 40) { for (const [k, v] of LAST_OK) { if (now - v.ts > 300000) LAST_OK.delete(k); } }
  LAST_OK.set(key, Object.assign({ ts: now }, val));
}
function recall(key) { const v = LAST_OK.get(key); return (v && Date.now() - v.ts < 300000) ? v : null; }
async function qrNew() {
  const j = jar();
  const xurl = 'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=716027609&daid=383&style=33&hide_title_bar=1'
    + '&low_login=0&qlogin_auto_login=1&no_verifyimg=1&link_target=blank&target=self'
    + '&s_url=' + encodeURIComponent('https://y.qq.com/') + '&pt_3rd_aid=100497308';
  await follow(xurl, { jar: j, headers: { 'Referer': 'https://y.qq.com/' } });
  const r = await request('https://ssl.ptlogin2.qq.com/ptqrshow?appid=716027609&e=2&l=M&s=3&d=150&v=4&t=' + Date.now() + '&daid=383&pt_3rd_aid=100497308', { jar: j, headers: { 'Referer': 'https://xui.ptlogin2.qq.com/' } });
  const sig = jarGet(j, 'qrsig');
  if (!sig) throw new Error('没拿到二维码');
  return { key: 'k' + b64u(jarStr(j)), img: 'data:image/png;base64,' + r.buf.toString('base64') };
}

async function qrCheck(key) {
  const memo = recall(String(key || ''));
  if (!key || key[0] !== 'k') return { code: '65', msg: '二维码已过期，点一下刷新' };
  let j;
  try { j = jarFromStr(unb64u(key.slice(1))); } catch (e) { return { code: '65', msg: '二维码已过期，点一下刷新' }; }
  const sig = jarGet(j, 'qrsig');
  if (!sig) return { code: '65', msg: '二维码已过期，点一下刷新' };
  const url = 'https://ssl.ptlogin2.qq.com/ptqrlogin?u1=' + encodeURIComponent('https://graph.qq.com/oauth2.0/login_jump')
    + '&ptqrtoken=' + h33(sig) + '&ptredirect=0&h=1&t=1&g=1&from_ui=1&ptlang=2052&action=0-0-' + Date.now()
    + '&js_ver=20120116&js_type=1&login_sig=' + encodeURIComponent(jarGet(j, 'pt_login_sig'))
    + '&pt_uistyle=40&aid=716027609&daid=383&pt_3rd_aid=100497308&has_onekey=1';
  const r = await request(url, { jar: j, headers: { 'Referer': 'https://xui.ptlogin2.qq.com/' } });
  const m = r.text.match(/ptuiCB\('(\d+)','0','([^']*)','0','([^']*)'\s*,\s*'([^']*)'\s*\)/);
  if (!m) return { code: '-1', msg: '解析失败：' + String(r.text).slice(0, 90).replace(/\s+/g, ' ') };
  const code = m[1], cb = m[2], msg = m[3], nick = m[4];
  if (code !== '0') {
    if (memo && memo.ok) return Object.assign({}, memo, { cached: true });
    return { code: code, msg: msg };
  }
  // 只做最少的事：跟一次跳转拿 Cookie，然后想办法拿到 uin（10 秒函数上限，请求越少越稳）
  let finalUrl = '', fetched = false, hasKey = false;
  const t0 = Date.now();
  const left = function () { return 8200 - (Date.now() - t0); };
  const keyOf = function () { return !!(jarGet(j, 'qm_keyst') || jarGet(j, 'p_skey') || jarGet(j, 'skey')); };
  /* cb 有时可重复兑换：网络抖动丢了就再试一次，但要卡住 10 秒函数上限 */
  const UAD = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  for (let attempt = 0; attempt < 2 && !fetched; attempt++) {
    if (attempt && left() < 1200) break;
    try {
      const r = await follow(cb, { jar: j, timeout: 1500, maxHops: 3, headers: { 'Referer': 'https://y.qq.com/', 'User-Agent': attempt ? UAD : UA } });
      finalUrl = r.url || '';
      fetched = true;
    } catch (e) { }
  }
  /* Cookie 里没有登录凭证时，补抓一次主页和 userinfo，把 qm_keyst 刷出来 */
  if (fetched && !keyOf() && left() > 1600) {
    try { await request('https://y.qq.com/', { jar: j, headers: { 'Referer': 'https://y.qq.com/' }, timeout: 1500 }); } catch (e) { }
  }
  if (fetched && !keyOf() && left() > 1600) {
    try {
      await request('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=' + encodeURIComponent(JSON.stringify({ comm: { ct: 24, cv: 0 }, req: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } })), { jar: j, headers: { 'Referer': 'https://y.qq.com/' }, timeout: 1500 });
    } catch (e) { }
  }
  hasKey = keyOf();
  let uin = uinOf(j);
  if (!uin) {
    const mm = String(finalUrl).match(/[?&]uin=o?(\d{5,})/);
    if (mm) uin = mm[1];
  }
  if (!uin && fetched) {
    try {
      const t = await request('https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=' + encodeURIComponent(JSON.stringify({ comm: { ct: 24, cv: 0 }, req: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } })), { jar: j, headers: { 'Referer': 'https://y.qq.com/' }, timeout: 5000 });
      const m3 = t.text.match(/"(?:uin|qq)"\s*:\s*"?(\d{5,})"?/);
      if (m3) uin = m3[1];
    } catch (e) { }
  }
  const cookieOut = fetched ? jarStr(j) : '';
  const out = {
    code: '0', msg: msg, nick: nick || (uin ? ('QQ ' + uin) : ''), uin: uin,
    cookie: cookieOut, ok: !!(cookieOut && cookieOut.length > 10), hasKey: hasKey,
    dbg: { fetched: fetched, cookies: j.size, uin: uin, key: hasKey, url: String(finalUrl).slice(0, 60) }
  };
  if (out.ok) remember(key, out);
}

/* ---------- 业务 ---------- */
async function qqFetchJson(url, j) {
  const r = await request(url, { jar: j, headers: { 'Referer': 'https://y.qq.com/' } });
  return parseLoose(r.text);
}
async function qqPost(obj, j) {
  const b = JSON.stringify(obj);
  const r = await request('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'POST', body: b, jar: j, headers: { 'Referer': 'https://y.qq.com/', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }
  });
  return parseLoose(r.text);
}
function songRow(x) {
  const al = x.album || {};
  const alMid = al.mid || x.albummid || '';
  const ar = (x.singer || []).map(function (s) { return s && s.name; }).filter(Boolean).join(' / ');
  return {
    mid: x.mid || x.songmid || '', title: x.name || x.title || x.songname || '未知歌曲',
    artist: ar || x.singername || '未知歌手', album: al.name || x.albumname || '',
    cover: alMid ? ('https://y.qq.com/music/photo_new/T002R300x300M000' + alMid + '.jpg') : '',
    dur: Number(x.interval) || 0
  };
}
async function apiUserInfo(j) {
  try {
    const d = await qqPost({ comm: { ct: 24, cv: 0 }, req: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } }, j);
    const data = ((d && d.req) || {}).data || {};
    const u = data.creator || data.user || data.visit || data || {};
    const nick = u.nick || u.nickname || u.name || '';
    const uin = String(u.uin || '').replace(/\D/g, '');
    return { nick: nick, uin: uin, avatar: uin ? ('https://q1.qlogo.cn/g?b=qq&nk=' + uin + '&s=100') : '' };
  } catch (e) { return { nick: '', uin: '', avatar: '' }; }
}
async function apiPlaylists(j, uin) {
  const out = [];
  /* 新接口：musicu GetPlaylistByUin */
  try {
    const d = await qqPost({ comm: { ct: 24, cv: 0 }, req: { module: 'music.musicasset.PlaylistBaseRead', method: 'GetPlaylistByUin', param: { uin: String(uin), sin: 0, size: 200 } } }, j);
    const data = ((d && d.req) || {}).data || {};
    const arr = data.v_playlist || data.disslist || [];
    arr.forEach(function (x) {
      const id = x.tid || x.dissid || x.dirId || x.dirid;
      if (!id) return;
      const nm = x.dirName || x.dissname || x.title || x.name || '未命名歌单';
      const cv = x.picUrl || x.bigpicUrl || x.logo || x.picurl || x.cover || '';
      const ct = x.songNum || x.song_count || x.songnum || x.song_cnt || 0;
      out.push({ id: String(id), name: String(nm), cover: String(cv).replace(/^http:/, 'https:'), count: ct });
    });
  } catch (e) { }
  if (out.length) return out;
  /* 老接口兜底 */
  try {
    const d = await qqFetchJson('https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=' + uin
      + '&inCharset=utf8&outCharset=utf-8&notice=0&format=json&uin=' + uin + '&needNewCode=1&g_tk=5381', j);
    const list = ((d && d.data) || {}).disslist || [];
    list.forEach(function (x) {
      if (!x || !x.dissid) return;
      out.push({ id: String(x.dissid), name: x.dissname || '未命名歌单', cover: x.logo || '', count: x.song_count || 0 });
    });
  } catch (e) { }
  return out;
}
async function apiPlaylist(j, id) {
  const d = await qqFetchJson('https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid='
    + id + '&format=json&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0', j);
  const cd = (d && d.cdlist && d.cdlist[0]) || {};
  const songs = (cd.songlist || []).map(songRow).filter(function (t) { return t.mid; });
  return { name: cd.dissname || '', songs: songs };
}
async function apiSongUrl(j, mid) {
  const d = await qqPost({ req_0: { module: 'vkey.GetVkeyServer', method: 'CgiGetVkey', param: { guid: '10000', songmid: [mid], songtype: [0], uin: '0', loginflag: 1, platform: '20' } } }, j);
  const data = (d && d.req_0 && d.req_0.data) || {};
  const info = (data.midurlinfo && data.midurlinfo[0]) || {};
  const sip = (data.sip && data.sip[0]) || '';
  return info.purl ? (sip + info.purl) : '';
}
async function apiSearch(j, word, n) {
  const d = await qqPost({ comm: { ct: '19', cv: '1859', uin: '0' }, req_0: { module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop', param: { query: word, num_per_page: n || 20, page_num: 1, search_type: 0 } } }, j);
  const body = (((d || {}).req_0 || {}).data || {}).body || {};
  return ((body.song || {}).list || []).map(songRow);
}

/* ---------- handler ---------- */
function cors() {
  return {
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8'
  };
}
function out(obj, code) { return { statusCode: code || 200, headers: cors(), body: JSON.stringify(obj) }; }

exports.handler = async function (event) {
  const hdrs = event.headers || {};
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors(), body: '' };

  const allowList = String(process.env.ALLOW_ORIGIN || '').split(',').map(function (x) { return x.trim().replace(/\/+$/, ''); }).filter(Boolean);
  if (allowList.length) {
    const og = String(hdrs.origin || hdrs.Origin || '').replace(/\/+$/, '');
    // 支持 * 通配（例如 https://*.doubao.link），没有 Origin 的请求（服务器直连）放行
    const okOrigin = !og || allowList.some(function (pat) {
      const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      return re.test(og);
    });
    if (!okOrigin) return out({ ok: false, error: '这个服务只给指定站点用' }, 403);
  }

  let p = event.path || '/';
  p = p.replace(/^.*\/\.netlify\/functions\/[^/]+/, '') || '/';
  p = p.replace(/\/+$/, '') || '/';

  const q = Object.assign({}, event.queryStringParameters || {});
  const hc = hdrs['x-qq-cookie'] || hdrs['X-QQ-Cookie'];
  if (hc) q.cookieStr = String(hc);
  const j = q.cookieStr ? jarFromStr(q.cookieStr) : null;

  try {
    if (p === '/' || p === '/status') return out({ ok: true, name: 'cxxi-qqmusic', mode: 'stateless-netlify', ver: 'nf10', now: Date.now() });
    if (p === '/qr/new') { const r = await qrNew(); return out({ ok: true, key: r.key, img: r.img }); }
    if (p === '/qr/check') {
      if (!q.key) return out({ ok: false, error: '缺少 key' }, 400);
      const r = await qrCheck(q.key);
      return out(Object.assign({ ok: true }, r));
    }
    if (p === '/logout') return out({ ok: true, note: '无状态服务：登录态在浏览器本地' });
    if (p === '/me') {
      if (!j) return out({ ok: false, error: '还没登录' }, 401);
      let uin = uinOf(j) || q.uin || '';
      const info = await apiUserInfo(j);
      if (info.uin) uin = info.uin;
      const nick = info.nick || q.nick || (uin ? ('QQ ' + uin) : 'QQ 音乐');
      const avatar = info.avatar || (uin ? ('https://q1.qlogo.cn/g?b=qq&nk=' + uin + '&s=100') : '');
      let alive = !!info.nick;
      if (!alive && uin) { try { const l = await apiPlaylists(j, uin); alive = true; } catch (e) { } }
      if (!alive) return out({ ok: false, error: '登录已过期，请重新扫码', dbg: { uin: uin } }, 401);
      return out({ ok: true, uin: uin, nick: nick, avatar: avatar });
    }
    if (p === '/playlists') {
      const uin = q.uin || (j ? uinOf(j) : '');
      if (!uin) return out({ ok: false, error: '缺少 QQ 号' }, 400);
      return out({ ok: true, list: await apiPlaylists(j || jar(), uin), anon: !j });
    }
    /* 下面三个接口不登录也能用：匿名读公开歌单 / 取试听地址 / 搜歌 */
    if (p === '/playlist') {
      if (!q.id) return out({ ok: false, error: '缺少歌单 id' }, 400);
      const r = await apiPlaylist(j || jar(), q.id);
      return out({ ok: true, name: r.name, songs: r.songs, anon: !j });
    }
    if (p === '/songurl') {
      if (!q.mid) return out({ ok: false, error: '缺少 mid' }, 400);
      return out({ ok: true, url: await apiSongUrl(j || jar(), q.mid), anon: !j });
    }
    if (p === '/search') {
      if (!q.key && !q.word) return out({ ok: false, error: '缺少关键词' }, 400);
      return out({ ok: true, songs: await apiSearch(j || jar(), q.key || q.word, Number(q.n) || 20), anon: !j });
    }
    return out({ ok: false, error: 'not found', path: p }, 404);
  } catch (e) {
    return out({ ok: false, error: String((e && e.message) || e) }, 500);
  }
};
