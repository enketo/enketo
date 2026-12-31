const { expect } = require('chai');
const googleRequest = require('@cypress/request');
const request = require('supertest');
const sinon = require('sinon');
const app = require('../../config/express');
const { ResponseError } = require('../../app/lib/custom-error');
const routerUtils = require('../../app/lib/router-utils');
const utils = require('../../app/lib/utils');
const config = require('../../app/models/config-model').server;
const surveyModel = require('../../app/models/survey-model');

describe('Geocode Controller', () => {
    const enketoId = 'abcd1234';
    const key = 'secret-key';
    const found = {
        status: 'OK',
        results: [{ geometry: { location: { lat: 1.5, lng: -2.5 } } }],
    };

    /** @type {sinon.SinonSandbox} */
    let sandbox;

    /** @type {sinon.SinonStub} */
    let getFromGoogle;

    /** @type {sinon.SinonStub} */
    let logError;

    const respond = (body) => {
        getFromGoogle.callsFake((options, callback) => {
            callback(null, { statusCode: 200, body }, body);
        });
    };

    const search = (id = enketoId, body = { address: 'Main St 1' }) =>
        request(app)
            .post(`${app.get('base path')}/geocode/${id}`)
            .set('Accept-Language', 'pt')
            .send(body);

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        sandbox.stub(config.google, 'api key').value(key);
        sandbox.stub(surveyModel, 'get').callsFake(async (id) => {
            if (id !== enketoId) {
                throw new ResponseError(404, 'Not found');
            }

            return { enketoId: id };
        });
        logError = sandbox.stub(console, 'error');
        getFromGoogle = sandbox.stub(googleRequest, 'get');
        respond(found);
    });

    afterEach(() => {
        sandbox.restore();
    });

    it('returns only the location of the address', async () => {
        const { body } = await search().expect(200);

        expect(body).to.deep.equal({ location: { lat: 1.5, lng: -2.5 } });

        const [options] = getFromGoogle.firstCall.args;

        expect(options.qs).to.deep.equal({ address: 'Main St 1', key });
        expect(options.headers).to.deep.equal({ 'Accept-Language': 'pt' });
    });

    [
        ['single', routerUtils.idEncryptionKeys.singleOnce],
        ['view', routerUtils.idEncryptionKeys.view],
    ].forEach(([type, encryptionKey]) => {
        it(`accepts the encrypted ID of a ${type} form`, async () => {
            const id = utils.insecureAes192Encrypt(enketoId, encryptionKey);

            await search(id).expect(200);
        });
    });

    it('returns no location if the address is not found', async () => {
        respond({ status: 'ZERO_RESULTS', results: [] });

        const { body } = await search().expect(200);

        expect(body).to.deep.equal({ location: null });
    });

    it('does not reveal why Google refused the request', async () => {
        respond({ status: 'REQUEST_DENIED', error_message: 'Bad key' });

        const { text } = await search().expect(502);

        expect(text).not.to.contain('Bad key');
        expect(logError).to.have.been.calledWithMatch('REQUEST_DENIED');
    });

    it('does not reveal the key if the request fails', async () => {
        getFromGoogle.callsFake((options, callback) => {
            callback(Object.assign(new Error(key), { code: 'ETIMEDOUT' }));
        });

        const { text } = await search().expect(502);

        expect(text).not.to.contain(key);
        expect(logError).not.to.have.been.calledWithMatch(key);
    });

    describe('does not send a request to Google', () => {
        afterEach(() => {
            expect(getFromGoogle).not.to.have.been.called;
        });

        it('for a form that does not exist', () => search('efgh').expect(404));

        it('without a form', () =>
            request(app)
                .post(`${app.get('base path')}/geocode`)
                .send({ address: 'Main St 1' })
                .expect(404));

        it('without a key', async () => {
            config.google['api key'] = '';

            await search().expect(404);
        });

        [{}, { address: ' ' }, { address: ['a'] }, { address: 'a'.repeat(501) }]
            .map((body) => [body, JSON.stringify(body).slice(0, 30)])
            .forEach(([body, description]) => {
                it(`for an invalid address: ${description}`, () =>
                    search(enketoId, body).expect(400));
            });
    });
});
