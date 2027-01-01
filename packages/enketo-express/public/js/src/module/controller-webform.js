/**
 * Deals with the main high level survey controls: saving, submitting etc.
 */

import { Form } from 'enketo-core';
import downloadUtils from 'enketo-core/src/js/download-utils';
import $ from 'jquery';
import gui from './gui';
import connection from './connection';
import settings from './settings';
import events from './event';
import fileManager from './file-manager';
import {
    t,
    localize,
    getCurrentUiLanguage,
    getBrowserLanguage,
} from './translator';
import records from './records-queue';
import encryptor from './encryptor';
import formCache from './form-cache';
import { getLastSavedRecord, populateLastSavedInstances } from './last-saved';
import { replaceMediaSources, replaceModelMediaSources } from './media';

/**
 * @typedef {import('../../../../app/models/record-model').EnketoRecord} EnketoRecord
 */

/**
 * @typedef {import('../../../../app/models/survey-model').SurveyObject} Survey
 */

/**
 * @typedef Submission
 * @property {string} data - the form data, before encryption
 * @property {EnketoRecord} record
 * @property {boolean} [isPartlyAccepted] - whether the server accepted a part of the record
 */

/** @type {Form} */
let form;

/**
 * The last submission, if it failed. Not used in offline-capable views.
 *
 * @type {Submission | null}
 */
let failedSubmission = null;

let formData;
let formprogress;
const formOptions = {
    printRelevantOnly: settings.printRelevantOnly,
};

/**
 * @typedef InstanceAttachment
 * @property {string} filename
 */

/**
 * @typedef ControllerWebformInitData
 * @property {string} modelStr
 * @property {string} instanceStr
 * @property {object} [validatedDefaults] - pre-validated URL default values from getValidatedDefaults
 * @property {Document[]} external
 * @property {Survey} survey
 * @property {InstanceAttachment[]} [instanceAttachments]
 * @property {boolean} [isEditing]
 */

/**
 * @param {Element} formEl
 * @param {ControllerWebformInitData} data
 * @param {string[]} [loadErrors]
 * @return {Promise<Form>}
 */
function init(formEl, data, loadErrors = []) {
    const media = {
        ...data.survey.media,
        ...data.instanceAttachments,
    };

    replaceMediaSources(formEl, media, {
        isOffline: settings.offline,
    });

    formData = data;

    // Each set of URL defaults gets its own auto-saved record
    records.setAutoSavedDefaults(data.validatedDefaults);

    return _initializeRecords()
        .then(_checkAutoSavedRecord)
        .then((record) => {
            // The auto-saved record also replaces an instance built from URL defaults: it was
            // made with the same defaults and already includes them.
            if (
                (!data.instanceStr || records.hasAutoSavedDefaults()) &&
                record &&
                record.xml
            ) {
                records.setActive(records.getAutoSavedKey());
                data.instanceStr = record.xml;
            }

            data.submitted = Boolean(data.isEditing);

            if (data.instanceAttachments) {
                fileManager.setInstanceAttachments(data.instanceAttachments);
            }

            const langSelector = formEl.querySelector('#form-languages');
            const formDefaultLanguage = langSelector
                ? langSelector.dataset.defaultLang
                : undefined;
            const browserLanguage = getBrowserLanguage();

            // Determine which form language to load
            if (settings.languageOverrideParameter) {
                formOptions.language = settings.languageOverrideParameter.value;
            } else if (
                !formDefaultLanguage &&
                langSelector &&
                langSelector.querySelector(`option[value="${browserLanguage}"]`)
            ) {
                formOptions.language = browserLanguage;
            }

            form = new Form(formEl, data, formOptions);
            replaceModelMediaSources(form, media);

            loadErrors = loadErrors.concat(form.init());

            // Determine whether UI language should be attempted to be switched.
            if (
                getCurrentUiLanguage() !== form.currentLanguage &&
                /^[a-z]{2,3}/.test(form.currentLanguage)
            ) {
                localize(
                    document.querySelector('body'),
                    form.currentLanguage
                ).then((dir) =>
                    document.querySelector('html').setAttribute('dir', dir)
                );
            }

            // Remove loader. This will make the form visible.
            // In order to aggregate regular loadErrors and GoTo loaderrors,
            // this is placed in between form.init() and form.goTo().
            $('.main-loader').remove();

            if (settings.goTo && location.hash) {
                loadErrors = loadErrors.concat(
                    form.goTo(
                        decodeURIComponent(location.hash.substring(1)).split(
                            '#'
                        )[0]
                    )
                );
            }

            if (form.encryptionKey) {
                const saveDraftButton = document.querySelector(
                    '.form-footer#save-draft'
                );
                if (saveDraftButton) {
                    saveDraftButton.remove();
                }
                if (!encryptor.isSupported()) {
                    loadErrors.unshift(t('error.encryptionnotsupported'));
                }
            }

            formprogress = document.querySelector('.form-progress');

            _setEventHandlers(data.survey);
            setLogoutLinkVisibility();

            if (loadErrors.length > 0) {
                throw loadErrors;
            }

            return form;
        });
}

