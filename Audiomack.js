const axios = require('axios');
const CryptoJS = require('crypto-js');

const SITE = 'https://audiomack.com';
const API = 'https://api.audiomack.com/v1';
const CONSUMER_KEY = 'audiomack-web';
const CONSUMER_SECRET = 'bd8a07e9f23fbe9d808646b730f89b8e';

const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const API_HEADERS = {
    'User-Agent': UA,
    Referer: SITE + '/',
    'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
    Accept: 'application/json, text/plain, */*',
};

const HTML_HEADERS = {
    'User-Agent': UA,
    Referer: SITE + '/',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

const PAGE_LIMIT = 20;

/* ------------------------------------------------------------------ */
/* OAuth 1.0a (HMAC-SHA1)                                              */
/* ------------------------------------------------------------------ */

function pctEncode(value) {
    return encodeURIComponent(String(value)).replace(/[!'()*]/g, function (c) {
        return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
}

function randomNonce() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 32; i++) {
        out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
}

function signedQuery(baseUrl, params) {
    const query = {};
    Object.keys(params || {}).forEach(function (key) {
        const value = params[key];
        if (value !== undefined && value !== null && value !== '') {
            query[key] = value;
        }
    });

    const oauth = {
        oauth_consumer_key: CONSUMER_KEY,
        oauth_nonce: randomNonce(),
        oauth_signature_method: 'HMAC-SHA1',
        oauth_timestamp: String(Math.floor(Date.now() / 1000)),
        oauth_version: '1.0',
    };

    const all = {};
    Object.keys(query).forEach(function (key) {
        all[key] = query[key];
    });
    Object.keys(oauth).forEach(function (key) {
        all[key] = oauth[key];
    });

    const paramString = Object.keys(all)
        .sort()
        .map(function (key) {
            return pctEncode(key) + '=' + pctEncode(all[key]);
        })
        .join('&');

    const baseString = ['GET', pctEncode(baseUrl), pctEncode(paramString)].join('&');
    const signingKey = pctEncode(CONSUMER_SECRET) + '&';
    oauth.oauth_signature = CryptoJS.HmacSHA1(baseString, signingKey).toString(CryptoJS.enc.Base64);

    const result = {};
    Object.keys(query).forEach(function (key) {
        result[key] = query[key];
    });
    Object.keys(oauth).forEach(function (key) {
        result[key] = oauth[key];
    });

    /* 自己拼查询串，保证发出的字节与签名时完全一致 */
    const encoded = Object.keys(result)
        .map(function (key) {
            return pctEncode(key) + '=' + pctEncode(result[key]);
        })
        .join('&');

    return encoded;
}

async function apiGet(path, params) {
    const baseUrl = API + path;
    const res = await axios.get(baseUrl + '?' + signedQuery(baseUrl, params), {
        headers: API_HEADERS,
        timeout: 15000,
    });
    return res.data;
}

/* ------------------------------------------------------------------ */
/* Next.js RSC 数据解析                                                 */
/* ------------------------------------------------------------------ */

function decodeJsString(literal) {
    try {
        return JSON.parse(literal);
    } catch (e) {
        /* 继续用兜底解析 */
    }
    return literal.slice(1, -1).replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, function (match, ch) {
        if (ch.length === 5) return String.fromCharCode(parseInt(ch.slice(1), 16));
        if (ch === 'n') return '\n';
        if (ch === 't') return '\t';
        if (ch === 'r') return '\r';
        if (ch === 'b') return '\b';
        if (ch === 'f') return '\f';
        return ch;
    });
}

function flightText(html) {
    const parts = [];
    const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
    let match;
    while ((match = re.exec(html)) !== null) {
        parts.push(decodeJsString(match[1]));
    }
    return parts.join('');
}

function flightRows(html) {
    const text = flightText(html);
    if (!text) return [];
    const rows = [];
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const sep = line.indexOf(':');
        if (sep <= 0) continue;
        let value;
        try {
            value = JSON.parse(line.slice(sep + 1));
        } catch (e) {
            continue;
        }
        if (typeof value === 'string') {
            try {
                value = JSON.parse(value);
            } catch (e) {
                continue;
            }
        }
        rows.push(value);
    }
    return rows;
}

