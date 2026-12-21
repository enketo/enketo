/**
 * @module media-controller
 */

const net = require('net');
const url = require('url');
const communicator = require('../lib/communicator');
const publicAddress = require('../lib/public-address');
const request = require('@cypress/request');
const express = require('express');

const router = express.Router();
const debug = require('debug')('enketo:media-controller');
const { ResponseError } = require('../lib/custom-error');
const mediaLib = require('../lib/media');

// The only headers of a media response passed on to the browser
const MEDIA_HEADERS = [
    'accept-ranges',
    'cache-control',
    'content-disposition',
    'content-encoding',
    'content-length',
    'content-range',
    'content-language',
    'content-type',
    'etag',
    'expires',
    'last-modified',
    'vary',
];
// Every media document is sandboxed but PDFs, as a sandbox breaks Chrome's PDF viewer. Only an
// exact type counts: browsers read e.g. `text/plain, text/html` as HTML.
const UNSANDBOXED_CONTENT_TYPE = /^\s*application\/pdf\s*(;[^,]*)?$/i;
const MEDIA_CSP =
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

module.exports = (app) => {
    app.use(`${app.get('base path')}/media`, router);
};

router.get('/get/*', getMedia);

function _isPrintView(req) {
    const refererQuery =
        req.headers && req.headers.referer
            ? url.parse(req.headers.referer).query
            : null;

    return !!(refererQuery && refererQuery.includes('print=true'));
}

/**
 * @param {module:api-controller~ExpressRequest} req - HTTP request
 * @param {module:api-controller~ExpressResponse} res - HTTP response
 * @param {Function} next - Express callback
 */
async function getMedia(req, res, next) {
    try {
        const hostURLOptions = await mediaLib.getHostURLOptions(req);
        const hostURL = await mediaLib.getHostURL(hostURLOptions);

        if (hostURL == null) {
            throw new ResponseError(404, 'Not found');
        }

        const { auth, cookie } = hostURLOptions;

        // TODO: while beginning to work on consolidating media logic,
        // it was also discovered that partial content is not handled
        // correctly when content is streamed through a proxy with
        // incomplete configuration. Discovered during dev with the
        // default ODK Central configuration.
        //
        // For example, this presents as being unable to seek <audio>
        // in Chrome.
        const options = communicator.getUpdatedRequestOptions({
            url: hostURL,
            auth,
            headers: {
                cookie,
            },
        });

        // due to a bug in request/request using options.method with Digest Auth we won't pass method as an option
        delete options.method;

        // Lets redirects switch protocol (e.g. internal http URL to remote https media)
        options.allowInsecureRedirect = true;
        options.followRedirect = _getMediaRedirectFollower(
            url.parse(hostURL).hostname
        );
        options.removeRefererHeader = true;

        if (_isPrintView(req)) {
            const headRequest = request.head(options, (error, response) => {
                if (error) {
                    _handleMediaRequestError(error, next);
                } else if (_isRedirect(response)) {
                    next(_getRefusedRedirectError());
                } else {
                    const contentType = response.headers['content-type'] ?? '';
                    if (
                        contentType.startsWith('audio') ||
                        contentType.startsWith('video')
                    ) {
                        // Empty response, because audio and video is not helpful in print views.
                        res.status(204).end();
                    } else {
                        _pipeMedia(options, req, res, next);
                    }
                }
            });

            _keepCredentialsOnOpenRosaServer(headRequest);
        } else {
            _pipeMedia(options, req, res, next);
        }
    } catch (error) {
        next(error);
    }
}

// Media requests whose redirects have left the host of the media URL
/** @type {WeakSet<import('@cypress/request').Request>} */
const requestsThatLeftTheHost = new WeakSet();

/**
 * @param {string} openRosaHostname - the host name of the media URL (the OpenRosa server)
 * @return {(this: import('@cypress/request').Request, response: import('http').IncomingMessage) => boolean | Promise<boolean>}
 * the `followRedirect` option for a media request
 */