function _initializeRecords() {
    if (!settings.offline) {
        return Promise.resolve();
    }

    return records.init();
}

function _checkAutoSavedRecord() {
    let rec;
    if (!settings.offline) {
        return Promise.resolve();
    }

    return records
        .getAutoSavedRecord()
        .then((record) => {
            if (record) {
                rec = record;

                return gui.confirm(
                    {
                        heading: t('confirm.autosaveload.heading'),
                        msg: t('confirm.autosaveload.msg'),
                    },
                    {
                        posButton: t('confirm.autosaveload.posButton'),
                        negButton: t('confirm.autosaveload.negButton'),
                        allowAlternativeClose: false,
                    }
                );
            }
        })
        .then((confirmed) => {
            if (confirmed) {
                return rec;
            }
            if (rec) {
                // Wait for the removal, so it can't delete the first autosave of the new session,
                // but don't let a failed removal stop the form from loading
                return records
                    .removeAutoSavedRecord()
                    .catch((error) => {
                        console.error(
                            'Could not remove autosaved record',
                            error
                        );
                    })
                    .then(() => undefined);
            }
        });
}

/**
 * @typedef ResetFormOptions
 * @property {boolean} [isOffline]
 */

/**
 * Controller function to reset to the initial state of a form.
 *
 * Note: Previously this function accepted a boolean `confirmed` parameter, presumably
 * intending to block the reset behavior until user confirmation of save. But this
 * parameter was always passed as `true`. Relatedly, the `FormReset` event fired here
 * previously indirectly triggered `formCache.updateMedia` method, but it was triggered
 * with stale `survey` state, overwriting any changes to `survey.externalData`
 * referencing last-saved instances.
 *
 * That event listener has been removed in favor of calling `updateMedia` directly with
 * the current state of `survey` in offline mode. This change is being called out in
 * case the removal of that event listener impacts downstream forks.
 *
 * @param {Survey} survey
 * @param {ResetFormOptions} [options]
 * @return {Promise<void>}
 */
let _isResetting = false;

function _resetForm(survey, options = {}) {
    _isResetting = true;

    return getLastSavedRecord(survey.enketoId)
        .then((lastSavedRecord) =>
            populateLastSavedInstances(survey, lastSavedRecord)
        )
        .then((survey) => {
            const formEl = form.resetView();
            formCache.revokeMediaObjectUrls();

            form = new Form(
                formEl,
                {
                    modelStr: formData.modelStr,
                    external: survey.externalData,
                },
                formOptions
            );

            replaceModelMediaSources(form, survey.media);

            const loadErrors = form.init();

            const { validatedDefaults } = formData;
            if (validatedDefaults && Object.keys(validatedDefaults).length) {
                for (const [path, value] of Object.entries(validatedDefaults)) {
                    form.model.node(path).setVal(value);
                }
                form.setAllVals();
            }

            form.view.html.dispatchEvent(events.FormReset());

            if (options.isOffline) {
                formCache.updateMedia(survey);
            }

            if (records) {
                records.setActive(null);
            }

            if (loadErrors.length > 0) {
                gui.alertLoadErrors(loadErrors);
            }
        })
        .finally(() => {
            _isResetting = false;
        });
}

/**
 * Loads a record from storage
 *
 * @param {Survey} survey
 * @param {string} instanceId - [description]
 * @param {=boolean?} confirmed -  [description]
 */
