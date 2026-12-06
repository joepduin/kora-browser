import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

async function startCrossOriginServer() {
  const submissions = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname === '/api/cross-submit') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        submissions.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><body style="font-family:sans-serif;margin:12px;">
      <h2>Cross-Origin Widget Survey</h2>
      <div role="progressbar" aria-valuenow="75" aria-valuemax="100" style="padding:4px 8px;background:#e5e7eb;margin-bottom:10px;width:220px;">75%</div>

      <div style="margin-bottom:12px;">
        <div><strong>Sleep naar Top 1:</strong></div>
        <div style="display:flex;gap:14px;margin-top:6px;">
          <div id="drag-src" draggable="true" style="padding:8px 14px;background:#dbeafe;border:1px solid #2563eb;cursor:grab;">Prioriteit A</div>
          <div id="drop-zone" tabindex="0" style="padding:8px 18px;background:#f3f4f6;border:2px dashed #6b7280;min-width:130px;">Top 1</div>
        </div>
      </div>

      <div style="margin-bottom:12px;">
        <div><strong>ARIA Score (kies 8):</strong> <span id="aria-val">2</span></div>
        <div id="aria-slider" role="slider" tabindex="0" aria-label="Tevredenheid" aria-valuemin="0" aria-valuemax="10" aria-valuenow="2"
             style="width:220px;height:24px;background:#d1d5db;border-radius:4px;cursor:pointer;margin-top:4px;"></div>
      </div>

      <div class="likert-matrix" aria-label="Beoordeling" style="margin-bottom:12px;">
        <div class="likert-header" style="display:flex;gap:12px;font-weight:bold;margin-bottom:4px;">
          <span style="min-width:80px;">Onderdeel</span><span>Slecht</span><span>Goed</span>
        </div>
        <div role="radiogroup" aria-label="Service" style="display:flex;gap:12px;margin:4px 0;align-items:center;">
          <span style="min-width:80px;">Service</span>
          <div role="radio" tabindex="0" aria-checked="false" data-row="Service" data-val="Slecht" style="padding:4px 10px;border:1px solid #888;cursor:pointer;">Slecht</div>
          <div role="radio" tabindex="0" aria-checked="false" data-row="Service" data-val="Goed" style="padding:4px 10px;border:1px solid #888;cursor:pointer;">Goed</div>
        </div>
        <div role="radiogroup" aria-label="Snelheid" style="display:flex;gap:12px;margin:4px 0;align-items:center;">
          <span style="min-width:80px;">Snelheid</span>
          <div role="radio" tabindex="0" aria-checked="false" data-row="Snelheid" data-val="Slecht" style="padding:4px 10px;border:1px solid #888;cursor:pointer;">Slecht</div>
          <div role="radio" tabindex="0" aria-checked="false" data-row="Snelheid" data-val="Goed" style="padding:4px 10px;border:1px solid #888;cursor:pointer;">Goed</div>
        </div>
      </div>

      <button type="button" id="cross-submit">Verstuur iframe</button>

      <script>
        let dragged = false;
        let ariaSlider = '2';
        let likert = '';

        const dragSrc = document.getElementById('drag-src');
        const dropZone = document.getElementById('drop-zone');
        dragSrc.addEventListener('dragstart', (e) => {
          if (e.dataTransfer) e.dataTransfer.setData('text/plain', 'Prioriteit A');
        });
        dropZone.addEventListener('dragover', (e) => e.preventDefault());
        dropZone.addEventListener('drop', (e) => {
          e.preventDefault();
          const val = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
          dragged = (val === 'Prioriteit A' || val === '');
          dropZone.textContent = 'Top 1: Prioriteit A';
        });

        const sliderEl = document.getElementById('aria-slider');
        const ariaValEl = document.getElementById('aria-val');
        function setSlider(n) {
          const clamped = Math.max(0, Math.min(10, Math.round(n)));
          ariaSlider = String(clamped);
          sliderEl.setAttribute('aria-valuenow', ariaSlider);
          ariaValEl.textContent = ariaSlider;
        }
        sliderEl.addEventListener('click', (e) => {
          const r = sliderEl.getBoundingClientRect();
          const ratio = r.width > 0 ? (e.clientX - r.left) / r.width : 0.5;
          setSlider(ratio * 10);
        });
        sliderEl.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight') setSlider(Number(ariaSlider) + 1);
          if (e.key === 'ArrowLeft') setSlider(Number(ariaSlider) - 1);
        });

        document.querySelectorAll('[role="radio"]').forEach((opt) => {
          opt.addEventListener('click', () => {
            const row = opt.getAttribute('data-row');
            document.querySelectorAll('[role="radio"][data-row="' + row + '"]').forEach((o) => {
              o.setAttribute('aria-checked', 'false');
            });
            opt.setAttribute('aria-checked', 'true');
            if (row === 'Service') likert = opt.getAttribute('data-val') || '';
          });
        });

        document.getElementById('cross-submit').addEventListener('click', async () => {
          await fetch('/api/cross-submit', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dragged, ariaSlider, likert }),
          });
          window.top.postMessage({ type: 'cross-done' }, '*');
        });
      </script>
    </body></html>`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}`, submissions };
}

