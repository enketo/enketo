const EARTH_EQUATORIAL_RADIUS_METERS = 6378100;
const PRECISION = 100;

const { asString } = require('./utils/xpath-cast');

function _toLatLngs(geopoints) {
    return geopoints.map((geopoint) => geopoint.trim().split(' '));
}

// converts degrees to radians
function _toRadians(angle) {
    return (angle * Math.PI) / 180;
}

// check if all geopoints are valid (copied from Enketo FormModel)
function _latLngsValid(latLngs) {
    return latLngs.every(
        (coords) =>
            coords[0] !== '' &&
            coords[0] >= -90 &&
            coords[0] <= 90 &&
            coords[1] !== '' &&
            coords[1] >= -180 &&
            coords[1] <= 180 &&
            (typeof coords[2] === 'undefined' ||
                !Number.isNaN(Number(coords[2]))) &&
            (typeof coords[3] === 'undefined' ||
                (!Number.isNaN(Number(coords[3])) && coords[3] >= 0))
    );
}

/**
 * Parses geopoints into numbers, so comparisons don't run on strings.
 *
 * @param {string[]} geopoints
 * @returns {{lat: number, lng: number}[] | null} null if any is invalid
 */
function _toPoints(geopoints) {
    const latLngs = _toLatLngs(geopoints);

    if (!_latLngsValid(latLngs)) {
        return null;
    }

    return latLngs.map(([lat, lng]) => ({
        lat: Number(lat),
        lng: Number(lng),
    }));
}

/**
 * Adapted from https://www.movable-type.co.uk/scripts/latlong.html
 *
 * @param {{lat:number, lng: number}} p1
 * @param {{lat:number, lng: number}} p2
 * @returns {number}
 */
function _distanceBetween(p1, p2) {
    const Δλ = _toRadians(p1.lng - p2.lng);
    const φ1 = _toRadians(p1.lat);
    const φ2 = _toRadians(p2.lat);
    return (
        Math.acos(
            Math.sin(φ1) * Math.sin(φ2) +
                Math.cos(φ1) * Math.cos(φ2) * Math.cos(Δλ)
        ) * EARTH_EQUATORIAL_RADIUS_METERS
    );
}

/**
 * Adapted from https://github.com/Leaflet/Leaflet.draw/blob/3cba37065ea5be28f42efe9cc47836c9e3f5db8c/src/ext/GeometryUtil.js#L3-L20
 */
function area(geopoints) {
    const points = _toPoints(geopoints);

    if (!points) {
        return Number.NaN;
    }

    const pointsCount = points.length;
    let area = 0.0;

    if (pointsCount > 2) {
        for (let i = 0; i < pointsCount; i++) {
            const p1 = points[i];
            const p2 = points[(i + 1) % pointsCount];
            area +=
                _toRadians(p2.lng - p1.lng) *
                (2 +
                    Math.sin(_toRadians(p1.lat)) +
                    Math.sin(_toRadians(p2.lat)));
        }
        area =
            (area *
                EARTH_EQUATORIAL_RADIUS_METERS *
                EARTH_EQUATORIAL_RADIUS_METERS) /
            2.0;
    }
    return Math.abs(Math.round(area * PRECISION)) / PRECISION;
}

/**
 * @param {any} geopoints
 * @returns
 */
function distance(geopoints) {
    const points = _toPoints(geopoints);

    if (!points) {
        return Number.NaN;
    }

    let distance = 0.0;

    for (let i = 1; i < points.length; i++) {
        distance += _distanceBetween(points[i - 1], points[i]);
    }

    return Math.abs(Math.round(distance * PRECISION)) / PRECISION;
}

/**
 * Checks if a geopoint is inside a geoshape, same as JavaRosa's geofence().
 * Uses https://wrfranklin.org/Research/Short_Notes/pnpoly.html
 *
 * @param {string} geopoint
 * @param {string[]} geoshape geopoints of the shape
 * @returns {boolean} false for invalid input, e.g. a point not captured yet
 */
function geofence(geopoint, geoshape) {
    const points = _toPoints([geopoint, ...geoshape]);

    if (!points) {
        return false;
    }

    const [point, ...polygon] = points;
    let isInside = false;

    // Flips for every edge crossed by a ray going east from the point, so an
    // odd count means inside. Unlike JavaRosa, it also checks the last-to-first
    // edge, so unclosed shapes work too.
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[i];
        const b = polygon[j];
        if (
            a.lat > point.lat !== b.lat > point.lat &&
            point.lng <
                ((b.lng - a.lng) * (point.lat - a.lat)) / (b.lat - a.lat) +
                    a.lng
        ) {
            isInside = !isInside;
        }
    }

    return isInside;
}

module.exports = {
    asGeopoints,
    area,
    distance,
    geofence,
};

function asGeopoints(...r) {
    if (r.length > 1) {
        return r.map(asString);
    }

    if (r[0].t === 'arr' && r[0].v.length > 1) {
        return r[0].v.map(asString);
    }

    return asString(r[0]).split(';');
}