function isTrackLike(node) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    if (typeof node.title !== 'string' || !node.title) return false;
    if (typeof node.urlSlug !== 'string' && typeof node.url_slug !== 'string') return false;
    return node.duration !== undefined || node.isPremiumOnly !== undefined || node.isBlockedInUserCountry !== undefined;
}

function collectArrays(rows) {
    const arrays = [];
    function walk(node, depth) {
        if (depth > 40 || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            if (node.length && isTrackLike(node[0])) arrays.push(node);
            for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
            return;
        }
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) walk(node[keys[i]], depth + 1);
    }
    for (let i = 0; i < rows.length; i++) walk(rows[i], 0);
    return arrays;
}

function extractTrackList(html) {
    const arrays = collectArrays(flightRows(html));
    if (!arrays.length) return [];
    let best = arrays[0];
    for (let i = 1; i < arrays.length; i++) {
        if (arrays[i].length > best.length) best = arrays[i];
    }
    return best;
}

function extractSingleTrack(html, slug) {
    const rows = flightRows(html);
    const found = [];
    function walk(node, depth) {
        if (depth > 40 || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            for (let i = 0; i < node.length; i++) walk(node[i], depth + 1);
            return;
        }
        if (isTrackLike(node) && typeof node.href === 'string' && node.href.indexOf('/song/') >= 0) {
            found.push(node);
            return;
        }
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) walk(node[keys[i]], depth + 1);
    }
    for (let i = 0; i < rows.length; i++) walk(rows[i], 0);
    if (!found.length) return null;
    if (slug) {
        let wanted = String(slug).toLowerCase();
        try {
            wanted = decodeURIComponent(wanted);
        } catch (e) {
            /* 保留原始值 */
        }
        for (let i = 0; i < found.length; i++) {
            const own = String(found[i].urlSlug || '').toLowerCase();
            if (own && own === wanted) return found[i];
        }
        for (let i = 0; i < found.length; i++) {
            const own = String(found[i].urlSlug || '').toLowerCase();
            if (own && (own.indexOf(wanted) === 0 || wanted.indexOf(own) === 0)) return found[i];
        }
    }
    return found[0];
}

async function fetchHtml(path) {
    const res = await axios.get(SITE + path, {
        headers: HTML_HEADERS,
        timeout: 20000,
        responseType: 'text',
        transformResponse: [function (data) {
            return data;
        }],
    });
    return typeof res.data === 'string' ? res.data : String(res.data);
}

/* ------------------------------------------------------------------ */
/* 字段映射                                                             */
/* ------------------------------------------------------------------ */

function firstSlug(item) {
    if (!item) return '';
    if (item.uploader && item.uploader.url_slug) return item.uploader.url_slug;
    if (item.uploadedBy && item.uploadedBy.slug) return item.uploadedBy.slug;
    if (item.artist && item.artist.url_slug) return item.artist.url_slug;
    if (typeof item.href === 'string') {
        const parts = item.href.split('/');
        if (parts.length > 1) return parts[1];
    }
    return '';
}

function isLocked(item) {
    if (!item) return false;
    return item.geo_restricted === true || item.isBlockedInUserCountry === true;
}

/* Audiomack 图床默认发 WebP（单张最大 500KB），部分客户端不认。
   图床支持 format=jpg，统一换成 600px 的 JPEG。 */
function artworkUrl(url) {
    if (!url || typeof url !== 'string') return '';
    let full = url;
    if (full.indexOf('//') === 0) full = 'https:' + full;
    if (full.indexOf('i.audiomack.com') < 0) return full;
    const base = full.split('?')[0];
    if (!base) return '';
    return base + '?format=jpg&width=600';
}

