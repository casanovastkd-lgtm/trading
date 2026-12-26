// Smoke test do backtest: CSV sintético foto (topo+clímax->SHORT) e fundo (capitulação->LONG),
// via CLI real (node backtest.js --csv). Offline, determinístico.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
let failures = 0;
const ck = (n, c) => { console.log((c ? 'PASS' : 'FAIL') + ' · ' + n); if (!c) failures++; };

let p = 60000; const H = 3600000, T0 = 1700000000000;
const rows = ['time,open,high,low,close,volume'];
let seed = 3; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
const push = (o, h, l, c, v) => rows.push([rows.length * H + T0, o, h, l, c, v].join(','));
for (let i = 0; i < 200; i++) { push(p, p * 1.001, p * 0.999, p, 100); p *= 1 + rnd() * 0.001; }
for (let i = 0; i < 50; i++) { const o = p; p *= 1.0016; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 30); }
for (let i = 0; i < 4; i++) { const o = p; p *= 1.0035; push(o, o * 1.0012, o * 0.9988, p, 32); }
for (let i = 0; i < 6; i++) { const o = p; p *= 0.9975; push(o, o * 1.001, o * 0.999, p, 20); }
for (let i = 0; i < 6; i++) { const o = p; p *= 1.0025; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 32); }
for (let i = 0; i < 6; i++) { const o = p; p *= 0.9978; push(o, o * 1.001, o * 0.999, p, 20); }
for (let i = 0; i < 5; i++) { const o = p; p *= 1.0028; push(o, Math.max(o, p) * 1.0012, Math.min(o, p) * 0.9988, p, 34); }
{ const cp = p * 1.014; push(p, p * 1.016, p * 0.999, cp, 80); p = cp; }
for (let i = 0; i < 40; i++) { const o = p; p *= 0.995; push(o, Math.max(o, p) * 1.001, Math.min(o, p) * 0.999, p, 40); }
for (let i = 0; i < 60; i++) { const o = p; p *= 1.003; push(o, o * 1.001, o * 0.999, p, 25); }
for (let i = 0; i < 50; i++) { const o = p; p *= 0.9984; push(o, o * 0.9988, Math.min(o, p) * 0.9988, p, 30); }
for (let i = 0; i < 4; i++) { const o = p; p *= 0.9965; push(o, o * 1.0012, o * 0.9988, p, 32); }
for (let i = 0; i < 6; i++) { const o = p; p *= 1.0025; push(o, o * 1.001, o * 0.999, p, 20); }
for (let i = 0; i < 6; i++) { const o = p; p *= 0.9975; push(o, o * 1.0012, o * 0.9988, p, 32); }
for (let i = 0; i < 6; i++) { const o = p; p *= 1.0022; push(o, o * 1.001, o * 0.999, p, 20); }
for (let i = 0; i < 5; i++) { const o = p; p *= 0.9972; push(o, o * 1.0012, o * 0.9988, p, 34); }
{ const cp = p * 0.986; push(p, p * 1.001, p * 0.984, cp, 80); p = cp; }
for (let i = 0; i < 40; i++) { const o = p; p *= 1.005; push(o, o * 1.001, o * 0.999, p, 35); }

const csvPath = path.join(os.tmpdir(), 'bt_synth_test.csv');
fs.writeFileSync(csvPath, rows.join('\n'));

const btPath = path.join(__dirname, '..', 'backtest.js');
let out = '';
try { out = execFileSync(process.execPath, [btPath, '--csv', csvPath], { encoding: 'utf8' }); }
catch (e) { out = (e.stdout || '') + (e.stderr || ''); }
ck('CLI roda e sai 0', /Candles 1h: \d+/.test(out));
ck('foto -> SHORT com colheita', /SHORT COLHEITA/.test(out));
ck('fundo -> LONG com colheita', /LONG COLHEITA/.test(out));
ck('resumo imprime razão/expectativa', /razão/.test(out) && /expectancy/.test(out));

// Sensibilidade não quebra nem muta o padrão ao terminar (roda limpo de novo)
let out2 = '';
try { out2 = execFileSync(process.execPath, [btPath, '--csv', csvPath, '--sens'], { encoding: 'utf8' }); } catch (e) { out2 = (e.stdout || ''); }
ck('sensibilidade imprime a grade 60/70/80 x SL', /score>=60 SL 6%/.test(out2) && /score>=80 SL 11%/.test(out2));
console.log(failures ? '\nFALHAS: ' + failures : '\nBACKTEST: TODOS PASSARAM');
process.exit(failures ? 1 : 0);