function _getMediaRedirectFollower(openRosaHostname) {
    /**
     * Called (with the request as `this`) before following a redirect. Refuses https to http
     * and URLs without a host. The location is resolved and parsed like the client does
     * (`lib/redirect.js`), so the check applies to the URL it would request.
     *
     * The OpenRosa server is often on an internal address, but once a redirect leaves its
     * host the media must be on a public (or trusted) address, so a redirect can't reach
     * internal services.
     *
     * @param {import('http').IncomingMessage} response - the redirect response
     * @return {boolean | Promise<boolean>} whether to follow the redirect
     */
    return function followMediaRedirect(response) {
        // Authentication retry of the same URL
        if (response.statusCode === 401) {
            return true;
        }

        const { location } = response.headers;
        let to;

        try {
            to = url.parse(
                /^https?:/.test(location)
                    ? location
                    : url.resolve(this.uri.href, location)
            );
        } catch {
            return false;
        }

        if (
            !to.host ||
            !['http:', 'https:'].includes(to.protocol) ||
            (this.uri.protocol === 'https:' && to.protocol !== 'https:')
        ) {
            return false;
        }

        if (
            !requestsThatLeftTheHost.has(this) &&
            to.hostname === openRosaHostname
        ) {
            return true;
        }

        // From now on, every redirect is checked, even one back to the first host
        requestsThatLeftTheHost.add(this);

        // Node doesn't look up IP addresses, so check them here
        if (net.isIP(to.hostname)) {
            return publicAddress.isAllowedAddress(to.hostname);
        }

        // Through a proxy, the client connects to the proxy, so look up the target here.
        // The proxy resolves the name again, so a DNS record that changes in between can
        // get around this check: the proxy's own rules must block internal addresses.
        if (this.proxy) {
            return _isAllowedHostname(to.hostname);
        }

        // Every connection from now on checks the address. A reused keep-alive connection
        // skips the lookup, so each one is new (the client sets `agent: false` on every
        // redirect when `pool` is false).
        this.lookup = publicAddress.lookup;
        this.pool = false;

        return true;
    };
}

/**
 * @param {string} hostname - a host name
 * @return {Promise<boolean>} whether every address it resolves to is allowed
 */
function _isAllowedHostname(hostname) {
    return new Promise((resolve) => {
        publicAddress.lookup(hostname, { all: true }, (error) => {
            resolve(!error);
        });
    });
}

/**
 * Keeps the user's cookies and credentials from reaching other hosts than the OpenRosa
 * server. The client emits `redirect` once it has parsed the URL it will request next, so
 * this compares the host it will actually connect to.
 *
 * @param {import('@cypress/request').Request} mediaRequest - a media request
 * @return {import('@cypress/request').Request} the same request
 */
function _keepCredentialsOnOpenRosaServer(mediaRequest) {
    const openRosaHost = mediaRequest.uri.host;

    return mediaRequest.on('redirect', () => {
        if (mediaRequest.uri.host !== openRosaHost) {
            mediaRequest.removeHeader('cookie');
            mediaRequest.removeHeader('authorization');

            // Or a 401 from that host would get the credentials
            if (mediaRequest._auth) {
                mediaRequest._auth.hasAuth = false;
            }
        }
    });
}

function _isRedirect(response) {
    return (
        response.statusCode >= 300 &&
        response.statusCode < 400 &&
        response.headers.location != null
    );
}

function _getRefusedRedirectError() {
    return new ResponseError(502, 'Media redirect not allowed');
}

function _pipeMedia(options, req, res, next) {
    const mediaRequest = _keepCredentialsOnOpenRosaServer(request.get(options));
    // The client can emit both an error and a response (e.g. too many redirects)
    let failed = false;
    const fail = (error) => {
        if (!failed) {
            failed = true;
            _handleMediaRequestError(error, next);
        }
    };

    mediaRequest.on('error', fail).on('response', (response) => {
        if (failed) {
            mediaRequest.abort();

            return;
        }

        // A redirect that wasn't followed, which the browser shouldn't follow either
        if (_isRedirect(response)) {
            mediaRequest.abort();
            fail(_getRefusedRedirectError());

            return;
        }

        _restrictMediaHeaders(response.headers);
        mediaRequest.pipe(res).on('error', fail);
    });
}

/**
 * Keeps only the headers the browser needs for the media, so the server hosting it can't set
 * cookies, a security policy or a login prompt on Enketo's domain, and sandboxes the media
 * when it's opened as a document. The client copies these headers to the response when piping.
 *
 * @param {import('http').IncomingHttpHeaders} headers - the media response's headers
 */
function _restrictMediaHeaders(headers) {
    Object.keys(headers).forEach((name) => {
        if (!MEDIA_HEADERS.includes(name)) {
            delete headers[name];
        }
    });

    headers['x-content-type-options'] = 'nosniff';

    if (!UNSANDBOXED_CONTENT_TYPE.test(headers['content-type'] ?? '')) {
        headers['content-security-policy'] = MEDIA_CSP;
    }
}

function _handleMediaRequestError(error, next) {
    // A redirect to a host name that resolves to an internal address
    if (error.code === 'ENOTPUBLIC') {
        error = _getRefusedRedirectError();
    }

    debug(
        `error retrieving media from OpenRosa server: ${JSON.stringify(error)}`
    );
    if (!error.status) {
        error.status = error.code && error.code === 'ENOTFOUND' ? 404 : 500;
    }
    next(error);
}
