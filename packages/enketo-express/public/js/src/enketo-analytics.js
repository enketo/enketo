/* eslint-disable no-underscore-dangle -- Piwik's global queue is `_paq` */
import { getScript } from 'enketo-core/src/js/utils';

const { service, measurementId, trackerUrl, siteId } =
    document.getElementById('analytics').dataset;

// gtag.js expects the `arguments` object, not an array.
function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer.push(arguments);
}

if (service === 'google') {
    window.dataLayer = window.dataLayer || [];
    gtag('js', new Date());
    gtag('config', measurementId);
} else if (service === 'piwik') {
    window._paq = window._paq || [];
    window._paq.push(
        ['trackPageView'],
        ['enableLinkTracking'],
        ['setTrackerUrl', `${trackerUrl}piwik.php`],
        ['setSiteId', siteId]
    );
    getScript(`${trackerUrl}piwik.js`);
}
