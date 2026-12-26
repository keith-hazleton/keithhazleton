// Story potluck RSVP API.
// Guests (INVITE_CODE) can read the public menu and save their own RSVP.
// The host (ADMIN_CODE) can also see attendance and dietary needs.

const ALLOWED_ORIGINS = [
    'https://keithhazleton.com',
    'https://www.keithhazleton.com',
    'http://localhost:8000',
];
const TOKEN_TTL = 60 * 24 * 60 * 60; // 60 days

const KINDS = ['Dish', 'Dessert', 'Drink', 'Still deciding'];
const COMING = ['yes', 'maybe', 'no'];
const LIMITS = { name: 80, item: 120, tease: 200, allergens: 160, avoid: 160 };

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const cors = corsHeaders(request.headers.get('Origin') || '');
        if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

        try {
            const route = `${request.method} ${url.pathname}`;

            if (route === 'POST /auth') return login(request, env, 'guest', cors);
            if (route === 'POST /auth/admin') return login(request, env, 'admin', cors);

            const claims = await verifyToken(bearer(request), env.TOKEN_SECRET);
            if (!claims) return json({ error: 'Unauthorized' }, 401, cors);
            const isAdmin = claims.sub === 'admin';

            if (route === 'GET /menu') return menu(env, cors);
            if (route === 'POST /rsvp') return saveRsvp(request, env, cors);

            if (!isAdmin) return json({ error: 'Unauthorized' }, 401, cors);
            if (route === 'GET /admin/rsvps') return listRsvps(env, cors);
            if (route === 'POST /admin/rsvps') return adminCreate(request, env, cors);
            const one = url.pathname.match(/^\/admin\/rsvps\/([\w-]+)$/);
            if (one && request.method === 'PATCH') return adminUpdate(one[1], request, env, cors);
            if (one && request.method === 'DELETE') {
                await env.DB.prepare('DELETE FROM rsvps WHERE id = ?').bind(one[1]).run();
                return json({ ok: true }, 200, cors);
            }

            return json({ error: 'Not found' }, 404, cors);
        } catch (err) {
            return json({ error: err.message || 'Server error' }, 500, cors);
        }
    },
};

// ---------- handlers ----------

const MAX_FAILS = 10;
const FAIL_WINDOW = 15 * 60; // seconds

async function login(request, env, role, cors) {
    const ip = request.headers.get('CF-Connecting-IP') || 'local';
    const now = Math.floor(Date.now() / 1000);
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_fails WHERE ip = ? AND at > ?')
        .bind(ip, now - FAIL_WINDOW).first();
    if (n >= MAX_FAILS) {
        return json({ error: 'Too many tries. Wait a few minutes and try again.' }, 429, cors);
    }

    const body = await request.json().catch(() => ({}));
    const code = String(body.code || '').trim().toLowerCase();
    const expected = String((role === 'admin' ? env.ADMIN_CODE : env.INVITE_CODE) || '').trim().toLowerCase();
    if (!code || !expected || code !== expected) {
        await env.DB.batch([
            env.DB.prepare('INSERT INTO auth_fails (ip, at) VALUES (?, ?)').bind(ip, now),
            env.DB.prepare('DELETE FROM auth_fails WHERE at < ?').bind(now - FAIL_WINDOW),
        ]);
        return json({ error: 'That code didn’t work.' }, 401, cors);
    }
    const token = await signToken({ sub: role, iat: now, exp: now + TOKEN_TTL }, env.TOKEN_SECRET);
    return json({ token, role }, 200, cors);
}

// Public view: item, name, teaser and allergens. Never attendance or dietary needs.
async function menu(env, cors) {
    const { results } = await env.DB.prepare(
        `SELECT item, name AS who, tease, allergens AS has FROM rsvps
         WHERE coming != 'no' AND item IS NOT NULL AND item != ''
         ORDER BY created_at`
    ).all();
    return json({ menu: results }, 200, cors);
}

