// Loaded with node --import by test/v271-push-setup.test.mjs: answers the setup script's two web checks without the network.
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (u.hostname.endsWith('.cloudflareaccess.com')) {
    const ok = u.hostname !== 'nosuchteam.cloudflareaccess.com';
    return new Response(ok ? JSON.stringify({ keys: [{ kid: 'k' }] }) : 'not found', { status: ok ? 200 : 404 });
  }
  if (u.pathname === '/push/key') {
    if ((process.env.FAKE_OPEN_HOSTS || '').split(',').includes(u.hostname)) return new Response('{"key":"x"}', { status: 200 });
    return new Response(null, { status: 302, headers: { location: 'https://taz.cloudflareaccess.com/cdn-cgi/access/login/' + u.hostname } });
  }
  return new Response('?', { status: 404 });
};
