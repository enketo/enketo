const request = require('supertest');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const forge = require('node-forge');
const nock = require('nock');
const { expect } = require('chai');
const sinon = require('sinon');
const communicator = require('../../app/lib/communicator');
const mediaLib = require('../../app/lib/media');
const publicAddress = require('../../app/lib/public-address');
const config = require('../../app/models/config-model').server;
const app = require('../../config/express');

/**
 * @return {{key: string, cert: string}} a self-signed certificate for localhost, valid for a day
 */
const createLocalhostCertificate = () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    });
    const certificate = forge.pki.createCertificate();
    const subject = [{ name: 'commonName', value: 'localhost' }];

    certificate.publicKey = forge.pki.publicKeyFromPem(publicKey);
    certificate.serialNumber = '01';
    certificate.validity.notBefore = new Date(Date.now() - 60 * 1000);
    certificate.validity.notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
    certificate.setSubject(subject);
    certificate.setIssuer(subject);
    certificate.setExtensions([
        {
            name: 'subjectAltName',
            altNames: [
                { type: 2, value: 'localhost' },
                { type: 7, ip: '127.0.0.1' },
            ],
        },
    ]);
    certificate.sign(
        forge.pki.privateKeyFromPem(privateKey),
        forge.md.sha256.create()
    );

    return { key: privateKey, cert: forge.pki.certificateToPem(certificate) };
};

const testHTMLBody = 'im in.';
const portHTML = 1234;
const testHTMLURL = `http://localhost:${portHTML}/`;
const testHTMLMetaURL = `http://0.0.0.0:${portHTML}/`;
const testHTMLValidHTTPSURL =
    'https://www.w3.org/People/mimasa/test/imgformat/img/w3c_home_2.jpg';

