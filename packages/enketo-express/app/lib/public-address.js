/**
 * @module public-address
 */

const dns = require('dns');
const net = require('net');
const config = require('../models/config-model').server;

// Addresses that aren't on the public internet: private networks, loopback, link-local
// (including cloud metadata services), shared, multicast and reserved ranges.
// IPv4-mapped IPv6 addresses (e.g. `::ffff:127.0.0.1`) match the IPv4 ranges.
const blockList = new net.BlockList();

[
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
].forEach(([address, prefix]) => {
    blockList.addSubnet(address, prefix, 'ipv4');
});

[
    // Unspecified, loopback and the deprecated IPv4-compatible addresses
    ['::', 96],
    // IPv4-translated, local-use NAT64, 6to4 and Teredo, which can reach IPv4 addresses.
    // Well-known NAT64 (`64:ff9b::/96`) is checked by the IPv4 address it reaches instead.
    ['::ffff:0:0:0', 96],
    ['64:ff9b:1::', 48],
    ['2002::', 16],
    ['2001::', 32],
    // Discard-only and documentation
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    // Deprecated site-local, still used on some internal networks
    ['fec0::', 10],
    ['ff00::', 8],
].forEach(([address, prefix]) => {
    blockList.addSubnet(address, prefix, 'ipv6');
});

/**
 * @param {string} address - an IP address
 * @return {'ipv4' | 'ipv6'} its family, as `net.BlockList` names it
 */
const getFamily = (address) => (net.isIP(address) === 6 ? 'ipv6' : 'ipv4');

// NAT64 well-known prefix: the last 32 bits are the IPv4 address it reaches
const nat64 = new net.BlockList();
nat64.addSubnet('64:ff9b::', 96, 'ipv6');

/**
 * @param {string} address - an IP address
 * @return {string} the IPv4 address a NAT64 address reaches, or the address itself
 */
const unwrapNat64 = (address) => {
    if (net.isIP(address) !== 6 || !nat64.check(address, 'ipv6')) {
        return address;
    }

    // Written with an IPv4 tail, e.g. `64:ff9b::8.8.8.8`
    if (address.includes('.')) {
        return address.slice(address.lastIndexOf(':') + 1);
    }

    // Expands `::` to get all 8 groups, e.g. `64:ff9b::808:808`
    const [head, tail = ''] = address.split('::');
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail ? tail.split(':') : [];
    const groups = [
        ...headGroups,
        ...Array(8 - headGroups.length - tailGroups.length).fill('0'),
        ...tailGroups,
    ];
    const high = parseInt(groups[6], 16);
    const low = parseInt(groups[7], 16);

    return [
        Math.floor(high / 256),
        high % 256,
        Math.floor(low / 256),
        low % 256,
    ].join('.');
};

/**
 * @return {string | null} the host name of the linked form and data server, if configured
 */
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
 * Reads the `trusted private media hosts` setting (host names, IP addresses and CIDR ranges,
 * as an array or a single string). The linked form and data server is always trusted.
 *
 * @return {{ names: Set<string>, addresses: import('net').BlockList }} the trusted host names
 * and addresses
 */
const getTrustedHosts = () => {
    const names = new Set();
    const addresses = new net.BlockList();
    const linkedServerHostname = getLinkedServerHostname();

    if (linkedServerHostname) {
        // IPv6 host names keep their brackets in URLs, e.g. `[::1]`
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
        const [address, prefix] = value.split('/');

        // An invalid prefix (e.g. empty, which `Number` reads as 0) trusts nothing
        if (prefix != null && !/^\d{1,3}$/.test(prefix)) {
            return;
        }

        if (prefix != null && net.isIP(address)) {
            try {
                addresses.addSubnet(
                    address,
                    Number(prefix),
                    getFamily(address)
                );
            } catch {
                // An invalid prefix trusts nothing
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
        if (net.isIP(address) === 0) {
            return false;
        }

        const reached = unwrapNat64(address);

        return !blockList.check(reached, getFamily(reached));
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
     * A `dns.lookup` for request options that fails unless every address the host name
     * resolves to is allowed (public, or trusted in the configuration). Checking when
     * connecting means a DNS record that changes after an earlier check can't get around it.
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

            // An exception here would escape the DNS callback and stop the process
            try {
                allowed =
                    publicAddress.isTrustedHost(hostname) ||
                    addresses.every((entry) =>
                        publicAddress.isAllowedAddress(entry.address)
                    );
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