function _loadRecord(survey, instanceId, confirmed) {
    let texts;
    let choices;
    let loadErrors;

    if (!confirmed && form.editStatus) {
        texts = {
            msg: t('confirm.discardcurrent.msg'),
            heading: t('confirm.discardcurrent.heading'),
        };
        choices = {
            posButton: t('confirm.discardcurrent.posButton'),
        };
        gui.confirm(texts, choices).then((confirmed) => {
            if (confirmed) {
                _loadRecord(survey, instanceId, true);
            }
        });
    } else {
        records
            .get(instanceId)
            .then((record) => {
                if (!record || !record.xml) {
                    return gui.alert(t('alert.recordnotfound.msg'));
                }

                // Set the active record before initializing the form
                records.setActive(record.instanceId);

                const formEl = form.resetView();
                formCache.revokeMediaObjectUrls();
                form = new Form(
                    formEl,
                    {
                        modelStr: formData.modelStr,
                        instanceStr: record.xml,
                        external: formData.external,
                        submitted: false,
                    },
                    formOptions
                );
                loadErrors = form.init();

                form.view.html.dispatchEvent(events.FormReset());

                formCache.updateMedia(survey);

                form.recordName = record.name;

                if (loadErrors.length > 0) {
                    throw loadErrors;
                } else {
                    gui.feedback(
                        t('alert.recordloadsuccess.msg', {
                            recordName: record.name,
                        }),
                        2
                    );
                }
                $('.side-slider__toggle.close').click();
            })
            .catch((errors) => {
                console.error('load errors: ', errors);
                if (!Array.isArray(errors)) {
                    errors = [errors.message];
                }
                gui.alertLoadErrors(errors, t('alert.loaderror.editadvice'));
            });
    }
}

/**
 * Gives the record in the form a new instanceID. If it is an edit, it becomes an edit of the
 * version that has the current instanceID.
 */
function _renewInstanceId() {
    const { model, instanceID, deprecatedID } = form;

    model
        .getMetaNode('instanceID')
        .setVal(model.evaluate('concat("uuid:", uuid())', 'string'));

    if (deprecatedID) {
        model.getMetaNode('deprecatedID').setVal(instanceID);
    }
}

/**
 * Finalizes the data in the form, and creates a record of it.
 *
 * @return {Promise<Submission>}
 */
function _createSubmission() {
    form.view.html.dispatchEvent(events.BeforeSave());

    return form
        .beforeSubmit()
        .then(() => fileManager.getCurrentFiles())
        .then((files) => {
            const data = form.getDataStr({ irrelevant: false });
            const record = {
                enketoId: settings.enketoId,
                xml: data,
                files,
                instanceId: form.instanceID,
                deprecatedId: form.deprecatedID,
            };

            if (form.encryptionKey) {
                const formProps = {
                    encryptionKey: form.encryptionKey,
                    id: form.id,
                    version: form.version,
                };

                return encryptor
                    .encryptRecord(formProps, record)
                    .then((encryptedRecord) => ({
                        data,
                        record: encryptedRecord,
                    }));
            }
            return { data, record };
        });
}

/**
 * Obtains what to submit. OpenRosa servers only accept a record they already have if its XML is
 * identical, and then add the missing files. The server may have (a part of) a record of which
 * the submission failed, so:
 *
 * - If the form data did not change since, the same record is submitted again. A new one would
 *   be different, because of the end time or the encryption.
 * - If the form data did change, and the server has the record, it can only be accepted as a
 *   new record.
 *
 * @return {Promise<Submission>}
 */
function _getSubmission() {
    if (failedSubmission) {
        if (failedSubmission.data === form.getDataStr({ irrelevant: false })) {
            return Promise.resolve(failedSubmission);
        }

        if (failedSubmission.isPartlyAccepted) {
            _renewInstanceId();
        }

        failedSubmission = null;
    }

    return _createSubmission();
}

/**
 * Used to submit a form.
 * This function does not save the record in the browser storage
 * and is not used in offline-capable views.
 *
 * @param {Survey} survey
 */
