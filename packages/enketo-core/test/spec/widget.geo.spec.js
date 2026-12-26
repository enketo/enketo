import L from 'leaflet';
import 'leaflet.gridlayer.googlemutant';
import config from 'enketo/config';
import Geopicker from '../../src/widget/geo/geopicker';
import {
    createTestCoordinates,
    mockGetCurrentPosition,
} from '../helpers/geolocation';
import loadForm from '../helpers/load-form';
import { runAllCommonWidgetTests } from '../helpers/test-widget';

const FORM = `<form class="or">
        <label class="question">
            <input name="/data/geo" type="text" data-type-xml="geoshape"/>
        </label>
    </form>`;
const SHAPE =
    '7.9377 -11.5845 0 0;7.9324 -11.5902 0 0;7.927 -11.5857 0 0;7.9377 -11.5845 0 0';

runAllCommonWidgetTests(Geopicker, FORM, SHAPE);

describe('Google Maps tile layer plugin', () => {
    // Regression test for https://github.com/enketo/enketo/issues/1574 -
    // leaflet.gridlayer.googlemutant@0.16.0 is incompatible with leaflet@1.9.4
    // and fails with `L.GridLayer.GoogleMutant is not a constructor`.
    it('registers a working L.gridLayer.googleMutant constructor', () => {
        expect(typeof L.gridLayer.googleMutant).to.equal('function');
        expect(() =>
            L.gridLayer.googleMutant({ type: 'roadmap' })
        ).not.to.throw();
    });
});

describe('address search', () => {
    /** @type {sinon.SinonSandbox} */
    let sandbox;

    /** @type {sinon.SinonStub} */
    let fetchStub;

    const respond = (body, status = 200) => {
        fetchStub.callsFake(
            async () => new Response(JSON.stringify(body), { status })
        );
    };

    const createWidget = () => {
        const fragment = document.createRange().createContextualFragment(FORM);

        return new Geopicker(fragment.querySelector('input'));
    };

    const search = async (address) => {
        const widget = createWidget();
        const updateMap = sandbox.stub(widget, '_updateMap');
        const input = widget.$widget[0].querySelector('[name="search"]');

        input.value = address;
        input.dispatchEvent(new Event('change'));
        await new Promise((resolve) => {
            setTimeout(resolve, 50);
        });

        return {
            updateMap,
            hasError: input
                .closest('.input-group')
                .classList.contains('has-error'),
        };
    };

    beforeEach(() => {
        sandbox = sinon.createSandbox();
        fetchStub = sandbox.stub(window, 'fetch');
        config.geocodeURL = '/geocode/abcd';
    });

    afterEach(() => {
        sandbox.restore();
        config.geocodeURL = undefined;
    });

    it('sends the address to the configured URL and moves the map', async () => {
        respond({ location: { lat: 1.5, lng: -2.5 } });

        const { updateMap, hasError } = await search(' Main St 1 & 2 ');
        const [url, options] = fetchStub.firstCall.args;

        expect(url).to.equal('/geocode/abcd');
        expect(options.method).to.equal('POST');
        expect(JSON.parse(options.body)).to.deep.equal({
            address: 'Main St 1 & 2',
        });
        expect(updateMap).to.have.been.calledWith([1.5, -2.5]);
        expect(hasError).to.equal(false);
    });

    it('shows an error if the address is not found', async () => {
        respond({ location: null });

        const { updateMap, hasError } = await search('Nowhere');

        expect(updateMap).not.to.have.been.called;
        expect(hasError).to.equal(true);
    });

    it('shows an error if the search fails', async () => {
        respond({ code: 502 }, 502);

        const { updateMap, hasError } = await search('Main St 1');

        expect(updateMap).not.to.have.been.called;
        expect(hasError).to.equal(true);
    });

    it('removes the error when the search box is emptied', async () => {
        respond({ location: null });

        const widget = createWidget();
        const input = widget.$widget[0].querySelector('[name="search"]');
        const group = input.closest('.input-group');
        const change = async (address) => {
            input.value = address;
            input.dispatchEvent(new Event('change'));
            await new Promise((resolve) => {
                setTimeout(resolve, 50);
            });
        };

        await change('Nowhere');
        expect(group.classList.contains('has-error')).to.equal(true);

        await change('');
        expect(group.classList.contains('has-error')).to.equal(false);

        // Placing a point empties the search box too
        await change('Nowhere');
        const lat = widget.$widget[0].querySelector('[name="lat"]');
        const long = widget.$widget[0].querySelector('[name="long"]');
        lat.value = '1.5';
        long.value = '2.5';
        widget.$lat.trigger('change');
        expect(input.value).to.equal('');
        expect(group.classList.contains('has-error')).to.equal(false);
    });

    it('uses Google directly without a configured URL', async () => {
        config.geocodeURL = undefined;
        respond({
            results: [{ geometry: { location: { lat: 1.5, lng: -2.5 } } }],
        });

        const { updateMap } = await search('Main St 1 & 2');

        expect(fetchStub.firstCall.args[0]).to.equal(
            'https://maps.googleapis.com/maps/api/geocode/json?address=Main+St+1+%26+2'
        );
        expect(updateMap).to.have.been.calledWith([1.5, -2.5]);
    });

    it('has no search box if the URL is an empty string', () => {
        config.geocodeURL = '';

        const { $widget } = createWidget();

        expect($widget.find('[name="search"]').length).to.equal(0);
        expect($widget.find('.map-canvas').length).to.equal(1);
    });
});

