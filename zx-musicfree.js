/*!
 * @name 泽晞音乐源 (MusicFree 版)
 * @description 聚合 QQ音乐 / 网易云 / 酷我 / 酷狗 / 咪咕 五平台，每平台一条多后端优先级池，
 *              取源失败自动降级音质与后端；内置后端熔断、60 秒解析缓存、直链可用性探测。
 * @version 1.0.0
 * @author IrisCode
 * @homepage https://github.com/shawun2026/zx-Music-Source
 * @license MIT
 */

const axios = require('axios');

/* ==================================================================
 * 0. 基础常量
 * ================================================================== */

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const UA_M =
    'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const UA_QQ = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/2.10.2.200154';

const PAGE_SIZE = 20;
const REQ_TIMEOUT = 4500;
const TOTAL_BUDGET = 8200; // 安卓端单次 getMediaSource 上限 10 秒，留出余量
const CONCURRENCY = 6; // 单窗口并发后端数
const HEALTH_FAIL_LIMIT = 3;
const HEALTH_COOLDOWN = 90 * 1000;
const CACHE_TTL = 60 * 1000;

// 网易云基础 Cookie（无登录态，仅用于让接口走桌面端协议）
const WY_BASE_COOKIE = 'os=pc; appver=8.9.70; osver=; deviceId=pyncm!';

function userVars() {
    try {
        if (typeof env !== 'undefined' && env && typeof env.getUserVariables === 'function') {
            return env.getUserVariables() || {};
        }
    } catch (e) {}
    return {};
}

function wyCookieStr() {
    const v = userVars();
    const extra = v.wy_cookie ? String(v.wy_cookie).trim() : '';
    return extra ? extra + '; ' + WY_BASE_COOKIE : WY_BASE_COOKIE;
}

const HYW_API = 'http://103.79.184.97';
const HYW_KEY = 'MOLAN-BAIJI';
const ANIMEMUSIC_API = 'https://animemusic.bzxhkj.com/v1/index.php';

/* ==================================================================
 * 1. 工具
 * ================================================================== */

const isHttp = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim());

function toInt(v, d) {
    const n = parseInt(v, 10);
    return isNaN(n) ? d : n;
}

function clean(v) {
    if (v === null || v === undefined) return '';
    return String(v)
        .replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function pickUrl(obj, paths) {
    for (const path of paths) {
        let val = obj;
        for (const key of path) {
            if (val === null || val === undefined) {
                val = undefined;
                break;
            }
            val = val[key];
        }
        if (Array.isArray(val)) val = val[0];
        if (typeof val === 'string' && val.startsWith('//')) return 'https:' + val;
        if (isHttp(val)) return val;
    }
    return '';
}

// 安卓端 axios 默认 2 秒超时，所有请求必须显式给 timeout
async function get(url, opt) {
    const o = Object.assign({ timeout: REQ_TIMEOUT, headers: { 'User-Agent': UA } }, opt || {});
    const res = await axios.get(url, o);
    return res.data;
}

async function post(url, body, opt) {
    const o = Object.assign({ timeout: REQ_TIMEOUT, headers: { 'User-Agent': UA } }, opt || {});
    const res = await axios.post(url, body, o);
    return res.data;
}

/* ==================================================================
 * 2. 音质映射
 *    MusicFree: low / standard / high / super  →  平台: 128k / 320k / flac
 * ================================================================== */

// 各平台可用的音质阶梯（降级顺序）
const LADDER = {
    tx: { low: ['128k'], standard: ['128k'], high: ['320k', '128k'], super: ['flac', '320k', '128k'] },
    wy: { low: ['128k'], standard: ['128k'], high: ['320k', '128k'], super: ['flac', '320k', '128k'] },
    kw: { low: ['128k'], standard: ['192k', '128k'], high: ['320k', '128k'], super: ['320k', '128k'] },
    kg: { low: ['128k'], standard: ['128k'], high: ['320k', '128k'], super: ['320k', '128k'] },
    mg: { low: ['128k'], standard: ['128k'], high: ['320k', '128k'], super: ['flac', '320k', '128k'] },
};

const Q_TO_MF = { '128k': 'standard', '192k': 'standard', '320k': 'high', flac: 'super' };

/* ==================================================================
 * 3. 搜索
 * ================================================================== */

function cleanTitle(s) {
    return clean(s).replace(/\s*[（(](KTV版|伴奏|纯音乐|Live|live)[^)）]*[)）]\s*$/g, '');
}

/* ---------------- 酷我 ---------------- */