describe('Media controller', () => {
    const enketoId = 'surveyA';
    const hostURLs = [testHTMLURL, testHTMLMetaURL, testHTMLValidHTTPSURL];

    /** @type {sinon.SinonSandbox} */
    let sandbox;

    /** @type {sinon.SinonFakeTimers} */
    let timers;

    /** @type {string} */
    let requestURL;

    /** @type {string} */
    let requestMetaURL;

    /** @type {string} */
    let requestValidHTTPSURL;

    /** @type {string[]} */
    let mediaURLs;

    /** @type {http.Server} */
    let server;

    beforeEach(async () => {
        sandbox = sinon.createSandbox();
        timers = sinon.useFakeTimers({
            toFake: ['setTimeout'],
        });

        sandbox.stub(mediaLib, 'getHostURLOptions').callsFake((req) => ({
            basePath: app.get('base path'),
            deviceId: 'fake',
            requestPath: req.url,
        }));

        const manifest = [
            {
                filename: 'request.html',
                downloadUrl: testHTMLURL,
            },
            {
                filename: 'meta.html',
                downloadUrl: testHTMLMetaURL,
            },
            {
                filename: 'https.jpg',
                downloadUrl: testHTMLValidHTTPSURL,
            },
        ];

        sandbox.stub(communicator, 'getManifest').resolves({ manifest });

        const mediaMap = await mediaLib.getMediaMap(
            enketoId,
            manifest,
            mediaLib.getHostURLOptions({
                url: `${app.get('base path')}transform/xform/${enketoId}`,
                headers: {},
            })
        );

        requestURL = mediaMap['request.html'];
        requestMetaURL = mediaMap['meta.html'];
        requestValidHTTPSURL = mediaMap['https.jpg'];

        mediaURLs = [requestURL, requestMetaURL, requestValidHTTPSURL];

        const { origin, pathname } = new URL(testHTMLValidHTTPSURL);

        nock(origin)
            .get(pathname)
            .reply(200, { hostURL: testHTMLValidHTTPSURL });

        server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(testHTMLBody);
        });

        await new Promise((resolve, reject) => {
            server.on('error', reject);
            server.listen(portHTML, () => {
                server.removeListener('error', reject);
                resolve();
            });
        });
    });

    afterEach(async () => {
        timers.runAll();
        timers.restore();

        let caught;

        try {
            await new Promise((resolve, reject) => {
                if (server == null) {
                    reject();
                }

                server.close((error) => {
                    if (error != null) {
                        reject(error);
                    } else {
                        resolve();
                    }
                });
            });
        } catch (error) {
            caught = error;
        }

        nock.cleanAll();
        sandbox.restore();

        if (caught != null) {
            throw caught;
        }
    });

    it('requests the URL in a cached media map', async () => {
        for await (const [index, mediaURL] of mediaURLs.entries()) {
            const hostURL = hostURLs[index];
            const { origin, pathname } = new URL(hostURL);

            nock(origin).get(pathname).reply(200, { hostURL });

            await request(app).get(mediaURL).expect(200, { hostURL });
        }
    });

    describe('redirects to media hosted elsewhere', () => {
        const cookie = 'kobonaut=secret';
        const credentials = { user: 'user', pass: 'secret' };

        /** @type {{key: string, cert: string}} */
        let tls;

        /** @type {http.Server} */
        let openRosaServer;

        /** @type {https.Server} */
        let remoteServer;

        // Like the internal OpenRosa URL: http, redirecting to where a file is hosted
        /** @type {string} */
        let openRosaOrigin;

        // The same server under another host name
        /** @type {string} */
        let otherHostOrigin;

        // Another host, over https
        /** @type {string} */
        let remoteOrigin;

        /** @type {Record<string, http.IncomingHttpHeaders>} */
        let receivedHeaders;

        /** @type {sinon.SinonStub} */
        let isPublicAddress;

        /**
         * @param {http.Server} target - the server to start on a free port
         * @return {Promise<number>} the port
         */
        const listen = (target) =>
            new Promise((resolve, reject) => {
                target.once('error', reject);
                target.listen(0, '127.0.0.1', () => {
                    resolve(target.address().port);
                });
            });

        /**
         * @param {string} protocol - the server's protocol
         * @return {http.RequestListener} a handler that records the headers per URL
         * and redirects or serves a file
         */
        const handler = (protocol) => (req, res) => {
            const origin = `${protocol}//${req.headers.host}`;

            receivedHeaders[`${origin}${req.url}`] = req.headers;

            const redirects = {
                '/same-host': '/file.csv',
                '/other-host': `${otherHostOrigin}/file.csv`,
                '/other-host-auth': `${otherHostOrigin}/auth.csv`,
                '/other-host-back-home': `${otherHostOrigin}/back-home`,
                '/back-home': `${openRosaOrigin}/file.csv`,
                '/remote': `${remoteOrigin}/file.csv`,
                '/insecure': `${openRosaOrigin}/file.csv`,
                '/invalid': 'http://[invalid',
                // No host for the client, which only adds the slashes to relative locations
                '/no-slashes': otherHostOrigin.replace('//', ''),
                '/loop': '/loop',
                '/empty-hostname': `http://:${new URL(otherHostOrigin).port}/file.csv`,
                '/unresolvable': 'http://enketo-test.invalid/file.csv',
            };

            if (redirects[req.url]) {
                res.writeHead(302, { location: redirects[req.url] });
            } else if (req.url === '/auth.csv' && !req.headers.authorization) {
                res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' });
            } else if (req.url === '/page.html') {
                res.writeHead(200, {
                    'Content-Type': 'text/html',
                    'Content-Security-Policy': 'script-src *',
                    'Set-Cookie': 'kobonaut=other; Path=/',
                    'WWW-Authenticate': 'Basic realm="x"',
                    ETag: '"page"',
                });
                res.write('<script>alert(1)</script>');
            } else if (req.url.startsWith('/typed?')) {
                // Serves the content type given in the query
                res.writeHead(200, {
                    'Content-Type': decodeURIComponent(req.url.split('?')[1]),
                });
                res.write('typed');
            } else if (
                req.url === '/auth-with-location.csv' &&
                !req.headers.authorization
            ) {
                res.writeHead(401, {
                    'WWW-Authenticate': 'Basic realm="x"',
                    location: `${otherHostOrigin}/file.csv`,
                });
            } else {
                res.writeHead(200, { 'Content-Type': 'text/csv' });
                res.write(`${origin} csv`);
            }
            res.end();
        };

        before(() => {
            tls = createLocalhostCertificate();
        });

        beforeEach(async () => {
            receivedHeaders = {};

            // Following a redirect clears the client's timeout, which a real clearTimeout
            // can't do for a fake setTimeout: the timeout would then fire in afterEach
            timers.restore();
            timers = sinon.useFakeTimers({
                toFake: ['setTimeout', 'clearTimeout'],
            });

            // Test servers are on 127.0.0.1
            isPublicAddress = sandbox
                .stub(publicAddress, 'isPublicAddress')
                .returns(true);

            mediaLib.getHostURLOptions.callsFake((req) => ({
                auth: { ...credentials },
                basePath: app.get('base path'),
                cookie,
                requestPath: req.url,
            }));

            // Trusts the test server's self-signed certificate
            const { getUpdatedRequestOptions } = communicator;

            sandbox
                .stub(communicator, 'getUpdatedRequestOptions')
                .callsFake((options) => ({
                    ...getUpdatedRequestOptions(options),
                    ca: tls.cert,
                }));

            openRosaServer = http.createServer(handler('http:'));
            remoteServer = https.createServer(tls, handler('https:'));

            const [openRosaPort, remotePort] = await Promise.all([
                listen(openRosaServer),
                listen(remoteServer),
            ]);

            openRosaOrigin = `http://localhost:${openRosaPort}`;
            otherHostOrigin = `http://127.0.0.1:${openRosaPort}`;
            remoteOrigin = `https://localhost:${remotePort}`;
        });

        afterEach(async () => {
            await Promise.all(
                [openRosaServer, remoteServer].map(
                    (target) =>
                        new Promise((resolve) => {
                            target.close(resolve);
                        })
                )
            );
        });

        const getMedia = (hostURL) => {
            sandbox.stub(mediaLib, 'getHostURL').resolves(hostURL);

            return request(app).get(requestURL);
        };

        it('follows a redirect from http to https', async () => {
            await getMedia(`${openRosaOrigin}/remote`).expect(
                200,
                `${remoteOrigin} csv`
            );
        });

        it('sends the cookies to the OpenRosa server, but not to another host', async () => {
            await getMedia(`${openRosaOrigin}/other-host`).expect(
                200,
                `${otherHostOrigin} csv`
            );

            expect(
                receivedHeaders[`${openRosaOrigin}/other-host`].cookie
            ).to.equal(cookie);
            expect(
                receivedHeaders[`${otherHostOrigin}/file.csv`]
            ).to.not.have.property('cookie');
        });

        it('does not send the credentials to another host that asks for them', async () => {
            await getMedia(`${openRosaOrigin}/other-host-auth`).expect(401);

            expect(
                receivedHeaders[`${otherHostOrigin}/auth.csv`]
            ).to.not.have.property('authorization');
        });

        it('does not tell another host which URL it was redirected from', async () => {
            await getMedia(`${openRosaOrigin}/remote`).expect(200);

            expect(
                receivedHeaders[`${remoteOrigin}/file.csv`]
            ).to.not.have.property('referer');
        });

        it('keeps the cookies on a redirect to the same host', async () => {
            await getMedia(`${openRosaOrigin}/same-host`).expect(
                200,
                `${openRosaOrigin} csv`
            );

            expect(
                receivedHeaders[`${openRosaOrigin}/file.csv`].cookie
            ).to.equal(cookie);
        });

        it('does not follow a redirect from https to http', async () => {
            await getMedia(`${remoteOrigin}/insecure`)
                .expect(502)
                .expect((response) => {
                    expect(response.headers).to.not.have.property('location');
                });

            expect(receivedHeaders).to.not.have.property(
                `${openRosaOrigin}/file.csv`
            );
        });

        it('does not follow a redirect to an invalid URL', async () => {
            await getMedia(`${openRosaOrigin}/invalid`).expect(502);
        });

        it('does not follow a redirect to a URL the client finds no host in', async () => {
            await getMedia(`${openRosaOrigin}/no-slashes`).expect(502);
        });

        it('answers once when there are too many redirects', async () => {
            // Only the error handler sets a status for this request
            const setStatus = sandbox.spy(app.response, 'status');

            await getMedia(`${openRosaOrigin}/loop`).expect(500);

            expect(setStatus.args).to.deep.equal([[500]]);
        });

        it('authenticates to the OpenRosa server even if its 401 has a location', async () => {
            await getMedia(`${openRosaOrigin}/auth-with-location.csv`).expect(
                200,
                `${openRosaOrigin} csv`
            );

            expect(
                receivedHeaders[`${openRosaOrigin}/auth-with-location.csv`]
                    .authorization
            ).to.equal(
                `Basic ${Buffer.from('user:secret').toString('base64')}`
            );
            expect(receivedHeaders).to.not.have.property(
                `${otherHostOrigin}/file.csv`
            );
        });

        it('handles redirects in the print view too', async () => {
            sandbox
                .stub(mediaLib, 'getHostURL')
                .callsFake(async (options) =>
                    options.requestPath.endsWith('insecure')
                        ? `${remoteOrigin}/insecure`
                        : `${openRosaOrigin}/remote`
                );
            const printReferer = 'https://enketo.example.org/x/abc?print=true';

            await request(app)
                .get(requestURL)
                .set('referer', printReferer)
                .expect(200, `${remoteOrigin} csv`);
            await request(app)
                .get(`${requestURL}?insecure`)
                .set('referer', printReferer)
                .expect(502);
        });

        it("passes on only the media's own headers", async () => {
            const response = await getMedia(`${remoteOrigin}/page.html`).expect(
                200
            );

            expect(response.headers['content-type']).to.equal('text/html');
            expect(response.headers.etag).to.equal('"page"');
            expect(response.headers).to.not.have.property('set-cookie');
            expect(response.headers).to.not.have.property('www-authenticate');
            expect(response.headers['x-content-type-options']).to.equal(
                'nosniff'
            );
        });

        [
            'text/html',
            'text/csv',
            'image/svg+xml',
            'text/plain, text/html',
            'application/pdf, text/html',
        ].forEach((contentType) => {
            it(`sandboxes media served as ${contentType}`, async () => {
                const response = await getMedia(
                    `${remoteOrigin}/typed?${encodeURIComponent(contentType)}`
                ).expect(200);

                expect(response.headers['content-security-policy']).to.match(
                    /^sandbox; default-src 'none'/
                );
            });
        });

        it('sandboxes media without a content type', async () => {
            const response = await getMedia(`${remoteOrigin}/typed?`).expect(
                200
            );

            expect(response.headers['content-security-policy']).to.match(
                /^sandbox; default-src 'none'/
            );
        });

        ['application/pdf', 'application/pdf; charset=binary'].forEach(
            (contentType) => {
                it(`does not sandbox a PDF served as ${contentType}`, async () => {
                    const response = await getMedia(
                        `${remoteOrigin}/typed?${encodeURIComponent(contentType)}`
                    ).expect(200);

                    expect(response.headers['x-content-type-options']).to.equal(
                        'nosniff'
                    );
                    expect(
                        response.headers['content-security-policy'] ?? ''
                    ).to.not.match(/sandbox/);
                });
            }
        );

        describe('to internal addresses', () => {
            beforeEach(() => {
                isPublicAddress.callThrough();
            });

            it('still follows a redirect on the OpenRosa server', async () => {
                await getMedia(`${openRosaOrigin}/same-host`).expect(
                    200,
                    `${openRosaOrigin} csv`
                );
            });

            it('does not follow a redirect to an internal IP address', async () => {
                await getMedia(`${openRosaOrigin}/other-host`).expect(
                    502,
                    /Media redirect not allowed/
                );

                expect(receivedHeaders).to.not.have.property(
                    `${otherHostOrigin}/file.csv`
                );
            });

            it('follows a redirect to another port or protocol of the same host name', async () => {
                await getMedia(`${openRosaOrigin}/remote`).expect(
                    200,
                    `${remoteOrigin} csv`
                );
            });

            it('does not connect to a host name that resolves to an internal address', async () => {
                // From 127.0.0.1 to localhost
                await getMedia(`${otherHostOrigin}/remote`).expect(
                    502,
                    /Media redirect not allowed/
                );

                expect(receivedHeaders).to.not.have.property(
                    `${remoteOrigin}/file.csv`
                );
            });

            it('follows a redirect to the host of the linked form and data server', async () => {
                sandbox
                    .stub(config['linked form and data server'], 'server url')
                    .value('localhost');

                await getMedia(`${otherHostOrigin}/remote`).expect(
                    200,
                    `${remoteOrigin} csv`
                );
            });

            it('does not follow a redirect to an internal address in the print view', async () => {
                sandbox
                    .stub(mediaLib, 'getHostURL')
                    .resolves(`${otherHostOrigin}/remote`);

                await request(app)
                    .get(requestURL)
                    .set(
                        'referer',
                        'https://enketo.example.org/x/abc?print=true'
                    )
                    .expect(502);

                expect(receivedHeaders).to.not.have.property(
                    `${remoteOrigin}/file.csv`
                );
            });

            it('keeps checking the addresses of later redirects', async () => {
                isPublicAddress.callsFake(
                    (address) =>
                        address === '127.0.0.1' &&
                        receivedHeaders[`${otherHostOrigin}/back-home`] == null
                );

                await getMedia(`${openRosaOrigin}/other-host-back-home`).expect(
                    502
                );

                expect(receivedHeaders).to.have.property(
                    `${otherHostOrigin}/back-home`
                );
                expect(receivedHeaders).to.not.have.property(
                    `${openRosaOrigin}/file.csv`
                );
            });

            it('follows a redirect to an internal address listed in trusted private media hosts', async () => {
                sandbox
                    .stub(config, 'trusted private media hosts')
                    .value(['127.0.0.1']);

                await getMedia(`${openRosaOrigin}/other-host`).expect(
                    200,
                    `${otherHostOrigin} csv`
                );
            });

            it('follows a redirect to a host name listed in trusted private media hosts', async () => {
                sandbox
                    .stub(config, 'trusted private media hosts')
                    .value(['localhost']);

                await getMedia(`${otherHostOrigin}/remote`).expect(
                    200,
                    `${remoteOrigin} csv`
                );
            });

            it('accepts trusted private media hosts set to a single string', async () => {
                sandbox
                    .stub(config, 'trusted private media hosts')
                    .value('127.0.0.1');

                await getMedia(`${openRosaOrigin}/other-host`).expect(
                    200,
                    `${otherHostOrigin} csv`
                );
            });

            describe('through a proxy', () => {
                /** @type {http.Server} */
                let proxy;

                /** @type {string[]} */
                let proxiedURLs;

                beforeEach(async () => {
                    proxiedURLs = [];

                    // A forward proxy for http URLs
                    proxy = http.createServer((req, res) => {
                        proxiedURLs.push(req.url);

                        const forward = http.request(
                            req.url,
                            { method: req.method, headers: req.headers },
                            (response) => {
                                res.writeHead(
                                    response.statusCode,
                                    response.headers
                                );
                                response.pipe(res);
                            }
                        );

                        forward.on('error', () => {
                            res.writeHead(502).end();
                        });
                        req.pipe(forward);
                    });

                    const proxyPort = await listen(proxy);

                    communicator.getUpdatedRequestOptions.restore();
                    const { getUpdatedRequestOptions } = communicator;

                    sandbox
                        .stub(communicator, 'getUpdatedRequestOptions')
                        .callsFake((options) => ({
                            ...getUpdatedRequestOptions(options),
                            proxy: `http://127.0.0.1:${proxyPort}`,
                        }));
                });

                afterEach(async () => {
                    await new Promise((resolve) => {
                        proxy.close(resolve);
                    });
                });

                it('checks the address of the target, not of the proxy', async () => {
                    // From 127.0.0.1 to localhost
                    await getMedia(`${otherHostOrigin}/back-home`).expect(502);

                    expect(proxiedURLs).to.deep.equal([
                        `${otherHostOrigin}/back-home`,
                    ]);
                });

                it('follows a redirect to a public address through the proxy', async () => {
                    isPublicAddress.callsFake(() => true);

                    await getMedia(`${otherHostOrigin}/back-home`).expect(
                        200,
                        `${openRosaOrigin} csv`
                    );

                    expect(proxiedURLs).to.deep.equal([
                        `${otherHostOrigin}/back-home`,
                        `${openRosaOrigin}/file.csv`,
                    ]);
                });

                it('does not follow a redirect without a host name', async () => {
                    await getMedia(`${otherHostOrigin}/empty-hostname`).expect(
                        502
                    );

                    expect(proxiedURLs).to.deep.equal([
                        `${otherHostOrigin}/empty-hostname`,
                    ]);
                });

                it('follows a redirect to a trusted host name through the proxy', async () => {
                    sandbox
                        .stub(config, 'trusted private media hosts')
                        .value(['localhost']);

                    await getMedia(`${otherHostOrigin}/back-home`).expect(
                        200,
                        `${openRosaOrigin} csv`
                    );
                });

                it('leaves a host name it cannot resolve to the proxy', async () => {
                    await getMedia(`${otherHostOrigin}/unresolvable`);

                    expect(proxiedURLs).to.deep.equal([
                        `${otherHostOrigin}/unresolvable`,
                        'http://enketo-test.invalid/file.csv',
                    ]);
                });
            });

            it('does not reuse an open connection to an internal host after leaving the OpenRosa server', async () => {
                // Uses Node's global keep-alive agent
                communicator.getUpdatedRequestOptions.restore();

                // Leaves an idle connection to the OpenRosa server
                await new Promise((resolve, reject) => {
                    http.get(`${openRosaOrigin}/warm-up`, (response) => {
                        response.resume();
                        response.on('end', resolve);
                    }).on('error', reject);
                });

                isPublicAddress.callsFake(
                    (address) =>
                        address === '127.0.0.1' &&
                        receivedHeaders[`${otherHostOrigin}/back-home`] == null
                );

                await getMedia(`${openRosaOrigin}/other-host-back-home`).expect(
                    502
                );

                expect(receivedHeaders).to.not.have.property(
                    `${openRosaOrigin}/file.csv`
                );
            });
        });
    });
});
