const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');

const ALLOWED_ENV_KEYS = ['PORT', 'TRUST_PROXY', 'DATA_DIR', 'ENABLE_HSTS_UPGRADE', 'DISABLE_SCRAPER'];

function loadAllowlistedEnv(envPath = path.join(__dirname, '..', '.env')) {
    try {
        const raw = fs.readFileSync(envPath, 'utf8');
        const parsed = dotenv.parse(raw);
        for (const key of ALLOWED_ENV_KEYS) {
            if (Object.prototype.hasOwnProperty.call(parsed, key) && process.env[key] === undefined) {
                process.env[key] = parsed[key];
            }
        }
    } catch { /* no .env file */ }
}

// Note: 10 of 12 BAU campus subdomains only serve plaintext HTTP upstream
const SERVERS = [
    { key: 'center', name: 'كليات مركز الجامعة وكلية الأميرة رحمة الجامعية', url: 'https://app2.bau.edu.jo:7799/courses/actions/rmiMethod' },
    { key: 'fet', name: 'كلية الهندسة التكنولوجية', url: 'http://appserver.fet.edu.jo:7778/courses/actions/rmiMethod' },
    { key: 'irbid', name: 'كلية اربد الجامعية', url: 'http://app.irbid.bau.edu.jo:8080/courses/actions/rmiMethod' },
    { key: 'huson', name: 'كلية الحصن الجامعية', url: 'http://app.huson.edu.jo/courses/actions/rmiMethod' },
    { key: 'ajloun', name: 'كلية عجلون الجامعية', url: 'http://appserver.ajloun.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'alia', name: 'كلية الاميرة عالية الجامعية', url: 'http://app.alia.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'amman', name: 'كلية عمان الجامعية', url: 'http://reg.amman.bau.edu.jo:7777/courses/actions/rmiMethod' },
    { key: 'karak', name: 'كلية الكرك الجامعية', url: 'http://kuc-onlinereg.karak.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'maan', name: 'كلية معان', url: 'http://app.maan.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'shoubak', name: 'كلية الشوبك الجامعية', url: 'http://app.shoubak.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'aqaba', name: 'كلية العقبة الجامعية', url: 'https://aqabaapp.bau.edu.jo/courses/actions/rmiMethod' },
    { key: 'zarqa', name: 'كلية الزرقاء الجامعية', url: 'http://app.zarqa.bau.edu.jo/courses/actions/rmiMethod' }
];

const DEGREES = [
    { id: '3', name: 'بكالوريوس' },
    { id: '2', name: 'دبلوم متوسط' }
];

const STALE_DATA_MS = 7 * 24 * 60 * 60 * 1000;
const SCRAPE_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const SCRAPE_CHECK_MS = 5 * 60 * 1000;     // check every 5 minutes
const SCRAPE_RETRY_COOLDOWN_MS = 15 * 60 * 1000;
const SCRAPE_CONCURRENCY = 3;
const MAX_RMI_BYTES = 5 * 1024 * 1024;
const MAX_PAGES_PER_DEPT = 200;

module.exports = {
    ALLOWED_ENV_KEYS,
    loadAllowlistedEnv,
    SERVERS,
    DEGREES,
    STALE_DATA_MS,
    SCRAPE_INTERVAL_MS,
    SCRAPE_CHECK_MS,
    SCRAPE_RETRY_COOLDOWN_MS,
    SCRAPE_CONCURRENCY,
    MAX_RMI_BYTES,
    MAX_PAGES_PER_DEPT
};
