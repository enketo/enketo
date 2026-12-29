import { spawn } from 'child_process';
import net from 'node:net';
import sinon from 'sinon';
import { promisify } from 'node:util';
import { server as config } from '../../../app/models/config-model.js';

/**
 * @return {Promise<number>}
 */
const getAvailablePort = () => {
    const server = net.createServer();

    return new Promise((resolve, reject) => {
        server.listen(0, () => {
            const { port } = server.address();

            server.close((error) => {
                if (error) {
                    reject(error);
                } else {
                    resolve(port);
                }
            });
        });

        server.once('error', (error) => {
            server.close(() => {
                reject(error);
                server.unref();
            });
        });
    });
};

/**
 * @typedef {import('child_process').ChildProcess} ChildProcess
 */

/**
 * @param {number} port
 * @return {Promise<ChildProcess>}
 */
const startRedisServer = async (port) =>
    new Promise((resolve, reject) => {
        let isSettled = false;

        // No persistence, so Redis doesn't leave a dump.rdb behind.
        const server = spawn('redis-server', [
            '--port',
            String(port),
            '--save',
            '',
            '--appendonly',
            'no',
        ]);
        let output = '';

        // Resolve only once Redis is listening. Resolving when the process
        // spawns races the first connection, which then fails with ECONNREFUSED.
        server.stdout.on('data', (data) => {
            output += data;
            if (!isSettled && output.includes('Ready to accept connections')) {
                resolve(server);
                isSettled = true;
            }
        });

        server.once('error', (error) => {
            if (!isSettled) {
                reject(error);
                isSettled = true;
            }
        });

        server.once('exit', (code) => {
            if (!isSettled) {
                reject(
                    new Error(
                        `redis-server exited with code ${code} before it was ready:\n${output}`
                    )
                );
                isSettled = true;
            }
        });

        return server;
    });

let [mainPort, cachePort = mainPort] = [
    process.env.TEST_REDIS_MAIN_PORT,
    process.env.TEST_REDIS_CACHE_PORT,
];

const sandbox = sinon.createSandbox();

/** @type {ChildProcess[]} */
let redisServerProcesses = [];

if (mainPort == null) {
    [mainPort, cachePort] = await Promise.all([
        getAvailablePort(),
        getAvailablePort(),
    ]);

    redisServerProcesses = await Promise.all([
        startRedisServer(mainPort),
        startRedisServer(cachePort),
    ]);

    /**
     * Note on the unusual creation of stubs outside of setup: this ensures
     * that the test Redis servers started above are used *before* any test
     * modules or their imports are loaded. Moving these into a `before` or
     * `beforeEach` will cause the configured server(s) to be used instead.
     *
     * Host, password and URL are replaced too, not just the port. The
     * configured values describe the Redis the Enketo server uses (e.g.
     * KoboToolbox's, in a local KoboToolbox setup), not the throwaway
     * servers started above. Those run on this machine, without a password,
     * and in protected mode only accept loopback connections, so tests
     * always connect to 127.0.0.1. With only the port replaced, tests would
     * look for the throwaway servers on the configured host and fail to
     * connect. A running Enketo server is a separate process and keeps
     * using the configured Redis.
     */
    [
        [config.redis.main, mainPort],
        [config.redis.cache, cachePort],
    ].forEach(([redisConfig, port]) => {
        sandbox.stub(redisConfig, 'host').value('127.0.0.1');
        sandbox.stub(redisConfig, 'port').value(port);
        sandbox.stub(redisConfig, 'password').value(null);
        if (redisConfig.url != null) {
            sandbox.stub(redisConfig, 'url').value(undefined);
        }
    });
}

const { mainClient, cacheClient } = await import('../../../app/lib/db.js');

const flush = async () => {
    const flushMainClient = promisify(mainClient.flushdb).bind(mainClient);
    const flushCacheClient = promisify(cacheClient.flushdb).bind(cacheClient);

    await Promise.all([flushMainClient(), flushCacheClient()]);
};

export default {
    async afterEach() {
        await flush();
        // await Promise.all([mainClientFlush(), cacheClientFlush()]);
    },

    async afterAll() {
        await Promise.all(
            redisServerProcesses.map((process) => {
                process.kill(0);
            })
        );

        mainClient.end(true);
        mainClient.unref();
        cacheClient.end(true);
        cacheClient.unref();

        sandbox.restore();
    },
};
