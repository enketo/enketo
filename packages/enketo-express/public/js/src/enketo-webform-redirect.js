// Maps pre-2.0 URLs (`/x/#id`, `/::id`) to current ones.
const url = new URL(window.location.href);

if (url.pathname.endsWith('/x/') || url.pathname.endsWith('/_/')) {
    url.pathname = `${url.pathname.slice(0, -3)}/x/${url.hash.substring(1)}`;
    url.hash = '';
} else {
    url.pathname = url.pathname.replace('::', '');
}

window.location.href = url.toString();
