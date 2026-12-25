import pg from 'pg';
import { config } from './config.js';
let pool = null;
export function getPool() {
    if (!pool)
        pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
    return pool;
}
const camelKey = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
export function camel(row) {
    const out = {};
    for (const [k, v] of Object.entries(row))
        out[camelKey(k)] = v;
    return out;
}
export async function q(text, params = []) {
    const res = await getPool().query(text, params);
    return res.rows.map((r) => camel(r));
}
export async function q1(text, params = []) {
    return (await q(text, params))[0] ?? null;
}
export async function closePool() { await pool?.end(); pool = null; }