function mapSong(raw) {
    if (!raw) return null;
    const album = raw.album_details && raw.album_details.title;
    return {
        id: String(raw.id),
        title: raw.title || '未知歌曲',
        artist: raw.artist || (raw.uploader && raw.uploader.name) || '未知',
        album: raw.album || album || '',
        artwork: artworkUrl(raw.image || raw.image_base),
        duration: Number(raw.duration) || 0,
        artistSlug: firstSlug(raw),
        urlSlug: raw.url_slug || '',
        isLocked: isLocked(raw),
    };
}

function mapAlbum(raw) {
    if (!raw) return null;
    const date = raw.released ? new Date(Number(raw.released) * 1000).toISOString().slice(0, 10) : '';
    return {
        id: String(raw.id),
        title: raw.title || '未知专辑',
        artist: raw.artist || (raw.uploader && raw.uploader.name) || '未知',
        artwork: artworkUrl(raw.image || raw.image_base),
        date: date,
        worksNum: Array.isArray(raw.tracks) && raw.tracks.length ? raw.tracks.length : undefined,
        artistSlug: firstSlug(raw),
        urlSlug: raw.url_slug || '',
    };
}

function mapArtist(raw) {
    if (!raw) return null;
    return {
        id: String(raw.id),
        name: raw.name || raw.title || '未知歌手',
        avatar: artworkUrl(raw.image || raw.image_base),
        description: raw.bio || '',
        fans: raw.followers_count === undefined ? undefined : Number(raw.followers_count),
        urlSlug: raw.url_slug || '',
    };
}

function mapPlaylist(raw) {
    if (!raw) return null;
    const stats = raw.stats || {};
    return {
        id: String(raw.id),
        title: raw.title || '未知歌单',
        artist: (raw.artist && raw.artist.name) || 'Audiomack',
        artwork: artworkUrl(raw.image || raw.image_base),
        description: raw.description || '',
        worksNum: raw.track_count === undefined ? undefined : Number(raw.track_count),
        playCount: stats['plays-raw'] === undefined ? undefined : Number(stats['plays-raw']),
        createAt: raw.updated ? Number(raw.updated) * 1000 : undefined,
        artistSlug: firstSlug(raw),
        urlSlug: raw.url_slug || '',
    };
}

function mapPageTrack(raw) {
    if (!raw) return null;
    const album = (raw.catalogAlbum && raw.catalogAlbum.title) || (raw.parentAlbum && raw.parentAlbum.title) || '';
    return {
        id: String(raw.id),
        title: raw.title || '未知歌曲',
        artist: raw.artistName || (raw.uploadedBy && raw.uploadedBy.name) || '未知',
        album: album,
        artwork: artworkUrl(raw.image || raw.coverUrl),
        duration: Number(raw.duration) || 0,
        artistSlug: firstSlug(raw),
        urlSlug: raw.urlSlug || '',
        isLocked: isLocked(raw),
    };
}

/* ------------------------------------------------------------------ */
/* 歌词：Audiomack 本身不提供歌词，走 LRCLIB + 网易云两个公开歌词源          */
/* ------------------------------------------------------------------ */

const LRC_CACHE = {};

