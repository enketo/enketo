const dns = require('dns');
const { expect } = require('chai');
const sinon = require('sinon');
const config = require('../../app/models/config-model').server;
const publicAddress = require('../../app/lib/public-address');

describe('Public address', () => {
    /** @type {sinon.SinonSandbox} */
    let sandbox;

    beforeEach(() => {
        sandbox = sinon.createSandbox();
    });

    afterEach(() => {
        sandbox.restore();
    });

    /**
     * @param {string[]} hosts - the `trusted private media hosts` setting
     */
    const trust = (hosts) => {
        sandbox.stub(config, 'trusted private media hosts').value(hosts);
    };

    describe('trusted private media hosts', () => {
        it('trusts nothing by default', () => {
            expect(publicAddress.isAllowedAddress('10.0.0.5')).to.equal(false);
            expect(publicAddress.isTrustedHost('media.lan')).to.equal(false);
        });

        it('trusts listed host names, ignoring case', () => {
            trust(['Media.LAN']);

            expect(publicAddress.isTrustedHost('media.lan')).to.equal(true);
            expect(publicAddress.isTrustedHost('MEDIA.lan')).to.equal(true);
            expect(publicAddress.isTrustedHost('other.lan')).to.equal(false);
        });

        it('trusts listed IP addresses and CIDR ranges', () => {
            trust(['10.0.0.5', '192.168.1.0/24', 'fd00::/8']);

            expect(publicAddress.isAllowedAddress('10.0.0.5')).to.equal(true);
            expect(publicAddress.isAllowedAddress('10.0.0.6')).to.equal(false);
            expect(publicAddress.isAllowedAddress('192.168.1.200')).to.equal(
                true
            );
            expect(publicAddress.isAllowedAddress('192.168.2.1')).to.equal(
                false
            );
            expect(publicAddress.isAllowedAddress('fd12::1')).to.equal(true);
            expect(publicAddress.isAllowedAddress('127.0.0.1')).to.equal(false);
        });

        it('still allows public addresses', () => {
            trust(['10.0.0.5']);

            expect(publicAddress.isAllowedAddress('8.8.8.8')).to.equal(true);
        });

        it('accepts a single string', () => {
            trust('10.0.0.5');

            expect(publicAddress.isAllowedAddress('10.0.0.5')).to.equal(true);
        });

        it('trusts the host of the linked form and data server', () => {
            sandbox
                .stub(config['linked form and data server'], 'server url')
                .value('https://KC.example.org/');

            expect(publicAddress.isTrustedHost('kc.example.org')).to.equal(
                true
            );
        });

        it('trusts the linked form and data server when its host is an IP address', () => {
            sandbox
                .stub(config['linked form and data server'], 'server url')
                .value('http://10.0.0.5:8000');

            expect(publicAddress.isAllowedAddress('10.0.0.5')).to.equal(true);
            expect(publicAddress.isAllowedAddress('10.0.0.6')).to.equal(false);
        });

        it('trusts the linked form and data server when its host is an IPv6 address', () => {
            sandbox
                .stub(config['linked form and data server'], 'server url')
                .value('http://[fd00::5]:8000');

            expect(publicAddress.isAllowedAddress('fd00::5')).to.equal(true);
        });

        [
            'opendatakit\\.example\\.com',
            'https://opendatakit\\.example\\.com:8000/user\\w+',
            'opendatakit\\.example\\.com\\/user',
        ].forEach((serverURL) => {
            it(`trusts the host of the regular expression ${serverURL}`, () => {
                sandbox
                    .stub(config['linked form and data server'], 'server url')
                    .value(serverURL);

                expect(
                    publicAddress.isTrustedHost('opendatakit.example.com')
                ).to.equal(true);
                expect(publicAddress.isTrustedHost('opendatakit')).to.equal(
                    false
                );
            });
        });

        [
            ['kc\\d+\\.example\\.com', 'kc'],
            ['kobo?.example.com', 'kobo'],
            ['.*\\.example\\.com', '.*.example.com'],
            ['(kc|kf)\\.example\\.com', 'kc.example.com'],
        ].forEach(([serverURL, hostname]) => {
            it(`does not trust ${hostname} for the regular expression ${serverURL}`, () => {
                sandbox
                    .stub(config['linked form and data server'], 'server url')
                    .value(serverURL);

                expect(publicAddress.isTrustedHost(hostname)).to.equal(false);
            });
        });

        it('trusts the NAT64 and IPv4-mapped addresses of a trusted IPv4 address', () => {
            trust(['10.0.0.0/24']);

            ['64:ff9b::a00:5', '::ffff:10.0.0.5'].forEach((address) => {
                expect(publicAddress.isAllowedAddress(address)).to.equal(true);
            });
            ['64:ff9b::a00:105', '64:ff9b::7f00:1'].forEach((address) => {
                expect(publicAddress.isAllowedAddress(address)).to.equal(false);
            });
        });

        it('ignores an invalid range', () => {
            trust([
                '10.0.0.0/99',
                '10.0.0.0/x',
                '10.0.0.0/',
                '10.0.0.0/ 8',
                '10.0.0.5',
            ]);

            expect(publicAddress.isAllowedAddress('10.0.0.1')).to.equal(false);
            expect(publicAddress.isAllowedAddress('127.0.0.1')).to.equal(false);
            expect(publicAddress.isAllowedAddress('10.0.0.5')).to.equal(true);
        });

        it('lets a trusted host name resolve to an internal address', async () => {
            trust(['localhost']);

            const error = await new Promise((resolve) => {
                publicAddress.lookup('localhost', {}, resolve);
            });

            expect(error).to.equal(null);
        });

        it('lets a host name resolve to a trusted address', async () => {
            trust(['127.0.0.0/8', '::1']);

            const error = await new Promise((resolve) => {
                publicAddress.lookup('localhost', { all: true }, resolve);
            });

            expect(error).to.equal(null);
        });
    });

    describe('isPublicAddress', () => {
        [
            '0.0.0.0',
            '10.1.2.3',
            '100.64.0.1',
            '127.0.0.1',
            '127.255.255.254',
            '169.254.169.254',
            '172.16.0.1',
            '172.31.255.255',
            '192.0.0.1',
            '192.168.1.1',
            '198.18.0.1',
            '224.0.0.1',
            '255.255.255.255',
            '::',
            '::1',
            '::ffff:127.0.0.1',
            '::ffff:a9fe:a9fe',
            '::127.0.0.1',
            '64:ff9b::a9fe:a9fe',
            '64:ff9b::7f00:1',
            '64:ff9b::127.0.0.1',
            '64:ff9b::',
            '64:ff9b:1::1',
            '2002:7f00:1::1',
            '2001:0:4136:e378::1',
            '2001:db8::1',
            '192.0.2.1',
            '198.51.100.1',
            '203.0.113.1',
            'fec0::5',
            'fc00::1',
            'fd12:3456::1',
            'fe80::1',
            'ff02::1',
        ].forEach((address) => {
            it(`refuses ${address}`, () => {
                expect(publicAddress.isPublicAddress(address)).to.equal(false);
            });
        });

        [
            '1.1.1.1',
            '8.8.8.8',
            '172.32.0.1',
            '100.128.0.1',
            '2001:4860:4860::8888',
            '::ffff:8.8.8.8',
            // NAT64 (e.g. IPv6-only networks with DNS64) to a public IPv4 address
            '64:ff9b::808:808',
            '64:ff9b:0:0:0:0:808:808',
            '64:ff9b::8.8.8.8',
        ].forEach((address) => {
            it(`accepts ${address}`, () => {
                expect(publicAddress.isPublicAddress(address)).to.equal(true);
            });
        });

        ['', 'localhost', 'example.org', '2130706433'].forEach((value) => {
            it(`refuses "${value}", which isn't an IP address`, () => {
                expect(publicAddress.isPublicAddress(value)).to.equal(false);
            });
        });
    });

    describe('lookup', () => {
        /**
         * @param {string} hostname - the host name to resolve
         * @param {import('dns').LookupOptions} [options] - lookup options
         * @return {Promise<{ error: Error | null, address?: any }>} the callback's arguments
         */
        const lookup = (hostname, options = {}) =>
            new Promise((resolve) => {
                publicAddress.lookup(hostname, options, (error, address) => {
                    resolve({ error, address });
                });
            });

        it('resolves a public address', async () => {
            const { error, address } = await lookup('8.8.8.8');

            expect(error).to.equal(null);
            expect(address).to.equal('8.8.8.8');
        });

        it('resolves every public address when asked for all', async () => {
            const { error, address } = await lookup('8.8.8.8', { all: true });

            expect(error).to.equal(null);
            expect(address).to.deep.equal([{ address: '8.8.8.8', family: 4 }]);
        });

        ['localhost', '127.0.0.1', '2130706433'].forEach((hostname) => {
            it(`fails for ${hostname}, which resolves to an internal address`, async () => {
                const { error } = await lookup(hostname, { all: true });

                expect(error).to.have.property('code', 'ENOTPUBLIC');
            });
        });

        it('fails when no address is resolved', async () => {
            sandbox.stub(dns, 'lookup').callsFake((hostname, options, cb) => {
                cb(null, []);
            });

            const { error } = await lookup('nothing.invalid', { all: true });

            expect(error).to.have.property('code', 'ENOTPUBLIC');
        });

        it('accepts the callback as the second argument', async () => {
            const error = await new Promise((resolve) => {
                publicAddress.lookup('localhost', resolve);
            });

            expect(error).to.have.property('code', 'ENOTPUBLIC');
        });
    });
});