// Validate a submitted RSVP. Returns { row } or { error }.
function parseRow(b) {
    const clean = (v, k) => {
        const s = String(v ?? '').trim().slice(0, LIMITS[k]);
        return s || null;
    };
    const name = clean(b.name, 'name');
    if (!name) return { error: 'Add your name first.' };
    const coming = COMING.includes(b.coming) ? b.coming : null;
    if (!coming) return { error: 'Let me know if you can make it.' };

    const out = coming === 'no';
    return { row: {
        name,
        coming,
        party_size: out ? null : Math.min(20, Math.max(1, parseInt(b.party_size, 10) || 1)),
        kind: out ? null : (KINDS.includes(b.kind) ? b.kind : null),
        item: out ? null : clean(b.item, 'item'),
        tease: out ? null : clean(b.tease, 'tease'),
        allergens: out ? null : clean(b.allergens, 'allergens'),
        avoid: out ? null : clean(b.avoid, 'avoid'),
    } };
}

async function insertRow(env, row) {
    const id = crypto.randomUUID();
    const key = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.prepare(
        `INSERT INTO rsvps (id, edit_key, name, coming, party_size, kind, item, tease, allergens, avoid, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, key, row.name, row.coming, row.party_size, row.kind, row.item, row.tease, row.allergens, row.avoid, now, now).run();
    return { id, key };
}

async function saveRsvp(request, env, cors) {
    const b = await request.json().catch(() => ({}));
    const { row, error } = parseRow(b);
    if (error) return json({ error }, 400, cors);
    const now = new Date().toISOString();

    // Update in place when the browser still holds this RSVP's id and edit key.
    if (b.id && b.key) {
        const res = await env.DB.prepare(
            `UPDATE rsvps SET name=?, coming=?, party_size=?, kind=?, item=?, tease=?, allergens=?, avoid=?, updated_at=?
             WHERE id=? AND edit_key=?`
        ).bind(row.name, row.coming, row.party_size, row.kind, row.item, row.tease, row.allergens, row.avoid, now, b.id, b.key).run();
        if (res.meta.changes) return json({ id: b.id, key: b.key, updated: true }, 200, cors);
    }

    const { id, key } = await insertRow(env, row);
    return json({ id, key, updated: false }, 200, cors);
}

// Host: add an entry for someone (e.g. an RSVP that came by text).
async function adminCreate(request, env, cors) {
    const { row, error } = parseRow(await request.json().catch(() => ({})));
    if (error) return json({ error }, 400, cors);
    const { id } = await insertRow(env, row);
    return json({ id }, 200, cors);
}

// Host: edit any entry. The guest's own browser can still update it afterwards.
async function adminUpdate(id, request, env, cors) {
    const { row, error } = parseRow(await request.json().catch(() => ({})));
    if (error) return json({ error }, 400, cors);
    const res = await env.DB.prepare(
        `UPDATE rsvps SET name=?, coming=?, party_size=?, kind=?, item=?, tease=?, allergens=?, avoid=?, updated_at=? WHERE id=?`
    ).bind(row.name, row.coming, row.party_size, row.kind, row.item, row.tease, row.allergens, row.avoid, new Date().toISOString(), id).run();
    if (!res.meta.changes) return json({ error: 'That entry no longer exists.' }, 404, cors);
    return json({ ok: true }, 200, cors);
}

async function listRsvps(env, cors) {
    const { results } = await env.DB.prepare(
        `SELECT id, name, coming, party_size, kind, item, tease, allergens, avoid, created_at, updated_at
         FROM rsvps ORDER BY created_at`
    ).all();
    return json({ rsvps: results }, 200, cors);
}

// ---------- helpers ----------

function corsHeaders(origin) {
    return {
        'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Vary': 'Origin',
    };
}

function json(data, status, cors) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
    });
}

function bearer(request) {
    const h = request.headers.get('Authorization') || '';
    return h.startsWith('Bearer ') ? h.slice(7) : null;
}

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => {
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};
const hmacKey = (secret) =>
    crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

async function signToken(claims, secret) {
    const payload = b64url(enc.encode(JSON.stringify(claims)));
    const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(payload));
    return `${payload}.${b64url(new Uint8Array(sig))}`;
}

async function verifyToken(token, secret) {
    if (!token || !secret) return null;
    try {
        const [payload, sig] = token.split('.');
        const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), unb64url(sig), enc.encode(payload));
        if (!ok) return null;
        const claims = JSON.parse(new TextDecoder().decode(unb64url(payload)));
        return claims.exp > Date.now() / 1000 ? claims : null;
    } catch {
        return null;
    }
}
