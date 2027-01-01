import { getXPath } from 'enketo-core/src/js/dom-utils';
import { FormModel } from 'enketo-core/src/js/form-model';
import support from 'enketo-core/src/js/support';
import gui from './module/gui';
import controller from './module/controller-webform';
import settings from './module/settings';
import connection from './module/connection';
import {
    init as initTranslator,
    t,
    localize,
    loadTranslation,
} from './module/translator';
import store from './module/store';
import utils from './module/utils';
import events from './module/event';
import formCache from './module/form-cache';
import applicationCache from './module/application-cache';

const loader = document.querySelector('.main-loader');
const formheader = document.querySelector('.main > .paper > .form-header');
const survey = {
    enketoId: settings.enketoId,
    xformUrl: settings.xformUrl,
    defaults: settings.defaults,
};
const range = document.createRange();
_setEmergencyHandlers();

if (settings.offline) {
    console.log('App in offline-capable mode.');
    delete survey.xformUrl;
    _setAppCacheEventHandlers();
    applicationCache
        .init(survey)
        .then(initTranslator)
        .then(formCache.init)
        .then(_addBranding)
        .then(_swapTheme)
        .then(formCache.updateMaxSubmissionSize)
        .then(_updateMaxSizeSetting)
        .then(_init)
        .then((formParts) => {
            formParts.languages.forEach(loadTranslation);

            return formParts;
        })
        .then(formCache.updateMedia)
        .then(_setFormCacheEventHandlers)
        .catch(_showErrorOrAuthenticate);
} else {
    console.log('App in online-only mode.');
    const isPreview = settings.type === 'preview';

    store
        .init({ failSilently: true })
        .then(() => initTranslator(survey))
        .then((props) =>
            connection.getFormParts({
                ...props,
                isPreview,
            })
        )
        .then(_swapTheme)
        .then(_addBranding)
        .then((survey) => {
            if (isPreview && settings.xformUrl) {
                return survey;
            }

            return connection.getMaximumSubmissionSize(survey);
        })
        .then(_updateMaxSizeSetting)
        .then(_init)
        .catch(_showErrorOrAuthenticate);
}

function _updateMaxSizeSetting(survey) {
    if (survey.maxSize) {
        // overwrite default max size
        settings.maxSize = survey.maxSize;
    }

    return survey;
}

function _showErrorOrAuthenticate(error) {
    error = typeof error === 'string' ? new Error(error) : error;
    loader.classList.add('fail');

    if (error.status === 401) {
        window.location.href = `${
            settings.loginUrl
        }?return_url=${encodeURIComponent(window.location.href)}`;
    } else if (error.status === 404) {
        gui.alertLoadErrors([error.message], null, {
            omitIntro: true,
            omitSupportContact: true,
        });
    } else {
        if (!Array.isArray(error)) {
            error = [error.message || t('error.unknown')];
        }

        gui.alertLoadErrors(error, t('alert.loaderror.entryadvice'));
    }
}

function _setAppCacheEventHandlers() {
    document.addEventListener(events.OfflineLaunchCapable().type, (event) => {
        const { capable } = event.detail;
        gui.updateStatus.offlineCapable(capable);

        if (applicationCache.serviceWorkerScriptUrl) {
            applicationCache
                .getVersion()
                .then(gui.updateStatus.applicationVersion);
        }
    });

    document.addEventListener(events.ApplicationUpdated().type, (event) => {
        const source = event.detail && event.detail.source;

        if (source === 'init') {
            // Update detected during initial blocking check (user hasn't
            // interacted yet) — reload silently to apply the new version.
            location.reload();
        } else {
            // Update detected by the periodic background check on a
            // long-lived tab — show the user a notification.
            // The user can reload at their convenience.
            gui.feedback(
                t('alert.appupdated.msg'),
                20,
                t('alert.appupdated.heading')
            );
            // Also update sidebar to display the new version warning.
            gui.updateStatus.newVersionAvailable();
        }
    });
}

function _setFormCacheEventHandlers(survey) {
    document.addEventListener(events.FormUpdated().type, () => {
        if (!support.touch) {
            // Desktop: self-dismissing feedback bar
            // We should consider unifying this with mobile behavior in future
            gui.feedback(
                t('alert.formupdated.msg'),
                20,
                t('alert.formupdated.heading')
            );

            return;
        }

        // Mobile (incl. home-screen installs without a browser refresh button):
        // offer to reload directly, warning if that would lose responses.
        const unrecoverable = controller.hasUnrecoverableEdits();

        gui.confirm(
            {
                heading: t('alert.formupdated.heading'),
                msg: unrecoverable
                    ? t('alert.formupdated.unsavedmsg')
                    : t('alert.formupdated.msg'),
            },
            {
                posButton: unrecoverable
                    ? t('alert.formupdated.refreshwithoutsaving')
                    : t('alert.formupdated.refresh'),
                negButton: t('alert.formupdated.later'),
            }
        ).then(async (confirmed) => {
            if (confirmed) {
                await controller.whenAutoSaved();
                location.reload();
            }
        });
    });

    return survey;
}

/**
 * Advanced/emergency handlers that should always be activated even if form loading fails.
 */
function _setEmergencyHandlers() {
    const flushBtn = document.querySelector(
        '.side-slider__advanced__button.flush-db'
    );

    if (flushBtn) {
        flushBtn.addEventListener('click', () => {
            gui.confirm(
                {
                    msg: t('confirm.deleteall.msg'),
                    heading: t('confirm.deleteall.heading'),
                },
                {
                    posButton: t('confirm.deleteall.posButton'),
                }
            )
                .then((confirmed) => {
                    if (!confirmed) {
                        throw new Error('Cancelled by user');
                    }

                    return store.flush();
                })
                .then(() => {
                    location.reload();
                })
                .catch(() => {
                    // Ignore error
                });
        });
    }
}

