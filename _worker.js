// Cloudflare Pages (modo "_worker.js"): serve o site normalmente e responde /tesouro com os preços do Tesouro Direto.
// O arquivo oficial vem em ordem de data DECRESCENTE (o dia mais novo fica no começo).
// Basta este arquivo na raiz do repositório (junto do index.html). Não precisa de pasta "functions".
const CSV = 'https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/PrecoTaxaTesouroDireto.csv';

const num = (s) => {
  const v = parseFloat(String(s || '').trim().replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(v) ? v : 0;
};
const iso = (d) => {
  const m = String(d || '').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[1] < 1 || +m[1] > 31) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
};

function parseCsv(texto, soltarPrimeira, soltarUltima) {
  const linhas = texto.split(/\r?\n/);
  if (soltarPrimeira) linhas.shift(); // pedaço cortado no começo
  if (soltarUltima) linhas.pop();     // pedaço cortado no fim
  const rows = [];
  for (const l of linhas) {
    const c = l.split(';');
    if (c.length < 8 || /^Tipo/i.test(c[0])) continue;
    const base = iso(c[2]), venc = iso(c[1]);
    if (!base || !venc) continue;
    rows.push({ t: c[0].trim(), v: venc, d: base, tc: num(c[3]), tv: num(c[4]), pc: num(c[5]), pv: num(c[6]), pb: num(c[7]) });
  }
  return rows;
}

function ultimoDia(rows) {
  if (!rows.length) return null;
  const ultima = rows.reduce((m, r) => (r.d > m ? r.d : m), '');
  return { data: ultima, itens: rows.filter((r) => r.d === ultima).map(({ d, ...r }) => r) };
}

const json = (obj, status = 200, cache = 'public, max-age=1800') =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cache },
  });

// Lê só um pedaço do arquivo: o começo ("inicio") ou o fim ("fim"), mesmo que o servidor ignore o Range.
async function lerPedaco(resp, max, modo) {
  const rd = resp.body.getReader();
  let partes = [], total = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    if (modo === 'inicio') {
      partes.push(value); total += value.length;
      if (total >= max) { try { await rd.cancel(); } catch (_) {} break; }
    } else {
      partes.push(value); total += value.length;
      while (partes.length > 1 && total - partes[0].length >= max) total -= partes.shift().length;
    }
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of partes) { out.set(p, o); o += p.length; }
  const cortado = modo === 'inicio' ? out.subarray(0, max) : out.subarray(Math.max(0, out.length - max));
  return new TextDecoder('utf-8').decode(cortado);
}

async function baixar(range) {
  return fetch(CSV, { headers: { Range: range, 'User-Agent': 'Mozilla/5.0 (compatible; WSGestao/1.0)' } });
}

async function tesouro(request) {
  const cache = caches.default;
  const chave = new Request(new URL(request.url).origin + '/tesouro-v2');
  const salvo = await cache.match(chave);
  if (salvo) return salvo;
  const TAM = 150000;
  let rIni, rFim;
  try {
    [rIni, rFim] = await Promise.all([baixar('bytes=0-' + (TAM - 1)), baixar('bytes=-' + TAM)]);
  } catch (e) {
    return json({ erro: 'Falha ao acessar o Tesouro Transparente' }, 502, 'no-store');
  }
  for (const r of [rIni, rFim]) {
    if (r.status !== 206 && r.status !== 200) return json({ erro: 'Tesouro Transparente respondeu HTTP ' + r.status }, 502, 'no-store');
  }
  // o arquivo está em ordem de data decrescente (mais novo no começo); lemos começo e fim para não depender disso
  const [ini, fim] = await Promise.all([lerPedaco(rIni, TAM, 'inicio'), lerPedaco(rFim, TAM, 'fim')]);
  const rows = parseCsv(ini, false, true).concat(parseCsv(fim, true, false));
  const dados = ultimoDia(rows);
  if (!dados) return json({ erro: 'Não consegui ler os preços' }, 502, 'no-store');
  const resp = json(dados);
  await cache.put(chave, resp.clone());
  return resp;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/tesouro' && request.method === 'GET') return tesouro(request);
    return env.ASSETS.fetch(request);
  },
};