function kuwoLoose(text) {
    try {
        return JSON.parse(text);
    } catch (e) {}
    try {
        return JSON.parse(String(text).replace(/'/g, '"'));
    } catch (e) {}
    return null;
}

async function searchKw(query, page) {
    const headers = { 'User-Agent': UA_M, Referer: 'http://www.kuwo.cn/' };
    // 移动端接口：带专辑名与封面（web_2013 这两项都是空的）
    const mobi =
        'http://search.kuwo.cn/r.s?client=kt&all=' +
        encodeURIComponent(query) +
        '&pn=' +
        (page - 1) +
        '&rn=' +
        PAGE_SIZE +
        '&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1';
    const web =
        'http://search.kuwo.cn/r.s?all=' +
        encodeURIComponent(query) +
        '&ft=music&itemset=web_2013&client=kt&pn=' +
        (page - 1) +
        '&rn=' +
        PAGE_SIZE +
        '&rformat=json&encoding=utf8';

    let list = [];
    for (const url of [mobi, web]) {
        try {
            const data = await get(url, { timeout: 7000, headers, transformResponse: [(d) => d] });
            const parsed = kuwoLoose(data);
            if (parsed && Array.isArray(parsed.abslist) && parsed.abslist.length) {
                list = parsed.abslist;
                break;
            }
        } catch (e) {}
    }

    return list
        .filter((it) => it && it.DC_TARGETID)
        .map((it) => {
            const pic = clean(it.web_albumpic_short || it.PICPATH || '');
            return {
                id: 'kw_' + it.DC_TARGETID,
                title: clean(it.SONGNAME || it.NAME),
                artist: clean(it.ARTIST || it.AARTIST),
                album: clean(it.ALBUM),
                duration: toInt(it.DURATION, 0),
                artwork: pic
                    ? isHttp(pic)
                        ? pic
                        : 'https://img1.kuwo.cn/star/albumcover/' + pic.replace(/^\/+/, '')
                    : undefined,
                src: 'kw',
                mid: String(it.DC_TARGETID),
            };
        });
}

/* ---------------- 酷狗 ---------------- */

async function searchKg(query, page) {
    const url =
        'http://mobilecdn.kugou.com/api/v3/search/song?keyword=' +
        encodeURIComponent(query) +
        '&page=' +
        page +
        '&pagesize=' +
        PAGE_SIZE +
        '&showtype=1';
    const data = await get(url, { timeout: 7000 });
    const info = data && data.data && data.data.info;
    if (!Array.isArray(info)) return [];
    return info
        .filter((it) => it && it.hash)
        .map((it) => {
            let cover;
            if (it.trans_param && it.trans_param.union_cover) {
                cover = String(it.trans_param.union_cover).replace('{size}', '480');
            }
            return {
                id: 'kg_' + it.hash,
                title: clean(it.songname || it.songname_original),
                artist: clean(it.singername),
                album: clean(it.album_name),
                duration: toInt(it.duration, 0),
                artwork: cover,
                src: 'kg',
                mid: it.hash,
                hash: it.hash,
                hash320: it['320hash'] || '',
                albumId: String(it.album_id || ''),
                albumAudioId: String(it.album_audio_id || ''),
            };
        });
}

/* ---------------- QQ ---------------- */

async function searchTx(query, page) {
    const url =
        'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w=' +
        encodeURIComponent(query) +
        '&p=' +
        page +
        '&n=' +
        PAGE_SIZE +
        '&format=json&inCharset=utf8&outCharset=utf-8';
    const data = await get(url, { timeout: 7000, headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' } });
    const list = data && data.data && data.data.song && data.data.song.list;
    if (!Array.isArray(list)) return [];
    return list
        .filter((it) => it && it.songmid)
        .map((it) => ({
            id: 'tx_' + it.songmid,
            title: clean(it.songname),
            artist: Array.isArray(it.singer)
                ? it.singer
                      .map((s) => s && s.name)
                      .filter(Boolean)
                      .join(' / ')
                : '',
            album: clean(it.albumname),
            duration: toInt(it.interval, 0),
            artwork: it.albummid ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + it.albummid + '.jpg' : undefined,
            src: 'tx',
            mid: it.songmid,
            albumMid: it.albummid || '',
            songId: String(it.songid || ''),
        }));
}

/* ---------------- 网易云 ---------------- */

async function searchWy(query, page) {
    const offset = (page - 1) * PAGE_SIZE;
    const headers = { 'User-Agent': UA, Referer: 'https://music.163.com/', Cookie: wyCookieStr() };
    let songs = null;

    // 主接口：cloudsearch（带封面、时长，字段齐全）
    try {
        const data = await get(
            'https://interface.music.163.com/api/cloudsearch/pc?s=' +
                encodeURIComponent(query) +
                '&type=1&limit=' +
                PAGE_SIZE +
                '&offset=' +
                offset,
            { timeout: 7000, headers }
        );
        if (data && data.code === 200 && data.result && Array.isArray(data.result.songs)) {
            songs = data.result.songs.map((s) => ({
                id: s.id,
                name: s.name,
                artists: (s.ar || s.artists || []).map((a) => ({ name: a.name })),
                album: { id: s.al && s.al.id, name: s.al && s.al.name, picUrl: s.al && s.al.picUrl },
                duration: s.dt || s.duration || 0,
            }));
        }
    } catch (e) {}

    // 备接口：老的 search/get/web（字段少，偶发限流）
    if (!songs) {
        try {
            const data = await get(
                'https://music.163.com/api/search/get/web?s=' +
                    encodeURIComponent(query) +
                    '&type=1&limit=' +
                    PAGE_SIZE +
                    '&offset=' +
                    offset,
                { timeout: 7000, headers }
            );
            if (data && data.result && Array.isArray(data.result.songs)) songs = data.result.songs;
        } catch (e) {}
    }
    if (!songs || !songs.length) return [];

    return songs
        .filter((it) => it && it.id)
        .map((it) => ({
            id: 'wy_' + it.id,
            title: clean(it.name),
            artist: Array.isArray(it.artists)
                ? it.artists
                      .map((a) => a && a.name)
                      .filter(Boolean)
                      .join(' / ')
                : '',
            album: clean(it.album && it.album.name),
            duration: Math.round(toInt(it.duration, 0) / 1000),
            artwork: it.album && it.album.picUrl ? String(it.album.picUrl).replace('http://', 'https://') : undefined,
            src: 'wy',
            mid: String(it.id),
            albumId: String((it.album && it.album.id) || ''),
        }));
}

/* ---------------- 咪咕 ---------------- */

async function searchMg(query, page) {
    const sw = encodeURIComponent('{"song":1,"album":0,"singer":0,"tagSong":0,"mvSong":0,"bestShow":0}');
    const url =
        'https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?text=' +
        encodeURIComponent(query) +
        '&pageNo=' +
        page +
        '&pageSize=' +
        PAGE_SIZE +
        '&isCorrect=1&isCopyright=1&searchSwitch=' +
        sw;
    const data = await get(url, { timeout: 7000, headers: { 'User-Agent': UA_M, Referer: 'https://app.c.nf.migu.cn/' } });
    const list = data && data.songResultData && data.songResultData.result;
    if (!Array.isArray(list)) return [];
    return list
        .filter((it) => it && (it.copyrightId || it.id))
        .map((it) => {
            const img = (it.imgItems || []).find((x) => x && x.imgSizeType === '03') || (it.imgItems || [])[0];
            // 咪咕搜索结果不带时长，用 PQ 档文件大小反推（4317311B @128k ≈ 269s）
            let duration = 0;
            const rf = (it.rateFormats || []).concat(it.newRateFormats || []);
            const pq = rf.find((x) => x && x.formatType === 'PQ' && Number(x.size) > 0);
            if (pq) duration = Math.round((Number(pq.size) * 8) / 128000);
            return {
                id: 'mg_' + (it.copyrightId || it.id),
                title: clean(it.name),
                artist: Array.isArray(it.singers)
                    ? it.singers
                          .map((a) => a && a.name)
                          .filter(Boolean)
                          .join(' / ')
                    : '',
                album: clean((it.albums && it.albums[0] && it.albums[0].name) || ''),
                duration,
                artwork: img && img.img ? img.img : undefined,
                src: 'mg',
                mid: String(it.copyrightId || it.id),
                lyricUrl: it.lyricUrl || '',
            };
        });
}

const SEARCHERS = [
    ['tx', searchTx],
    ['wy', searchWy],
    ['kw', searchKw],
    ['kg', searchKg],
    ['mg', searchMg],
];

/* ==================================================================
 * 4. 取源：后端池
 *    ctx = { mid, hash, id, name, singer, albumId, quality }
 * ================================================================== */

/* ---------------- 通用后端 ---------------- */

async function animemusic(source, ctx) {
    let id = ctx.mid;
    if (source === 'kg') id = ctx.hash || ctx.mid;
    if (!id) throw new Error('缺少ID');
    const data = await post(
        ANIMEMUSIC_API + '/music/url?key=',
        JSON.stringify({ source, musicId: String(id), quality: ctx.quality }),
        {
            timeout: 7000,
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-request/2.9.0', 'X-Api-Key': '' },
        }
    );
    if (!data || isNaN(Number(data.code))) throw new Error('未知响应');
    if (Number(data.code) === 200 && isHttp(data.url)) return data.url;
    throw new Error('code ' + data.code + (data.message ? ' ' + data.message : ''));
}

async function hyw(source, ctx) {
    const q = ctx.quality === 'flac' ? 'flac' : ctx.quality === '320k' ? '320k' : '128k';
    const url =
        HYW_API +
        '/api/music/url?source=' +
        source +
        '&songId=' +
        encodeURIComponent(ctx.hash || ctx.mid) +
        '&quality=' +
        q +
        '&key=' +
        HYW_KEY;
    const data = await get(url, { timeout: 7000, headers: { 'User-Agent': UA, 'X-Card-Key': HYW_KEY } });
    if (data && data.code === 200) {
        if (isHttp(data.url)) return data.url;
        if (data.data && isHttp(data.data.url)) return data.data.url;
    }
    throw new Error('无数据');
}

async function xinghai(source, ctx, backup) {
    const base = backup
        ? 'https://zrcdy.dpdns.org/lx/api/api.php'
        : 'https://yy.zddyr.top/lx/api/';
    let url = base + '?source=' + source + '&songmid=' + encodeURIComponent(ctx.mid) + '&quality=' + ctx.quality;
    if (source === 'kg') {
        url +=
            '&albumId=' +
            encodeURIComponent(ctx.albumId || '') +
            '&mainHash=' +
            encodeURIComponent(ctx.hash || '') +
            '&hash=' +
            encodeURIComponent(ctx.hash || '');
    }
    const data = await get(url, { timeout: 6000 });
    if (data && data.code === 200 && isHttp(data.url)) return data.url;
    throw new Error((data && data.msg) || '无数据');
}

async function gdstudio(source, ctx) {
    const brMap = { '128k': '128', '320k': '320', flac: '999' };
    const br = brMap[ctx.quality] || '128';
    const data = await get(
        'https://music-api.gdstudio.xyz/api.php?types=url&source=' +
            source +
            '&id=' +
            encodeURIComponent(ctx.mid) +
            '&br=' +
            br,
        { timeout: 6000 }
    );
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function lerdAgg(source, ctx) {
    const data = await post(
        'https://api.music.lerd.dpdns.org/' + source,
        JSON.stringify({ musicInfo: { songmid: ctx.mid }, type: ctx.quality }),
        { timeout: 6000, headers: { 'Content-Type': 'application/json', 'User-Agent': UA } }
    );
    if (data && data.code === 200 && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error('无数据');
}

async function huibq(source, ctx) {
    const data = await get(
        'https://lxmusicapi.onrender.com/url/' + source + '/' + encodeURIComponent(ctx.mid) + '/' + ctx.quality,
        { timeout: 7000, headers: { 'User-Agent': UA, 'X-Request-Key': 'share-v3' } }
    );
    if (data && data.code === 0) {
        if (isHttp(data.url)) return data.url;
        if (data.data && isHttp(data.data.url)) return data.data.url;
    }
    throw new Error('无数据');
}

// 溯音咪咕：按歌名搜，严格校验曲名/歌手，防串歌
function normText(v) {
    return String(v || '')
        .replace(/[\s\-—_()（）[\]【】·.,，、/&?？!！:：'"“”‘’]/g, '')
        .toLowerCase();
}
function splitNames(v) {
    const raw = Array.isArray(v)
        ? v.map((x) => (x && typeof x === 'object' ? x.name || x.title || '' : String(x || ''))).join('/')
        : String(v === null || v === undefined ? '' : v);
    return raw.split(/[/,，、&;；|]+/).map(normText).filter(Boolean);
}
const anyMatch = (a, b) => a.some((x) => b.some((y) => y.includes(x) || x.includes(y)));

async function suyinMigu(ctx) {
    const kw = cleanTitle(ctx.name);
    if (!kw) throw new Error('缺少歌名');
    const br = ctx.quality === '128k' ? '128' : '320';
    const data = await get(
        'https://oiapi.net/api/MiGu_Music?msg=' + encodeURIComponent(kw) + '&br=' + br + '&n=1',
        { timeout: 7000 }
    );
    const d = data && data.data;
    if (!d || !isHttp(d.url)) throw new Error('无数据');
    const want = splitNames(kw);
    const got = splitNames(d.song);
    if (want.length && got.length && !anyMatch(want, got)) throw new Error('曲名不匹配(' + d.song + ')');
    const ws = splitNames(ctx.singer);
    const gs = splitNames(d.singer);
    if (ws.length && gs.length && !anyMatch(ws, gs)) throw new Error('歌手不匹配(' + d.singer + ')');
    return d.url;
}

/* ---------------- QQ 专属 ---------------- */

const TX_FILE = {
    '128k': { s: 'M500', e: '.mp3' },
    '320k': { s: 'M800', e: '.mp3' },
    flac: { s: 'F000', e: '.flac' },
};

async function txOfficial(ctx) {
    const fi = TX_FILE[ctx.quality];
    if (!fi) throw new Error('不支持的音质');
    const cookie = String(userVars().tx_cookie || '').trim();
    const guid = String(Math.floor(Math.random() * 1e10));
    const file = fi.s + ctx.mid + fi.e;
    const reqData = {
        req_0: {
            module: 'vkey.GetVkeyServer',
            method: 'CgiGetVkey',
            param: {
                filename: [file],
                guid,
                songmid: [ctx.mid],
                songtype: [0],
                uin: '0',
                loginflag: cookie ? 1 : 0,
                platform: '20',
            },
        },
        loginUin: '0',
        comm: { uin: '0', format: 'json', ct: 24, cv: 0 },
    };
    const headers = { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/' };
    if (cookie) headers.Cookie = cookie;
    const data = await post('https://u.y.qq.com/cgi-bin/musicu.fcg', JSON.stringify(reqData), { timeout: 6000, headers });
    const info = data && data.req_0 && data.req_0.data && data.req_0.data.midurlinfo && data.req_0.data.midurlinfo[0];
    if (info && info.purl) {
        const sip = (data.req_0.data.sip || ['https://isure.stream.qqmusic.qq.com/'])[0];
        return sip + info.purl;
    }
    throw new Error('无数据');
}

async function txYuningxi(ctx) {
    const map = { '128k': '标准', '320k': 'HQ', flac: 'SQ' };
    const q = map[ctx.quality] || '标准';
    const data = await get(
        'https://api-v2.yuafeng.cn/API/qqmusic.php?type=' + encodeURIComponent(q) + '&mid=' + ctx.mid + '&apikey=3ff23523e47465224a3f48579acf41f241540ce04b6cc0b94164f37a5b6299d5',
        { timeout: 7000, headers: { 'User-Agent': UA, Accept: 'application/json' } }
    );
    if (data && data.data && isHttp(data.data.music)) return data.data.music;
    throw new Error('无数据');
}

async function txShouji(ctx) {
    const data = await get('https://cyapi.top/API/qq_music.php?apikey=1ffdf5733f5d538760e63d7e46ba17438d9f7b9dfc18c51be1109386fd74c3a1&type=json&mid=' + ctx.mid, {
        timeout: 7000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function txQingliang(ctx) {
    if (ctx.quality !== '128k' && ctx.quality !== '320k') throw new Error('仅128k/320k');
    const data = await post('https://music.lzmhhh.com/api/music/url', 'id=' + encodeURIComponent(ctx.mid) + '&type=qq', {
        timeout: 7000,
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': UA,
            Referer: 'https://music.lzmhhh.com/',
        },
    });
    if (data && Number(data.code) === 1 && isHttp(data.data)) return data.data;
    if (data && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error((data && data.msg) || '无数据');
}

async function txHuixiang(ctx) {
    const data = await get(
        'https://api.xunhuisi.store/API/QQMusic/Song.php?mid=' + encodeURIComponent(ctx.mid) + '&type=json',
        { timeout: 7000, headers: { 'User-Agent': UA, Accept: 'application/json' } }
    );
    if (data && Number(data.code) === 200 && isHttp(data.music_url)) return data.music_url;
    throw new Error((data && data.msg) || '无数据');
}

async function txVkeysBackup(ctx) {
    const data = await get('https://api.vkeys.cn/music/tencent/song/link?mid=' + encodeURIComponent(ctx.mid), {
        timeout: 7000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (data && Number(data.code) === 0 && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error((data && data.message) || '无数据');
}

async function txVkeys(ctx) {
    const map = { '128k': '8', '320k': '9', flac: '10' };
    const q = map[ctx.quality];
    if (!q) throw new Error('不支持的音质');
    const data = await get('https://api.vkeys.cn/v2/music/tencent/geturl?mid=' + ctx.mid + '&quality=' + q, {
        timeout: 7000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (data && data.data && isHttp(data.data.url)) return data.data.url;
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function txTang(ctx) {
    if (ctx.quality !== 'flac') throw new Error('仅flac');
    const data = await get('https://tang.api.s01s.cn/music_open_api.php?mid=' + ctx.mid, {
        timeout: 7000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    const url = pickUrl(data, [['song_play_url_sq'], ['song_play_url_pq'], ['song_play_url_hq'], ['song_play_url'], ['song_play_url_standard']]);
    if (url) return url;
    throw new Error('无数据');
}

async function txChangqing(ctx) {
    return 'http://175.27.166.236/kgqq1/qq.php?type=mp3&id=' + encodeURIComponent(ctx.mid);
}

async function txExploit(ctx) {
    const prefixMap = { '128k': 'M500', '320k': 'M800', flac: 'F000' };
    const prefix = prefixMap[ctx.quality] || 'M800';
    const extMap = { M500: 'mp3', M800: 'mp3', F000: 'flac' };
    const ext = extMap[prefix] || 'mp3';
    const filename = prefix + ctx.mid + '.' + ext;
    const pvid = String(Math.floor(Math.random() * 1e10));
    const cookie = 'qm_keyst=1984LZXvCR; uin=o1234567890; pgv_pvid=' + pvid + '; qqmusic_key=1984LZXvCR; qqmusic_uin=o1234567890';
    const body = {
        comm: { ct: 19, cv: 0, guid: pvid, tmeAppID: 'qqmusic', qq: '1234567890' },
        hot: {
            method: 'CgiGetHotVkey',
            module: 'music.vkey.GetEVkey',
            param: { filename: [filename], songmid: [ctx.mid] },
        },
    };
    const data = await post('https://ut.y.qq.com/cgi-bin/musicu.fcg', JSON.stringify(body), {
        timeout: 6000,
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookie },
    });
    const purl = data && data.hot && data.hot.data && data.hot.data.urls && data.hot.data.urls[0] && data.hot.data.urls[0].purl;
    if (purl) return 'https://dl.stream.qqmusic.qq.com/' + purl;
    throw new Error('无数据');
}

/* ---------------- 网易云专属 ---------------- */

const WY_LEVEL = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' };

async function wyIkun(ctx) {
    const data = await post(
        'https://c.wwwweb.top/music/url',
        JSON.stringify({ source: 'wy', musicId: ctx.mid, quality: ctx.quality }),
        {
            timeout: 7000,
            headers: { 'Content-Type': 'application/json', 'User-Agent': 'lx-music-request/2.9.0', 'X-Api-Key': '' },
        }
    );
    if (data && Number(data.code) === 200 && isHttp(data.url)) return data.url;
    throw new Error((data && data.message) || 'code ' + (data && data.code));
}

// eapi 加密（AES-128-ECB），需要 crypto-js
function wyEapiParams(url, payload) {
    const CryptoJS = require('crypto-js');
    const key = 'e82ckenh8dichen8';
    const text = typeof payload === 'object' ? JSON.stringify(payload) : payload;
    const digest = CryptoJS.MD5('nobody' + url + 'use' + text + 'md5forencrypt').toString();
    const data = url + '-36cd479b6b5-' + text + '-36cd479b6b5-' + digest;
    return CryptoJS.AES.encrypt(data, CryptoJS.enc.Utf8.parse(key), {
        mode: CryptoJS.mode.ECB,
        padding: CryptoJS.pad.Pkcs7,
    }).ciphertext.toString(CryptoJS.enc.Hex).toUpperCase();
}

async function wyOfficial(ctx) {
    const level = WY_LEVEL[ctx.quality] || 'standard';
    const params = wyEapiParams('/api/song/enhance/player/url/v1', {
        ids: [Number(ctx.mid)],
        level,
        encodeType: 'flac',
        immerseType: 'c51',
    });
    const data = await post(
        'https://interface3.music.163.com/eapi/song/enhance/player/url/v1',
        'params=' + params,
        {
            timeout: 7000,
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'User-Agent': UA_QQ,
                Referer: 'https://music.163.com/',
                Cookie: wyCookieStr()
            },
        }
    );
    const d = data && data.data && data.data[0];
    if (d && isHttp(d.url) && !d.freeTrialInfo) return d.url;
    if (d && d.freeTrialInfo) throw new Error('仅试听');
    throw new Error('无数据');
}

async function wyChksz(ctx) {
    const level = WY_LEVEL[ctx.quality] || 'standard';
    const data = await get('https://api.chksz.top/api/163_music?id=' + ctx.mid + '&level=' + level, {
        timeout: 7000,
        headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://cp.chksz.top/' },
    });
    if (data && data.code === 200 && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error((data && data.msg) || '无数据');
}

async function wyCenguigui(ctx) {
    const level = WY_LEVEL[ctx.quality] || 'standard';
    const data = await get(
        'https://api.cenguigui.cn/api/netease/music_v1.php?id=' + ctx.mid + '&type=json&level=' + level,
        { timeout: 7000, headers: { 'User-Agent': UA, Accept: 'application/json' } }
    );
    if (data && data.data && isHttp(data.data.url)) return data.data.url;
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function wySuyin(ctx) {
    const data = await get('https://oiapi.net/api/Music_163?id=' + ctx.mid + '&type=json', {
        timeout: 6000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (data && isHttp(data.url)) return data.url;
    if (data && data.data && isHttp(data.data[0] && data.data[0].url)) return data.data[0].url;
    if (data && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error('无数据');
}

async function wyToubiec(ctx) {
    const level = WY_LEVEL[ctx.quality] || 'standard';
    const data = await post(
        'https://wyapi.toubiec.cn/api/music/url',
        JSON.stringify({ id: ctx.mid, level }),
        {
            timeout: 7000,
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': UA,
                Origin: 'https://wyapi.toubiec.cn',
                Referer: 'https://wyapi.toubiec.cn/',
            },
        }
    );
    if (data && data.data && data.data[0] && isHttp(data.data[0].url)) return data.data[0].url;
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function wyBugpk(ctx) {
    const level = WY_LEVEL[ctx.quality] || 'standard';
    const data = await get(
        'https://api.bugpk.com/api/163_music?type=json&ids=' + ctx.mid + '&level=' + level,
        { timeout: 7000, headers: { 'User-Agent': UA, Accept: 'application/json' } }
    );
    const url = pickUrl(data, [['url'], ['data', 'url'], ['data', 0, 'url']]);
    if (url) return url;
    throw new Error('无数据');
}

async function wyNianxin(ctx) {
    const data = await get('http://music.nxinxz.com/wy.php?id=' + ctx.mid + '&level=' + ctx.quality + '&type=mp3', {
        timeout: 6000,
    });
    if (typeof data === 'string' && isHttp(data)) return data.trim();
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function wyYaohu(ctx) {
    const data = await get('https://api.yaohud.cn/api/music/wyvip?id=' + ctx.mid + '&level=' + ctx.quality, {
        timeout: 6000,
        headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    const url = pickUrl(data, [['url'], ['data', 'url']]);
    if (url) return url;
    throw new Error('无数据');
}

async function wyQishui(ctx) {
    const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' };
    const level = levelMap[ctx.quality] || 'standard';
    const data = await get(
        'https://api.vsaa.cn/api/music.qishui.vip?act=song&id=' + ctx.mid + '&quality=' + level,
        { timeout: 7000, headers: { 'User-Agent': UA, Accept: 'application/json' } }
    );
    const url = pickUrl(data, [['data', 'data', 0, 'url'], ['data', 'data', 'url'], ['data', 'url'], ['url']]);
    if (url) return url;
    throw new Error('无数据');
}

async function wyChangqing(ctx) {
    return 'http://175.27.166.236/wy1/wy.php?type=mp3&id=' + encodeURIComponent(ctx.mid) + '&level=' + ctx.quality;
}

/* ---------------- 酷我专属 ---------------- */

async function kwMobile(ctx) {
    const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '320kmp3' };
    const br = brMap[ctx.quality];
    if (!br) throw new Error('不支持的音质');
    const data = await get(
        'https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk&type=convert_url_with_sign&rid=' +
            ctx.mid +
            '&br=' +
            br,
        { timeout: 7000, headers: { 'User-Agent': UA_M } }
    );
    if (data && data.code === 200 && data.data && isHttp(data.data.url)) return data.data.url;
    if (data && data.code === 200 && data.data && isHttp(data.data.surl)) return data.data.surl;
    throw new Error('无数据');
}

async function kwCar(ctx) {
    const brMap = { '128k': '128kmp3', '192k': '128kmp3', '320k': '320kmp3', flac: '320kmp3' };
    const br = brMap[ctx.quality];
    if (!br) throw new Error('不支持的音质');
    const data = await get(
        'https://mobi.kuwo.cn/mobi.s?f=web&user=0&source=kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk&type=convert_url_with_sign&br=' +
            br +
            '&sig=0&rid=' +
            ctx.mid,
        { timeout: 7000, headers: { 'User-Agent': UA_M } }
    );
    if (data && data.code === 200 && data.data && isHttp(data.data.url)) return data.data.url;
    if (data && data.code === 200 && data.data && isHttp(data.data.surl)) return data.data.surl;
    throw new Error('无数据');
}

/* ---------------- 酷狗专属 ---------------- */

const KG_LEVEL = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' };

async function kgHaitang(ctx) {
    const data = await post(
        'https://musicserver.haitangw.cc/v1/music/resolve-url',
        JSON.stringify({ source: 'kg', rid: ctx.hash || ctx.mid, level: KG_LEVEL[ctx.quality] || 'standard' }),
        { timeout: 7000, headers: { 'Content-Type': 'application/json', 'User-Agent': UA } }
    );
    if (data && data.code === 0 && data.data && isHttp(data.data.url)) return data.data.url;
    throw new Error((data && data.msg) || '无数据');
}

async function kgNianxin(ctx) {
    const levelMap = { '128k': '128kmp3', '320k': '320kmp3', flac: '320kmp3' };
    const data = await get(
        'https://mcp.nianxinxz.com/kgqq/kg.php?id=' +
            encodeURIComponent(ctx.hash || ctx.mid) +
            '&level=' +
            (levelMap[ctx.quality] || '320kmp3') +
            '&type=mp3',
        { timeout: 7000 }
    );
    if (data && data.code === 200 && isHttp(data.url)) return data.url;
    if (typeof data === 'string' && isHttp(data)) return data.trim();
    throw new Error('无数据');
}

async function kgOfficial(ctx) {
    const data = await get(
        'https://wwwapi.kugou.com/yy/index.php?r=play/getdata&hash=' +
            encodeURIComponent(ctx.hash || ctx.mid) +
            '&platid=4&album_id=' +
            encodeURIComponent(ctx.albumId || '') +
            '&mid=00000000000000000000000000000000',
        { timeout: 7000, headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' } }
    );
    if (data && data.status === 1 && data.data && isHttp(data.data.play_backup_url)) return data.data.play_backup_url;
    if (data && data.status === 1 && data.data && isHttp(data.data.play_url)) return data.data.play_url;
    throw new Error('无数据');
}

async function kgChangqing(ctx) {
    return (
        'http://175.27.166.236/kgqq1/kg.php?type=mp3&id=' +
        encodeURIComponent(ctx.hash || ctx.mid) +
        '&level=' +
        (KG_LEVEL[ctx.quality] || 'standard')
    );
}

/* ---------------- 咪咕专属 ---------------- */

async function mgDirect(ctx) {
    const levelMap = { '128k': 'PQ', '320k': 'HQ', flac: 'SQ' };
    const level = levelMap[ctx.quality] || 'HQ';
    const data = await get(
        'https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.2?copyrightId=' +
            encodeURIComponent(ctx.mid) +
            '&quality=' +
            level,
        { timeout: 7000, headers: { 'User-Agent': UA_M, Referer: 'https://app.c.nf.migu.cn/' } }
    );
    if (data && data.data && isHttp(data.data.url)) return data.data.url;
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function mgWeb(ctx) {
    const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' };
    const data = await get(
        'https://music.migu.cn/v3/api/music/audioPlayer/getPlayInfo?copyrightId=' +
            encodeURIComponent(ctx.mid) +
            '&level=' +
            (levelMap[ctx.quality] || 'standard'),
        { timeout: 7000, headers: { 'User-Agent': UA, Referer: 'https://music.migu.cn/' } }
    );
    if (data && data.data && isHttp(data.data.playUrl)) return data.data.playUrl;
    if (data && isHttp(data.url)) return data.url;
    throw new Error('无数据');
}

async function mgChangqing(ctx) {
    const levelMap = { '128k': 'standard', '320k': 'exhigh', flac: 'lossless' };
    return (
        'https://music.haitangw.cc/musicapi/mg.php?type=mp3&id=' +
        encodeURIComponent(ctx.mid) +
        '&level=' +
        (levelMap[ctx.quality] || 'standard')
    );
}

/* ==================================================================
 * 5. 后端池定义
 * ================================================================== */

/* ==================================================================
 * 4.5 歌词
 * ================================================================== */

function b64decode(s) {
    const str = String(s || '').replace(/\s+/g, '');
    if (!str) return '';
    try {
        if (typeof Buffer !== 'undefined') return Buffer.from(str, 'base64').toString('utf8');
    } catch (e) {}
    try {
        if (typeof atob === 'function') {
            const bin = atob(str);
            let out = '';
            for (let i = 0; i < bin.length; i++) {
                out += '%' + ('00' + bin.charCodeAt(i).toString(16)).slice(-2);
            }
            return decodeURIComponent(out);
        }
    } catch (e) {}
    try {
        const C = require('crypto-js');
        return C.enc.Base64.parse(str).toString(C.enc.Utf8);
    } catch (e) {}
    return '';
}

async function lyricWyId(id) {
    const data = await get('https://music.163.com/api/song/lyric?id=' + id + '&lv=1&kv=1&tv=-1', {
        timeout: 5000,
        headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Cookie: wyCookieStr() },
    });
    const lrc = data && data.lrc && data.lrc.lyric;
    if (!lrc || !String(lrc).trim()) return null;
    const tr = data && data.tlyric && data.tlyric.lyric;
    return { rawLrc: String(lrc), translation: tr && String(tr).trim() ? String(tr) : undefined };
}

// 跨平台歌词兜底：按「歌名 + 歌手」到网易云找一条（逐候选试，直到拿到非空歌词）
async function lyricByName(title, artist) {
    const base = cleanTitle(title);
    const first = String(artist || '').split('/')[0].trim();
    const queries = [first ? base + ' ' + first : base, base];
    const want = normText(base);
    const wantArtist = normText(first);
    const tried = {};
    for (const q of queries) {
        if (!q.trim()) continue;
        let songs = [];
        const headers = { 'User-Agent': UA, Referer: 'https://music.163.com/', Cookie: wyCookieStr() };
        try {
            const data = await get(
                'https://interface.music.163.com/api/cloudsearch/pc?s=' + encodeURIComponent(q) + '&type=1&limit=8&offset=0',
                { timeout: 5000, headers }
            );
            if (data && data.code === 200 && data.result && Array.isArray(data.result.songs)) {
                songs = data.result.songs.map((s) => ({
                    id: s.id,
                    name: s.name,
                    artists: (s.ar || []).map((a) => ({ name: a.name })),
                }));
            }
        } catch (e) {}
        if (!songs.length) {
            try {
                const data = await get(
                    'https://music.163.com/api/search/get/web?s=' + encodeURIComponent(q) + '&type=1&limit=8&offset=0',
                    { timeout: 5000, headers }
                );
                songs = (data && data.result && data.result.songs) || [];
            } catch (e) {
                continue;
            }
        }
        // 优先「曲名完全一致 + 歌手对得上」的候选
        const ranked = songs
            .map((s) => {
                const n = normText(s.name);
                const a = normText((s.artists || []).map((x) => x.name).join(''));
                let sc = 0;
                if (n === want) sc += 6;
                else if (n.indexOf(want) >= 0 || want.indexOf(n) >= 0) sc += 2;
                if (wantArtist && a.indexOf(wantArtist) >= 0) sc += 4;
                return { s, sc };
            })
            .sort((x, y) => y.sc - x.sc)
            .slice(0, 3);
        for (const { s } of ranked) {
            if (!s || tried[s.id]) continue;
            tried[s.id] = 1;
            try {
                const r = await lyricWyId(String(s.id));
                if (r) return r;
            } catch (e) {}
        }
    }
    return null;
}

async function lyricWy(item) {
    const r = await lyricWyId(String(item.mid));
    if (r) return r;
    return lyricByName(item.title, item.artist);
}

async function lyricKw(item) {
    try {
        const data = await get('http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=' + encodeURIComponent(item.mid), {
            timeout: 3500,
            headers: { 'User-Agent': UA, Referer: 'http://m.kuwo.cn/' },
        });
        const list = data && data.data && data.data.lrclist;
        if (Array.isArray(list) && list.length) {
            const rawLrc = list
                .map((l) => {
                    const t = parseFloat(l.time);
                    if (isNaN(t)) return '';
                    const mm = String(Math.floor(t / 60)).padStart(2, '0');
                    const ss = (t % 60).toFixed(2);
                    return '[' + mm + ':' + (ss.length < 5 ? '0' + ss : ss) + ']' + clean(l.lineLyric);
                })
                .filter(Boolean)
                .join('\n');
            if (rawLrc) return { rawLrc };
        }
    } catch (e) {}
    return lyricByName(item.title, item.artist);
}

async function lyricTx(item) {
    try {
        const data = await get(
            'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' +
                encodeURIComponent(item.mid) +
                '&format=json&nobase64=1&g_tk=5381',
            { timeout: 5000, headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/portal/player.html' } }
        );
        const d = typeof data === 'string' ? JSON.parse(String(data).replace(/^[^(]*\(|\)[^)]*$/g, '')) : data;
        let lrc = d && d.lyric;
        if (lrc && !/\[\d\d:/.test(lrc)) lrc = b64decode(lrc);
        if (lrc && /\[\d\d:/.test(lrc)) {
            let tr = d && d.trans;
            if (tr && !/\[\d\d:/.test(tr)) tr = b64decode(tr);
            return { rawLrc: String(lrc), translation: tr && /\[\d\d:/.test(tr) ? String(tr) : undefined };
        }
    } catch (e) {}
    return lyricByName(item.title, item.artist);
}

async function lyricKg(item) {
    try {
        const s = await get(
            'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=' +
                encodeURIComponent(item.hash || item.mid) +
                '&album_audio_id=' +
                encodeURIComponent(item.albumAudioId || ''),
            { timeout: 5000 }
        );
        const c = s && s.candidates && s.candidates[0];
        if (c && c.id && c.accesskey) {
            const dl = await get(
                'https://lyrics.kugou.com/download?ver=1&client=pc&id=' + c.id + '&accesskey=' + c.accesskey + '&fmt=lrc&charset=utf8',
                { timeout: 5000 }
            );
            const txt = b64decode(dl && dl.content);
            if (txt && /\[\d\d:/.test(txt)) return { rawLrc: txt };
        }
    } catch (e) {}
    return lyricByName(item.title, item.artist);
}

async function lyricMg(item) {
    try {
        if (item.lyricUrl) {
            const txt = await get(item.lyricUrl, { timeout: 5000 });
            if (typeof txt === 'string' && /\[\d\d:/.test(txt)) return { rawLrc: txt };
        }
    } catch (e) {}
    return lyricByName(item.title, item.artist);
}

const POOLS = {
    // 顺序 = 2026-12-03 实测（出链 + 字节数合理 + 延迟）从优到劣；
    // 尾部是当前失效但保留的后端，只有前面全挂才会走到。
    tx: [
        { name: 'Huibq', fn: (c) => huibq('tx', c) },
        { name: '收集聚合', fn: txShouji },
        { name: '回响', fn: txHuixiang },
        { name: '溯音咪咕', fn: suyinMigu },
        { name: '玉宁熙', fn: txYuningxi },
        { name: 'vkeys备用', fn: txVkeysBackup },
        { name: 'QQ官方', fn: txOfficial },
        { name: 'vkeys', fn: txVkeys },
        { name: 'tang', fn: txTang },
        { name: 'QQ越权', fn: txExploit },
        { name: '晴亮', fn: txQingliang },
        { name: 'animemusic', fn: (c) => animemusic('qq', c) },
        { name: 'GDStudio', fn: (c) => gdstudio('tencent', c) },
        { name: 'HYWmusic', fn: (c) => hyw('tx', c) },
        { name: '聚合API', fn: (c) => lerdAgg('tx', c) },
        { name: '星海主', fn: (c) => xinghai('tx', c, false) },
        { name: '长青直连', fn: txChangqing },
        { name: '兜底(酷狗同曲)', fn: rescueByName },
    ],
    wy: [
        { name: '网易云官方', fn: wyOfficial },
        { name: '星海主', fn: (c) => xinghai('netease', c, false) },
        { name: 'Huibq', fn: (c) => huibq('wy', c) },
        { name: 'HYWmusic', fn: (c) => hyw('wy', c) },
        { name: 'animemusic', fn: (c) => animemusic('wy', c) },
        { name: 'bugpk', fn: wyBugpk },
        { name: '溯音咪咕', fn: suyinMigu },
        { name: 'ikun网易云', fn: wyIkun },
        { name: 'ChKsZ', fn: wyChksz },
        { name: '溯音163', fn: wySuyin },
        { name: 'toubiec', fn: wyToubiec },
        { name: '笒鬼鬼', fn: wyCenguigui },
        { name: '妖狐', fn: wyYaohu },
        { name: '念心直链', fn: wyNianxin },
        { name: '汽水VIP', fn: wyQishui },
        { name: 'GDStudio', fn: (c) => gdstudio('netease', c) },
        { name: '聚合API', fn: (c) => lerdAgg('wy', c) },
        { name: '星海备', fn: (c) => xinghai('netease', c, true) },
        { name: '长青直连', fn: wyChangqing },
        { name: '兜底(酷狗同曲)', fn: rescueByName },
    ],
    kw: [
        { name: '酷我手机版', fn: kwMobile },
        { name: '酷我车机版', fn: kwCar },
        { name: '兜底(酷狗同曲)', fn: rescueByName },
    ],
    kg: [
        { name: '星海主', fn: (c) => xinghai('kg', c, false) },
        { name: 'HYWmusic', fn: (c) => hyw('kg', c) },
        { name: 'animemusic', fn: (c) => animemusic('kg', c) },
        { name: '溯音咪咕', fn: suyinMigu },
        { name: '长青海棠', fn: kgHaitang },
        { name: '念心KG', fn: kgNianxin },
        { name: '酷狗官方', fn: kgOfficial },
        { name: 'GDStudio', fn: (c) => gdstudio('kg', c) },
        { name: '聚合API', fn: (c) => lerdAgg('kg', c) },
        { name: '长青直连', fn: kgChangqing },
        { name: '星海备', fn: (c) => xinghai('kg', c, true) },
        { name: '兜底(酷狗同曲)', fn: rescueByName },
    ],
    mg: [
        { name: '溯音咪咕', fn: suyinMigu },
        { name: '兜底(酷狗同曲)', fn: rescueByName },
        { name: '星海主', fn: (c) => xinghai('migu', c, false) },
        { name: 'Migu API', fn: mgDirect },
        { name: 'Migu Web', fn: mgWeb },
        { name: 'GDStudio', fn: (c) => gdstudio('migu', c) },
        { name: '念心直链', fn: mgChangqing },
        { name: 'HYWmusic', fn: (c) => hyw('mg', c) },
        { name: '聚合API', fn: (c) => lerdAgg('mg', c) },
        { name: '星海备', fn: (c) => xinghai('migu', c, true) },
    ],
};

/* ==================================================================
 * 6. 调度：优先级窗口并发 + 熔断 + 缓存 + 直链探测
 * ================================================================== */

const HEALTH = {};
const CACHE = new Map();

function healthy(name) {
    const h = HEALTH[name];
    if (!h || !h.until) return true;
    if (Date.now() < h.until) return false;
    HEALTH[name] = { fails: 0, until: 0 };
    return true;
}

function note(name, ok) {
    if (ok) {
        HEALTH[name] = { fails: 0, until: 0 };
        return;
    }
    const h = HEALTH[name] || { fails: 0, until: 0 };
    h.fails += 1;
    if (h.fails >= HEALTH_FAIL_LIMIT) {
        h.until = Date.now() + HEALTH_COOLDOWN;
        h.fails = 0;
    }
    HEALTH[name] = h;
}

function cacheGet(k) {
    const v = CACHE.get(k);
    if (!v) return null;
    if (Date.now() - v.ts > CACHE_TTL) {
        CACHE.delete(k);
        return null;
    }
    return v;
}

function cachePut(k, url, bps) {
    if (!url) return;
    if (CACHE.size > 400) {
        const first = CACHE.keys().next().value;
        if (first !== undefined) CACHE.delete(first);
    }
    CACHE.set(k, { url, bps, ts: Date.now() });
}

// 只按「明确的否定证据」判死链：HTTP >= 400、text/html。
// 顺带取回真实字节数，用来识别试听片段（很多后端会静默返回 30 秒试听）。
async function probe(url) {
    // 拿不到 fetch 时无法校验，只能信任（否则所有结果都会退化成「未验证」）
    if (typeof fetch !== 'function') return { ok: true, total: 0, verified: true };
    const hasAbort = typeof AbortController === 'function';
    const ctrl = hasAbort ? new AbortController() : null;
    const timer = setTimeout(() => ctrl && ctrl.abort(), 2600);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: { 'User-Agent': UA, Range: 'bytes=0-1023' },
            signal: ctrl ? ctrl.signal : undefined,
        });
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (res.status >= 400) return { ok: false, total: 0, verified: true };
        if (ct.indexOf('text/html') >= 0) return { ok: false, total: 0, verified: true };
        let total = 0;
        const cr = String(res.headers.get('content-range') || '');
        const cl = String(res.headers.get('content-length') || '');
        if (cr.indexOf('/') > 0) total = Number(cr.split('/')[1]) || 0;
        else if (cl) total = Number(cl) || 0;
        return { ok: true, total, verified: true };
    } catch (e) {
        return { ok: true, total: 0, verified: false }; // 探测超时不判死链，但记为「未验证」，排到已验证结果之后
    } finally {
        clearTimeout(timer);
        if (ctrl)
            try {
                ctrl.abort();
            } catch (e) {}
    }
}

// 时长已知时，用「字节数 / 时长」反推实际码率，拦掉试听片段与长度异常
function plausible(total, duration, quality) {
    if (!total || !duration || duration < 20) return true;
    const bps = (total * 8) / duration;
    const want = { '128k': 128000, '192k': 192000, '320k': 320000, flac: 700000 }[quality] || 128000;
    const ratio = quality === 'flac' ? 0.4 : 0.5;
    if (bps < want * ratio) return false; // 只给了试听片段 / 降级过头
    if (bps > 3200000) return false; // 长度离谱（整段流 / 拼接文件）
    return true;
}

function rateToQuality(bps) {
    if (!bps) return null;
    if (bps >= 600000) return 'super';
    if (bps >= 160000) return 'high';
    if (bps >= 80000) return 'standard';
    return 'low';
}

function raceWindow(pool, indices, ctx, deadline) {
    return new Promise((resolve) => {
        const outcomes = {};
        let settled = false;
        let grace = null;
        const finish = (v) => {
            if (settled) return;
            settled = true;
            if (grace) clearTimeout(grace);
            resolve(v);
        };
        // 按索引顺序取第一个「已验证可播」的结果；都没验证就退回第一个拿到的
        const pickBest = () => {
            for (const i of indices) {
                const o = outcomes[i];
                if (o && o.verified) return o;
            }
            return null;
        };
        const decide = () => {
            let firstAny = null;
            let allSettled = true;
            for (const i of indices) {
                if (!(i in outcomes)) {
                    allSettled = false;
                    continue;
                }
                if (outcomes[i] && !firstAny) firstAny = outcomes[i];
            }
            if (allSettled) return finish(pickBest() || firstAny);
            // 有结果了先给 300ms 让更高优先级后端追上，再按优先级取
            if (pickBest() && !grace) grace = setTimeout(() => finish(pickBest()), 300);
        };
        indices.forEach((i) => {
            const b = pool[i];
            const left = deadline - Date.now();
            if (left <= 300) {
                outcomes[i] = null;
                decide();
                return;
            }
            Promise.resolve()
                .then(() => b.fn(ctx))
                .then(
                    async (url) => {
                        const u = isHttp(url) ? url.trim() : '';
                        if (!u) {
                            note(b.name, false);
                            outcomes[i] = null;
                            return decide();
                        }
                        const v = await probe(u);
                        if (!v.ok) {
                            note(b.name, false);
                            outcomes[i] = null;
                            return decide();
                        }
                        if (!plausible(v.total, ctx.duration, ctx.quality)) {
                            // 只是「这一档给不出」，不是后端坏了，不计入熔断
                            outcomes[i] = null;
                            return decide();
                        }
                        note(b.name, true);
                        outcomes[i] = {
                            url: u,
                            verified: v.verified,
                            bps: v.total && ctx.duration ? (v.total * 8) / ctx.duration : 0,
                        };
                        decide();
                    },
                    () => {
                        note(b.name, false);
                        outcomes[i] = null;
                        decide();
                    }
                );
        });
    });
}

async function resolvePool(src, ctx, deadline) {
    let pool = POOLS[src];
    if (!pool || !pool.length) throw new Error('未知音源 ' + src);

    // 冷却中的后端排到最后，但不剔除（全挂时仍能兜底）
    const hot = [];
    const cold = [];
    for (const b of pool) (healthy(b.name) ? hot : cold).push(b);
    if (cold.length && hot.length) pool = hot.concat(cold);

    for (let start = 0; start < pool.length; start += CONCURRENCY) {
        if (Date.now() > deadline - 250) break;
        const idx = [];
        for (let i = start; i < Math.min(start + CONCURRENCY, pool.length); i++) idx.push(i);
        // 硬截断：窗口内某个后端卡住也不能拖过总预算
        const hit = await Promise.race([
            raceWindow(pool, idx, ctx, deadline),
            new Promise((r) => setTimeout(() => r(null), Math.max(0, deadline - Date.now()))),
        ]);
        if (hit) return hit;
    }
    return null;
}

/* ==================================================================
 * 6.6 跨平台兜底：按歌名+歌手到酷狗找同一首，再走酷狗取源
 * ================================================================== */

async function rescueByName(ctx) {
    if (ctx.noRescue) throw new Error('兜底已用');
    const q = cleanTitle(ctx.name) + (ctx.singer ? ' ' + String(ctx.singer).split('/')[0].trim() : '');
    if (!q.trim()) throw new Error('无歌名');
    const list = await searchKg(q, 1);
    if (!list.length) throw new Error('兜底无结果');
    const want = normText(cleanTitle(ctx.name));
    const wantA = normText(String(ctx.singer || '').split('/')[0]);
    let best = null;
    for (const it of list) {
        const n = normText(cleanTitle(it.title));
        const a = normText(it.artist);
        const titleOk = n === want || n.indexOf(want) >= 0 || want.indexOf(n) >= 0;
        const artistOk = !wantA || a.indexOf(wantA) >= 0 || wantA.indexOf(a) >= 0;
        if (titleOk && artistOk) {
            best = it;
            break;
        }
    }
    if (!best) throw new Error('兜底无匹配');
    const hit = await resolvePool(
        'kg',
        {
            mid: best.mid,
            hash: best.hash,
            name: best.title,
            singer: best.artist,
            albumId: best.albumId,
            quality: ctx.quality,
            duration: best.duration,
            noRescue: true,
        },
        Math.min(Date.now() + 4200, ctx.deadline || Date.now() + 4200)
    );
    if (!hit) throw new Error('兜底取源失败');
    return hit.url;
}

/* ==================================================================
 * 7. 插件方法
 * ================================================================== */

function toCtx(item, quality, deadline) {
    return {
        mid: String(item.mid || ''),
        hash: String(item.hash || item.mid || ''),
        name: item.title || '',
        singer: item.artist || '',
        albumId: String(item.albumId || ''),
        duration: Number(item.duration) || 0,
        quality,
        deadline,
    };
}

module.exports = {
    platform: '杰翔音乐源',
    version: '1.0.0',
    author: 'IrisCode',
    description:
        '移植自 [杰翔音乐源](https://github.com/haonanren118/jiexiang-Music-Source) v2.4.8。\n\n' +
        '聚合 QQ音乐 / 网易云 / 酷我 / 酷狗 / 咪咕 五平台，每平台一条多后端优先级池：' +
        '并发竞价、自动降级音质与后端、拦截试听片段、失败兜底到酷狗同曲。',
    srcUrl: 'https://raw.githubusercontent.com/shawun2026/zx-Music-Source/main/zx-musicfree.js',
    supportedSearchType: ['music'],
    userVariables: [
        { key: 'tx_cookie', name: 'QQ音乐 Cookie', hint: '可选。填 uin/skey 等，解锁会员音质；不填也能播普通音质' },
        { key: 'wy_cookie', name: '网易云 Cookie', hint: '可选。填 MUSIC_U，解锁会员音质' },
    ],

    async search(query, page, type) {
        if (type !== 'music') return { isEnd: true, data: [] };
        const p = Math.max(1, Number(page) || 1);
        const results = await Promise.all(
            SEARCHERS.map(([src, fn]) =>
                fn(query, p).then(
                    (v) => ({ src, ok: true, v }),
                    () => ({ src, ok: false, v: [] })
                )
            )
        );
        const buckets = results.filter((r) => r.ok && r.v.length).map((r) => r.v);
        if (!buckets.length) {
            if (results.every((r) => !r.ok)) throw new Error('全部平台搜索失败');
            return { isEnd: true, data: [] };
        }
        // 轮转交错，五平台均匀混排（同页去重）
        const data = [];
        const seen = {};
        let i = 0;
        let added = true;
        while (added) {
            added = false;
            for (const b of buckets) {
                if (i < b.length) {
                    const it = b[i];
                    added = true;
                    if (it && it.id && !seen[it.id]) {
                        seen[it.id] = 1;
                        data.push(it);
                    }
                }
            }
            i += 1;
        }
        // 只要还有平台翻得出整页就继续；有平台挂掉不影响翻页
        const okOnes = results.filter((r) => r.ok);
        const isEnd = okOnes.length === 0 || p >= 10 || okOnes.every((r) => r.v.length < PAGE_SIZE);
        return { isEnd, data };
    },

    async getMediaSource(musicItem, quality) {
        if (!musicItem) throw new Error('缺少歌曲信息');
        const src = musicItem.src;
        if (!POOLS[src]) throw new Error('未知来源: ' + src);

        const ladder = (LADDER[src] || LADDER.tx)[quality] || ['128k'];
        const deadline = Date.now() + TOTAL_BUDGET;
        const errors = [];
        let fallback = null; // 未验证（探测超时）但确实拿到地址的结果

        const pack = (got, q) => ({
            url: got.url,
            headers: { 'User-Agent': UA },
            quality: rateToQuality(got.bps) || Q_TO_MF[q],
            maxAge: 300,
        });

        for (let i = 0; i < ladder.length; i++) {
            const q = ladder[i];
            const key = src + ':' + (musicItem.hash || musicItem.mid) + ':' + q;
            const hit = cacheGet(key);
            if (hit) return pack(hit, q);

            // 前几档限时（够跑完一两个窗口），最后一档吃掉剩余预算，保证总有兜底机会
            const left = deadline - Date.now();
            const isLast = i === ladder.length - 1;
            const cap = ladder.length === 3 ? [2000, 2600][i] : ladder.length === 2 ? [3200][i] : 0;
            const share = isLast ? left : Math.min(cap || 3000, Math.max(1500, left));
            const stepDeadline = Math.min(deadline, Date.now() + Math.max(1200, share));

            try {
                const got = await resolvePool(src, toCtx(musicItem, q, stepDeadline), stepDeadline);
                if (got && got.verified) {
                    cachePut(key, got.url, got.bps, got.verified);
                    return pack(got, q);
                }
                if (got && !fallback) fallback = { got, q };
            } catch (e) {
                errors.push(q + ': ' + (e && e.message));
            }
            if (Date.now() > deadline - 250) break;
        }
        if (fallback) return pack(fallback.got, fallback.q);
        throw new Error('取源失败（' + src + '）' + (errors.length ? '：' + errors.join(' | ') : ''));
    },

    async getMusicInfo(musicItem) {
        return null;
    },

    async getLyric(musicItem) {
        const src = musicItem && musicItem.src;
        try {
            if (src === 'wy') return await lyricWy(musicItem);
            if (src === 'kw') return await lyricKw(musicItem);
            if (src === 'tx') return await lyricTx(musicItem);
            if (src === 'kg') return await lyricKg(musicItem);
            if (src === 'mg') return await lyricMg(musicItem);
        } catch (e) {}
        return null;
    },

    // 内部调试出口（应用忽略未知字段）
    _pools: POOLS,
    _search: { tx: searchTx, wy: searchWy, kw: searchKw, kg: searchKg, mg: searchMg },
    _lyric: { tx: lyricTx, wy: lyricWy, kw: lyricKw, kg: lyricKg, mg: lyricMg },
    _resolve: resolvePool,
    _toCtx: toCtx,
    _plausible: plausible,
    _rateToQuality: rateToQuality,
};