function _submitRecord(survey) {
    const redirect =
        settings.type === 'single' ||
        settings.type === 'edit' ||
        settings.type === 'view';
    let beforeMsg;
    let authLink;
    let level;
    let msg = '';

    const submitMessageXPath = getSubmitMessageXPath();

    beforeMsg = redirect ? t('alert.submission.redirectmsg') : '';
    authLink = `<a href="${settings.loginUrl}" target="_blank">${t(
        'here'
    )}</a>`;

    gui.alert(
        `${beforeMsg}<div class="loader-animation-small" style="margin: 40px auto 0 auto;"/>`,
        t('alert.submission.msg'),
        'bare'
    );

    return _getSubmission()
        .then((submission) =>
            connection.uploadRecord(survey, submission.record).then(
                (result) => {
                    failedSubmission = null;

                    return result;
                },
                (error) => {
                    failedSubmission = {
                        ...submission,
                        isPartlyAccepted:
                            submission.isPartlyAccepted ||
                            error?.isPartlyAccepted,
                    };
                    throw error;
                }
            )
        )
        .then((result) => {
            result = result || {};
            level = 'success';

            if (result.failedFiles && result.failedFiles.length > 0) {
                msg = `${t('alert.submissionerror.fnfmsg', {
                    failedFiles: result.failedFiles.join(', '),
                    supportEmail: settings.supportEmail,
                })}<br/>`;
                level = 'warning';
            }

            return result;
        })
        .then((result) => {
            // this event is used in communicating back to iframe parent window
            document.dispatchEvent(events.SubmissionSuccess());

            // Only consider result message if there was a submitMessageXPath defined
            const submitMessage = submitMessageXPath ? result.message : null;

            if (
                settings.type === 'single' &&
                submitMessage &&
                submitMessage.length > 0
            ) {
                gui.displayMessageInForm(submitMessage);

                return;
            }

            if (redirect) {
                if (!settings.multipleAllowed) {
                    const now = new Date();
                    const age = 31536000;
                    const d = new Date();
                    /**
                     * Manipulate the browser history to work around potential ways to
                     * circumvent protection against multiple submissions:
                     * 1. After redirect, click Back button to load cached version.
                     */
                    history.replaceState(
                        {},
                        '',
                        `${settings.defaultReturnUrl}?taken=${now.getTime()}`
                    );
                    /**
                     * The above replaceState doesn't work in Safari and probably in
                     * some other browsers (mobile). It shows the
                     * final submission dialog when clicking Back.
                     * So we remove the form...
                     */
                    $('form.or').empty();
                    $('button#submit-form').remove();
                    d.setTime(d.getTime() + age * 1000);
                    document.cookie = `${
                        settings.enketoId
                    }=${now.getTime()};path=${
                        settings.basePath
                    }/single;max-age=${age};expires=${d.toGMTString()};Secure;SameSite=Lax`;
                }
                msg += t('alert.submissionsuccess.redirectmsg');
                gui.alert(msg, t('alert.submissionsuccess.heading'), level);
                setTimeout(() => {
                    location.href = decodeURIComponent(
                        settings.returnUrl || settings.defaultReturnUrl
                    );
                }, 1200);
            } else {
                msg = msg.length > 0 ? msg : t('alert.submissionsuccess.msg');
                gui.alert(
                    msg,
                    t('alert.submissionsuccess.heading'),
                    level
                ).then(() => {
                    _resetForm(survey);
                });
            }
        })
        .catch((result) => {
            let message;
            result = result || {};
            console.error('submission failed', result);
            if (result.status === 401) {
                message = t('alert.submissionerror.authrequiredmsg', {
                    here: authLink,
                    // switch off escaping just for this known safe value
                    interpolation: {
                        escapeValue: false,
                    },
                });
            } else {
                message = gui.getErrorResponseMsg(result);
            }
            gui.alert(message, t('alert.submissionerror.heading'));
        });
}

function _getRecordName() {
    return records
        .getCounterValue(settings.enketoId)
        .then(
            (count) =>
                form.instanceName ||
                form.recordName ||
                `${form.surveyName} - ${count}`
        );
}

/**
 *
 * @param {string} recordName - proposed name of the record
 * @param {boolean} draft - whether the record is a draft
 * @param {string} [errorMsg] - error message to show
 */
