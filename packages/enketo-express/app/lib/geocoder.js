/**
 * @module geocoder
 */

const request = require('@cypress/request');
const { promisify } = require('util');
const { ResponseError } = require('./custom-error');
const config = require('../models/config-model').server;

const GEOCODING_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const TIMEOUT = 10 * 1000;

/**
 * Finds the coordinates of an address with Google's Geocoding API.
 *
 * @static
 * @param {string} address - the address to find
 * @param {string} [acceptLanguage] - the user's `Accept-Language` header, which Google uses
 * to interpret the address
 * @return {Promise<{ lat: number, lng: number } | null>} the location, or null if not found
 */
async function geocode(address, acceptLanguage) {
    let body;

    try {
        ({ body } = await promisify(request.get)({
            url: GEOCODING_URL,
            qs: { address, key: config.google['api key'] },
            headers: acceptLanguage
                ? { 'Accept-Language': acceptLanguage }
                : {},
            json: true,
            timeout: TIMEOUT,
        }));
    } catch (error) {
        console.error(`Geocoding request failed: ${error.code}`);
        throw new ResponseError(502, 'Geocoding service not available');
    }

    if (body?.status === 'ZERO_RESULTS') {
        return null;
    }

    const location = body?.results?.[0]?.geometry?.location;

    if (body?.status !== 'OK' || !location) {
        // E.g. an invalid key or no quota left, which only the administrator can solve
        console.error(
            `Geocoding failed: ${body?.status} ${body?.error_message ?? ''}`
        );
        throw new ResponseError(502, 'Geocoding service not available');
    }

    return { lat: location.lat, lng: location.lng };
}

module.exports = { geocode };
