/**
 * @module controller-webform.spec.js
 * @description Tests for submitting a record in views that are not offline-capable.
 */

import connection from '../../public/js/src/module/connection';
import controller from '../../public/js/src/module/controller-webform';
import gui from '../../public/js/src/module/gui';
import settings from '../../public/js/src/module/settings';

/**
 * @typedef SinonSandbox { import('sinon').SinonSandbox }
 */

/**
 * @typedef Upload
 * @property {string} xml
 * @property {string} instanceId - the value of the instance ID header
 * @property {string} deprecatedId - the value of the deprecated ID header
 * @property {string[]} files - file names
 */

const ENCRYPTION_KEY =
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA5s9p+VdyX1ikG8nnoXLCC9hKfivAp/e1sHr3O15UQ+a8CjR/QV29+cO8zjS/KKgXZiOWvX+gDs2+5k9Kn4eQm5KhoZVw5Xla2PZtJESAd7dM9O5QrqVJ5Ukrq+kG/uV0nf6X8dxyIluNeCK1jE55J5trQMWT2SjDcj+OVoTdNGJ1H6FL+Horz2UqkIObW5/elItYF8zUZcO1meCtGwaPHxAxlvODe8JdKs3eMiIo9eTT4WbH1X+7nJ21E/FBd8EmnK/91UGOx2AayNxM0RN7pAcj47a434LzeM+XCnBztd+mtt1PSflF2CFE116ikEgLcXCj4aklfoON9TwDIQSp0wIDAQAB';

const FORM = /* html */ `
    <form autocomplete="off" novalidate="novalidate" class="or clearfix" dir="ltr" data-form-id="photos">
        <section class="form-logo"></section>
        <h3 dir="auto" id="form-title">photos</h3>
        <label class="question non-select"><span lang="" class="question-label active">Name</span><input type="text" name="/data/name" data-type-xml="string"><span class="custom-error-msg active"></span></label>
        <label class="question non-select"><span lang="" class="question-label active">Photo 1</span><input type="file" name="/data/photo1" data-type-xml="binary" accept="image/*"><span class="custom-error-msg active"></span></label>
        <label class="question non-select"><span lang="" class="question-label active">Photo 2</span><input type="file" name="/data/photo2" data-type-xml="binary" accept="image/*"><span class="custom-error-msg active"></span></label>
        <fieldset id="or-preload-items" style="display:none;">
            <label class="calculation non-select"><input type="hidden" name="/data/end" data-preload="timestamp" data-preload-params="end" data-type-xml="dateTime"></label>
            <label class="calculation non-select"><input type="hidden" name="/data/meta/instanceID" data-preload="uid" data-type-xml="string"></label>
        </fieldset>
    </form>
`;

const MODEL = /* xml */ `
    <model>
        <instance>
            <data id="photos">
                <name/>
                <photo1/>
                <photo2/>
                <end/>
                <meta>
                    <instanceID/>
                </meta>
            </data>
        </instance>
    </model>
`;

/**
 * @param {() => boolean} condition
 */
const waitUntil = async (condition) => {
    while (!condition()) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => {
            setTimeout(resolve, 10);
        });
    }
};

/**
 * @param {string} xml
 * @param {string} nodeName
 */
const getValue = (xml, nodeName) =>
    new DOMParser()
        .parseFromString(xml, 'text/xml')
        .getElementsByTagName(nodeName)[0]?.textContent;