function _confirmRecordName(recordName, draft, errorMsg) {
    const texts = {
        msg: '',
        heading: draft
            ? t('formfooter.savedraft.label')
            : t('alert.submissionerror.heading'),
        errorMsg,
    };
    const choices = {
        posButton: draft
            ? t('confirm.save.posButton')
            : t('formfooter.submit.btn'),
        negButton: t('confirm.default.negButton'),
    };
    const inputs = `<label><span>${t(
        'confirm.save.name'
    )}</span><span class="or-hint active">${
        draft ? t('confirm.save.hint') : ''
    }</span><input name="record-name" type="text" value="${recordName}"required /></label>`;

    return gui.prompt(texts, choices, inputs).then((values) => {
        if (values) {
            return values['record-name'];
        }
        throw new Error('Cancelled by user');
    });
}

// Save the translations in case ever required in the future, by leaving this comment in:
// t( 'confirm.save.renamemsg', {} )

/**
 * @param {Survey} survey
 * @param {boolean} draft - whether the record is a draft
 * @param {string} [recordName] - proposed name of the record
 * @param {boolean} [confirmed] - whether the name of the record has been confirmed by the user
 */
function _saveRecord(survey, draft, recordName, confirmed) {
    const include = { irrelevant: draft };

    // triggering "before-save" event to update possible "timeEnd" meta data in form
    form.view.html.dispatchEvent(events.BeforeSave());

    // check recordName
    if (!recordName) {
        return _getRecordName().then((name) =>
            _saveRecord(survey, draft, name, false)
        );
    }

    // check whether record name is confirmed if necessary
    if (draft && !confirmed) {
        return _confirmRecordName(recordName, draft)
            .then((name) => _saveRecord(survey, draft, name, true))
            .catch(() => {
                // Ignore error
            });
    }

    return autoSavePromise
        .then(() => form.beforeSubmit())
        .then(() => fileManager.getCurrentFiles())
        .then((files) => {
            // build the record object
            const record = {
                draft,
                xml: form.getDataStr(include),
                name: recordName,
                instanceId: form.instanceID,
                deprecateId: form.deprecatedID,
                enketoId: settings.enketoId,
                files,
            };

            // encrypt the record
            if (form.encryptionKey && !draft) {
                const formProps = {
                    encryptionKey: form.encryptionKey,
                    id: form.id,
                    version: form.version,
                };

                return encryptor.encryptRecord(formProps, record);
            }
            return record;
        })
        .then((record) => {
            // Change file object for database, not sure why this was chosen.
            record.files = record.files.map((file) =>
                typeof file === 'string'
                    ? {
                          name: file,
                      }
                    : {
                          name: file.name,
                          item: file,
                      }
            );

            // Save the record, determine the save method
            const saveMethod = form.recordName ? 'update' : 'set';

            return records.save(saveMethod, record);
        })
        .then(async () => {
            await records.removeAutoSavedRecord();
            await _resetForm(survey, { isOffline: true });

            if (draft) {
                gui.alert(
                    t('alert.recordsavesuccess.draftmsg'),
                    t('alert.savedraftinfo.heading'),
                    'info',
                    5
                );

                return true;
            }

            return records.uploadQueue({ isUserTriggered: !draft });
        })
        .catch((error) => {
            console.error('save error', error);
            let errorMsg = error.message;
            if (
                !errorMsg &&
                error.target &&
                error.target.error &&
                error.target.error.name &&
                error.target.error.name.toLowerCase() === 'constrainterror'
            ) {
                return _confirmRecordName(
                    recordName,
                    draft,
                    t('confirm.save.existingerror')
                ).then((name) => _saveRecord(survey, draft, name, true));
            }
            if (!errorMsg) {
                errorMsg = t('confirm.save.unkownerror');
            }
            gui.alert(errorMsg, 'Save Error');
        });
}

/**
 * @type {Promise<void>}
 */
let autoSavePromise = Promise.resolve();

/**
 * Whether autosave is disabled for the current record: records loaded from
 * storage and encrypted forms are never auto-saved.
 *
 * @return {boolean}
 */
function _isAutoSaveDisabled() {
    return Boolean(form?.recordName || form?.encryptionKey);
}

