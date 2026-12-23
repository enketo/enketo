/**
 * @module public-address
 */

const dns = require('dns');
const net = require('net');
const ipaddr = require('ipaddr.js');
const config = require('../models/config-model').server;

const getFamily = (address) => (net.isIP(address) === 6 ? 'ipv6' : 'ipv4');

const wellKnownNat64 = ipaddr.parseCIDR('64:ff9b::/96');

/**
 * @param {string} address - an IP address
 * @return {import('ipaddr.js').IPv4 | import('ipaddr.js').IPv6} the address, as the IPv4
 * address it reaches if it's IPv4-mapped or well-known NAT64
 */
const toReachedAddress = (address) => {
    const parsed = ipaddr.parse(address);

    if (parsed.kind() === 'ipv4') {
        return parsed;
    }

    if (parsed.isIPv4MappedAddress()) {
        return parsed.toIPv4Address();
    }

    if (parsed.match(wellKnownNat64)) {
        return ipaddr.fromByteArray(parsed.toByteArray().slice(12));
    }

    return parsed;
};

const getLinkedServerHostname = () => {
    const serverURL =
        config['linked form and data server']?.['server url'] ?? '';

    try {
        return serverURL
            ? new URL(
                  /^https?:\/\//i.test(serverURL)
                      ? serverURL
                      : `http://${serverURL}`
              ).hostname
            : null;
    } catch {
        return null;
    }
};

/**
 * The linked form and data server, plus the `trusted private media hosts` setting.
 *
 * @return {{ names: Set<string>, addresses: import('net').BlockList }} trusted hosts
 */
const getTrustedHosts = () => {
    const names = new Set();
    const addresses = new net.BlockList();
    const linkedServerHostname = getLinkedServerHostname();

    if (linkedServerHostname) {
        const linkedServerAddress = linkedServerHostname.replace(
            /^\[(.*)\]$/,
            '$1'
        );

        if (net.isIP(linkedServerAddress)) {
            addresses.addAddress(
                linkedServerAddress,
                getFamily(linkedServerAddress)
            );
        } else {
            names.add(linkedServerHostname.toLowerCase());
        }
    }

    [].concat(config['trusted private media hosts'] ?? []).forEach((entry) => {
        const value = String(entry).trim().toLowerCase();

        if (value.includes('/')) {
            try {
                const [address, prefix] = ipaddr.parseCIDR(value);
                addresses.addSubnet(address.toString(), prefix, address.kind());
            } catch {
                // An invalid range trusts nothing
            }
        } else if (net.isIP(value)) {
            addresses.addAddress(value, getFamily(value));
        } else if (value) {
            names.add(value);
        }
    });

    return { names, addresses };
};

const publicAddress = {
    /**
     * @param {string} address - an IP address
     * @return {boolean} whether it's a public IP address
     */
    isPublicAddress(address) {
        return (
            net.isIP(address) !== 0 &&
            toReachedAddress(address).range() === 'unicast'
        );
    },

    /**
     * @param {string} hostname - a host name, as in a URL
     * @return {boolean} whether it's listed in `trusted private media hosts`
     */
    isTrustedHost(hostname) {
        return getTrustedHosts().names.has(hostname.toLowerCase());
    },

    /**
     * @param {string} address - an IP address
     * @return {boolean} whether it's public, or listed in `trusted private media hosts`
     */
    isAllowedAddress(address) {
        return (
            publicAddress.isPublicAddress(address) ||
            (net.isIP(address) !== 0 &&
                getTrustedHosts().addresses.check(address, getFamily(address)))
        );
    },

    /**
     * A `dns.lookup` that fails unless every resolved address is allowed.
     *
     * @param {string} hostname - the host name to resolve
     * @param {import('dns').LookupOptions | number | Function} options - lookup options
     * @param {Function} [callback] - called like the `dns.lookup` callback
     */
    lookup(hostname, options, callback) {
        if (typeof options === 'function') {
            callback = options;
            options = {};
        } else if (typeof options === 'number') {
            options = { family: options };
        }

        dns.lookup(hostname, options, (error, address, family) => {
            if (error) {
                callback(error);

                return;
            }

            const addresses = Array.isArray(address)
                ? address
                : [{ address, family }];
            let allowed;

            // Throwing here would crash the process
            try {
                allowed =
                    publicAddress.isTrustedHost(hostname) ||
                    (addresses.length > 0 &&
                        addresses.every((entry) =>
                            publicAddress.isAllowedAddress(entry.address)
                        ));
            } catch {
                allowed = false;
            }

            if (!allowed) {
                const notPublicError = new Error(
                    `${hostname} does not resolve to a public address`
                );
                notPublicError.code = 'ENOTPUBLIC';
                callback(notPublicError);

                return;
            }

            callback(null, address, family);
        });
    },
};

module.exports = publicAddress;
