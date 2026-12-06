// Interactive client-side demo animations for the 3 ScholarsMate feature stages
// (Research Chat, Document Writer, Paper Library).

const ICON_PATHS = {
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  folders: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
  fileText: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  books: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H10v20H6.5a2.5 2.5 0 0 1 0-5H10"/><path d="M14 2h3.5A2.5 2.5 0 0 1 20 4.5v15a2.5 2.5 0 0 1-2.5 2.5H14V2z"/>',
  message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  maximize: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/>',
  minimize: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/>',
};

export function stageIcon(name, style = '') {
  const path = ICON_PATHS[name] || ICON_PATHS.fileText;
  return `<svg class="st-ico" viewBox="0 0 24 24"${style ? ` style="${style}"` : ''}>${path}</svg>`;
}

const PAWN_SVG =
  '<svg class="pw" width="12" height="16" viewBox="0 0 64 84"><rect class="b" x="14" y="2" width="36" height="22" rx="11"/><path class="b" d="M24 26h16l8 38H16z"/><rect class="s" x="6" y="64" width="52" height="14" rx="7"/></svg>';

function buildSidebar(prefix, hasHistory) {
  return (
    `<div class="sb" data-sm-injected="1">` +
    `<div class="lg">${PAWN_SVG}<span>Scholars<span style="color:var(--wm)">Mate</span></span></div>` +
    `<div class="ni nc">${stageIcon('edit')}New Chat</div>` +
    `<div class="ni">${stageIcon('folders')}Workspaces</div>` +
    `<div class="ni">${stageIcon('search')}Search</div>` +
    `<div class="ni">${stageIcon('brain')}Brain</div>` +
    `<div class="ni">${stageIcon('book')}Lit Review</div>` +
    `<div class="ni" id="${prefix}dn">${stageIcon('fileText')}Document${stageIcon('chevronRight', 'margin-left:auto')}</div>` +
    `<div class="ni" id="${prefix}lb">${stageIcon('books')}Library</div>` +
    `<div class="hl">Chat history</div>` +
    (hasHistory
      ? `<div class="hi">${stageIcon('message')}Key Findings</div>`
      : `<div class="hist" id="c_hist">No chats yet<br>Click New Chat to begin</div><div class="hi" id="c_hi" style="display:none">${stageIcon('message')}Key Findings</div>`) +
    `</div>`
  );
}

const CHAT_PREVIEW_HTML =
  `<div class="ch" data-sm-injected="1">` +
  `<div class="you"><span class="chip">${stageIcon('file', 'color:var(--a2)')}sample2.pdf</span><div class="yt">what is this document about</div></div>` +
  `<div class="ai"><span class="mt">@ bedrock/us.amazon.nova-2-lite-v1:0</span><h4>Overview</h4>This document discusses “delta-tuning,” a method for parameter-efficient fine-tuning of large-scale pre-trained language models.<h4>Key concepts</h4><b>Delta-Tuning</b>: Optimizes a small subset of model parameters while keeping the rest fixed.</div>` +
  `<span class="chip" style="align-self:flex-start">${stageIcon('fileText')}Delta Tuning</span>` +
  `<div class="cmp">Message ScholarsMate or type @ to tag a file…</div>` +
  `</div>`;

function buildCursor(prefix) {
  return (
    `<svg class="cu" data-sm-injected="1" id="${prefix}cu" viewBox="0 0 18 18">` +
    `<path d="M2 1l12 7-5 1.5L7 15z" stroke-width="1.2" stroke-linejoin="round"/></svg>` +
    `<div class="crp" data-sm-injected="1" id="${prefix}cr"><span class="rp" id="${prefix}rp"></span></div>`
  );
}

