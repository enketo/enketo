// safer to ensure this here (in addition to grunt:env:test)
process.env.NODE_ENV = 'test';

const request = require('supertest');
const { expect } = require('chai');
const config = require('../../app/models/config-model').server;

config['base path'] = '';

const app = require('../../config/express');

describe('Survey Controller', () => {
    describe('meta data: ', () => {
        const endpoints = [
            '/x/abcd',
            '/abcd',
            '/preview',
            '/preview/abcd',
            '/edit/abcd?instance_id=a',
        ];

        endpoints.forEach((endpoint) => {
            it(`endpoint ${endpoint} adds a __enketo_meta_deviceid cookie when absent`, (done) => {
                app.set('offline enabled', true);
                request(app)
                    .get(endpoint)
                    .expect(200)
                    .expect('set-cookie', /__enketo_meta_deviceid/)
                    .end(done);
            });
        });
    });

    describe('CSP compatibility: ', () => {
        // Any `<script>` without `src`, except non-executable JSON blocks
        const INLINE_SCRIPT =
            /<script(?![^>]*\ssrc=)(?![^>]*type="application\/json")[^>]*>/;
        const INLINE_HANDLER = /<[^>]+\son[a-z]+=/i;
        const endpoints = ['/x/abcd', '/preview', '/x/', '/abc/::abcd'];

        endpoints.forEach((endpoint) => {
            it(`endpoint ${endpoint} renders no inline scripts`, async () => {
                app.set('offline enabled', true);
                const { text } = await request(app).get(endpoint).expect(200);

                expect(text).not.to.match(INLINE_SCRIPT);
                expect(text).not.to.match(INLINE_HANDLER);
            });
        });

        it('renders client config as escaped JSON', async () => {
            const { text } = await request(app).get('/preview').expect(200);
            const [, json] = text.match(
                /<script id="client-config" type="application\/json">(.*?)<\/script>/
            );

            expect(json).not.to.include('<');
            expect(JSON.parse(json)).to.have.property('basePath');
        });
    });
});