/**
 * Adds/replaces branding if necessary, and unhides branding.
 *
 * @param { object } survey - [description]
 */
function _addBranding(survey) {
    const brandImg = document.querySelector('.form-header__branding img');
    const attribute = settings.offline ? 'data-offline-src' : 'src';

    if (
        brandImg &&
        survey.branding &&
        survey.branding.source &&
        brandImg.src !== survey.branding.source
    ) {
        brandImg.src = '';
        brandImg.setAttribute(attribute, survey.branding.source);
    }
    brandImg.classList.remove('hide');

    return survey;
}

/**
 * Swaps the theme if necessary.
 *
 * @param  { object } survey - [description]
 * @return { object }        [description]
 */
function _swapTheme(survey) {
    if (survey.form && survey.model) {
        return gui.swapTheme(survey);
    }
    return Promise.reject(new Error('Received form incomplete'));
}

// Standard ODK metadata fields that must not be pre-populated via URL defaults.
// https://getodk.github.io/xforms-spec/#metadata
const PROTECTED_META_FIELDS = new Set([
    'instanceID',
    'instanceName',
    'timeStart',
    'timeEnd',
    'today',
    'userID',
    'deviceID',
    'deprecatedID',
    'email',
    'phoneNumber',
    'audit',
]);

function _isAllowedDefault(path, targetNode, rootElement) {
    // Defaults should not target attributes
    if (path.includes('@')) return false;
    // Must resolve to a node strictly inside the primary instance root
    if (
        !targetNode ||
        !rootElement.contains(targetNode) ||
        targetNode === rootElement
    )
        return false;
    // Defaults should not target groups, only leaf fields
    if (targetNode.children.length > 0) return false;
    // Standard ODK metadata fields must not be overridden
    const metaEl = rootElement.querySelector(':scope > meta');
    if (
        metaEl &&
        metaEl.contains(targetNode) &&
        PROTECTED_META_FIELDS.has(targetNode.localName)
    )
        return false;
    return true;
}

/**
 * Validates URL default parameters against the form model and returns only
 * the subset that are safe to apply. This is the security gate for d[path]=value
 * query parameters — paths targeting attributes, group nodes, the instance root,
 * or protected ODK metadata fields are silently dropped.
 *
 * @param {string} modelStr - XForm model XML string
 * @param {object} defaults - raw d[path]=value map from URL query params
 * @return {object} filtered map containing only allowed path/value pairs
 */
export function getValidatedDefaults(modelStr, defaults) {
    if (!defaults || !Object.keys(defaults).length) return {};

    const model = new FormModel(modelStr, { full: false });
    model.init();
    const validated = {};

    for (const path in defaults) {
        if (Object.prototype.hasOwnProperty.call(defaults, path)) {
            const targetNode = model.node(path).getElement();
            if (_isAllowedDefault(path, targetNode, model.rootElement)) {
                validated[path] = defaults[path];
            }
        }
    }

    return validated;
}

/**
 * Applies pre-validated defaults to a fresh model instance and returns the
 * serialized XML string for use as instanceStr on form initialization.
 *
 * @param {string} modelStr - XForm model XML string
 * @param {object} validatedDefaults - already-validated path/value map from getValidatedDefaults
 * @return {{ instanceStr: string|null, prefilledPaths: string[] }} instance XML string, or null if no defaults to apply, and the paths of the nodes with a default
 */
export function prepareInstance(modelStr, validatedDefaults) {
    const prefilledPaths = [];

    if (!Object.keys(validatedDefaults).length) {
        return { instanceStr: null, prefilledPaths };
    }

    const model = new FormModel(modelStr, { full: false });
    model.init();
    let instanceStr = null;

    for (const path in validatedDefaults) {
        if (Object.prototype.hasOwnProperty.call(validatedDefaults, path)) {
            // TODO: would be good to not include nodes that weren't in the defaults parameter
            // HOWEVER, that would also set number of repeats to 0, which may be undesired
            // TODO: would be good to just pass model along instead of converting to string first
            const node = model.node(path);
            const elements = node.getElements();
            // A value can only be set if the path matches a single node.
            if (elements.length === 1) {
                // The original path may depend on values, so it may not match the same node
                // afterwards.
                prefilledPaths.push(getXPath(elements[0], 'instance', true));
                node.setVal(validatedDefaults[path]);
                instanceStr = model.getStr();
            }
        }
    }

    return { instanceStr, prefilledPaths };
}

function _init(formParts) {
    const formFragment = range.createContextualFragment(formParts.form);
    formheader.after(formFragment);
    const formEl = document.querySelector('form.or');

    const validatedDefaults = getValidatedDefaults(
        formParts.model,
        settings.defaults
    );
    const { instanceStr, prefilledPaths } = prepareInstance(
        formParts.model,
        validatedDefaults
    );

    return controller
        .init(formEl, {
            modelStr: formParts.model,
            instanceStr,
            prefilledPaths,
            validatedDefaults,
            external: formParts.externalData,
            survey: formParts,
        })
        .then((form) => {
            formParts.languages = form.languages;

            document.querySelector('head>title').textContent =
                utils.getTitleFromFormStr(formParts.form);
            if (settings.print) {
                gui.applyPrintStyle();
            }
            // after widgets have been initialized, localize all data-i18n elements
            localize(formEl);

            return formParts;
        });
}
