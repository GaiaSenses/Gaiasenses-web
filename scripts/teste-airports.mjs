/**
 * E2E repetível do bug do Airports no /map3: a obra usa Tone.js (não Pd nem mp3) e continuava
 * tocando depois que a pessoa saía dela.
 *
 * O áudio é medido na SAÍDA do navegador, sem caixa de som e sem microfone (WSL2): toda ligação
 * a um `AudioDestinationNode` também alimenta um `AnalyserNode`, e o RMS é lido dele. Só contam
 * contextos `running` (o analisador de um contexto fechado guarda o último quadro).
 *
 * Casos:
 * 1. Controle positivo: um oscilador com ganho 0,3 dá RMS ≈ 0,212 com o relógio andando.
 * 2. Back: com o Airports tocando, o botão Back leva ao mapa e o som para.
 * 3. ESC: o mesmo pela tecla ESC (ela aciona o Back).
 * 4. Troca de obra: depois do Airports, abrir o bonfire (mp3) não deixa o Tone soando junto.
 * 5. Reabrir: sair e abrir o Airports de novo deixa uma ligação só do Tone com a saída (antes
 *    o grafo antigo continuava vivo e a música dobrava).
 *
 * Fora da CI. Rodar com o `npm run dev` de pé: `node scripts/teste-airports.mjs`.
 * Variáveis: BASE (default http://localhost:3000) e CHROME (default /usr/bin/google-chrome).
 */
import { chromium } from "playwright-core";

const BASE = process.env.BASE ?? "http://localhost:3000";
const CHROME =
  process.env.CHROME ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");
const MAPA = `${BASE}/pt/map3?lat=-23.55&lng=-46.63&mode=map`;
const SILENCIO = 1e-4;

/** Roda antes de qualquer script da página. */
function instrumentar() {
  window.__taps = [];
  window.__ctxs = [];
  if (navigator.mediaDevices) {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () => Promise.reject(new DOMException("bloqueado pelo teste", "NotAllowedError")),
      configurable: true,
    });
  }
  const registrar = (ctx) => {
    if (ctx && !window.__ctxs.includes(ctx)) window.__ctxs.push(ctx);
  };
  for (const nome of ["AudioContext", "webkitAudioContext"]) {
    const Orig = window[nome];
    if (!Orig) continue;
    const P = new Proxy(Orig, {
      construct(alvo, args, novo) {
        const ctx = Reflect.construct(alvo, args, novo === P ? alvo : novo);
        registrar(ctx);
        return ctx;
      },
    });
    window[nome] = P;
  }
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  AudioNode.prototype.connect = function (dest, saida) {
    const r = connect.apply(this, arguments);
    try {
      if (dest instanceof AudioDestinationNode) {
        registrar(this.context);
        const an = this.context.createAnalyser();
        an.fftSize = 2048;
        connect.call(this, an, saida ?? 0);
        window.__taps.push({ no: this, an, ctx: this.context, viva: true, tipo: this.constructor.name });
      }
    } catch {}
    return r;
  };
  // Uma ligação com a saída deixa de contar quando o nó se desliga dela (ou de tudo).
  AudioNode.prototype.disconnect = function (dest) {
    const r = disconnect.apply(this, arguments);
    try {
      if (dest === undefined || dest instanceof AudioDestinationNode) {
        for (const t of window.__taps) {
          if (t.no === this && t.viva) {
            t.viva = false;
            disconnect.call(this, t.an);
          }
        }
      }
    } catch {}
    return r;
  };
  const rms = (an) => {
    const b = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(b);
    let s = 0;
    for (let i = 0; i < b.length; i++) s += b[i] * b[i];
    return Math.sqrt(s / b.length);
  };
  // Só o Tone conta: o contexto que liga um AudioWorkletNode à saída é o do Pd (o patch do
  // mapa, que a tela de título liga). O Tone liga dezenas de nós internos à saída (~90 com um
  // Airports só); quando um Airports antigo fica vivo, esse número salta.
  window.__medir = () => {
    const doPd = new Set(window.__taps.filter((t) => t.tipo === "AudioWorkletNode").map((t) => t.ctx));
    const ativas = window.__taps.filter((t) => t.viva && t.ctx.state === "running" && !doPd.has(t.ctx));
    return {
      rms: ativas.reduce((max, t) => Math.max(max, rms(t.an)), 0),
      ligacoesVivas: ativas.length,
      contextos: window.__ctxs.map((c) => c.state),
    };
  };
}

