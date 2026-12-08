/**
 * @module exporter.spec.js
 * @description Tests the zip export of locally-saved records
 */

import JSZip from 'jszip';
import exporter from '../../public/js/src/module/exporter';
import store from '../../public/js/src/module/store';

describe('Exporter', () => {
    const enketoId = 'surveyA';

    /** @type {sinon.SinonFakeTimers} */
    let timers;

    beforeEach((done) => {
        // Fake only `Date`; JSZip needs real timers to finish.
        timers = sinon.useFakeTimers({
            now: new Date(2025, 1, 15, 22, 8, 12),
            toFake: ['Date'],
        });

        store.init().then(() => done(), done);
    });

    afterEach((done) => {
        timers.restore();
        store.record.removeAll().then(() => done(), done);
    });

    // See https://github.com/enketo/enketo/issues/1388
    it('exports records created in the same second to separate folders', async () => {
        await store.record.set({
            instanceId: 'uuid:draft',
            enketoId,
            name: 'draft',
            xml: '<data><a>draft value</a></data>',
            draft: true,
        });
        // Same second, but exported after the draft (sorted by `updated`).
        timers.tick(500);
        await store.record.set({
            instanceId: `__autoSave_${enketoId}`,
            enketoId,
            name: 'autosave',
            xml: '<data><a/></data>',
            draft: true,
        });

        const zip = await JSZip.loadAsync(
            await exporter.recordsToZip(enketoId, 'Form')
        );
        const meta = JSON.parse(await zip.file('meta.json').async('string'));
        const folders = meta.map(({ folder }) => folder);
        const xmls = await Promise.all(
            folders.map((folder) =>
                zip.file(`${folder}/submission.xml`).async('string')
            )
        );

        expect(folders).to.deep.equal([
            'Form_2025-02-15_22-08-12',
            'Form_2025-02-15_22-08-12_2',
        ]);
        expect(xmls[0]).to.contain('<a>draft value</a>');
        expect(xmls[1]).to.contain('<a/>');
    });
});
