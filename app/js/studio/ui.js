// Composants UI accessibles pour le Studio IA (exposés sur KS.studioUi et KS.fxui).
'use strict';
(() => {
  const U = KS.util, h = KS.h;
  let seq = 0;
  const uid = p => `${p}-${++seq}`;

  KS.studioUi = ({ save, onToggleAcc }) => {
    const field = (label, ctl, tip) => {
      const id = ctl && ctl.matches && ctl.matches('input, select, textarea') ? (ctl.id || (ctl.id = uid('fx-f'))) : '';
      return h('div.fx-field', { title: tip || '' }, label ? h('label.fx-lbl', id ? { text: label, for: id } : { text: label }) : null, ctl);
    };
    const row2 = (...a) => h('div.fx-row2', ...a);
    const row3 = (...a) => h('div.fx-row3', ...a);
    const ebtn = (emoji, tip, fn, cls = '') => { const b = h('button.fx-ebtn' + cls, { type: 'button', text: emoji, title: tip, 'aria-label': tip || emoji }); b.addEventListener('click', fn); return b; };
    const tbtn = (label, fn, cls = '', tip = '') => { const b = h('button.fx-btn2' + cls, { type: 'button', text: label, title: tip }); b.addEventListener('click', fn); return b; };
    const ibtn = (icon, tip, fn, cls = '') => { const b = h('button.fx-ibtn' + cls, { title: tip, 'aria-label': tip, type: 'button' }); b.innerHTML = KS.icon(icon); b.addEventListener('click', fn); return b; };
    const sect = (title, ...kids) => h('section.fx-sect', h('div.fx-sect-h', { text: title }), ...kids.flat().filter(Boolean));
    function slider(label, obj, key, min, max, step, tip, onChange) {
      const id = uid('fx-sl');
      const num = h('input.fx-num', { id, type: 'number', min, max, step, value: obj[key] });
      const rng = h('input.fx-rng', { type: 'range', min, max, step, value: obj[key], 'aria-label': label });
      const fill = () => rng.style.setProperty('--p', ((U.clamp(+obj[key], min, max) - min) / (max - min) * 100) + '%');
      const set = (v, from) => {
        v = +v; if (!Number.isFinite(v)) { num.value = obj[key]; return; }
        if (step === 1) v = U.clamp(Math.round(v), min, max);
        obj[key] = v; if (from !== num) num.value = v; if (from !== rng) rng.value = v;
        fill(); save(); onChange && onChange(v);
      };
      num.addEventListener('change', () => set(num.value, num));
      rng.addEventListener('input', () => set(rng.value, rng));
      fill();
      const el = h('div.fx-field.fx-slider', { title: tip || '' }, h('div.fx-sh', h('label.fx-lbl', { text: label, for: id }), num), rng);
      el.set = v => set(v);
      return el;
    }
    function select(label, options, obj, key, tip, onChange, { missingLabel } = {}) {
      const s = h('select.fx-sel');
      for (const o of options) { const [v, l] = Array.isArray(o) ? o : [o, o]; s.appendChild(h('option', { value: v, text: l })); }
      const cur = obj[key] == null ? '' : String(obj[key]);
      if (cur && ![...s.options].some(o => o.value === cur)) {
        const note = typeof missingLabel === 'function' ? missingLabel(cur) : missingLabel;
        s.appendChild(h('option', { value: cur, text: note ? `${cur} (${note})` : cur }));
        if (note) s.classList.add('fx-sel-warn');
      }
      s.value = cur;
      s.addEventListener('change', () => { obj[key] = s.value; s.classList.remove('fx-sel-warn'); save(); onChange && onChange(s.value); });
      return label ? field(label, s, tip) : s;
    }
    function radio(label, options, obj, key, tip, onChange) {
      const name = uid('fx-rad');
      const box = h('div.fx-radio', { role: 'radiogroup', 'aria-label': label || '' });
      const choose = (v, picked) => {
        obj[key] = v; save();
        box.querySelectorAll('.fx-ropt').forEach(x => { x.classList.toggle('on', x === picked); x.querySelector('input').checked = x === picked; });
        onChange && onChange(v);
      };
      for (const [v, l] of options) {
        const inp = h('input', { type: 'radio', name, checked: obj[key] === v });
        const b = h('label.fx-ropt' + (obj[key] === v ? '.on' : ''), inp, h('span', { text: l }));
        inp.addEventListener('change', () => { if (inp.checked) choose(v, b); });
        b.addEventListener('click', e => { e.preventDefault(); inp.focus(); choose(v, b); });
        box.appendChild(b);
      }
      return field(label, box, tip);
    }
    function check(label, obj, key, tip, onChange) {
      const i = h('input', { type: 'checkbox', checked: !!obj[key] });
      i.addEventListener('change', () => { obj[key] = i.checked; save(); onChange && onChange(i.checked); });
      return h('label.fx-check', { title: tip || '' }, i, h('span', { text: label }));
    }
    function text(label, obj, key, { rows = 2, placeholder = '', tip, onInput } = {}) {
      const t = h(rows > 1 ? 'textarea.fx-ta.fx-small' : 'input.fx-in', { rows, placeholder, spellcheck: false });
      t.value = obj[key] == null ? '' : obj[key];
      t.addEventListener('input', () => { obj[key] = t.value; save(); onInput && onInput(t.value); });
      return label ? field(label, t, tip) : t;
    }
    function tabs(list, cur, onChange, cls = '') {
      const bar = h('div.fx-tabs' + cls);
      for (const [v, l] of list) { const b = h('button' + (v === cur ? '.on' : ''), { type: 'button', text: l }); b.addEventListener('click', () => onChange(v)); bar.appendChild(b); }
      return bar;
    }
    // Accordéon de Forge (InputAccordion : case à cocher dans l'en-tête quand `on` est donné)
    function acc(title, st, key, body, { on, tip, active } = {}) {
      const open = !!st.open[key];
      const head = h('div.fx-acc-h', { title: tip || '', role: 'button', tabIndex: 0, 'aria-expanded': String(open) });
      const el = h('div.fx-acc' + (open ? '.open' : '') + ((on ? on[0][on[1]] : active) ? '.active' : ''), head);
      if (on) {
        const i = h('input', { type: 'checkbox', checked: !!on[0][on[1]], 'aria-label': title });
        i.addEventListener('click', e => e.stopPropagation());
        i.addEventListener('change', () => { on[0][on[1]] = i.checked; save(); el.classList.toggle('active', i.checked); });
        head.append(i);
      }
      head.append(h('span.fx-acc-t', { text: title }), h('span.fx-acc-a', { html: KS.icon(open ? 'chevron-down' : 'chevron-right') }));
      const toggle = () => { st.open[key] = !open; save(); onToggleAcc(); };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', e => { if (e.target === head && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } });
      if (open) el.appendChild(h('div.fx-acc-b', ...[].concat(typeof body === 'function' ? body() : body)));
      return el;
    }
    const md = t => String(t || '').replace(/&(?![a-z]+;|#\d+;)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>');
    const tokens = t => (String(t || '').replace(/<[^>]+>/g, ' ').match(/[A-Za-zÀ-ÿ]+|\d|[^\sA-Za-zÀ-ÿ\d]/g) || []).length;
    const api = { field, row2, row3, ebtn, tbtn, ibtn, sect, slider, select, radio, check, text, tabs, acc, md, tokens };
    KS.fxui = { field, row2, row3, ebtn, tbtn, slider, select, radio, check, text, tabs, md };
    return api;
  };
})();