function normalizeText(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/\((?:[^()]*)\)|\[(?:[^\[\]]*)\]/g, ' ')
        .replace(/\b(?:feat|ft|featuring|prod|remix|version|official|audio|video|lyrics|mv)\b\.?/g, ' ')
        .replace(/[_\-–—/\\|]+/g, ' ')
        .replace(/[^\w\u4e00-\u9fa5]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function cleanTitle(title) {
    return String(title || '')
        .replace(/\((?:[^()]*)\)|\[(?:[^\[\]]*)\]/g, ' ')
        .replace(/[_]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function cleanArtist(artist) {
    const raw = String(artist || '');
    const cut = raw.split(/\s(?:feat\.?|ft\.?|featuring)\s/i)[0];
    return cut
        .split(/\s*(?:,|&|\bx\b)\s*/i)[0]
        .replace(/\s+prod\.?.*$/i, '')
        .trim();
}

function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const shorter = a.length < b.length ? a : b;
    const longer = a.length < b.length ? b : a;
    if (!shorter.length) return 0;
    let hit = 0;
    const seen = {};
    for (let i = 0; i < shorter.length; i++) {
        const ch = shorter.charAt(i);
        const from = seen[ch] || 0;
        const at = longer.indexOf(ch, from);
        if (at >= 0) {
            hit++;
            seen[ch] = at + 1;
        }
    }
    return hit / longer.length;
}

function scoreCandidate(title, artist, duration, candTitle, candArtist, candDuration) {
    const t1 = normalizeText(title);
    const t2 = normalizeText(candTitle);
    let titleScore = 0;
    if (t1 && t2) {
        if (t1 === t2) titleScore = 60;
        else if (t2.indexOf(t1) >= 0 || t1.indexOf(t2) >= 0) titleScore = 40;
        else if (similarity(t1, t2) >= 0.75) titleScore = 30;
    }
    if (!titleScore) return -1;

    let artistScore = 0;
    const a1 = normalizeText(artist);
    const a2 = normalizeText(candArtist);
    if (a1 && a2) {
        if (a1 === a2) artistScore = 60;
        else if (a2.indexOf(a1) >= 0 || a1.indexOf(a2) >= 0) artistScore = 35;
        else if (similarity(a1, a2) >= 0.7) artistScore = 20;
    }

    let durationScore = 0;
    if (duration > 0 && candDuration > 0) {
        const diff = Math.abs(duration - candDuration);
        if (diff <= 3) durationScore = 25;
        else if (diff <= 10) durationScore = 10;
        else if (diff > 45) durationScore = -20;
    }

    return titleScore + artistScore + durationScore;
}

/* 过滤只有作词/作曲等版权行、没有正文的“假歌词” */
const CREDIT_LINE =
    /^\[[^\]]*\]\s*(?:作词|作曲|编曲|制作人|监制|出品人?|录音师?|混音师?|母带师?|词|曲|发行|统筹|企划|策划|配唱|和声|和音|吉他|贝斯|鼓|弦乐|钢琴|键盘|合成器|人声|演唱|口琴|小号|萨克斯|打击乐|视觉|设计|封面|摄影|导演|OP|SP|written by|produced by|composer|lyricist|mix(?:ed)? by|master(?:ed)? by|recorded by|arranged by|performer|vocals?|engineer)\s*[:：]/i;
const META_LINE = /^\[(?:by|ar|ti|al|offset|re|ve|length|kana)\s*:/i;

function sanitizeLrc(lrc) {
    const lines = String(lrc || '').split('\n');
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (META_LINE.test(line)) continue;
        if (CREDIT_LINE.test(line)) continue;
        kept.push(line);
    }
    return kept;
}

function formatLrcTime(seconds) {
    const total = Math.max(0, seconds);
    const minute = Math.floor(total / 60);
    const second = Math.floor(total % 60);
    const centi = Math.floor((total - Math.floor(total)) * 100);
    const pad = function (value) {
        return value < 10 ? '0' + value : String(value);
    };
    return pad(minute) + ':' + pad(second) + '.' + pad(centi);
}

function plainToLrc(plain, duration) {
    const lines = String(plain || '')
        .split('\n')
        .map(function (line) {
            return line.trim();
        })
        .filter(Boolean);
    if (!lines.length) return '';
    const total = duration > 0 ? duration : lines.length * 4;
    const step = total / (lines.length + 1);
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        out.push('[' + formatLrcTime(step * (i + 1)) + ']' + lines[i]);
    }
    return out.join('\n');
}