function _autoSaveRecord() {
    // Do not auto-save a record if autosave is disabled for it, or if the
    // form is currently being reset (e.g. after a submission).
    if (_isAutoSaveDisabled() || _isResetting) {
        return autoSavePromise;
    }

    autoSavePromise = autoSavePromise
        .then(() => fileManager.getCurrentFiles())
        .then((files) => {
            // build the variable portions of the record object
            const record = {
                xml: form.getDataStr(),
                files: files.map((file) =>
                    typeof file === 'string'
                        ? {
                              name: file,
                          }
                        : {
                              name: file.name,
                              item: file,
                          }
                ),
            };

            return records.updateAutoSavedRecord(record);
        })
        .then(() => {
            console.log('autosave successful');
        })
        .catch((error) => {
            console.error('autosave error', error);
        });

    return autoSavePromise;
}

/**
 * @param {Survey} survey
 */
function _setEventHandlers(survey) {
    const $doc = $(document);

    $('button#submit-form').click(function () {
        const $button = $(this);
        $button.btnBusyState(true);
        setTimeout(() => {
            form.validate()
                .then((valid) => {
                    if (valid) {
                        if (settings.offline) {
                            return _saveRecord(survey, false);
                        }
                        return _submitRecord(survey);
                    }
                    gui.alert(t('alert.validationerror.msg'));
                })
                .catch((e) => {
                    gui.alert(e.message);
                })
                .then(() => {
                    $button.btnBusyState(false);
                });
        }, 100);

        return false;
    });

    const draftButton = document.querySelector('button#save-draft');
    if (draftButton) {
        draftButton.addEventListener('click', (event) => {
            if (!event.target.matches('.save-draft-info')) {
                const $button = $(draftButton);
                $button.btnBusyState(true);
                setTimeout(() => {
                    _saveRecord(survey, true)
                        .then(() => {
                            $button.btnBusyState(false);
                        })
                        .catch((e) => {
                            $button.btnBusyState(false);
                            throw e;
                        });
                }, 100);
            }
        });
    }

    $('button#validate-form:not(.disabled)').click(function () {
        if (typeof form !== 'undefined') {
            const $button = $(this);
            $button.btnBusyState(true);
            setTimeout(() => {
                form.validate()
                    .then((valid) => {
                        $button.btnBusyState(false);
                        if (!valid) {
                            gui.alert(t('alert.validationerror.msg'));
                        } else {
                            gui.alert(
                                t('alert.validationsuccess.msg'),
                                t('alert.validationsuccess.heading'),
                                'success'
                            );
                        }
                    })
                    .catch((e) => {
                        gui.alert(e.message);
                    })
                    .then(() => {
                        $button.btnBusyState(false);
                    });
            }, 100);
        }

        return false;
    });

    $('button#close-form:not(.disabled)').click(() => {
        const msg = t('alert.submissionsuccess.redirectmsg');
        document.dispatchEvent(events.Close());
        gui.alert(msg, t('alert.closing.heading'), 'warning');
        setTimeout(() => {
            location.href = decodeURIComponent(
                settings.returnUrl || settings.defaultReturnUrl
            );
        }, 300);

        return false;
    });

    $('.record-list__button-bar__button.upload').on('click', () => {
        records.uploadQueue({ isUserTriggered: true });
    });

    $('.record-list__button-bar__button.export').on('click', () => {
        const downloadLink =
            '<a class="vex-dialog-link" id="download-export" href="#">download</a>';

        records
            .exportToZip(form.surveyName)
            .then((zipFile) => {
                gui.alert(
                    t('alert.export.success.msg') + downloadLink,
                    t('alert.export.success.heading'),
                    'normal'
                );
                updateDownloadLinkAndClick(
                    document.querySelector('#download-export'),
                    zipFile
                );
            })
            .catch((error) => {
                let message = t('alert.export.error.msg', {
                    errors: error.message,
                    interpolation: {
                        escapeValue: false,
                    },
                });
                if (error.exportFile) {
                    message += `<p>${t(
                        'alert.export.error.filecreatedmsg'
                    )}</p>${downloadLink}`;
                }
                gui.alert(message, t('alert.export.error.heading'));
                if (error.exportFile) {
                    updateDownloadLinkAndClick(
                        document.querySelector('#download-export'),
                        error.exportFile
                    );
                }
            });
    });

    $doc.on(
        'click',
        '.record-list__records__record[data-draft="true"]',
        function () {
            _loadRecord(survey, $(this).attr('data-id'), false);
        }
    );

    $doc.on('click', '.record-list__records__record', function () {
        $(this).next('.record-list__records__msg').toggle(100);
    });

    document.addEventListener(events.ProgressUpdate().type, (event) => {
        if (
            event.target.classList.contains('or') &&
            formprogress &&
            event.detail
        ) {
            formprogress.style.width = `${event.detail}%`;
        }
    });

    if (inIframe() && settings.parentWindowOrigin) {
        document.addEventListener(
            events.SubmissionSuccess().type,
            postEventAsMessageToParentWindow
        );
        document.addEventListener(
            events.Edited().type,
            postEventAsMessageToParentWindow
        );
        document.addEventListener(
            events.Close().type,
            postEventAsMessageToParentWindow
        );
    }

    // This actually belongs in gui.js but that module doesn't have access to the form object.
    // Enketo core takes care of language switching of the form itself, i.e. all language strings in the form definition.
    // This handler does the UI around the form, as well as the UI inside the form that are part of the application.
    const formLanguages = document.querySelector('#form-languages');
    if (formLanguages) {
        formLanguages.addEventListener(events.Change().type, (event) => {
            event.preventDefault();
            console.log('ready to set UI lang', form.currentLanguage);
            localize(document.querySelector('body'), form.currentLanguage).then(
                (dir) => document.querySelector('html').setAttribute('dir', dir)
            );
        });
    }
    // This actually belongs in gui.js but that module doesn't have access to the form object.
    // This handler is also used in forms that have no translation (and thus no defined language).
    // See scenario X in https://docs.google.com/spreadsheets/d/1CigMLAQewcXi-OJJHi_JQQ-fJXOam99livM0oYrtbkk/edit#gid=1504432290
    document.addEventListener(events.AddRepeat().type, (event) => {
        localize(event.target, form.currentLanguage);
    });

    if (settings.offline) {
        document.addEventListener(
            events.XFormsValueChanged().type,
            async () => {
                await _autoSaveRecord();
            }
        );
    }
}