/**
 * Um navegador por caso, não só um contexto: no WSL2 com SwiftShader, depois que o Tone do
 * Airports toca, o processo inteiro do Chrome às vezes para de atender cliques — inclusive em
 * contextos novos. Isolado, cada caso mede só o que fez.
 */
let navegador = null;
async function abrirNavegador() {
  navegador = await chromium.launch({
    executablePath: CHROME,
    args: ["--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
}

let falhas = 0;
let gravacoes = 0;
function conferir(caso, ok, texto) {
  if (!ok) falhas++;
  console.log(`${ok ? "ok   " : "FALHA"} [${caso}] ${texto}`);
}
const f4 = (x) => x.toFixed(4);

async function novaPagina() {
  const contexto = await navegador.newContext({ viewport: { width: 1280, height: 800 } });
  await contexto.route(/supabase\.co|\/rest\/v1\//, async (route) => {
    if (["POST", "PATCH", "PUT", "DELETE"].includes(route.request().method())) gravacoes++;
    await route.fulfill({ status: 201, contentType: "application/json", body: "[]" });
  });
  await contexto.addInitScript(instrumentar);
  const page = await contexto.newPage();
  return { contexto, page };
}

/** Executa um passo e, se falhar, diz qual foi. */
async function passo(rotulo, fn) {
  try {
    return await fn();
  } catch (e) {
    throw new Error(`${rotulo}: ${String(e.message ?? e).split("\n")[0]}`);
  }
}

/**
 * No /map3 a URL muda na hora, mas o player só sai da tela quando a resposta do servidor chega
 * (o page.tsx é um server component): só então o Airports desmonta. Espera isso de verdade.
 */
async function esperarAirportsSair(page) {
  await passo("esperar o Airports sair da tela", () =>
    page.waitForFunction(() => !document.body.innerText.includes("Discrete Music from Brian Eno"), null, { timeout: 30000 }),
  );
}

/** O maior RMS na saída numa janela de `seg` segundos. */
async function rmsMaximo(page, seg) {
  let max = 0;
  for (let i = 0; i < seg * 5; i++) {
    max = Math.max(max, (await page.evaluate(() => window.__medir())).rms);
    await page.waitForTimeout(200);
  }
  return max;
}

/**
 * Abre uma obra como o botão do popup faz no fim (um router.push para o player), sem recarregar
 * a página: o gesto da pessoa (o clique em Iniciar) continua valendo para o áudio. O botão do
 * popup em si não serve aqui: ele fica desabilitado enquanto o patch Pd do mapa inicia, e no
 * headless isso às vezes passa de 30 s.
 */
async function abrir(page, id) {
  await passo(`abrir ${id}`, () =>
    page.evaluate((id) => window.next.router.push(`/pt/map3?lat=-23.55&lng=-46.63&mode=player&composition=${id}&play=true`), id),
  );
  await passo(`esperar o player de ${id}`, () => page.waitForURL(new RegExp(`mode=player.*composition=${id}|composition=${id}.*mode=player`), { timeout: 30000 }));
}

/** Abre o mapa, passa da tela de título e põe o Airports para tocar; confere que ele soa. */
async function airportsTocando(page, caso) {
  await page.goto(MAPA, { waitUntil: "domcontentloaded", timeout: 120000 });
  await passo("clicar em Iniciar", () => page.getByRole("button", { name: "Iniciar" }).click({ timeout: 60000 }));
  await page.waitForTimeout(2500);
  await abrir(page, "airports");
  // O Airports passa por um delay de 6 s antes de chegar à saída.
  await page.waitForTimeout(6000);
  const rms = await rmsMaximo(page, 6);
  const { ligacoesVivas } = await page.evaluate(() => window.__medir());
  conferir(caso, rms > SILENCIO, `antes: Airports tocando, RMS máx ${f4(rms)} na saída, ${ligacoesVivas} ligações do Tone vivas`);
  return ligacoesVivas;
}

async function controlePositivo() {
  const { contexto, page } = await novaPagina();
  await page.goto(`${BASE}/pt/privacidade`, { waitUntil: "domcontentloaded", timeout: 120000 });
  const r = await page.evaluate(async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    g.gain.value = 0.3;
    osc.connect(g).connect(ctx.destination);
    osc.start();
    const t0 = ctx.currentTime;
    await new Promise((res) => setTimeout(res, 600));
    return { rms: window.__medir().rms, t0, t1: ctx.currentTime };
  });
  conferir(1, Math.abs(r.rms - 0.212) < 0.01 && r.t1 > r.t0, `controle positivo: RMS ${f4(r.rms)} (esperado 0,212), relógio ${r.t0.toFixed(3)} → ${r.t1.toFixed(3)} s`);
  await contexto.close();
}

async function sair(caso, como, acao) {
  const { contexto, page } = await novaPagina();
  await airportsTocando(page, caso);
  await passo(`sair por ${como}`, () => acao(page));
  await passo("esperar o mapa", () => page.waitForURL(/mode=map/, { timeout: 30000 }));
  await esperarAirportsSair(page);
  await page.waitForTimeout(1000);
  const rms = await rmsMaximo(page, 4);
  conferir(caso, rms <= SILENCIO, `${como}: no mapa, RMS máx ${f4(rms)} na saída (silêncio é ≤ ${SILENCIO})`);
  await contexto.close();
}

async function troca() {
  const { contexto, page } = await novaPagina();
  await airportsTocando(page, 4);
  await passo("clicar em Back", () => page.locator("button", { hasText: "Back" }).first().click());
  await passo("esperar o mapa", () => page.waitForURL(/mode=map/, { timeout: 30000 }));
  await esperarAirportsSair(page);
  await abrir(page, "bonfire");
  await page.waitForTimeout(5000);
  // O mp3 do bonfire não passa pelo Web Audio: o que soa na saída do Web Audio é o Tone.
  const rms = await rmsMaximo(page, 4);
  conferir(4, rms <= SILENCIO, `bonfire aberto depois do Airports: RMS máx do Web Audio ${f4(rms)} (o Tone não pode estar soando junto)`);
  await contexto.close();
}

async function reabrir() {
  const { contexto, page } = await novaPagina();
  const primeira = await airportsTocando(page, 5);
  await passo("clicar em Back", () => page.locator("button", { hasText: "Back" }).first().click());
  await passo("esperar o mapa", () => page.waitForURL(/mode=map/, { timeout: 30000 }));
  await esperarAirportsSair(page);
  await abrir(page, "airports");
  await page.waitForTimeout(6000);
  const rms = await rmsMaximo(page, 6);
  const { ligacoesVivas } = await page.evaluate(() => window.__medir());
  conferir(
    5,
    ligacoesVivas <= primeira && rms > SILENCIO,
    `Airports reaberto: ${ligacoesVivas} ligações do Tone vivas (na 1ª vez, no mesmo instante: ${primeira}; mais que isso é o grafo antigo somando), RMS máx ${f4(rms)}`,
  );
  await contexto.close();
}

/** Cada caso roda isolado: a falha de um não impede os outros. */
async function caso(numero, fn) {
  await abrirNavegador();
  try {
    await fn();
  } catch (e) {
    conferir(numero, false, `execução: ${String(e).split("\n")[0]}`);
  } finally {
    await navegador.close().catch(() => {});
  }
}

await caso(1, controlePositivo);
await caso(2, () => sair(2, "Back", (page) => page.locator("button", { hasText: "Back" }).first().click()));
await caso(3, () => sair(3, "ESC", (page) => page.keyboard.press("Escape")));
await caso(4, troca);
await caso(5, reabrir);
// Fechar uma obra no /map3 registra o que tocou (DataSender). Aqui toda escrita é interceptada:
// nada chega ao Supabase.
console.log(`info  [GaiaLogs] escritas interceptadas (nenhuma chegou ao Supabase): ${gravacoes}`);
console.log(falhas === 0 ? "\ntodas as conferências passaram" : `\n${falhas} conferência(s) falharam`);
process.exit(falhas === 0 ? 0 : 1);
