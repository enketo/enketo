/**
 * @module geocode-controller
 */

const express = require('express');
const geocoder = require('../lib/geocoder');
const { ResponseError } = require('../lib/custom-error');
const routerUtils = require('../lib/router-utils');
const config = require('../models/config-model').server;
const surveyModel = require('../models/survey-model');

const MAX_ADDRESS_LENGTH = 500;
const router = express.Router();

module.exports = (app) => {
    app.use(`${app.get('base path')}/geocode`, router);
};

router.param('enketo_id', routerUtils.enketoId);
router.param('encrypted_enketo_id_single', routerUtils.encryptedEnketoIdSingle);
router.param('encrypted_enketo_id_view', routerUtils.encryptedEnketoIdView);

// The address is sent with POST to keep it out of the access logs
router
    .post('*', (req, res, next) => {
        // set content-type to json to provide appropriate json Error responses
        res.set('Content-Type', 'application/json');
        next();
    })
    .post('/:encrypted_enketo_id_single', geocode)
    .post('/:encrypted_enketo_id_view', geocode)
    .post('/:enketo_id', geocode);

/**
 * Finds the coordinates of an address for the search box of the geo widgets, without
 * exposing the Google API key to the browser.
 *
 * @param {module:api-controller~ExpressRequest} req - HTTP request
 * @param {module:api-controller~ExpressResponse} res - HTTP response
 * @param {Function} next - Express callback
 */
async function geocode(req, res, next) {
    try {
        if (!config.google['api key']) {
            throw new ResponseError(404, 'Geocoding is not configured');
        }

        const { address } = req.body;

        if (
            typeof address !== 'string' ||
            !address.trim() ||
            address.length > MAX_ADDRESS_LENGTH
        ) {
            throw new ResponseError(400, 'Bad request. Invalid address.');
        }

        // Rejects if the form doesn't exist or isn't active
        await surveyModel.get(req.enketoId);

        const location = await geocoder.geocode(
            address.trim(),
            req.get('Accept-Language')
        );

        res.json({ location });
    } catch (error) {
        next(error);
    }
}