describe('Submitting a record in an online-only view', () => {
    /** @type {SinonSandbox} */
    let sandbox;

    /** @type {HTMLElement} */
    let container;

    /** @type {import('enketo-core').Form} */
    let form;

    /** @type {Upload[]} */
    let uploads;

    /** @type {Array<number | Error>} */
    let responses;

    /** @type {import('sinon').SinonStub} */
    let uploadRecord;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        sandbox.stub(settings, 'enketoId').value('surveyA');
        sandbox.stub(settings, 'offline').value(false);
        sandbox.stub(settings, 'type').value('other');
        // Small enough for one photo per batch
        sandbox.stub(settings, 'maxSize').value(1500);
        // The form is reset when the alert is closed
        sandbox.stub(gui, 'alert').returns(new Promise(() => {}));
        uploadRecord = sandbox.spy(connection, 'uploadRecord');

        uploads = [];
        responses = [];

        sandbox
            .stub(window, 'fetch')
            .callsFake(async (url, { headers, body }) => {
                uploads.push({
                    xml: await body.get('xml_submission_file').text(),
                    instanceId: headers['X-OpenRosa-Instance-Id'],
                    deprecatedId: headers['X-OpenRosa-Deprecated-Id'],
                    files: [...body.keys()].filter(
                        (key) => key !== 'xml_submission_file'
                    ),
                });

                const response = responses.shift() ?? 201;

                if (response instanceof Error) {
                    throw response;
                }

                return { status: response, text: async () => '' };
            });

        container = document.createElement('div');
        container.innerHTML = `${FORM}<button id="submit-form">Submit</button>`;
        document.body.append(container);
    });

    afterEach(() => {
        container.remove();
        sandbox.restore();
    });

    const init = async (data = {}) => {
        form = await controller.init(container.querySelector('form.or'), {
            modelStr: MODEL,
            external: [],
            survey: { enketoId: 'surveyA' },
            ...data,
        });
    };

    const enterName = (name) => {
        const input = container.querySelector('[name="/data/name"]');
        input.value = name;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const addPhotos = async () => {
        ['photo1', 'photo2'].forEach((name) => {
            const input = container.querySelector(`[name="/data/${name}"]`);
            const { items, files } = new DataTransfer();
            items.add(
                new File(['x'.repeat(1000)], `${name}.jpg`, {
                    type: 'image/jpeg',
                })
            );
            input.files = files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });

        await waitUntil(() => {
            const xml = form.getDataStr();

            return getValue(xml, 'photo1') && getValue(xml, 'photo2');
        });
    };

    /**
     * @return {Promise<Upload[]>} the uploads of this submission
     */
    const submit = async () => {
        const button = container.querySelector('#submit-form');
        const { callCount } = uploadRecord;
        uploads = [];
        button.click();
        await waitUntil(
            () => uploadRecord.callCount > callCount && !button.disabled
        );

        return uploads;
    };

    it('submits the same record again if only a part of it was accepted', async () => {
        await init();
        enterName('Ada');
        await addPhotos();

        responses = [201, new TypeError('Failed to fetch')];
        const [accepted, failed] = await submit();
        const retried = await submit();

        expect(retried.map(({ xml }) => xml)).to.deep.equal([
            accepted.xml,
            accepted.xml,
        ]);
        expect(retried.map(({ files }) => files)).to.deep.equal([
            accepted.files,
            failed.files,
        ]);
        expect(getValue(accepted.xml, 'end')).to.not.equal('');
    });

    it('submits the same record again if it is unknown whether it was accepted', async () => {
        await init();
        enterName('Ada');

        responses = [new TypeError('Failed to fetch')];
        const [first] = await submit();
        const [second] = await submit();

        expect(second.xml).to.equal(first.xml);
    });

    it('submits the same encrypted record again', async () => {
        container.querySelector('form.or').dataset.base64rsapublickey =
            ENCRYPTION_KEY;
        await init();
        enterName('Ada');

        responses = [new TypeError('Failed to fetch')];
        const [first] = await submit();
        const [second] = await submit();

        expect(getValue(first.xml, 'base64EncryptedKey')).to.not.equal(
            undefined
        );
        expect(second.xml).to.equal(first.xml);
    });

    it('submits changes in a record that was not accepted with the same instanceID', async () => {
        await init();
        enterName('Ada');

        responses = [500];
        const [first] = await submit();
        enterName('Grace');
        const [second] = await submit();

        expect(getValue(second.xml, 'name')).to.equal('Grace');
        expect(second.instanceId).to.equal(first.instanceId);
        expect(getValue(second.xml, 'end')).to.not.equal(
            getValue(first.xml, 'end')
        );
    });

    it('submits a new record if the form was changed after a part was accepted', async () => {
        await init();
        enterName('Ada');
        await addPhotos();

        responses = [201, new TypeError('Failed to fetch')];
        const [accepted] = await submit();
        // Nothing is accepted this time, but the server still has the first part
        responses = [new TypeError('Failed to fetch')];
        await submit();
        enterName('Grace');
        const changed = await submit();

        expect(changed.length).to.equal(2);
        changed.forEach(({ xml, instanceId, deprecatedId }) => {
            expect(getValue(xml, 'name')).to.equal('Grace');
            expect(instanceId).to.match(/^uuid:/);
            expect(instanceId).to.not.equal(accepted.instanceId);
            expect(getValue(xml, 'instanceID')).to.equal(instanceId);
            expect(deprecatedId).to.equal('');
        });
    });

    it('submits an edit of the accepted version if an edit was changed after a part was accepted', async () => {
        await init({
            instanceStr:
                '<data id="photos"><name>Ada</name><photo1/><photo2/><end/><meta><instanceID>uuid:original</instanceID></meta></data>',
            isEditing: true,
        });
        await addPhotos();

        responses = [201, new TypeError('Failed to fetch')];
        const [accepted] = await submit();
        enterName('Grace');
        const [changed] = await submit();

        expect(accepted.deprecatedId).to.equal('uuid:original');
        expect(changed.deprecatedId).to.equal(accepted.instanceId);
        expect(getValue(changed.xml, 'deprecatedID')).to.equal(
            accepted.instanceId
        );
        expect(changed.instanceId).to.not.equal(accepted.instanceId);
        expect(getValue(changed.xml, 'instanceID')).to.equal(
            changed.instanceId
        );
    });
});
