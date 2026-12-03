import type { DOM } from '../abstract';

type XSLTProcessorConstructor = new () => DOM.XSLTProcessor;

interface XSLTPolyfillGlobals {
    XSLTProcessor?: XSLTProcessorConstructor;
    xsltDontAutoloadXmlDocs?: boolean;
    xsltPolyfillQuiet?: boolean;
    xsltPolyfillReady?: () => Promise<void>;
    xsltUsePolyfillOnlyIfNeeded?: boolean;
}

const globals = globalThis as XSLTPolyfillGlobals;

/**
 * WASM build of libxslt, for browsers without native XSLT (Chrome is
 * removing it).
 */
const loadPolyfill = async () => {
    // Read once by the polyfill script, so set before importing it.
    globals.xsltUsePolyfillOnlyIfNeeded = true;
    globals.xsltDontAutoloadXmlDocs = true;
    globals.xsltPolyfillQuiet = true;

    await import('xslt-polyfill');
    await globals.xsltPolyfillReady?.();
};

let loading: Promise<XSLTProcessorConstructor> | null = null;

/**
 * @package
 * Resolves native `XSLTProcessor`, or the polyfill's one if native is missing.
 */
export const loadXSLTProcessor = () => {
    loading ??= (async () => {
        if (typeof globals.XSLTProcessor !== 'function') {
            await loadPolyfill();
        }

        return globals.XSLTProcessor as XSLTProcessorConstructor;
    })();

    return loading;
};
