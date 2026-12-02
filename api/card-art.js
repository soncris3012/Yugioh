/**
 * Same-origin CORS proxy for YGOPRODeck card artwork so client-side canvas
 * silhouette matting works cleanly across all 14,747 catalog cards.
 */
export default async function handler(req, res) {
  const url = new URL(req.url || '/', 'http://localhost');
  const id = String(url.searchParams.get('id') || '').trim();
  if (!/^\d{1,10}$/.test(id)) {
    res.statusCode = 400;
    res.end('Invalid card id');
    return;
  }

  try {
    const upstream = await fetch(`https://images.ygoprodeck.com/images/cards_small/${id}.jpg`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!upstream.ok) {
      res.statusCode = upstream.status === 404 ? 404 : 502;
      res.end('Artwork unavailable');
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, s-maxage=31536000, max-age=31536000, immutable');
    res.statusCode = 200;
    res.end(buf);
  } catch {
    res.statusCode = 504;
    res.end('Upstream timeout');
  }
}