export function initStages(rootEl) {
  let alive = true;
  let tc = 0;
  let td = 0;
  let tl = 0;

  const $ = (id) => rootEl.querySelector(`#${id}`);
  const sl = (ms) => new Promise((r) => setTimeout(r, ms));

  // Clean any prior injected nodes (handles React StrictMode double-effect)
  rootEl.querySelectorAll('[data-sm-injected="1"]').forEach((n) => n.remove());

  const cs = $('cs');
  const ds = $('ds');
  const ls = $('ls');
  if (!cs || !ds || !ls) {
    return { runC: () => {}, runD: () => {}, runL: () => {}, destroy: () => { alive = false; } };
  }

  cs.insertAdjacentHTML('afterbegin', buildSidebar('c', false));
  cs.insertAdjacentHTML('beforeend', buildCursor('c'));
  ds.insertAdjacentHTML('afterbegin', buildSidebar('d', true) + CHAT_PREVIEW_HTML);
  ds.insertAdjacentHTML('beforeend', buildCursor('d'));
  ls.insertAdjacentHTML('afterbegin', buildSidebar('l', true) + CHAT_PREVIEW_HTML);
  ls.insertAdjacentHTML('beforeend', buildCursor('l'));

  function mv(scId, p, el, dx = 0, dy = 0) {
    const box = $(scId);
    const cu = $(`${p}cu`);
    const cr = $(`${p}cr`);
    if (!box || !el || !cu || !cr) return;
    const c = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const k = box.offsetWidth ? c.width / box.offsetWidth : 1;
    const scale = k || 1;
    const x = (r.left - c.left + r.width / 2) / scale + dx - 2;
    const y = (r.top - c.top + r.height / 2) / scale + dy - 2;
    cu.style.left = `${x}px`;
    cu.style.top = `${y}px`;
    cr.style.left = `${x + 2}px`;
    cr.style.top = `${y + 2}px`;
  }

  async function ck(p) {
    const r = $(`${p}rp`);
    if (!r) return;
    r.classList.remove('go2');
    void r.offsetWidth;
    r.classList.add('go2');
    await sl(260);
  }

  async function pr(el) {
    if (!el) return;
    el.classList.add('press');
    await sl(220);
    el.classList.remove('press');
  }

  async function home(p) {
    const u = $(`${p}cu`);
    const q = $(`${p}cr`);
    if (!u || !q) return;
    u.style.transition = 'none';
    q.style.transition = 'none';
    u.style.left = '520px';
    u.style.top = '400px';
    q.style.left = '522px';
    q.style.top = '402px';
    await sl(60);
    if (!alive) return;
    u.style.transition = '';
    q.style.transition = '';
  }

  async function runC() {
    const my = ++tc;
    const ok = () => alive && my === tc;
    const th = $('c_th');
    const inp = $('c_inp');
    const sd = $('c_sd');
    if (!th || !inp || !sd) return;

    th.style.display = 'none';
    th.scrollTop = 0;
    $('c_emp').style.display = 'flex';
    $('c_emp').style.opacity = 1;
    $('c_nd').style.display = 'block';
    $('c_nd').style.opacity = 1;
    $('c_sg').style.display = 'none';
    cs.querySelectorAll('.sg div, .blk').forEach((e) => e.classList.remove('on'));
    $('c_ov').textContent = '';
    $('c_cr').style.display = 'none';
    inp.innerHTML = '<span class="ph">Message ScholarsMate or type @ to tag a file…</span>';
    sd.className = 'send';
    $('c_hi').style.display = 'none';
    $('c_hist').style.display = 'block';

    await home('c');
    await sl(1400);
    if (!ok()) return;

    $('c_cr').style.display = 'block';
    $('c_nd').style.opacity = 0;
    await sl(350);
    if (!ok()) return;

    $('c_nd').style.display = 'none';
    $('c_sg').style.display = 'flex';
    const s = cs.querySelectorAll('.sg div');
    for (let i = 0; i < s.length; i++) {
      await sl(150);
      if (!ok()) return;
      s[i].classList.add('on');
    }
    await sl(900);
    if (!ok()) return;

    const m = 'what is this document about';
    for (let k = 1; k <= m.length; k++) {
      inp.innerHTML = `${m.slice(0, k)}<span class="car"></span>`;
      if (k === 1) sd.classList.add('on');
      await sl(55);
      if (!ok()) return;
    }
    await sl(600);
    if (!ok()) return;

    sd.classList.add('press');
    await sl(180);
    if (!ok()) return;
    sd.classList.remove('press');
    inp.innerHTML = '<span class="ph">Message ScholarsMate or type @ to tag a file…</span>';
    sd.className = 'send';
    $('c_emp').style.display = 'none';
    th.style.display = 'block';
    $('c_hist').style.display = 'none';
    $('c_hi').style.display = 'flex';

    await sl(700);
    if (!ok()) return;
    $('cb0').classList.add('on');
    th.scrollTop = 9999;
    await sl(500);
    if (!ok()) return;
    $('cb1').classList.add('on');

    const w = 'This document discusses delta-tuning, a method for parameter-efficient fine-tuning of large pre-trained language models. It proposes delta-tuning as a way to cut computational and storage costs.'.split(' ');
    for (let j = 0; j < w.length; j++) {
      $('c_ov').textContent += (j ? ' ' : '') + w[j];
      await sl(45);
      if (!ok()) return;
    }
    await sl(300);
    if (!ok()) return;
    $('cb2').classList.add('on');
    th.scrollTop = 9999;
    await sl(1100);
    if (!ok()) return;
    $('cb3').classList.add('on');
    th.scrollTop = 9999;
    await sl(900);
    if (!ok()) return;
    $('cb4').classList.add('on');
    th.scrollTop = 9999;
    await sl(4200);
    if (!ok()) return;
    runC();
  }

  const FULL = 'Delta-Tuning: Refers to optimizing a small subset of model parameters while keeping the rest fixed, thereby reducing computational and storage costs.';
  let cited = false;

  function drawDoc(n, car) {
    const t = FULL.slice(0, n);
    let h = n <= 12 ? `<b>${t}</b>` : `<b>${t.slice(0, 12)}</b>${t.slice(12)}`;
    h += `<span class="ct${cited ? ' on' : ''}"> [1, p. 2]</span>`;
    if (car) h += '<span class="car" style="background:#111"></span>';
    $('d_bd').innerHTML = h;
    const w = t.trim() ? t.trim().split(/\s+/).length + (cited ? 2 : 0) : 0;
    $('d_cnt').textContent = `${w} words · ${t.length + (cited ? 10 : 0)} characters · 1 page · ${cited ? '1 citation' : '0 citations'}`;
  }

  async function runD() {
    const my = ++td;
    const ok = () => alive && my === td;
    cited = false;
    const dp = $('d_dp');
    const ch = ds.querySelector('.ch');
    if (!dp || !ch) return;

    dp.className = 'dp';
    ch.className = 'ch';
    $('d_mn').classList.remove('on');
    $('ddn').classList.remove('hv');
    $('d_new').classList.remove('hv');
    $('d_ov').style.display = 'none';
    $('d_ov').style.opacity = 0;
    $('d_dn2').textContent = 'e.g., Literature Review Draft';
    $('d_dn2').style.color = '';
    $('d_cr').className = 'cr';
    $('d_ti').textContent = '';
    $('d_bd').innerHTML = '';
    $('d_bd').classList.remove('hh');
    $('d_fl').style.display = 'none';
    $('d_pn').classList.remove('on');
    $('d_mc').classList.remove('on');
    $('d_rf').classList.remove('on');
    $('d_em').classList.remove('on');
    $('d_pdf').classList.remove('hv');
    $('d_mxi').innerHTML = ICON_PATHS.maximize;
    $('d_cnt').textContent = '0 words · 0 characters · 1 page · 0 citations';

    await home('d');
    await sl(1500);
    if (!ok()) return;
    mv('ds', 'd', $('ddn'));
    await sl(850);
    if (!ok()) return;
    $('ddn').classList.add('hv');
    $('d_mn').classList.add('on');
    await sl(900);
    if (!ok()) return;
    mv('ds', 'd', $('d_new'));
    await sl(700);
    if (!ok()) return;
    $('d_new').classList.add('hv');
    await sl(500);
    if (!ok()) return;
    await ck('d');
    if (!ok()) return;
    $('d_mn').classList.remove('on');
    $('ddn').classList.remove('hv');
    $('d_ov').style.display = 'flex';
    await sl(30);
    if (!ok()) return;
    $('d_ov').style.opacity = 1;
    await sl(900);
    if (!ok()) return;

    const nm = 'Delta Tuning';
    $('d_dn2').style.color = 'var(--tx)';
    for (let i = 1; i <= nm.length; i++) {
      $('d_dn2').textContent = nm.slice(0, i);
      if (i === 1) $('d_cr').classList.add('on');
      await sl(75);
      if (!ok()) return;
    }
    await sl(400);
    if (!ok()) return;
    mv('ds', 'd', $('d_cr'));
    await sl(800);
    if (!ok()) return;
    await ck('d');
    await pr($('d_cr'));
    if (!ok()) return;
    $('d_ov').style.opacity = 0;
    await sl(350);
    if (!ok()) return;
    $('d_ov').style.display = 'none';
    dp.classList.add('sd');
    ch.classList.add('sd');
    $('d_ti').textContent = nm;
    await sl(1500);
    if (!ok()) return;
    mv('ds', 'd', $('d_mx'));
    await sl(800);
    if (!ok()) return;
    await ck('d');
    if (!ok()) return;
    dp.className = 'dp fu';
    $('d_mxi').innerHTML = ICON_PATHS.minimize;
    await sl(1000);
    if (!ok()) return;
    for (let k = 1; k <= FULL.length; k++) {
      drawDoc(k, true);
      await sl(24);
      if (!ok()) return;
    }
    drawDoc(FULL.length, false);
    await sl(700);
    if (!ok()) return;
    $('d_bd').classList.add('hh');
    $('d_fl').style.display = 'flex';
    await sl(500);
    if (!ok()) return;
    mv('ds', 'd', $('d_fm'));
    await sl(900);
    if (!ok()) return;
    await ck('d');
    if (!ok()) return;
    $('d_fl').style.display = 'none';
    $('d_pn').classList.add('on');
    await sl(900);
    if (!ok()) return;
    $('d_mc').classList.add('on');
    await sl(900);
    if (!ok()) return;
    mv('ds', 'd', $('d_ib'));
    await sl(1000);
    if (!ok()) return;
    await ck('d');
    await pr($('d_ib'));
    if (!ok()) return;
    $('d_pn').classList.remove('on');
    $('d_bd').classList.remove('hh');
    cited = true;
    drawDoc(FULL.length, false);
    await sl(800);
    if (!ok()) return;
    $('d_rf').classList.add('on');
    await sl(1300);
    if (!ok()) return;
    mv('ds', 'd', $('d_ex'));
    await sl(800);
    if (!ok()) return;
    await ck('d');
    await pr($('d_ex'));
    if (!ok()) return;
    $('d_em').classList.add('on');
    await sl(600);
    if (!ok()) return;
    mv('ds', 'd', $('d_pdf'));
    await sl(700);
    if (!ok()) return;
    $('d_pdf').classList.add('hv');
    await sl(1700);
    if (!ok()) return;
    $('d_em').classList.remove('on');
    await sl(1800);
    if (!ok()) return;
    runD();
  }

  async function runL() {
    const my = ++tl;
    const ok = () => alive && my === tl;
    const lv = $('l_lv');
    if (!lv) return;

    lv.style.display = 'none';
    lv.style.opacity = 0;
    $('llb').classList.remove('hv');
    $('l_r1').classList.remove('sel');
    $('l_d1').classList.remove('on');
    $('l_d2').classList.remove('on');
    $('l_emp').style.opacity = 1;
    $('l_d1i').classList.add('a');
    $('l_d1c').classList.remove('a');
    $('l_p1').classList.add('on');
    $('l_p2').classList.remove('on');
    ['l_n1', 'l_n2'].forEach((id) => {
      const el = $(id);
      el.style.display = 'none';
      el.classList.remove('on', 'sel');
    });
    $('l_t1').classList.remove('on');
    $('l_t2').classList.remove('on');
    $('l_nt').style.display = 'block';
    $('l_ov').style.display = 'none';
    $('l_ov').style.opacity = 0;
    $('l_idin').textContent = 'Paste DOI (10.xxxx/…) or arXiv ID…';
    $('l_idin').style.color = '';
    $('l_go').className = 'go';
    $('l_gol').textContent = 'Lookup & Add';
    $('l_pls').style.background = 'transparent';

    await home('l');
    await sl(1500);
    if (!ok()) return;
    mv('ls', 'l', $('llb'));
    await sl(900);
    if (!ok()) return;
    $('llb').classList.add('hv');
    await sl(350);
    if (!ok()) return;
    await ck('l');
    if (!ok()) return;
    lv.style.display = 'flex';
    await sl(30);
    if (!ok()) return;
    lv.style.opacity = 1;
    await sl(1500);
    if (!ok()) return;
    mv('ls', 'l', $('l_r1'), -40);
    await sl(900);
    if (!ok()) return;
    await ck('l');
    if (!ok()) return;
    $('l_r1').classList.add('sel');
    $('l_emp').style.opacity = 0;
    $('l_d1').classList.add('on');
    await sl(1800);
    if (!ok()) return;
    mv('ls', 'l', $('l_d1c'));
    await sl(900);
    if (!ok()) return;
    await ck('l');
    if (!ok()) return;
    $('l_d1i').classList.remove('a');
    $('l_d1c').classList.add('a');
    $('l_p1').classList.remove('on');
    $('l_p2').classList.add('on');
    await sl(2200);
    if (!ok()) return;
    mv('ls', 'l', $('l_pls'));
    await sl(900);
    if (!ok()) return;
    $('l_pls').style.background = 'var(--cd2)';
    await sl(250);
    if (!ok()) return;
    await ck('l');
    if (!ok()) return;
    $('l_ov').style.display = 'flex';
    await sl(30);
    if (!ok()) return;
    $('l_ov').style.opacity = 1;
    await sl(1000);
    if (!ok()) return;

    const id = '2305.18290';
    $('l_idin').style.color = 'var(--tx)';
    for (let i = 1; i <= id.length; i++) {
      $('l_idin').textContent = id.slice(0, i);
      if (i === 1) $('l_go').classList.add('on');
      await sl(90);
      if (!ok()) return;
    }
    await sl(500);
    if (!ok()) return;
    mv('ls', 'l', $('l_go'));
    await sl(900);
    if (!ok()) return;
    await ck('l');
    if (!ok()) return;
    $('l_gol').textContent = 'Resolving & Downloading…';
    $('l_go').classList.remove('on');
    await sl(1700);
    if (!ok()) return;
    $('l_ov').style.opacity = 0;
    await sl(350);
    if (!ok()) return;
    $('l_ov').style.display = 'none';
    $('l_pls').style.background = 'transparent';
    $('l_r1').classList.remove('sel');
    $('l_n1').style.display = 'flex';
    await sl(30);
    if (!ok()) return;
    $('l_n1').classList.add('on', 'sel');
    $('l_d1').classList.remove('on');
    $('l_d2').classList.add('on');
    $('l_nt').style.display = 'none';
    $('l_t1').classList.add('on');
    $('l_t2').classList.add('on');
    await sl(900);
    if (!ok()) return;
    $('l_n2').style.display = 'flex';
    await sl(30);
    if (!ok()) return;
    $('l_n2').classList.add('on');
    await sl(4200);
    if (!ok()) return;
    runL();
  }

  return {
    runC,
    runD,
    runL,
    destroy: () => {
      alive = false;
      tc++;
      td++;
      tl++;
    },
  };
}