async function lrclibLyrics(title, artist, duration) {
    let list = [];
    try {
        const res = await axios.get('https://lrclib.net/api/search', {
            params: artist ? { track_name: title, artist_name: artist } : { q: title },
            headers: { 'User-Agent': UA, Accept: 'application/json' },
            timeout: 8000,
        });
        list = Array.isArray(res.data) ? res.data : [];
    } catch (e) {
        return null;
    }
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || item.instrumental) continue;
        if (!item.syncedLyrics && !item.plainLyrics) continue;
        const score = scoreCandidate(title, artist, duration, item.trackName, item.artistName, item.duration);
        if (score > bestScore) {
            bestScore = score;
            best = item;
        }
    }
    if (!best || bestScore < 45) return null;
    const source = best.syncedLyrics || plainToLrc(best.plainLyrics, duration || best.duration);
    const lines = sanitizeLrc(source);
    if (lines.length < 4) return null;
    return { rawLrc: lines.join('\n') };
}

async function neteaseLyrics(title, artist, duration) {
    const keyword = [title, artist].filter(Boolean).join(' ');
    let songs = [];
    try {
        const res = await axios.get('https://music.163.com/api/search/get/web', {
            params: { s: keyword, type: 1, offset: 0, total: true, limit: 10 },
            headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
            timeout: 8000,
        });
        songs = (res.data && res.data.result && res.data.result.songs) || [];
    } catch (e) {
        return null;
    }
    let best = null;
    let bestScore = -1;
    for (let i = 0; i < songs.length; i++) {
        const song = songs[i];
        if (!song || !song.id) continue;
        const names = (song.artists || [])
            .map(function (a) {
                return a.name;
            })
            .join(' ');
        const score = scoreCandidate(title, artist, duration, song.name, names, Math.round((song.duration || 0) / 1000));
        if (score > bestScore) {
            bestScore = score;
            best = song;
        }
    }
    if (!best || bestScore < 45) return null;

    try {
        const res = await axios.get('https://music.163.com/api/song/lyric', {
            params: { id: best.id, lv: -1, kv: -1, tv: -1 },
            headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
            timeout: 8000,
        });
        const lrc = res.data && res.data.lrc && res.data.lrc.lyric;
        if (!lrc || !String(lrc).trim()) return null;
        const lines = sanitizeLrc(lrc);
        if (lines.length < 4) return null;
        const result = { rawLrc: lines.join('\n') };
        const tlyric = res.data && res.data.tlyric && res.data.tlyric.lyric;
        const translated = tlyric ? sanitizeLrc(tlyric) : [];
        if (translated.length >= 4) result.translation = translated.join('\n');
        return result;
    } catch (e) {
        return null;
    }
}

async function lookupLyrics(musicItem) {
    const title = cleanTitle(musicItem.title);
    const artist = cleanArtist(musicItem.artist);
    const duration = Number(musicItem.duration) || 0;
    if (!title) return null;

    const fromLrclib = await lrclibLyrics(title, artist, duration);
    if (fromLrclib) return fromLrclib;

    return await neteaseLyrics(title, artist, duration);
}

/* ------------------------------------------------------------------ */
/* 插件                                                                 */
/* ------------------------------------------------------------------ */

