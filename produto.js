// GET /api/produto?url=<link do produto>
// Variáveis de ambiente na Vercel: ML_CLIENT_ID e ML_CLIENT_SECRET (app criado em developers.mercadolivre.com.br)
let T = { v: null, exp: 0 };

async function token() {
  if (T.v && Date.now() < T.exp) return T.v;
  const r = await fetch('https://api.mercadolibre.com/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.ML_CLIENT_ID || '',
      client_secret: process.env.ML_CLIENT_SECRET || ''
    })
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Token do Mercado Livre recusado: ' + (j.message || r.status));
  T = { v: j.access_token, exp: Date.now() + ((j.expires_in || 3600) - 300) * 1000 };
  return T.v;
}

const get = async (p, t) => {
  const r = await fetch('https://api.mercadolibre.com' + p, { headers: { authorization: 'Bearer ' + t } });
  return r.ok ? r.json() : null;
};

const okHost = (u) => {
  try {
    const h = new URL(u).hostname;
    return /(^|\.)(mercadolivre\.com\.br|mercadolibre\.com|meli\.la)$/.test(h);
  } catch (e) { return false; }
};

const ids = (s) => {
  const p = s.match(/\/p\/(MLB\d+)/i);
  if (p) return { cat: p[1].toUpperCase() };
  const w = s.match(/[?&]wid=(MLB\d+)/i);
  if (w) return { item: w[1].toUpperCase() };
  const m = s.match(/MLB-?(\d{8,})/i);
  return m ? { item: 'MLB' + m[1] } : null;
};

module.exports = async (req, res) => {
  try {
    let u = String(req.query.url || '');
    if (!okHost(u)) return res.status(400).json({ erro: 'Use um link do Mercado Livre.' });

    let found = ids(u), cur = u, html = '';
    // link curto (meli.la) ou de afiliado: segue os redirecionamentos um a um
    for (let i = 0; i < 6 && !found; i++) {
      const r = await fetch(cur, {
        redirect: 'manual',
        headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'accept-language': 'pt-BR,pt;q=0.9' }
      });
      const loc = r.headers.get('location');
      if (loc) {
        cur = new URL(loc, cur).href;
        if (!okHost(cur)) break;
        found = ids(cur);
        continue;
      }
      html = await r.text();
      break;
    }
    if (!found && html) {
      // última tentativa: endereço canônico da página
      const c = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i) || html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)/i);
      if (c) found = ids(c[1]);
    }
    if (!found) return res.status(404).json({ erro: 'Não achei o código do produto. O link levou a: ' + cur.slice(0, 120) });

    const t = await token();
    let id = found.item;
    if (found.cat) {
      const pr = await get('/products/' + found.cat, t);
      id = pr && pr.buy_box_winner && pr.buy_box_winner.item_id;
      if (!id) return res.status(404).json({ erro: 'Produto de catálogo sem oferta vencedora no momento.' });
    }

    const [it, sp, rv] = await Promise.all([
      get('/items/' + id, t),
      get('/items/' + id + '/sale_price?context=channel_marketplace', t),
      get('/reviews/item/' + id, t)
    ]);
    if (!it) return res.status(404).json({ erro: 'A API não retornou esse anúncio.' });

    const price = (sp && sp.amount) || it.price || null;
    let orig = null;
    if (sp && sp.regular_amount > price) orig = sp.regular_amount;
    else if (it.original_price > price) orig = it.original_price;

    res.setHeader('cache-control', 's-maxage=300');
    res.json({
      id,
      title: it.title,
      price,
      orig,
      rating: rv && rv.rating_average ? Number(rv.rating_average.toFixed(1)) : null,
      thumb: it.thumbnail,
      link: it.permalink
    });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
};