describe('geoshape widget', () => {
    let geoshapePicker;

    beforeEach(() => {
        const fragment = document.createRange().createContextualFragment(FORM);
        const control = fragment.querySelector('input');
        geoshapePicker = new Geopicker(control);
    });

    mockGetCurrentPosition(
        createTestCoordinates({
            latitude: 48.66,
            longitude: -120.5,
            accuracy: 2500.12,
            altitude: 123,
        })
    );

    describe('KML to Leaflet conversion', () => {
        const kmlCoordinates =
            '81.601884,44.160723 83.529902,43.665148 82.947737,44.248831 81.509322,44.321015';
        const a = {
            kml: `<coordinates>${kmlCoordinates}</coordinates>`,
            result: [
                [44.160723, 81.601884],
                [43.665148, 83.529902],
                [44.248831, 82.947737],
                [44.321015, 81.509322],
            ],
        };
        const b = {
            kml: '<coordinates>   11.111,22.222 33.333,44.444  </coordinates>',
            result: [
                [22.222, 11.111],
                [44.444, 33.333],
            ],
        };
        const gobbledigook = '<something< notquite </right>';

        it('works for space-separated KML <coordinates>', () => {
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(a.kml)
            ).to.deep.equal(a.result);
        });

        it('works for newline-separated KML <coordinates>', () => {
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    a.kml.replace(' ', '\n')
                )
            ).to.deep.equal(a.result);
        });

        it('ignores gobbledigook outside of <coordinates>', () => {
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    a.kml + gobbledigook
                )
            ).to.deep.equal(a.result);
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    gobbledigook + a.kml
                )
            ).to.deep.equal(a.result);
        });

        it('only extracts the values of the first <coordinates> if multiple are present', () => {
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    a.kml + b.kml
                )
            ).to.deep.equal(a.result);
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    b.kml + a.kml
                )
            ).to.deep.equal(b.result);
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    gobbledigook + b.kml + gobbledigook + a.kml + gobbledigook
                )
            ).to.deep.equal(b.result);
        });

        it('works for the content of a single <coordinates> without the tags', () => {
            expect(
                geoshapePicker._convertKmlCoordinatesToLeafletCoordinates(
                    kmlCoordinates
                )
            ).to.deep.equal(a.result);
        });
    });

    describe('tile layer options', () => {
        // Coverage for https://github.com/enketo/enketo/pull/1565 - ensures
        // `referrerPolicy` configured on a map layer actually reaches the
        // Leaflet TileLayer instance, not just the intermediate options object.
        it('passes a configured referrerPolicy through to the Leaflet tile layer', async () => {
            const map = {
                tiles: ['https://example.com/{z}/{x}/{y}.png'],
                referrerPolicy: 'no-referrer-when-downgrade',
            };

            const layer = await geoshapePicker._getLeafletTileLayer(map, 0);

            expect(layer.options.referrerPolicy).to.equal(
                'no-referrer-when-downgrade'
            );
        });

        it('defaults referrerPolicy to false when not configured', async () => {
            const map = {
                tiles: ['https://example.com/{z}/{x}/{y}.png'],
            };

            const layer = await geoshapePicker._getLeafletTileLayer(map, 0);

            expect(layer.options.referrerPolicy).to.equal(false);
        });
    });

    it('does not load a geopicker widget for setvalue references within an input', () => {
        const form = loadForm('setvalue-setgeopoint-geopoint.xml');

        form.init();

        const geopickers = form.view.html.querySelectorAll(
            '[name="/data/rpt/foo"] ~ .geopicker'
        );

        expect(geopickers.length).to.equal(0);
    });

    it('does not load a geopicker widget for setgeopoint references within an input', () => {
        const form = loadForm('setvalue-setgeopoint-geopoint.xml');

        form.init();

        const geopickers = form.view.html.querySelectorAll(
            '[name="/data/rpt/bar"] ~ .geopicker'
        );

        expect(geopickers.length).to.equal(0);
    });
});