module.exports = {
    platform: 'Audiomack',
    version: '1.0.1',
    author: 'IrisCode',
    description:
        'Audiomack 音乐插件：搜索歌曲 / 专辑 / 歌单 / 歌手，榜单、评论、播放，支持从链接导入。\n\n' +
        '封面统一取 600px JPEG，加载快、兼容性好。\n\n' +
        'Audiomack 本身不提供歌词，插件自动从 LRCLIB 与网易云音乐匹配歌词（优先带时间轴的 LRC，网易云命中时附带翻译）。\n\n' +
        '音源直接取自 Audiomack 官方接口，标准音质与 HQ 音质可选。少数带厂牌版权的曲目会因地区版权或 Plus 会员限制无法播放，遇到时会给出提示。',
    srcUrl: 'https://raw.githubusercontent.com/shawun2026/zx-Music-Source/main/Audiomack.js',
    supportedSearchType: ['music', 'album', 'artist', 'playlist'],

    async search(query, page, type) {
        const showMap = { music: 'songs', album: 'albums', artist: 'artists', playlist: 'playlists' };
        const show = showMap[type];
        if (!show) return { isEnd: true, data: [] };

        const data = await apiGet('/livesearch', {
            q: query,
            page: page,
            limit: PAGE_LIMIT,
            show: show,
            sort: 'popular',
        });

        const results = Array.isArray(data.results) ? data.results : [];
        let list = [];
        if (type === 'music') {
            list = results.filter(function (r) {
                return r.type !== 'album';
            }).map(mapSong);
            list = list.filter(Boolean);
        } else if (type === 'album') {
            list = results.map(mapAlbum).filter(Boolean);
        } else if (type === 'artist') {
            list = results.map(mapArtist).filter(Boolean);
        } else {
            list = results.map(mapPlaylist).filter(Boolean);
        }

        const totalMap = {
            music: data.song_count,
            album: data.album_count,
            artist: data.artist_count,
            playlist: data.playlist_count,
        };
        const total = Number(totalMap[type]) || 0;
        const isEnd = results.length < PAGE_LIMIT || (total > 0 && page * PAGE_LIMIT >= total);
        return { isEnd: isEnd, data: list };
    },

    async getMediaSource(musicItem, quality) {
        const wantHq = quality === 'high' || quality === 'super';

        async function request(hq) {
            const params = { environment: 'desktop-web' };
            if (hq) params.hq = 'true';
            return apiGet('/music/play/' + musicItem.id, params);
        }

        let data;
        try {
            data = await request(wantHq);
        } catch (e) {
            const status = e && e.response ? e.response.status : 0;
            if (status === 403) {
                throw new Error('该曲目受 Audiomack 地区版权或 Plus 会员限制，当前网络无法播放');
            }
            if (!wantHq) throw e;
            data = await request(false);
        }

        if (!data || !data.signedUrl) return null;

        return {
            url: data.signedUrl,
            headers: { 'User-Agent': UA, Referer: SITE + '/' },
            maxAge: 1800,
            quality: wantHq ? 'high' : 'standard',
        };
    },

    async getMusicInfo(musicItem) {
        if (!musicItem || !musicItem.artwork) return {};
        return { artwork: artworkUrl(musicItem.artwork) };
    },

    async getLyric(musicItem) {
        const cacheKey = String(musicItem.id || '') + '|' + String(musicItem.title || '');
        if (Object.prototype.hasOwnProperty.call(LRC_CACHE, cacheKey)) {
            return LRC_CACHE[cacheKey];
        }
        const result = await lookupLyrics(musicItem);
        if (result) LRC_CACHE[cacheKey] = result;
        return result;
    },

    async getAlbumInfo(albumItem, page) {
        if (page > 1) return { isEnd: true, musicList: [] };
        const artistSlug = albumItem.artistSlug || '';
        const urlSlug = albumItem.urlSlug || '';
        if (!artistSlug || !urlSlug) return { isEnd: true, musicList: [] };

        const html = await fetchHtml('/' + artistSlug + '/album/' + urlSlug);
        const tracks = extractTrackList(html).map(mapPageTrack).filter(Boolean);
        return { isEnd: true, musicList: tracks };
    },

    async getPlaylistInfo(playlistItem, page) {
        if (page > 1) return { isEnd: true, musicList: [] };
        const artistSlug = playlistItem.artistSlug || '';
        const urlSlug = playlistItem.urlSlug || '';
        if (!artistSlug || !urlSlug) return { isEnd: true, musicList: [] };

        const html = await fetchHtml('/' + artistSlug + '/playlist/' + urlSlug);
        const tracks = extractTrackList(html).map(mapPageTrack).filter(Boolean);
        return { isEnd: true, musicList: tracks };
    },

    async getArtistWorks(artistItem, page, type) {
        const kind = type === 'album' ? 'albums' : 'songs';
        const data = await apiGet('/search_artist_content', {
            artist_id: artistItem.id,
            limit: PAGE_LIMIT,
            page: page,
            sort: 'rank',
            type: kind,
        });
        const results = Array.isArray(data.results) ? data.results : [];
        let list;
        if (kind === 'albums') {
            list = results.map(mapAlbum).filter(Boolean);
        } else {
            list = results.map(mapSong).filter(Boolean);
        }
        return { isEnd: results.length < PAGE_LIMIT, data: list };
    },

    async getMusicComments(musicItem, page) {
        const data = await apiGet('/comments', {
            id: musicItem.id,
            kind: 'song',
            limit: PAGE_LIMIT,
            offset: (page - 1) * PAGE_LIMIT,
            order_by: 'vote',
            page: page,
        });
        const rows = Array.isArray(data.result) ? data.result : [];
        const total = Number(data.total) || 0;

        function mapComment(item) {
            const artist = item.artist || {};
            const replies = Array.isArray(item.children) ? item.children : [];
            return {
                id: item.uuid ? String(item.uuid) : String(item.user_id || ''),
                nickName: artist.name || '匿名用户',
                avatar: artworkUrl(artist.image),
                comment: item.content || '',
                like: Number(item.vote_up) || 0,
                createAt: item.created_at ? Number(item.created_at) * 1000 : undefined,
                replies: replies
                    .filter(function (child) {
                        return child && child.content;
                    })
                    .map(function (child) {
                        const childArtist = child.artist || {};
                        return {
                            id: child.uuid ? String(child.uuid) : String(child.user_id || ''),
                            nickName: childArtist.name || '匿名用户',
                            avatar: artworkUrl(childArtist.image),
                            comment: child.content || '',
                            like: Number(child.vote_up) || 0,
                            createAt: child.created_at ? Number(child.created_at) * 1000 : undefined,
                        };
                    }),
            };
        }

        const list = rows
            .filter(function (item) {
                return item && item.content;
            })
            .map(mapComment);

        return { isEnd: page * PAGE_LIMIT >= total || rows.length < PAGE_LIMIT, data: list };
    },

    async getTopLists() {
        return [
            {
                title: 'Audiomack 榜单',
                data: [
                    { id: 'top-songs', title: 'Top Songs', description: '全站热门单曲' },
                    { id: 'trending-songs', title: 'Trending Now', description: '当下正在上升的单曲' },
                ],
            },
        ];
    },

    async getTopListDetail(topListItem, page) {
        if (page > 1) return { isEnd: true, musicList: [] };
        const path = topListItem.id === 'trending-songs' ? '/trending-now/songs' : '/top/songs';
        const html = await fetchHtml(path);
        const tracks = extractTrackList(html).map(mapPageTrack).filter(Boolean);
        return { isEnd: true, musicList: tracks };
    },

    async importMusicItem(urlLike) {
        const raw = String(urlLike || '');
        const match = raw.match(/audiomack\.com\/([^\/\s?#]+)\/song\/([^\/\s?#]+)/i);
        if (!match) throw new Error('无法识别 Audiomack 歌曲链接');
        const html = await fetchHtml('/' + match[1] + '/song/' + match[2]);
        const track = extractSingleTrack(html, match[2]);
        if (!track) throw new Error('未找到该歌曲信息');
        return mapPageTrack(track);
    },

    async importPlaylist(urlLike) {
        const raw = String(urlLike || '');
        const match = raw.match(/audiomack\.com\/([^\/\s?#]+)\/(?:playlist|album)\/([^\/\s?#]+)/i);
        if (!match) throw new Error('无法识别 Audiomack 歌单/专辑链接');
        const kind = /\/album\//i.test(raw) ? 'album' : 'playlist';
        const html = await fetchHtml('/' + match[1] + '/' + kind + '/' + match[2]);
        const tracks = extractTrackList(html).map(mapPageTrack).filter(Boolean);
        if (!tracks.length) throw new Error('该链接下没有可播放的曲目');
        return tracks;
    },
};
