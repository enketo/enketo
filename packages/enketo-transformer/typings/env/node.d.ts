import './shared';

declare global {
    const ENV: 'node';
    // Missing from `@types/node` 18
    const crypto: import('crypto').webcrypto.Crypto;
}
