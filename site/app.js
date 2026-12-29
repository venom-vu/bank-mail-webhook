(() => {
  const root = document.documentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KEY = 'bmw-theme';

  /* ---- theme ---- */
  const themeBtn = document.querySelector('[data-theme-toggle]');
  const current = () => root.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const ICON = {
    sun: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  };
  const label = () => {
    if (!themeBtn) return;
    const dark = current() === 'dark';
    themeBtn.innerHTML = dark ? ICON.sun : ICON.moon;
    themeBtn.title = themeBtn.ariaLabel = dark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối';
  };
  label();
  if (themeBtn) themeBtn.addEventListener('click', () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem(KEY, next); } catch (e) { /* storage may be blocked */ }
    label();
  });

  /* ---- reveal on scroll ---- */
  const rv = document.querySelectorAll('.rv');
  if ('IntersectionObserver' in window && !reduce) {
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { threshold: 0.12 });
    rv.forEach((el) => io.observe(el));
  } else {
    rv.forEach((el) => el.classList.add('in'));
  }

  /* ---- pointer light ---- */
  document.querySelectorAll('.cell').forEach((c) => {
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      c.style.setProperty('--x', e.clientX - r.left + 'px');
      c.style.setProperty('--y', e.clientY - r.top + 'px');
    });
  });
  const hero = document.querySelector('.hero');
  if (hero && !reduce) {
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      hero.style.setProperty('--mx', e.clientX - r.left + 'px');
      hero.style.setProperty('--my', e.clientY - r.top + 'px');
    });
  }

  /* ---- terminal ---- */
  const term = document.querySelector('[data-term]');
  if (term) {
    const lines = [...term.querySelectorAll('.l')];
    if (reduce) {
      lines.forEach((l) => l.classList.add('on'));
    } else {
      let i = 0;
      const step = () => {
        if (i < lines.length) {
          const l = lines[i++];
          l.classList.add('on');
          setTimeout(step, Number(l.dataset.d) || 380);
        } else {
          setTimeout(() => {
            lines.forEach((l) => l.classList.remove('on'));
            i = 0;
            setTimeout(step, 700);
          }, 6000);
        }
      };
      setTimeout(step, 500);
    }
  }

  /* ---- copy buttons ---- */
  document.querySelectorAll('.code').forEach((box) => {
    const b = document.createElement('button');
    b.className = 'copy';
    b.type = 'button';
    b.textContent = 'Sao chép';
    b.addEventListener('click', async () => {
      const text = box.querySelector('code').innerText.replace(/\n$/, '');
      try { await navigator.clipboard.writeText(text); }
      catch (e) {
        const t = document.createElement('textarea');
        t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); } catch (_) { /* ignore */ }
        t.remove();
      }
      b.textContent = 'Đã chép'; b.classList.add('done');
      setTimeout(() => { b.textContent = 'Sao chép'; b.classList.remove('done'); }, 1600);
    });
    box.prepend(b);
  });

  /* ---- tabs ---- */
  document.querySelectorAll('[data-tabs]').forEach((t) => {
    const btns = [...t.querySelectorAll('.tab-list button')];
    const panels = [...t.querySelectorAll('.tab-panel')];
    btns.forEach((b) => b.addEventListener('click', () => {
      btns.forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      panels.forEach((p) => { p.hidden = p.dataset.p !== b.dataset.t; });
    }));
  });

  /* ---- docs: scrollspy, mobile menu ---- */
  const side = document.querySelector('.side');
  if (side) {
    const links = [...side.querySelectorAll('a[href^="#"]')];
    const map = new Map(links.map((a) => [a.getAttribute('href').slice(1), a]));
    const spy = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) {
        links.forEach((a) => a.classList.remove('on'));
        const a = map.get(e.target.id);
        if (a) a.classList.add('on');
      }
    }), { rootMargin: '-15% 0px -75% 0px' });
    document.querySelectorAll('.doc h2[id]').forEach((h) => spy.observe(h));
    links.forEach((a) => a.addEventListener('click', () => document.body.classList.remove('menu-open')));
    const mb = document.querySelector('[data-menu]');
    if (mb) mb.addEventListener('click', () => document.body.classList.toggle('menu-open'));
  }

  /* ---- docs: quick search ---- */
  const pal = document.querySelector('.pal');
  if (pal) {
    const input = pal.querySelector('.pal-in');
    const list = pal.querySelector('.pal-list');
    const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();
    const items = (window.BMW_INDEX || []).map((e) => ({ text: e.t, url: e.u, group: e.g, key: fold(e.t + ' ' + e.g) }));
    let shown = [];
    let sel = 0;
    const render = () => {
      const q = fold(input.value.trim());
      shown = items.filter((it) => !q || q.split(/\s+/).every((w) => it.key.includes(w))).slice(0, 12);
      sel = 0;
      list.innerHTML = '';
      if (!shown.length) { list.innerHTML = '<li class="pal-empty">Không có mục nào khớp.</li>'; return; }
      shown.forEach((it, i) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(i === 0));
        li.innerHTML = '<span></span><small></small>';
        li.firstChild.textContent = it.text;
        li.lastChild.textContent = it.group;
        li.addEventListener('click', () => go(i));
        list.appendChild(li);
      });
    };
    const mark = () => [...list.children].forEach((li, i) => {
      li.setAttribute('aria-selected', String(i === sel));
      if (i === sel) li.scrollIntoView({ block: 'nearest' });
    });
    const open = () => { pal.hidden = false; input.value = ''; render(); input.focus(); };
    const close = () => { pal.hidden = true; };
    const go = (i) => {
      const it = shown[i];
      if (!it) return;
      close();
      document.body.classList.remove('menu-open');
      location.href = it.url;
    };
    document.querySelectorAll('[data-open-palette]').forEach((b) => b.addEventListener('click', open));
    pal.addEventListener('mousedown', (e) => { if (e.target === pal) close(); });
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); pal.hidden ? open() : close(); }
      else if (e.key === 'Escape' && !pal.hidden) close();
      else if (e.key === '/' && pal.hidden && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); open(); }
    });
  }
})();
