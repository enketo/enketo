/**
 * This is a separate module because `client-config.js` needs it, and can't import `utils.js`
 * without a circular dependency through Enketo Core.
 *
 * @param { string } path - location.pathname in a browser
 */
export function getEnketoId(path) {
    path = path.endsWith('/') ? path.substring(0, path.length - 1) : path;
    const id = path.substring(path.lastIndexOf('/') + 1);

    // previews /preview, and /preview/i can be loaded (unofficially) without an ID.
    return id === 'preview' || id === 'i' ? null : id;
}
