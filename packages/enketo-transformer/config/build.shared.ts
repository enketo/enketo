import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import pkg from '../package.json';

export const TARGET_ENV =
    process.env.ENV?.toLowerCase() === 'web' ? 'web' : 'node';

const md5 = (message: string | Buffer) => {
    const hash = createHash('md5');
    hash.update(message);

    return hash.digest('hex');
};

const basePath = fileURLToPath(new URL('..', import.meta.url));
// Enketo Express caches transformed forms by `VERSION`, so it has to change
// whenever the output of a transform can change.
const SOURCES = [
    'xsl/openrosa2html5form.xsl',
    'xsl/openrosa2xmlmodel.xsl',
    'markdown.ts',
    'transformer.ts',
]
    .map((path) => readFileSync(resolve(basePath, 'src', path), 'utf-8'))
    .join('');
const PACKAGE_VERSION = pkg.version;
const VERSION = md5(`${SOURCES}${PACKAGE_VERSION}`);

type Browser = 'firefox' | 'chromium' | 'webkit';

const browsers = new Map<Browser, Browser>([
    ['firefox', 'firefox'],
    ['chromium', 'chromium'],
    ['webkit', 'webkit'],
]);

const BROWSER =
    browsers.get(process.env.BROWSER?.toLowerCase() as Browser) ?? 'firefox';

export const define = {
    PACKAGE_VERSION: JSON.stringify(PACKAGE_VERSION),
    VERSION: JSON.stringify(VERSION),
    ENV: JSON.stringify(TARGET_ENV),
    BROWSER: JSON.stringify(BROWSER),
};
