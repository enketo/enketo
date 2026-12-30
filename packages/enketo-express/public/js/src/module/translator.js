import i18next from 'i18next';
import HttpApi from 'i18next-http-backend';
import LanguageDetector from 'i18next-browser-languagedetector';
import settings from './settings';

const LOADPATH = `${settings.basePath}${settings.offlinePath}/locales/build/{{lng}}/translation-combined.json`;
const LANGEXTRACT = /^[a-z]{2,3}/;
const range = document.createRange();

// The postProcessor assumes that array values with line breaks should be divided into HTML paragraphs.
const htmlParagraphsPostProcessor = {
    type: 'postProcessor',
    name: 'htmlParagraphsPostProcessor',
    process(value) {
        const paragraphs = value.split('\n');

        return paragraphs.length > 1
            ? `<p>${paragraphs.join('</p><p>')}</p>`
            : value;
    },
};

/**
 * Parses a translation file. Transifex sends untranslated multi-line strings as arrays of
 * empty strings, which i18next would show as blank lines. As an empty string, they fall
 * back to English.
 *
 * @param {string} json - the content of a translation file
 * @return {object} the translations
 */
const parseTranslations = (json) =>
    JSON.parse(json, (key, value) =>
        Array.isArray(value) && value.every((item) => !String(item).trim())
            ? ''
            : value
    );

/**
 * Initializes translator and resolves **when translations have been loaded**.
 *
 * @param  {=*?} something - can be anything
 * @return { Promise }       promise resolving the original something argument
 */
const init = (something) => initialize.then(() => something);

const initialize = new Promise((resolve, reject) => {
    i18next
        .use(HttpApi)
        .use(LanguageDetector)
        .use(htmlParagraphsPostProcessor)
        .init(
            {
                supportedLngs: settings.languagesSupported,
                fallbackLng: 'en',
                // Transifex sends untranslated strings as empty, fall back to English for them
                returnEmptyString: false,
                joinArrays: '\n',
                backend: {
                    loadPath: LOADPATH,
                    parse: parseTranslations,
                },
                load: 'languageOnly',
                lowerCaseLng: true,
                detection: {
                    order: ['querystring', 'navigator'],
                    lookupQuerystring: 'lang',
                    caches: false,
                },
                interpolation: {
                    prefix: '__',
                    suffix: '__',
                },
                postProcess: ['htmlParagraphsPostProcessor'],
            },
            (error) => {
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            }
        );
});

const t = (key, options) => i18next.t(key, options);

/**
 * Localizes the descendents of an element based on the data-i18n attribute.
 * Performance-optimized in Chrome (used bench6 form).
 *
 * Note, this does not work if there is translation context (i.e. options for t(key, options) call).
 *
 * @param {Element} container - The element to localize.
 * @param { string } [lng] - The 2-or-3-character IANA subtag.
 */
const localize = (container, lng) => {
    const cache = {};
    const list = container.querySelectorAll('[data-i18n]');

    return Promise.resolve()
        .then(() => {
            if (lng) {
                return i18next.changeLanguage(lng);
            }
        })
        .then(() => {
            list.forEach((el) => {
                let key = el.dataset.i18n;
                // translation key for element with i18nNumber is i18n-i18nNumber
                if (el.dataset.i18nNumber) {
                    key = `${key}-${el.dataset.i18nNumber}`;
                }
                if (key) {
                    // Insert cache only if the translation is new
                    if (!cache[key]) {
                        let options = {};
                        // quick hack for __icon__ replacement
                        if (el.dataset.i18nIcon) {
                            options = {
                                icon: `<span class="icon ${el.dataset.i18nIcon}"> </span>`,
                                interpolation: { escapeValue: false },
                            };
                        }
                        if (el.dataset.i18nNumber) {
                            options = {
                                number: el.dataset.i18nNumber,
                            };
                        }
                        cache[key] = t(el.dataset.i18n, options);
                    }

                    // This assumes that if the element has a placeholder, that's the thing that
                    // needs to be localized, since placeholders are only used on form controls,
                    // and the textContent of a form control is never translatable.
                    const translationCache = cache[key];
                    if (el.placeholder) {
                        el.placeholder = translationCache;
                    } else if (el.dataset.i18nIcon) {
                        el.textContent = '';
                        el.append(
                            range.createContextualFragment(translationCache)
                        );
                    } else {
                        el.textContent = translationCache;
                    }
                }
            });

            // return current language directionality
            return i18next.dir();
        });
};

/**
 * Loads a translation file. This function is used to cache all language files for offline usage, upon form load.
 *
 * @param  { string } lang - 2-character IANA language subtag
 */
const loadTranslation = (lang) => {
    if (lang) {
        console.log(`loading translations for ${lang}`);
        fetch(LOADPATH.replace('{{lng}}', lang));
        // Do nothing. It is now cached. Wonderful.
    }
};

const getCurrentUiLanguage = () => {
    const matches = i18next.language.match(LANGEXTRACT);

    return matches.length ? matches[0] : null;
};

const getBrowserLanguage = () => {
    const matches = navigator.language.match(LANGEXTRACT);

    return matches.length ? matches[0] : null;
};

export {
    init,
    t,
    localize,
    loadTranslation,
    parseTranslations,
    getCurrentUiLanguage,
    getBrowserLanguage,
};

/**
 * add keys from XSL stylesheets manually
 *
 * t('constraint.invalid');
 * t('constraint.required');
 * t('form.required');
 *
 * and from custom widgets
 *
 * t('literacywidget.start');
 * t('literacywidget.finish');
 */