async function startSurveyServer(crossOriginBaseUrl) {
  const submissions = [];
  const blauwSubmissions = [];
  const autoAdvanceSubmissions = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname === '/api/submit') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        submissions.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/blauw-check') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        blauwSubmissions.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/auto-advance') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        autoAdvanceSubmissions.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

    if (url.pathname === '/login') {
      res.end(`<!doctype html>
      <html><body>
        <h1>Survey Portal Login</h1>
        <form id="login-form">
          <label for="email">E-mailadres</label>
          <input id="email" type="text" name="email" />
          <label for="pw">Wachtwoord</label>
          <input id="pw" type="password" name="password" />
          <button id="login-btn" type="submit">Inloggen</button>
        </form>
        <script>
          document.getElementById('login-form').addEventListener('submit', (e) => {
            e.preventDefault();
            const em = document.getElementById('email').value;
            const pw = document.getElementById('pw').value;
            if (!em || !pw) return;
            localStorage.setItem('session_user', em);
            document.cookie = 'survey_auth=' + encodeURIComponent(em) + '; path=/';
            location.href = '/survey';
          });
        </script>
      </body></html>`);
      return;
    }

    if (url.pathname === '/survey') {
      const navLinks =
        '<a id="nav-start-link" href="#nav-start">Start</a> ' +
        Array.from({ length: 35 }, (_, i) => `<a href="#nav-${i}">Menu ${i}</a>`).join(' ');
      res.end(`<!doctype html>
      <html><body>
        <nav aria-label="Hoofdmenu" style="font-size:12px;margin-bottom:8px;">${navLinks}</nav>
        <div class="grecaptcha-badge" data-size="invisible" style="width:1px;height:1px;opacity:0;">reCAPTCHA v3</div>
        <main>
        <h1>Klanttevredenheidsonderzoek</h1>
        <p id="logged-user"></p>

        <article style="margin-bottom:10px;">
          <h3>Snel onderzoek · 150 pts</h3>
          <button id="main-start-btn" type="button">Start</button>
        </article>

        <div>
          <p>Kies uw voorkeursplan:</p>
          <div id="plan-card" role="button" tabindex="0" style="display:inline-block;padding:8px 14px;border:1px solid #444;cursor:pointer;background:#eef;">Kies Pro Plan</div>
        </div>

        <fieldset>
          <legend>Abonnementstier</legend>
          <label style="cursor:pointer;">
            <input type="radio" id="tier-plus" name="tier" value="plus" style="position:absolute;width:1px;height:1px;opacity:0;" />
            <span>Plus Pakket</span>
          </label>
          <label style="cursor:pointer;">
            <input type="radio" id="tier-basic" name="tier" value="basic" style="position:absolute;width:1px;height:1px;opacity:0;" />
            <span>Basis Pakket</span>
          </label>
        </fieldset>

        <fieldset>
          <legend>Hoe vaak winkelt u online?</legend>
          <label><input type="radio" name="freq" value="wekelijks" /> Wekelijks</label>
          <label><input type="radio" name="freq" value="maandelijks" /> Maandelijks</label>
        </fieldset>

        <fieldset>
          <legend>Welke diensten gebruikt u?</legend>
          <label><input type="checkbox" id="svc-netflix" value="Netflix" /> Netflix</label>
          <label><input type="checkbox" id="svc-spotify" value="Spotify" /> Spotify</label>
        </fieldset>

        <div>
          <label for="prov">Provincie</label>
          <select id="prov">
            <option value="">Kies...</option>
            <option value="Noord-Holland">Noord-Holland</option>
            <option value="Utrecht">Utrecht</option>
            <option value="Gelderland">Gelderland</option>
          </select>
        </div>

        <div>
          <label for="score">Tevredenheid (1-10)</label>
          <input id="score" type="range" min="1" max="10" value="5" style="width:220px;" />
        </div>

        <div>
          <p>Sleep item A naar zone B (ranking):</p>
          <div id="drag-a" data-draggable="true" style="width:140px;height:32px;background:#ddd;margin-bottom:8px;">Prioriteit 1</div>
          <div id="drop-b" style="width:140px;height:40px;border:2px dashed #666;">Doelzone</div>
        </div>

        <div>
          <label for="notes">Opmerking</label>
          <textarea id="notes"></textarea>
        </div>

        <a href="/extra" target="_blank">Open extra voorwaarden</a>
        <button id="submit-survey" type="button">Verstuur antwoorden</button>
        </main>

        <script>
          document.getElementById('logged-user').textContent =
            'Ingelogd als: ' + (localStorage.getItem('session_user') || 'gast');
          let mainStartClicked = false;
          let navStartClicked = false;
          document.getElementById('nav-start-link').addEventListener('click', (e) => {
            e.preventDefault();
            navStartClicked = true;
          });
          document.getElementById('main-start-btn').addEventListener('click', () => {
            mainStartClicked = true;
          });
          let planSelected = false;
          document.getElementById('plan-card').addEventListener('click', () => {
            planSelected = true;
            document.getElementById('plan-card').setAttribute('data-selected', 'true');
          });
          let dragged = false;
          let dragging = false;
          const da = document.getElementById('drag-a');
          const db = document.getElementById('drop-b');
          da.addEventListener('mousedown', () => { dragging = true; });
          window.addEventListener('mouseup', (e) => {
            if (!dragging) return;
            dragging = false;
            const r = db.getBoundingClientRect();
            if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
              dragged = true;
              db.textContent = 'Gedropt!';
            }
          });

          document.getElementById('submit-survey').addEventListener('click', async () => {
            const payload = {
              user: localStorage.getItem('session_user'),
              cookie: document.cookie,
              mainStartClicked,
              navStartClicked,
              planSelected,
              tier: document.querySelector('input[name="tier"]:checked')?.value || '',
              freq: document.querySelector('input[name="freq"]:checked')?.value || '',
              netflix: document.getElementById('svc-netflix').checked,
              prov: document.getElementById('prov').value,
              score: document.getElementById('score').value,
              dragged,
              notes: document.getElementById('notes').value
            };
            await fetch('/api/submit', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload)
            });
            location.href = '/blauw-check';
          });
        </script>
      </body></html>`);
      return;
    }

    if (url.pathname === '/blauw-check') {
      res.end(`<!doctype html>
      <html><body>
        <div class="blauw-page" style="font-family:sans-serif;max-width:720px;margin:20px auto;">
          <div class="blauw-header" style="display:flex;justify-content:space-between;margin-bottom:16px;">
            <div>blauw</div>
            <div><button type="button">A+</button> <button type="button">a-</button></div>
          </div>
          <div class="question-block">
            <div class="prompt-line"><b>Hier volgt een controle vraag.</b> Wilt u het cijfer <b>twintig</b> aanklikken?</div>
            <div class="answer-bar" data-val="1" style="cursor:pointer;padding:10px 14px;margin:8px 0;background:#ececec;">
              <input type="radio" name="ctrl" value="1" style="display:none;" /><span>1</span>
            </div>
            <div class="answer-bar" data-val="10" style="cursor:pointer;padding:10px 14px;margin:8px 0;background:#ececec;">
              <input type="radio" name="ctrl" value="10" style="display:none;" /><span>10</span>
            </div>
            <div class="answer-bar" data-val="20" style="cursor:pointer;padding:10px 14px;margin:8px 0;background:#ececec;">
              <input type="radio" name="ctrl" value="20" style="display:none;" /><span>20</span>
            </div>
            <div class="answer-bar" data-val="30" style="cursor:pointer;padding:10px 14px;margin:8px 0;background:#ececec;">
              <input type="radio" name="ctrl" value="30" style="display:none;" /><span>30</span>
            </div>
          </div>
          <div class="extra-patterns" style="margin-top:14px;">
            <div>Kies extra testopties:</div>
            <div style="position:relative;">
              <input id="off-left-a" type="radio" name="offleft" value="alpha" style="position:absolute;left:-9999px;width:16px;height:16px;" />
              <label for="off-left-a" style="cursor:pointer;">Offleft Alpha</label>
            </div>
            <div>
              <input id="bare-opt-b" type="radio" name="Q_bare" value="b" />
              <span>Optie B</span>
            </div>
          </div>
          <div style="margin-top:20px;">
            <button type="button" id="blauw-prev">Vorige</button>
            <button type="button" id="blauw-next">Volgende</button>
          </div>
          <footer style="margin-top:20px;font-size:12px;">powered by Blauw Research</footer>
        </div>
        <script>
          document.querySelectorAll('.answer-bar').forEach((bar) => {
            bar.addEventListener('click', () => {
              document.querySelectorAll('.answer-bar').forEach((b) => b.classList.remove('selected'));
              bar.classList.add('selected');
              const r = bar.querySelector('input[type="radio"]');
              if (r) r.checked = true;
            });
          });
          document.getElementById('blauw-next').addEventListener('click', async () => {
            const payload = {
              ctrl: document.querySelector('input[name="ctrl"]:checked')?.value || '',
              offLeft: document.querySelector('input[name="offleft"]:checked')?.value || '',
              bare: document.querySelector('input[name="Q_bare"]:checked')?.value || '',
            };
            await fetch('/api/blauw-check', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            location.href = '/auto-advance';
          });
        </script>
      </body></html>`);
      return;
    }

    if (url.pathname === '/auto-advance') {
      res.end(`<!doctype html>
      <html><body>
        <div id="aa-shell" style="font-family:sans-serif;max-width:680px;margin:24px auto;">
          <div id="aa-q1">
            <div>Wat is uw favoriete vervoermiddel?</div>
            <div class="aa-opt-1" data-val="Auto" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q1" value="Auto" style="display:none;" /><span>Auto</span></div>
            <div class="aa-opt-1" data-val="Fiets" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q1" value="Fiets" style="display:none;" /><span>Fiets</span></div>
            <div class="aa-opt-1" data-val="Trein" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q1" value="Trein" style="display:none;" /><span>Trein</span></div>
            <div class="aa-opt-1" data-val="Bus" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q1" value="Bus" style="display:none;" /><span>Bus</span></div>
          </div>
          <div id="aa-q2" style="display:none;">
            <div>Hoe vaak reist u per week?</div>
            <div class="aa-opt-2" data-val="Dagelijks" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q2" value="Dagelijks" style="display:none;" /><span>Dagelijks</span></div>
            <div class="aa-opt-2" data-val="Wekelijks" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q2" value="Wekelijks" style="display:none;" /><span>Wekelijks</span></div>
            <div class="aa-opt-2" data-val="Maandelijks" style="cursor:pointer;padding:10px;margin:6px 0;background:#eee;"><input type="radio" name="aa_q2" value="Maandelijks" style="display:none;" /><span>Maandelijks</span></div>
          </div>
          <div style="margin-top:16px;">
            <button type="button" id="aa-next">Volgende</button>
          </div>
        </div>
        <script>
          let aaStage = 1;
          let q1Choice = '';
          let q2Choice = '';
          let prematureNextClicks = 0;
          document.querySelectorAll('.aa-opt-1').forEach((el) => {
            el.addEventListener('click', () => {
              q1Choice = el.getAttribute('data-val') || '';
              const r = el.querySelector('input[type="radio"]');
              if (r) r.checked = true;
              setTimeout(() => {
                aaStage = 2;
                document.getElementById('aa-q1').style.display = 'none';
                document.getElementById('aa-q2').style.display = 'block';
              }, 200);
            });
          });
          document.querySelectorAll('.aa-opt-2').forEach((el) => {
            el.addEventListener('click', () => {
              q2Choice = el.getAttribute('data-val') || '';
              const r = el.querySelector('input[type="radio"]');
              if (r) r.checked = true;
            });
          });
          document.getElementById('aa-next').addEventListener('click', async () => {
            if (aaStage === 1 || (aaStage === 2 && !q2Choice)) {
              prematureNextClicks++;
              return;
            }
            await fetch('/api/auto-advance', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ q1: q1Choice, q2: q2Choice, prematureNextClicks }),
            });
            location.href = '/iframe-host';
          });
        </script>
      </body></html>`);
      return;
    }

    if (url.pathname === '/iframe-host') {
      res.end(`<!doctype html><html><body style="font-family:sans-serif;margin:16px;">
        <h1>Externe Enquête</h1>
        <iframe src="${crossOriginBaseUrl}/cross-survey" style="width:100%;height:560px;border:1px solid #cbd5e1;"></iframe>
        <script>
          window.addEventListener('message', (e) => {
            if (e.data && e.data.type === 'cross-done') {
              location.href = '/popup-launcher';
            }
          });
        </script>
      </body></html>`);
      return;
    }

    if (url.pathname === '/popup-launcher') {
      res.end(`<!doctype html><html><body style="font-family:sans-serif;padding:24px;">
        <h1>Vervolg Survey</h1>
        <p>Klik op onderstaande knop om het laatste deel in een nieuw tabblad te openen.</p>
        <button id="open-survey-tab" type="button" onclick="window.open('/done', '_blank')">Start vervolg-enquête</button>
      </body></html>`);
      return;
    }

    if (url.pathname === '/extra') {
      res.end('<html><body><h1>Extra informatie tabblad</h1></body></html>');
      return;
    }

    if (url.pathname === '/captcha') {
      res.end(`<html><body>
        <h1>Beveiligingscontrole</h1>
        <div class="g-recaptcha" style="width:300px;height:78px;border:1px solid #999;">Ik ben geen robot</div>
      </body></html>`);
      return;
    }

    res.end('<html><body><h1>Bedankt voor het invullen!</h1></body></html>');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}`, submissions, blauwSubmissions, autoAdvanceSubmissions };
}

async function startMockOpenAIServer(surveyBaseUrl) {
  const capturedPayloads = [];
  const turnCounters = { agent1: 0, agent2: 0 };

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'e2e-worker' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = JSON.parse(raw);
      capturedPayloads.push(raw);

      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const sysMsg = String(msgs[0]?.content || '');
      const allText = msgs
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '')))
        .join('\n');
      const lastUserMsg = [...msgs].reverse().find((m) => m.role === 'user');
      const pageText =
        typeof lastUserMsg?.content === 'string'
          ? lastUserMsg.content
          : JSON.stringify(lastUserMsg?.content || '');
      const findId = (regex) => {
        for (const line of pageText.split('\n')) {
          if (regex.test(line)) {
            const m = line.match(/\[(\d+)\]/);
            if (m) return Number(m[1]);
          }
        }
        throw new Error(`Missing element matching ${regex} in:\n${pageText}`);
      };

      const isAgent2 = sysMsg.includes('Agent E2E 2');
      const key = isAgent2 ? 'agent2' : 'agent1';
      const step = turnCounters[key]++;

      let message;
      if (!isAgent2) {
        // Agent 1 flow
        if (step === 0) {
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_0',
                type: 'function',
                function: {
                  name: 'navigate',
                  arguments: JSON.stringify({ url: `${surveyBaseUrl}/login` }),
                },
              },
            ],
          };
        } else if (step === 1) {
          // Verify dynamic Vault prompt is present and call fill_credential WITHOUT explicit element IDs (auto-detect!)
          const m = allText.match(/vault_id="([^"]+)"[^\n]*Agent1/);
          const vaultId = m ? m[1] : '';
          assert.ok(vaultId, 'Expected vault_id for Agent1 in LLM prompt');
          assert.ok(pageText.includes('[VAULT LOGIN BESCHIKBAAR'), 'Expected dynamic [VAULT LOGIN BESCHIKBAAR] hint on login page');
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_1',
                type: 'function',
                function: {
                  name: 'fill_credential',
                  arguments: JSON.stringify({
                    vault_id: vaultId,
                  }),
                },
              },
            ],
          };
        } else if (step === 2) {
          // On /survey (below 35 nav links + invisible grecaptcha badge): verify region/context disambiguation and test click_text('Start') + React cursor:pointer div
          assert.ok(pageText.includes('(nav)'), 'Expected (nav) region marker in distilled DOM');
          assert.ok(
            pageText.includes('Snel onderzoek · 150 pts -> Start'),
            'Expected card heading context disambiguation on generic Start button'
          );
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_fact',
                type: 'function',
                function: {
                  name: 'save_persona_fact',
                  arguments: JSON.stringify({
                    category: 'Huisdieren',
                    fact: 'Heeft een Border Collie genaamd Bo',
                  }),
                },
              },
              {
                id: 'a1_card',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Klik op main Start-knop en React voorkeursplan kaart',
                    actions: [
                      { type: 'click_text', text: 'Start' },
                      { type: 'click_text', text: 'Kies Pro Plan' },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 3) {
          // Turn 3 on SAME /survey URL: full [PAGE] element IDs must still be visible below the 35-link navbar!
          const tierPlusId = findId(/Plus Pakket/i);
          const freqId = findId(/Wekelijks/i);
          const netflixId = findId(/Netflix/i);
          const provId = findId(/select.*Provincie|Provincie/i);
          const scoreId = findId(/range|Tevredenheid/i);
          const dragId = findId(/Prioriteit 1/i);
          const notesId = findId(/textarea/i);
          const submitId = findId(/Verstuur antwoorden/i);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_batch',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Complete survey in één batch invullen',
                    actions: [
                      { type: 'click', element_id: tierPlusId },
                      { type: 'check', element_id: freqId, checked: true },
                      { type: 'check', element_id: netflixId, checked: true },
                      { type: 'select', element_id: provId, value: 'Utrecht' },
                      { type: 'slider', element_id: scoreId, value: 9 },
                      { type: 'drag', element_id: dragId, offset_x: 0, offset_y: 44 },
                      { type: 'type', element_id: notesId, text: 'Zeer tevreden, heb ook een hond Bo.' },
                      { type: 'click', element_id: submitId },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 4) {
          // On /blauw-check: verify universal walkTextBlocks extracted pure <div><b> prompt AND all 3 survey radio patterns
          assert.ok(
            pageText.includes('Hier volgt een controle vraag. Wilt u het cijfer twintig aanklikken?'),
            `Expected Blauw control question in extracted [TEXT], got:\n${pageText}`
          );
          assert.ok(pageText.includes('div[radio] "1"'), 'Expected narrow custom radio tile "1"');
          assert.ok(pageText.includes('div[radio] "10"'), 'Expected custom radio tile "10"');
          assert.ok(pageText.includes('div[radio] "20"'), 'Expected custom radio tile "20"');
          assert.ok(pageText.includes('div[radio] "30"'), 'Expected custom radio tile "30"');
          assert.ok(pageText.includes('Offleft Alpha'), 'Expected off-left hidden radio <label> "Offleft Alpha"');
          assert.ok(pageText.includes('Optie B'), 'Expected sibling-labeled bare radio "Optie B"');

          const opt20Id = findId(/div\[radio\] "20"/);
          const offLeftId = findId(/Offleft Alpha/);
          const bareBId = findId(/Optie B/);
          const nextBtnId = findId(/button "Volgende"/);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_blauw',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Controlevraag twintig (20) en testopties aanklikken',
                    actions: [
                      { type: 'click', element_id: opt20Id },
                      { type: 'check', element_id: offLeftId, checked: true },
                      { type: 'check', element_id: bareBId, checked: true },
                      { type: 'click', element_id: nextBtnId },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 5) {
          // On /auto-advance Q1: intentionally batch [click(Auto), click(Volgende)] -> Kora MUST detect 200ms SPA transition & skip Volgende!
          assert.ok(
            pageText.includes('Wat is uw favoriete vervoermiddel?'),
            `Expected /auto-advance Q1 prompt, got:\n${pageText}`
          );
          const autoId = findId(/div\[radio\] "Auto"/);
          const nextId = findId(/button "Volgende"/);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_aa_q1',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Auto kiezen (test auto-advance vangnet)',
                    actions: [
                      { type: 'click', element_id: autoId },
                      { type: 'click', element_id: nextId },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 6) {
          // Now on /auto-advance Q2: verify auto-advance skip feedback and complete Q2 with Volgende
          assert.ok(
            allText.includes('Volgende overgeslagen'),
            'Expected orchestrator tool feedback reporting skipped Volgende on auto-advance'
          );
          assert.ok(
            pageText.includes('Hoe vaak reist u per week?'),
            `Expected /auto-advance Q2 prompt, got:\n${pageText}`
          );
          const wekelijksId = findId(/div\[radio\] "Wekelijks"/);
          const nextId = findId(/button "Volgende"/);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_aa_q2',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Vraag 2 invullen en Volgende klikken',
                    actions: [
                      { type: 'click', element_id: wekelijksId },
                      { type: 'click', element_id: nextId },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 7) {
          // Now on /iframe-host: verify cross-origin iframe elements, progress indicator, and Flexbox Likert matrix
          assert.ok(
            pageText.includes('progress 75%'),
            `Expected progress 75% from cross-origin iframe in:\n${pageText}`
          );
          assert.ok(
            pageText.includes('[MATRIX: Beoordeling]'),
            `Expected Flexbox/ARIA Likert matrix group from cross-origin iframe in:\n${pageText}`
          );
          const dragSrcId = findId(/Prioriteit A/);
          const dropZoneId = findId(/Top 1/);
          const ariaSliderId = findId(/role=slider.*Tevredenheid|Tevredenheid/);
          const mRow = pageText.match(/- Service:\s*\[(\d+),\s*(\d+)\]/);
          assert.ok(mRow, `Expected Service row IDs inside Likert matrix in:\n${pageText}`);
          const likertGoedId = Number(mRow[2]);
          const submitId = findId(/Verstuur iframe/);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_cross_iframe',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Cross-origin drag, ARIA slider, Flexbox Likert matrix en verzenden',
                    actions: [
                      { type: 'drag', element_id: dragSrcId, to_element_id: dropZoneId },
                      { type: 'slider', element_id: ariaSliderId, value: 8 },
                      { type: 'click', element_id: likertGoedId },
                      { type: 'click', element_id: submitId },
                    ],
                  }),
                },
              },
            ],
          };
        } else if (step === 8) {
          // On /popup-launcher: click window.open('/done', '_blank') to test mid-batch auto-tab-switch
          assert.ok(
            pageText.includes('Vervolg Survey'),
            `Expected /popup-launcher heading in:\n${pageText}`
          );
          const popupBtnId = findId(/Start vervolg-enqu[eê]te/);
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_popup',
                type: 'function',
                function: {
                  name: 'batch_actions',
                  arguments: JSON.stringify({
                    note: 'Open vervolg-survey popup tabblad',
                    actions: [{ type: 'click', element_id: popupBtnId }],
                  }),
                },
              },
            ],
          };
        } else if (step === 9) {
          assert.ok(
            allText.includes('[NIEUW TABBLAD GEOPEND]'),
            'Expected [NIEUW TABBLAD GEOPEND] notice after popup window.open tab switch'
          );
          assert.ok(
            pageText.includes('Bedankt voor het invullen!'),
            `Expected /done page after auto-switching to popup tab, got:\n${pageText}`
          );
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_tab',
                type: 'function',
                function: {
                  name: 'tab_manage',
                  arguments: JSON.stringify({ action: 'open', url: `${surveyBaseUrl}/extra` }),
                },
              },
            ],
          };
        } else {
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a1_done',
                type: 'function',
                function: {
                  name: 'finish_task',
                  arguments: JSON.stringify({ summary: 'Survey voor Agent 1 voltooid!' }),
                },
              },
            ],
          };
        }
      } else {
        // Agent 2 flow (concurrently in background!)
        if (step === 0) {
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a2_0',
                type: 'function',
                function: {
                  name: 'navigate',
                  arguments: JSON.stringify({ url: `${surveyBaseUrl}/login` }),
                },
              },
            ],
          };
        } else if (step === 1) {
          const m = allText.match(/vault_id="([^"]+)"[^\n]*Agent2/);
          const vaultId = m ? m[1] : '';
          assert.ok(vaultId, 'Expected vault_id for Agent2 in LLM prompt');
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a2_1',
                type: 'function',
                function: {
                  name: 'fill_credential',
                  arguments: JSON.stringify({
                    vault_id: vaultId,
                  }),
                },
              },
            ],
          };
        } else if (step === 2) {
          // Navigate to /captcha -> triggers automatic CAPTCHA pause!
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a2_2',
                type: 'function',
                function: {
                  name: 'navigate',
                  arguments: JSON.stringify({ url: `${surveyBaseUrl}/captcha` }),
                },
              },
            ],
          };
        } else {
          message = {
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'a2_done',
                type: 'function',
                function: {
                  name: 'finish_task',
                  arguments: JSON.stringify({ summary: 'Agent 2 hervat na CAPTCHA en afgerond!' }),
                },
              },
            ],
          };
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          usage: { prompt_tokens: 200, completion_tokens: 40 },
          choices: [{ message }],
        })
      );
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}/v1`, capturedPayloads };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ws.onmessage = (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    };
  }
  async ready() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Renderer eval error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`
      );
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

async function run() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kora-e2e-'));
  const cdpPort = await getFreePort();
  const crossOrigin = await startCrossOriginServer();
  const survey = await startSurveyServer(crossOrigin.baseUrl);
  const llm = await startMockOpenAIServer(survey.baseUrl);

  const electronBin = path.join(rootDir, 'node_modules/.bin/electron');
  const electronProc = spawn(
    electronBin,
    ['.', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${cdpPort}`],
    {
      cwd: rootDir,
      env: { ...process.env, KORA_DATA_DIR: dataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stderrBuf = '';
  electronProc.stderr.on('data', (d) => {
    stderrBuf += d.toString();
  });

  let cdp = null;
  try {
    // Wait for renderer target on remote debugging port
    let rendererTarget = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        const list = await res.json();
        rendererTarget = list.find((t) => t.type === 'page' && t.url.includes('index.html'));
        if (rendererTarget) break;
      } catch {
        // retry
      }
      await sleep(250);
    }
    assert.ok(rendererTarget, `Electron renderer target not found. stderr=${stderrBuf}`);

    cdp = new CdpClient(rendererTarget.webSocketDebuggerUrl);
    await cdp.ready();

    // Wait for window.kora & initial React mount
    for (let i = 0; i < 40; i++) {
      try {
        const mounted = await cdp.eval(`Boolean(window.kora && document.querySelector('.sidebar'))`);
        if (mounted) break;
      } catch {
        // page still committing
      }
      if (i === 39) throw new Error('UI did not mount');
      await sleep(150);
    }

    console.log('[E2E] UI mounted, setting up providers, agents, vault...');
    const secretPw1 = 'Agent1SecretPass!2026';
    const secretPw2 = 'Agent2SecretPass!2026';

    // Configure provider, 2 agents, and 2 Vault credentials via real preload bridge
    const setup = await cdp.eval(`(async () => {
      const prov = await window.kora.providers.save({
        name: 'E2E Mock OpenAI',
        preset: 'custom',
        baseUrl: ${JSON.stringify(llm.baseUrl)},
        apiKey: 'e2e-key',
        models: ['e2e-worker'],
        enabled: true
      });
      await window.kora.settings.update({
        activeProviderId: prov.id,
        defaultModel: 'e2e-worker'
      });

      const a1 = await window.kora.agents.create({
        name: 'Agent E2E 1',
        role: 'Survey Respondent 1',
        speedMode: 'fast',
        providerId: prov.id,
        workerModel: 'e2e-worker',
        autoSaveFacts: true
      });
      const a2 = await window.kora.agents.create({
        name: 'Agent E2E 2',
        role: 'Survey Respondent 2',
        speedMode: 'fast',
        providerId: prov.id,
        workerModel: 'e2e-worker',
        autoSaveFacts: true
      });

      await window.kora.vault.save({
        title: 'Survey Login Agent1',
        domains: ['127.0.0.1'],
        username: 'agent1@test.nl',
        password: ${JSON.stringify(secretPw1)},
        scope: 'agent',
        allowedAgentIds: [a1.profile.id]
      });
      await window.kora.vault.save({
        title: 'Survey Login Agent2',
        domains: ['127.0.0.1'],
        username: 'agent2@test.nl',
        password: ${JSON.stringify(secretPw2)},
        scope: 'agent',
        allowedAgentIds: [a2.profile.id]
      });

      const c1 = (await window.kora.chats.list(a1.profile.id))[0];
      const c2 = (await window.kora.chats.list(a2.profile.id))[0];
      await window.kora.browser.ensureSession(a1.profile.id);
      await window.kora.browser.ensureSession(a2.profile.id);

      // Run BOTH agents in parallel! Only Agent 1 is displayed; Agent 2 runs hidden in background!
      await window.kora.agentRun.sendMessage({
        agentId: a1.profile.id,
        chatId: c1.id,
        content: 'Log in en vul de survey in.',
        mode: 'browser'
      });
      await window.kora.agentRun.sendMessage({
        agentId: a2.profile.id,
        chatId: c2.id,
        content: 'Log in en test CAPTCHA.',
        mode: 'browser'
      });

      return { a1Id: a1.profile.id, c1Id: c1.id, a2Id: a2.profile.id, c2Id: c2.id };
    })()`);

    console.log('[E2E] Parallel agents started, waiting for A1 done & A2 CAPTCHA pause...');
    // Wait for Agent 1 to finish AND Agent 2 to hit waiting_for_user on /captcha
    let a1Done = false;
    let a2Waiting = false;
    let lastDiag = null;
    for (let i = 0; i < 60; i++) {
      const state = await cdp.eval(`(async () => {
        const ags = await window.kora.agents.list();
        const a1 = ags.find(a => a.profile.id === ${JSON.stringify(setup.a1Id)});
        const a2 = ags.find(a => a.profile.id === ${JSON.stringify(setup.a2Id)});
        const chat1 = await window.kora.chats.get(${JSON.stringify(setup.a1Id)}, ${JSON.stringify(setup.c1Id)});
        const chat2 = await window.kora.chats.get(${JSON.stringify(setup.a2Id)}, ${JSON.stringify(setup.c2Id)});
        return {
          a1Status: a1?.status,
          a1Last: chat1?.messages?.[chat1.messages.length - 1]?.content,
          a1Steps: chat1?.messages?.[chat1.messages.length - 1]?.steps,
          a1Info: a1?.infoMarkdown,
          a2Status: a2?.status,
          a2Last: chat2?.messages?.[chat2.messages.length - 1]?.content,
          a2Steps: chat2?.messages?.[chat2.messages.length - 1]?.steps
        };
      })()`);
      lastDiag = state;

      if (state.a1Status === 'idle' && state.a1Last?.includes('voltooid')) {
        a1Done = true;
      }
      if (state.a2Status === 'waiting_for_user') {
        a2Waiting = true;
      }
      if (a1Done && a2Waiting) break;
      await sleep(300);
    }

    if (!a1Done || !a2Waiting) {
      console.error(
        'E2E DIAG:',
        JSON.stringify(
          {
            lastDiag,
            submissions: survey.submissions,
            llmCallCount: llm.capturedPayloads.length,
            lastLlmPayloads: llm.capturedPayloads.slice(-2).map((s) => JSON.parse(s)),
            stderrBuf,
          },
          null,
          2
        )
      );
    }

    assert.ok(a1Done, 'Agent 1 did not finish survey cleanly');
    assert.ok(a2Waiting, 'Agent 2 did not pause cleanly on CAPTCHA blocker');

    console.log('[E2E] Resuming Agent 2 after CAPTCHA...');
    // Resume Agent 2 after CAPTCHA check and wait for completion
    await cdp.eval(`window.kora.agentRun.resume(${JSON.stringify(setup.a2Id)}, 'CAPTCHA opgelost')`);
    let a2Done = false;
    for (let i = 0; i < 30; i++) {
      const st = await cdp.eval(`(async () => {
        const chat2 = await window.kora.chats.get(${JSON.stringify(setup.a2Id)}, ${JSON.stringify(setup.c2Id)});
        return chat2?.messages?.[chat2.messages.length - 1]?.content || '';
      })()`);
      if (st.includes('afgerond')) {
        a2Done = true;
        break;
      }
      await sleep(250);
    }
    assert.ok(a2Done, 'Agent 2 did not finish after resume');

    console.log('[E2E] Verifying zero-leak, survey payload, info.md, multi-tab, and isolated localStorage...');
    // Verify zero-leak: neither password ever appeared in any LLM HTTP request
    for (const rawPayload of llm.capturedPayloads) {
      assert.ok(!rawPayload.includes(secretPw1), 'LEAK: Agent 1 password sent to LLM API!');
      assert.ok(!rawPayload.includes(secretPw2), 'LEAK: Agent 2 password sent to LLM API!');
    }

    // Verify survey submission data from Agent 1
    if (survey.submissions.length !== 1) {
      const chat1 = await cdp.eval(`window.kora.chats.get(${JSON.stringify(setup.a1Id)}, ${JSON.stringify(setup.c1Id)})`);
      console.error('SURVEY SUBMISSION MISSING:', JSON.stringify({
        submissions: survey.submissions,
        chat1Steps: chat1?.messages?.[chat1.messages.length - 1]?.steps,
        payloads: llm.capturedPayloads.map((p) => JSON.parse(p).messages?.slice(-2))
      }, null, 2));
    }
    assert.equal(survey.submissions.length, 1, 'Expected 1 survey submission from Agent 1');
    const sub = survey.submissions[0];
    assert.equal(sub.user, 'agent1@test.nl');
    assert.equal(sub.mainStartClicked, true, 'Expected click_text("Start") to prefer main button over nav link');
    assert.equal(sub.navStartClicked, false, 'Nav Start link must not be clicked');
    assert.equal(sub.planSelected, true, 'Expected React cursor:pointer div card to be clicked via click_text');
    assert.equal(sub.tier, 'plus', 'Expected sr-only hidden radio inside <label> to be selected');
    assert.equal(sub.freq, 'wekelijks');
    assert.equal(sub.netflix, true);
    assert.equal(sub.prov, 'Utrecht');
    assert.equal(sub.score, '9');
    assert.equal(sub.dragged, true, 'Expected drag-and-drop ranking to succeed');
    assert.ok(sub.notes.includes('Bo'));

    assert.equal(survey.blauwSubmissions.length, 1, 'Expected 1 Blauw control question submission');
    assert.equal(survey.blauwSubmissions[0].ctrl, '20', 'Expected control question to select 20 ("twintig")');
    assert.equal(survey.blauwSubmissions[0].offLeft, 'alpha', 'Expected off-left hidden radio label click');
    assert.equal(survey.blauwSubmissions[0].bare, 'b', 'Expected sibling-labeled bare radio click');

    assert.equal(survey.autoAdvanceSubmissions.length, 1, 'Expected 1 auto-advance SPA submission');
    assert.equal(survey.autoAdvanceSubmissions[0].q1, 'Auto', 'Expected Q1 auto-advance choice to be Auto');
    assert.equal(survey.autoAdvanceSubmissions[0].q2, 'Wekelijks', 'Expected Q2 choice to be Wekelijks');
    assert.equal(survey.autoAdvanceSubmissions[0].prematureNextClicks, 0, 'Expected Volgende to be skipped after Q1 auto-advance');

    assert.equal(crossOrigin.submissions.length, 1, 'Expected 1 cross-origin iframe submission');
    assert.equal(crossOrigin.submissions[0].dragged, true, 'Expected HTML5 DataTransfer drag inside cross-origin iframe');
    assert.equal(String(crossOrigin.submissions[0].ariaSlider), '8', 'Expected ARIA role=slider set to 8 inside cross-origin iframe');
    assert.equal(crossOrigin.submissions[0].likert, 'Goed', 'Expected Flexbox Likert radio Goed inside cross-origin iframe');

    // Verify info.md learned fact, Brain stats/lessons & live Donker/Licht/Auto Grok theme switching
    const postCheck = await cdp.eval(`(async () => {
      const a1 = await window.kora.agents.get(${JSON.stringify(setup.a1Id)});
      const brain = await window.kora.agents.getBrain(${JSON.stringify(setup.a1Id)});
      const waitFrame = () => new Promise((r) => setTimeout(r, 120));

      document.querySelector('button[title="Licht thema"]')?.click();
      await waitFrame();
      const lightAttr = document.documentElement.getAttribute('data-theme');

      document.querySelector('button[title="Volgt Windows systeemthema"]')?.click();
      await waitFrame();
      const autoModeAttr = document.documentElement.getAttribute('data-theme-mode');
      const autoResolvedAttr = document.documentElement.getAttribute('data-theme');

      document.querySelector('button[title="Donker thema"]')?.click();
      await waitFrame();
      const darkAttr = document.documentElement.getAttribute('data-theme');

      return {
        infoMarkdown: a1?.infoMarkdown || '',
        brain,
        lightAttr,
        autoModeAttr,
        autoResolvedAttr,
        darkAttr,
      };
    })()`);

    assert.ok(
      postCheck.infoMarkdown.includes('Heeft een Border Collie genaamd Bo'),
      'Expected learned fact in info.md'
    );
    assert.ok(postCheck.brain && postCheck.brain.stats.completed >= 1, 'Expected completed survey recorded in AgentBrainData');
    assert.ok(
      postCheck.brain.lessons.some((l) => l.category === 'auto_advance'),
      'Expected auto-learned auto_advance lesson persisted in AgentBrainData'
    );
    assert.equal(postCheck.lightAttr, 'light', 'Expected Light theme button to set data-theme=light');
    assert.equal(postCheck.autoModeAttr, 'auto', 'Expected Auto theme button to set data-theme-mode=auto');
    assert.ok(
      postCheck.autoResolvedAttr === 'dark' || postCheck.autoResolvedAttr === 'light',
      'Expected Auto theme to resolve to dark or light'
    );
    assert.equal(postCheck.darkAttr, 'dark', 'Expected Dark theme button to set data-theme=dark');

    // Check Electron WebContents targets to confirm Agent 1 & Agent 2 have separate isolated sessions & multi-tab
    const targetsRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
    const allTargets = await targetsRes.json();
    const extraTab = allTargets.find((t) => t.url.includes('/extra'));
    const captchaTab = allTargets.find((t) => t.url.includes('/captcha'));
    assert.ok(extraTab, 'Expected Agent 1 multi-tab /extra WebContentsView');
    assert.ok(captchaTab, 'Expected Agent 2 isolated /captcha WebContentsView');

    // Verify isolated localStorage between Agent 1 & Agent 2 WebContentsViews
    const ls1 = await (async () => {
      const doneTab = allTargets.find((t) => t.url.includes('/done'));
      assert.ok(doneTab, 'Expected Agent 1 landed on /done');
      const c = new CdpClient(doneTab.webSocketDebuggerUrl);
      await c.ready();
      const u = await c.eval(`localStorage.getItem('session_user')`);
      c.close();
      return u;
    })();
    const ls2 = await (async () => {
      const c = new CdpClient(captchaTab.webSocketDebuggerUrl);
      await c.ready();
      const u = await c.eval(`localStorage.getItem('session_user')`);
      c.close();
      return u;
    })();

    assert.equal(ls1, 'agent1@test.nl', 'Agent 1 session should hold agent1@test.nl');
    assert.equal(ls2, 'agent2@test.nl', 'Agent 2 session should hold agent2@test.nl');

    // Reload renderer so App.tsx loads Agent E2E 1 & verifies Brain UI tab renders cleanly
    await cdp.eval(`location.reload()`);
    let brainUi = null;
    for (let i = 0; i < 30; i++) {
      await sleep(150);
      try {
        const ready = await cdp.eval(`(() => {
          const tabs = Array.from(document.querySelectorAll('.pane-tab'));
          const nameEl = Array.from(document.querySelectorAll('.sidebar *')).find((el) => el.children.length === 0 && el.textContent?.trim() === 'Agent E2E 1');
          if (nameEl) nameEl.click();
          const brainBtn = tabs.find((b) => b.textContent?.includes('Brein'));
          if (!brainBtn) return null;
          brainBtn.click();
          return {
            hasHeroGrid: Boolean(document.querySelector('.quick-card-grid')),
          };
        })()`);
        if (ready) {
          for (let k = 0; k < 25; k++) {
            if (await cdp.eval(`Boolean(document.querySelector('.lesson-card'))`)) break;
            await sleep(200);
          }
          brainUi = await cdp.eval(`(() => ({
            hasHeroGrid: ${Boolean(ready.hasHeroGrid)},
            hasKpi: Boolean(document.querySelector('.brain-kpi-grid')),
            hasLessonCard: Boolean(document.querySelector('.lesson-card')),
            hasRunRow: Boolean(document.querySelector('.run-history-row')),
          }))()`);
          break;
        }
      } catch {
        // page still reloading
      }
    }
    assert.ok(brainUi?.hasKpi, 'Expected .brain-kpi-grid after clicking Brein tab');
    assert.ok(brainUi?.hasLessonCard, 'Expected .lesson-card rendered inside Brein dashboard');
    assert.ok(brainUi?.hasRunRow, 'Expected .run-history-row rendered inside Brein dashboard');

    console.log('E2E PASS: Zero-leak Vault, cross-origin iframe, HTML5 DataTransfer drag, ARIA slider, Flexbox Likert matrix, window.open auto-tab-switch, self-learning Brain + UI, multi-tab, parallel isolated agents, and CAPTCHA pause/resume all verified!');
  } finally {
    if (cdp) cdp.close();
    electronProc.kill('SIGTERM');
    await sleep(300);
    if (!electronProc.killed) electronProc.kill('SIGKILL');
    crossOrigin.server.close();
    survey.server.close();
    llm.server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
