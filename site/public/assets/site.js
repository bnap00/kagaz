// kagaz.bnap.dev: mobile menu, quick-start tabs, copy buttons, scroll reveal. No dependencies.
(() => {
  const nav = document.getElementById('nav');

  // Border under the sticky nav once the page has scrolled (observer, not a scroll listener).
  const sentinel = document.createElement('div');
  sentinel.style.cssText = 'position:absolute;top:0;height:1px;width:1px';
  document.body.prepend(sentinel);
  new IntersectionObserver(([e]) => nav?.classList.toggle('scrolled', !e.isIntersecting)).observe(sentinel);

  // Mobile menu
  const menuBtn = document.querySelector('.menu-btn');
  menuBtn?.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    menuBtn.setAttribute('aria-expanded', String(open));
  });
  nav?.querySelectorAll('.nav-links a').forEach((a) =>
    a.addEventListener('click', () => {
      nav.classList.remove('open');
      menuBtn?.setAttribute('aria-expanded', 'false');
    }),
  );

  // Tabs (arrow keys move between them)
  document.querySelectorAll('[data-tabs]').forEach((root) => {
    const tabs = [...root.querySelectorAll('[role=tab]')];
    const select = (tab) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
      });
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        const next = tabs[(i + d + tabs.length) % tabs.length];
        select(next);
        next.focus();
      });
    });
  });

  // Copy buttons on code blocks (prompts and comments are left out of the copied text)
  document.querySelectorAll('pre').forEach((pre) => {
    const host = pre.closest('[role=tabpanel]') ?? pre;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.innerHTML = '<svg class="icon"><use href="/assets/icons.svg#copy" /></svg><span>Copy</span>';
    btn.addEventListener('click', async () => {
      const clone = pre.cloneNode(true);
      clone.querySelectorAll('.p, .c').forEach((n) => n.remove());
      const text = clone.textContent.split('\n').map((l) => l.trimEnd()).join('\n').trim();
      try {
        await navigator.clipboard.writeText(text);
        btn.querySelector('span').textContent = 'Copied';
      } catch {
        btn.querySelector('span').textContent = 'Select to copy';
      }
      setTimeout(() => (btn.querySelector('span').textContent = 'Copy'), 1600);
    });
    if (host !== pre) host.style.position = 'relative';
    host.appendChild(btn);
  });

  // Reveal on scroll (CSS disables this for reduced motion)
  const items = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && (e.target.classList.add('in'), io.unobserve(e.target))),
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );
    items.forEach((el) => io.observe(el));
  } else items.forEach((el) => el.classList.add('in'));
})();