function updateDownloadLinkAndClick(anchor, file) {
    const objectUrl = URL.createObjectURL(file);

    anchor.textContent = file.name;
    downloadUtils.updateDownloadLink(anchor, objectUrl, file.name);
    anchor.click();
}

function setLogoutLinkVisibility() {
    const visible = document.cookie
        .split('; ')
        .some((rawCookie) => rawCookie.indexOf('__enketo_logout=') !== -1);
    $('.form-footer .logout').toggleClass('hide', !visible);
}

function getSubmitMessageXPath() {
    const xmlParser = new DOMParser();
    const xmlForm = xmlParser.parseFromString(formData.modelStr, 'text/xml');
    const dataEl = xmlForm.querySelector('model > instance > data');

    return dataEl
        ? dataEl.getAttributeNS(
              'http://kobotoolbox.org/xforms',
              'submitMessage'
          )
        : null;
}

/**
 * Determines whether the page is loaded inside an iframe
 *
 * @return { boolean } [description]
 */
function inIframe() {
    try {
        return window.self !== window.top;
    } catch (e) {
        return true;
    }
}

/**
 * Attempts to send a message to the parent window, useful if the webform is loaded inside an iframe.
 *
 * @param  {Event} event - event
 */
function postEventAsMessageToParentWindow(event) {
    if (event && event.type) {
        try {
            window.parent.postMessage(
                JSON.stringify({
                    enketoEvent: event.type,
                }),
                settings.parentWindowOrigin
            );
        } catch (error) {
            console.error(error);
        }
    }
}

/**
 * Whether reloading now would lose responses. Autosave covers most edits,
 * but it is skipped for records loaded from storage and for encrypted forms.
 *
 * @return {boolean}
 */
function hasUnrecoverableEdits() {
    return Boolean(form?.editStatus && _isAutoSaveDisabled());
}

/**
 * Resolves once any in-flight autosave has finished.
 *
 * @return {Promise<void>}
 */
function whenAutoSaved() {
    return autoSavePromise;
}

export default {
    init,
    setLogoutLinkVisibility,
    inIframe,
    postEventAsMessageToParentWindow,
    hasUnrecoverableEdits,
    whenAutoSaved,
};
