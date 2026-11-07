import 'dotenv/config';
export const BOT_TOKEN=(process.env.BOT_TOKEN || '').trim();
export const ADMIN_MAX_IDS=(process.env.ADMIN_MAX_IDS || '').split(',').map(x=>x.trim()).filter(Boolean);
export const POLL_RESTART_MS=2000;
export const APP_NAME='Слышим земляков';
