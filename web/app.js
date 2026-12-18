// PayLink web client: no build step, talks to /api/v1 with a bearer token.
const API = '/api/v1';
const main = document.getElementById('main');
const toastEl = document.getElementById('toast');

// ---------- session ----------
const store = {
  get(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch {
      /* storage unavailable: session lives in memory only */
    }
  },
};

let session = null;
try {
  session = JSON.parse(store.get('paylink.session') ?? 'null');
} catch {
  session = null;
}

function setSession(value) {
  session = value;
  store.set('paylink.session', value ? JSON.stringify(value) : null);
}

// ---------- helpers ----------
class ApiError extends Error {
  constructor(body, status) {
    super(apiMessage(body) ?? `Request failed (${status})`);
    this.code = body?.code;
    this.status = status;
    this.details = body?.details;
  }
}

function apiMessage(body) {
  if (!body) return null;
  if (Array.isArray(body.message)) return body.message.join('. ');
  return body.message ?? null;
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session?.token) headers.Authorization = `Bearer ${session.token}`;
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  if (res.status === 401 && session && !path.startsWith('/auth/')) {
    setSession(null);
    toast('Your session ended. Sign in again.', true);
    route();
  }
  if (!res.ok) throw new ApiError(data, res.status);
  return data;
}

const items = (data) => (Array.isArray(data) ? data : (data?.items ?? []));

/** Displays an API decimal string as-is; never converts to a float. */
function money(value) {
  const raw = value && typeof value === 'object' ? value.amount : value;
  if (raw === null || raw === undefined || raw === '') return '—';
  return `EGP ${raw}`;
}

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Tiny element builder. Strings become text nodes, so API data is never parsed as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

const visible = (kids) => kids.flat().filter((k) => k !== null && k !== undefined && k !== false);
// replaceChildren/append would print "null" for skipped optional parts, so filter them out.
function replaceKids(el, ...kids) {
  el.replaceChildren(...visible(kids));
}
function appendKids(el, ...kids) {
  el.append(...visible(kids));
}

let toastTimer;
function toast(message, isError = false) {
  toastEl.className = isError ? 'error' : '';
  toastEl.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.textContent = ''), 5000);
}

function statusBadge(status) {
  const kind =
    status === 'COMPLETED' || status === 'DELIVERED' || status === 'ACTIVE'
      ? 'ok'
      : ['FAILED', 'REJECTED', 'BLOCKED'].includes(status)
        ? 'bad'
        : ['SENT_TO_BILLER', 'UNKNOWN', 'FUNDS_HELD', 'INITIATED', 'PENDING'].includes(status)
          ? 'wait'
          : '';
  return h('span', { class: `status ${kind}` }, humanStatus(status));
}

function humanStatus(status) {
  return (
    {
      INITIATED: 'Started',
      FUNDS_HELD: 'Money held',
      SENT_TO_BILLER: 'Processing',
      COMPLETED: 'Paid',
      FAILED: 'Failed',
      UNKNOWN: 'Processing',
      REJECTED: 'Rejected',
      REFUNDED: 'Refunded',
    }[status] ?? String(status ?? '').toLowerCase()
  );
}

/**
 * Wraps a form submit: disables the button, shows errors inline, and keeps the same
 * idempotency key if the user retries after a network error.
 */
function submitter(form, handler, { idempotent = false } = {}) {
  let key = null;
  const errorEl = h('p', { class: 'err', role: 'alert' });
  form.append(errorEl);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const button = form.querySelector('button[type=submit]');
    if (button) button.disabled = true;
    errorEl.textContent = '';
    if (idempotent && !key) key = crypto.randomUUID();
    try {
      await handler(new FormData(form), key);
      key = null;
    } catch (error) {
      // A server answer means the attempt was processed: next submit is a new attempt.
      if (error instanceof ApiError) key = null;
      errorEl.textContent =
        error instanceof ApiError
          ? error.message
          : 'Could not reach PayLink. Check your connection and try again.';
    } finally {
      if (button) button.disabled = false;
    }
  });
  return form;
}

function field(label, attrs, hint) {
  const id = attrs.id ?? `f-${attrs.name}`;
  return h(
    'label',
    { for: id },
    label,
    hint ? h('span', { class: 'hint', id: `${id}-hint` }, hint) : null,
    h('input', { id, 'aria-describedby': hint ? `${id}-hint` : null, ...attrs }),
  );
}

const amountAttrs = {
  inputmode: 'decimal',
  pattern: '^\\d{1,9}(\\.\\d{1,2})?$',
  title: 'An amount like 350 or 350.50',
  required: true,
  autocomplete: 'off',
};

function normalizeAmount(value) {
  const [whole, frac = ''] = String(value).trim().split('.');
  return `${whole}.${(frac + '00').slice(0, 2)}`;
}

// ---------- routing ----------
const role = () => session?.user?.role;

const routes = {
  home: { label: 'Wallet', roles: ['CUSTOMER', 'AGENT'], view: homeView },
  pay: { label: 'Pay a bill', roles: ['CUSTOMER', 'AGENT'], view: payView },
  history: { label: 'History', roles: ['CUSTOMER', 'AGENT'], view: historyView },
  support: { label: 'Support', roles: ['SUPPORT', 'ADMIN'], view: supportView },
  admin: { label: 'Admin', roles: ['ADMIN'], view: adminView },
};

let pollTimer = null;

function route() {
  clearTimeout(pollTimer);
  const bar = document.getElementById('bar');
  replaceKids(main);
  if (!session) {
    bar.hidden = true;
    signInView();
    return;
  }
  const allowed = Object.entries(routes).filter(([, r]) => r.roles.includes(role()));
  let name = location.hash.replace(/^#\/?/, '').split('/')[0];
  if (!allowed.some(([n]) => n === name)) name = allowed[0]?.[0];
  bar.hidden = false;
  document.getElementById('who').textContent =
    `${session.user.name} · ${session.user.role.toLowerCase()}`;
  document
    .getElementById('nav')
    .replaceChildren(
      ...allowed.map(([n, r]) =>
        h('a', { href: `#/${n}`, 'aria-current': n === name ? 'page' : null }, r.label),
      ),
    );
  if (name) {
    document.title = `${routes[name].label} — PayLink`;
    Promise.resolve(routes[name].view()).catch((e) => toast(e.message, true));
  }
}

window.addEventListener('hashchange', route);
document.getElementById('signout').addEventListener('click', () => {
  setSession(null);
  location.hash = '';
  route();
});

// ---------- sign in / register ----------
function signInView() {
  document.title = 'Sign in — PayLink';
  let mode = 'signin';
  const panel = h('div');

  const demo = h(
    'div',
    { class: 'demo' },
    h(
      'p',
      {},
      'Demo accounts after seeding use the DEV_SEED_PASSWORD you chose. Fill a phone number:',
    ),
    ...[
      ['Customer', '01012340001'],
      ['Agent', '01012340002'],
      ['Admin', '01012340003'],
      ['Support', '01012340004'],
    ].map(([label, phone]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () => {
            const input = panel.querySelector('[name=phone]');
            input.value = phone;
            panel.querySelector('[name=password]').focus();
          },
        },
        `${label} ${phone}`,
      ),
    ),
  );

  function render() {
    const phone = field('Mobile number', {
      name: 'phone',
      type: 'tel',
      inputmode: 'numeric',
      autocomplete: 'tel',
      pattern: '^01[0125]\\d{8}$',
      title: 'An Egyptian mobile number like 01012345678',
      required: true,
    });
    const password = field(
      'Password',
      {
        name: 'password',
        type: 'password',
        autocomplete: mode === 'signin' ? 'current-password' : 'new-password',
        minlength: mode === 'signin' ? null : 12,
        required: true,
      },
      mode === 'signin' ? null : 'At least 12 characters',
    );
    const form =
      mode === 'signin'
        ? h(
            'form',
            { 'aria-labelledby': 'auth-title' },
            phone,
            password,
            h('button', { type: 'submit', class: 'btn' }, 'Sign in'),
          )
        : h(
            'form',
            { 'aria-labelledby': 'auth-title' },
            field('Full name', { name: 'name', autocomplete: 'name', required: true }),
            phone,
            field('Email', { name: 'email', type: 'email', autocomplete: 'email' }, 'Optional'),
            password,
            h('button', { type: 'submit', class: 'btn' }, 'Create account'),
          );
    submitter(form, async (data) => {
      const phoneValue = data.get('phone');
      const passwordValue = data.get('password');
      if (mode === 'register') {
        const body = { name: data.get('name'), phone: phoneValue, password: passwordValue };
        if (data.get('email')) body.email = data.get('email');
        await api('/auth/register', { method: 'POST', body });
      }
      const result = await api('/auth/login', {
        method: 'POST',
        body: { phone: phoneValue, password: passwordValue },
      });
      setSession({ token: result.accessToken, user: result.user });
      location.hash = '';
      route();
      main.focus();
    });
    replaceKids(
      panel,
      h('h1', { id: 'auth-title' }, mode === 'signin' ? 'Sign in' : 'Create your account'),
      form,
      h(
        'p',
        {},
        h(
          'button',
          {
            type: 'button',
            class: 'link',
            onclick: () => {
              mode = mode === 'signin' ? 'register' : 'signin';
              render();
            },
          },
          mode === 'signin'
            ? 'New to PayLink? Create an account'
            : 'Already have an account? Sign in',
        ),
      ),
      mode === 'signin' ? demo : null,
    );
  }
  render();
  appendKids(
    main,
    h(
      'div',
      { class: 'signin' },
      h(
        'div',
        {},
        h('p', { class: 'lede' }, 'Electricity, water and mobile bills, paid from one wallet.'),
        h(
          'p',
          {},
          'Your money is held while the biller confirms, and returned if the payment fails.',
        ),
      ),
      panel,
    ),
  );
}

// ---------- wallet home ----------
async function homeView() {
  const isAgent = role() === 'AGENT';
  const balanceSlot = h('section', { 'aria-labelledby': 'bal-title' });
  const activity = h('section', { 'aria-labelledby': 'act-title' });
  appendKids(main, balanceSlot, isAgent ? agentTools() : topUpSection(), activity);

  async function refresh() {
    const wallet = await api('/wallet');
    replaceKids(
      balanceSlot,
      h(
        'div',
        { class: 'slip balance reveal' },
        h('h1', { id: 'bal-title' }, isAgent ? 'Agent float' : 'Available to spend'),
        h(
          'span',
          { class: 'amount' },
          h('span', { class: 'cur' }, 'EGP'),
          wallet.available?.amount ?? '0.00',
        ),
        h(
          'div',
          { class: 'split' },
          h('span', { class: 'held-chip' }, `Held for payments in progress: ${money(wallet.held)}`),
          h('span', {}, `Total: ${money(wallet.total)}`),
        ),
      ),
    );
    const history = await api('/wallet/transactions?limit=10');
    replaceKids(
      activity,
      h('h2', { id: 'act-title' }, 'Recent activity'),
      items(history).length
        ? h(
            'ul',
            { class: 'ledger' },
            items(history).map((t) => {
              const amt = typeof t.amount === 'object' ? t.amount?.amount : t.amount;
              // History amounts are unsigned; holds and captures take money out of "available".
              const out = ['HOLD', 'CAPTURE'].includes(t.type) || String(amt ?? '').startsWith('-');
              return h(
                'li',
                {},
                h('span', {}, t.description || t.type),
                h(
                  'span',
                  { class: `amt ${out ? 'out' : 'in'}` },
                  `${out ? '− ' : '+ '}${money(amt)}`,
                ),
                h(
                  'span',
                  { class: 'meta' },
                  `${when(t.occurredAt)}${t.businessReference ? ` · ${t.businessReference}` : ''}`,
                ),
                h('span', { class: 'meta amt' }, `Balance ${money(t.availableAfter)}`),
              );
            }),
          )
        : h('p', { class: 'empty' }, 'No activity yet. Add money to start paying bills.'),
    );
  }

  function topUpSection() {
    const form = h(
      'form',
      {},
      field('Amount in EGP', { name: 'amount', ...amountAttrs, value: '500.00' }),
      h(
        'label',
        { for: 'f-card' },
        'Card',
        h(
          'select',
          { id: 'f-card', name: 'cardToken' },
          h('option', { value: 'tok_visa' }, 'Test Visa ending 4242'),
          h('option', { value: 'tok_mastercard' }, 'Test Mastercard ending 4444'),
        ),
      ),
      h('button', { type: 'submit', class: 'btn' }, 'Add money'),
    );
    submitter(
      form,
      async (data, key) => {
        const result = await api('/wallet/topups', {
          method: 'POST',
          body: {
            method: 'SIMULATED_CARD',
            amount: normalizeAmount(data.get('amount')),
            cardToken: data.get('cardToken'),
            idempotencyKey: key,
          },
        });
        toast(
          `Added ${money(result?.amount ?? normalizeAmount(data.get('amount')))} to your wallet`,
        );
        await refresh();
      },
      { idempotent: true },
    );
    return h(
      'section',
      { 'aria-labelledby': 'top-title' },
      h('h2', { id: 'top-title' }, 'Add money by card'),
      form,
    );
  }

  function agentTools() {
    const fund = h(
      'form',
      {},
      field('Amount in EGP', { name: 'amount', id: 'fund-amount', ...amountAttrs }),
      h('button', { type: 'submit', class: 'btn' }, 'Fund my float'),
    );
    submitter(
      fund,
      async (data, key) => {
        await api('/wallet/agent-funding', {
          method: 'POST',
          body: { amount: normalizeAmount(data.get('amount')), idempotencyKey: key },
        });
        toast('Float funded');
        fund.reset();
        await refresh();
      },
      { idempotent: true },
    );
    const cash = h(
      'form',
      {},
      field(
        'Customer ID',
        { name: 'customerUserId', required: true, autocomplete: 'off' },
        'Shown on the customer’s profile',
      ),
      field('Cash received in EGP', { name: 'amount', id: 'cash-amount', ...amountAttrs }),
      h('button', { type: 'submit', class: 'btn' }, 'Credit customer'),
    );
    submitter(
      cash,
      async (data, key) => {
        await api('/wallet/topups', {
          method: 'POST',
          body: {
            method: 'AGENT_CASH',
            amount: normalizeAmount(data.get('amount')),
            customerUserId: data.get('customerUserId').trim(),
            idempotencyKey: key,
          },
        });
        toast('Customer credited');
        cash.reset();
        await refresh();
      },
      { idempotent: true },
    );
    return h(
      'section',
      {},
      h('h2', {}, 'Fund your float'),
      fund,
      h('h2', { style: 'margin-top:2rem' }, 'Cash top-up for a customer'),
      cash,
    );
  }

  await refresh();
}

// ---------- pay a bill ----------
async function payView() {
  const isAgent = role() === 'AGENT';
  const billers = items(await api('/billers'));
  const state = { biller: null, service: null };
  const steps = h('ol', { class: 'steps', 'aria-label': 'Progress' });
  const body = h('div');
  appendKids(main, h('h1', {}, 'Pay a bill'), steps, body);

  function setStep(n) {
    replaceKids(
      steps,
      ...['Choose a bill', 'Enter details', 'Review', 'Receipt'].map((label, i) =>
        h('li', { 'aria-current': i === n ? 'step' : null }, `${i + 1}. ${label}`),
      ),
    );
  }

  function choose() {
    setStep(0);
    const list = h('div');
    const renderServices = () => {
      replaceKids(
        list,
        h('h2', {}, 'Biller'),
        h(
          'ul',
          { class: 'choices' },
          billers.map((b) =>
            h(
              'li',
              {},
              h(
                'button',
                {
                  type: 'button',
                  class: 'choice',
                  'aria-pressed': state.biller?.billerId === b.billerId ? 'true' : 'false',
                  onclick: () => {
                    state.biller = b;
                    state.service = b.services?.length === 1 ? b.services[0] : null;
                    if (state.service) details();
                    else renderServices();
                  },
                },
                b.name,
                h(
                  'small',
                  {},
                  String(b.category ?? '')
                    .replaceAll('_', ' ')
                    .toLowerCase(),
                ),
              ),
            ),
          ),
        ),
        state.biller
          ? h(
              'div',
              {},
              h('h2', {}, 'Service'),
              h(
                'ul',
                { class: 'choices' },
                (state.biller.services ?? []).map((s) =>
                  h(
                    'li',
                    {},
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'choice',
                        onclick: () => {
                          state.service = s;
                          details();
                        },
                      },
                      s.name,
                      h('small', {}, `${money(s.minAmount)} to ${money(s.maxAmount)}`),
                    ),
                  ),
                ),
              ),
            )
          : null,
      );
    };
    renderServices();
    replaceKids(
      body,
      billers.length ? list : h('p', { class: 'empty' }, 'No billers are available right now.'),
    );
  }

  function details() {
    setStep(1);
    const s = state.service;
    const form = h(
      'form',
      {},
      h('h2', {}, `${state.biller.name}: ${s.name}`),
      (s.inputFields ?? []).map((f) =>
        field(f.label ?? f.name, {
          name: `field:${f.name}`,
          required: true,
          pattern: f.pattern || null,
          inputmode:
            f.type === 'number' || f.type === 'phone' || /\d/.test(f.pattern ?? '')
              ? 'numeric'
              : null,
          title: f.pattern ? `Check the ${String(f.label ?? f.name).toLowerCase()} format` : null,
          autocomplete: 'off',
        }),
      ),
      s.inquiryRequired
        ? null
        : field(
            'Amount in EGP',
            { name: 'amount', ...amountAttrs },
            `${money(s.minAmount)} to ${money(s.maxAmount)}`,
          ),
      isAgent
        ? field(
            'Walk-in customer mobile',
            {
              name: 'customerPhone',
              type: 'tel',
              pattern: '^01[0125]\\d{8}$',
              inputmode: 'numeric',
            },
            'Optional. The customer gets the SMS receipt.',
          )
        : null,
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          { type: 'submit', class: 'btn' },
          s.inquiryRequired ? 'Look up bill' : 'Review payment',
        ),
        h('button', { type: 'button', class: 'link', onclick: choose }, 'Choose another bill'),
      ),
    );
    form.addEventListener('input', (e) => {
      if (e.target.matches('input'))
        e.target.setAttribute('aria-invalid', e.target.validity.valid ? 'false' : 'true');
    });
    submitter(form, async (data) => {
      const fields = {};
      for (const [k, v] of data.entries())
        if (k.startsWith('field:')) fields[k.slice(6)] = String(v).trim();
      const request = { serviceId: s.serviceId, fields };
      if (!s.inquiryRequired) request.amount = normalizeAmount(data.get('amount'));
      const quote = await api('/payments/inquiry', { method: 'POST', body: request });
      review(fields, quote, data.get('customerPhone') || null);
    });
    replaceKids(body, form);
    form.querySelector('input')?.focus();
  }

  function review(fields, quote, customerPhone) {
    setStep(2);
    const amount = typeof quote.amount === 'object' ? quote.amount.amount : quote.amount;
    const confirm = h(
      'form',
      {},
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'submit', class: 'btn' }, `Pay ${money(quote.total)}`),
        h('button', { type: 'button', class: 'link', onclick: details }, 'Edit details'),
      ),
    );
    submitter(
      confirm,
      async (_data, key) => {
        const body = { serviceId: state.service.serviceId, fields, amount, idempotencyKey: key };
        if (customerPhone) body.customerPhone = customerPhone;
        const payment = await api('/payments', { method: 'POST', body });
        receipt(payment);
      },
      { idempotent: true },
    );
    replaceKids(
      body,
      h(
        'div',
        { class: 'slip reveal' },
        h(
          'h2',
          {},
          quote.biller?.name ?? state.biller.name,
          ' ',
          quote.promotionApplied ? h('span', { class: 'promo' }, 'Promotion applied') : null,
        ),
        h('p', {}, quote.service?.name ?? state.service.name),
        h(
          'dl',
          { class: 'rows' },
          Object.entries(fields).flatMap(([k, v]) => [h('dt', {}, labelFor(k)), h('dd', {}, v)]),
          quote.billReference
            ? [h('dt', {}, 'Bill reference'), h('dd', {}, quote.billReference)]
            : null,
          h('dt', {}, 'Bill amount'),
          h('dd', {}, money(quote.amount)),
          h('dt', {}, 'Service fee'),
          h('dd', {}, money(quote.fee)),
          h('dt', { class: 'total' }, 'You pay'),
          h('dd', { class: 'total' }, money(quote.total)),
        ),
        confirm,
      ),
    );
    confirm.querySelector('button')?.focus();
  }

  function labelFor(name) {
    return state.service.inputFields?.find((f) => f.name === name)?.label ?? name;
  }

  function receipt(payment) {
    setStep(3);
    replaceKids(body, receiptSlip(payment, isAgent));
    pollWhileProcessing(payment, (p) => replaceKids(body, receiptSlip(p, isAgent)));
  }

  choose();
}

const PROCESSING = ['SENT_TO_BILLER', 'UNKNOWN', 'FUNDS_HELD', 'INITIATED'];

function pollWhileProcessing(payment, onUpdate) {
  const started = Date.now();
  const tick = async (current) => {
    if (!PROCESSING.includes(current.status) || Date.now() - started > 60000) return;
    pollTimer = setTimeout(async () => {
      try {
        const next = await api(`/payments/${encodeURIComponent(current.paymentReference)}`);
        if (next.status !== current.status) onUpdate(next);
        tick(next);
      } catch {
        tick(current);
      }
    }, 3000);
  };
  tick(payment);
}

function receiptSlip(p, showCommission) {
  const processing = PROCESSING.includes(p.status);
  return h(
    'div',
    { class: 'slip reveal', 'aria-live': 'polite' },
    h(
      'h2',
      {},
      p.status === 'COMPLETED'
        ? 'Payment complete'
        : processing
          ? 'Payment in progress'
          : 'Payment not completed',
    ),
    h('p', { class: 'ref' }, p.paymentReference),
    h('p', {}, statusBadge(p.status), ' ', p.biller?.name ?? ''),
    processing
      ? h(
          'p',
          { class: 'processing' },
          'Your payment is being processed and the money is held. This page updates on its own.',
        )
      : null,
    p.failureMessage ? h('p', { class: 'err' }, p.failureMessage) : null,
    p.status === 'FAILED' || p.status === 'REJECTED'
      ? h('p', {}, 'The held money has been returned to your wallet.')
      : null,
    h(
      'dl',
      { class: 'rows' },
      h('dt', {}, 'Bill amount'),
      h('dd', {}, money(p.amount)),
      h('dt', {}, 'Service fee'),
      h('dd', {}, money(p.fee)),
      showCommission && p.commission
        ? [h('dt', {}, 'Your commission'), h('dd', {}, money(p.commission))]
        : null,
      h('dt', { class: 'total' }, 'Total'),
      h('dd', { class: 'total' }, money(p.total)),
      h('dt', {}, 'Date'),
      h('dd', {}, when(p.createdAt)),
    ),
    h('p', {}, h('a', { href: '#/history' }, 'See all payments')),
  );
}

// ---------- history + notifications ----------
async function historyView() {
  const [payments, notifications] = await Promise.all([
    api('/payments?limit=20'),
    api('/notifications?limit=20').catch(() => ({ items: [] })),
  ]);
  const detail = h('div');
  appendKids(
    main,
    h(
      'section',
      { 'aria-labelledby': 'pay-title' },
      h('h1', { id: 'pay-title' }, 'Payments'),
      detail,
      items(payments).length
        ? h(
            'ul',
            { class: 'ledger' },
            items(payments).map((p) =>
              h(
                'li',
                {},
                h(
                  'span',
                  {},
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'link',
                      onclick: async () => {
                        clearTimeout(pollTimer);
                        const full = await api(
                          `/payments/${encodeURIComponent(p.paymentReference)}`,
                        );
                        replaceKids(detail, receiptSlip(full, role() === 'AGENT'));
                        pollWhileProcessing(full, (n) =>
                          replaceKids(detail, receiptSlip(n, role() === 'AGENT')),
                        );
                        detail.scrollIntoView({ block: 'start' });
                      },
                    },
                    p.biller?.name ?? 'Payment',
                  ),
                  ' ',
                  statusBadge(p.status),
                ),
                h('span', { class: 'amt out' }, money(p.total)),
                h('span', { class: 'meta' }, `${when(p.createdAt)} · ${p.paymentReference}`),
              ),
            ),
          )
        : h(
            'p',
            { class: 'empty' },
            'No payments yet. ',
            h('a', { href: '#/pay' }, 'Pay your first bill'),
          ),
    ),
    h(
      'section',
      { 'aria-labelledby': 'note-title' },
      h('h2', { id: 'note-title' }, 'Messages we sent you'),
      items(notifications).length
        ? h(
            'ul',
            { class: 'ledger' },
            items(notifications).map((n) =>
              h(
                'li',
                {},
                h('span', {}, n.message),
                h('span', { class: 'meta' }, n.channel === 'SMS' ? 'SMS' : 'Push'),
                h(
                  'span',
                  { class: 'meta' },
                  `${when(n.createdAt)}${n.paymentReference ? ` · ${n.paymentReference}` : ''}`,
                ),
                h('span', { class: 'meta' }, String(n.status ?? '').toLowerCase()),
              ),
            ),
          )
        : h('p', { class: 'empty' }, 'No messages yet.'),
    ),
  );
}

// ---------- support ----------
function supportView() {
  const result = h('div');
  const find = h(
    'form',
    { role: 'search' },
    field('Payment reference', { name: 'reference', required: true, autocomplete: 'off' }),
    h('button', { type: 'submit', class: 'btn' }, 'Find payment'),
  );
  submitter(find, async (data) => {
    await showPayment(String(data.get('reference')).trim());
  });

  async function showPayment(reference) {
    const p = await api(`/support/payments/${encodeURIComponent(reference)}`);
    const canRefund = role() === 'SUPPORT' && !['REFUNDED', 'REJECTED'].includes(p.status);
    let refund = null;
    if (role() === 'SUPPORT') {
      refund = h(
        'form',
        {},
        field(
          'Refund reason',
          { name: 'reason', required: true, minlength: 5 },
          'Recorded in the audit log',
        ),
        h(
          'button',
          { type: 'submit', class: 'btn danger', disabled: canRefund ? null : true },
          'Refund payment',
        ),
      );
      submitter(refund, async (data) => {
        await api(`/support/payments/${encodeURIComponent(p.paymentReference)}/refund`, {
          method: 'POST',
          body: { reason: data.get('reason') },
        });
        toast('Refunded');
        await showPayment(p.paymentReference);
      });
    }
    replaceKids(
      result,
      h(
        'div',
        { class: 'slip reveal' },
        h('p', { class: 'ref' }, p.paymentReference),
        h('p', {}, statusBadge(p.status), ' ', p.biller?.name ?? ''),
        h(
          'dl',
          { class: 'rows' },
          h('dt', {}, 'Amount'),
          h('dd', {}, money(p.amount)),
          h('dt', {}, 'Fee'),
          h('dd', {}, money(p.fee)),
          h('dt', {}, 'Total'),
          h('dd', {}, money(p.total)),
          p.failureMessage ? [h('dt', {}, 'Failure'), h('dd', {}, p.failureMessage)] : null,
        ),
        h('h3', {}, 'Status history'),
        h(
          'ol',
          { class: 'timeline' },
          (p.history ?? []).map((e) =>
            h(
              'li',
              {},
              h(
                'strong',
                {},
                `${humanStatus(e.fromStatus) || 'New'} to ${humanStatus(e.toStatus)}`,
              ),
              h(
                'div',
                { class: 'hint' },
                `${when(e.at)} · ${e.event ?? ''} · ${e.actor ?? 'system'}`,
              ),
            ),
          ),
        ),
        refund,
      ),
    );
  }

  const search = h(
    'form',
    {},
    h(
      'label',
      { for: 'f-status' },
      'Status',
      h(
        'select',
        { id: 'f-status', name: 'status' },
        h('option', { value: '' }, 'Any'),
        ['UNKNOWN', 'SENT_TO_BILLER', 'COMPLETED', 'FAILED', 'REFUNDED', 'REJECTED'].map((s) =>
          h('option', { value: s }, humanStatus(s)),
        ),
      ),
    ),
    field('Biller code', { name: 'billerCode', id: 'f-billercode' }, 'For example ELECTROCO'),
    h('button', { type: 'submit', class: 'btn quiet' }, 'Search payments'),
  );
  const list = h('div', { class: 'table-wrap' });
  submitter(search, async (data) => {
    const q = new URLSearchParams();
    if (data.get('status')) q.set('status', data.get('status'));
    if (data.get('billerCode')) q.set('billerCode', data.get('billerCode').trim().toUpperCase());
    const rows = items(await api(`/support/payments?${q}`));
    replaceKids(
      list,
      rows.length
        ? h(
            'table',
            {},
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', {}, 'Reference'),
                h('th', {}, 'Biller'),
                h('th', {}, 'Status'),
                h('th', { class: 'num' }, 'Total'),
              ),
            ),
            h(
              'tbody',
              {},
              rows.map((p) =>
                h(
                  'tr',
                  {},
                  h(
                    'td',
                    {},
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'link',
                        onclick: () =>
                          showPayment(p.paymentReference).catch((e) => toast(e.message, true)),
                      },
                      p.paymentReference,
                    ),
                  ),
                  h('td', {}, p.biller?.name ?? ''),
                  h('td', {}, statusBadge(p.status)),
                  h('td', { class: 'num' }, money(p.total)),
                ),
              ),
            ),
          )
        : h('p', { class: 'empty' }, 'No payments match.'),
    );
  });

  const block = h(
    'form',
    {},
    field('User ID', { name: 'userId', required: true, autocomplete: 'off' }),
    h(
      'label',
      { for: 'f-acct' },
      'New status',
      h(
        'select',
        { id: 'f-acct', name: 'status' },
        h('option', { value: 'BLOCKED' }, 'Blocked'),
        h('option', { value: 'ACTIVE' }, 'Active'),
      ),
    ),
    field('Reason', { name: 'reason', id: 'f-block-reason', required: true }),
    h('button', { type: 'submit', class: 'btn quiet' }, 'Change account status'),
  );
  submitter(block, async (data) => {
    await api(`/accounts/${encodeURIComponent(data.get('userId').trim())}/status`, {
      method: 'PATCH',
      body: { status: data.get('status'), reason: data.get('reason') },
    });
    toast(`Account ${data.get('status') === 'BLOCKED' ? 'blocked' : 'reactivated'}`);
    block.reset();
  });

  appendKids(
    main,
    h('section', {}, h('h1', {}, 'Find a payment'), find, result),
    h('section', {}, h('h2', {}, 'Search payments'), search, list),
    h('section', {}, h('h2', {}, 'Block or unblock an account'), block),
  );
}

// ---------- admin ----------
async function adminView() {
  const billers = h('section', {}, h('h1', {}, 'Billers'));
  const fees = h('section', {}, h('h2', {}, 'Fee rules'));
  const settings = h('section', {}, h('h2', {}, 'Business settings'));
  const totals = h('section', {}, h('h2', {}, 'Daily totals'));
  appendKids(main, billers, fees, settings, totals);

  const renderBillers = async () => {
    const rows = items(await api('/admin/billers'));
    replaceKids(
      billers,
      h('h1', {}, 'Billers'),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', {}, 'Biller'),
              h('th', {}, 'Category'),
              h('th', {}, 'Status'),
              h('th', {}, 'Action'),
            ),
          ),
          h(
            'tbody',
            {},
            rows.map((b) =>
              h(
                'tr',
                {},
                h('td', {}, b.name),
                h(
                  'td',
                  {},
                  String(b.category ?? '')
                    .toLowerCase()
                    .replaceAll('_', ' '),
                ),
                h('td', {}, statusBadge(b.isActive ? 'ACTIVE' : 'BLOCKED')),
                h(
                  'td',
                  {},
                  h(
                    'button',
                    {
                      type: 'button',
                      class: 'link',
                      onclick: async () => {
                        try {
                          await api(`/admin/billers/${b.billerId}`, {
                            method: 'PATCH',
                            body: { isActive: !b.isActive },
                          });
                          toast(`${b.name} ${b.isActive ? 'disabled' : 'enabled'}`);
                          await renderBillers();
                        } catch (e) {
                          toast(e.message, true);
                        }
                      },
                    },
                    b.isActive ? `Disable ${b.name}` : `Enable ${b.name}`,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  };

  const renderFees = async () => {
    const rules = items(await api('/admin/fee-rules'));
    replaceKids(
      fees,
      h('h2', {}, 'Fee rules'),
      h(
        'p',
        { class: 'hint' },
        'Rules are JSON: {"kind":"FIXED","amount":"3.00"}, PERCENTAGE {percent, minimum} or TIERED {tiers:[{upTo, fee}]}.',
      ),
      ...rules.map((r) => {
        const id = `rule-${r.category}`;
        const form = h(
          'form',
          {},
          h(
            'label',
            { for: id },
            String(r.category).replaceAll('_', ' ').toLowerCase(),
            h(
              'textarea',
              { id, name: 'rule', spellcheck: 'false' },
              JSON.stringify(r.rule ?? r, null, 2),
            ),
          ),
          h('button', { type: 'submit', class: 'btn quiet' }, 'Save rule'),
        );
        submitter(form, async (data) => {
          let rule;
          try {
            rule = JSON.parse(data.get('rule'));
          } catch {
            throw new ApiError({ message: 'The rule is not valid JSON.' }, 400);
          }
          await api(`/admin/fee-rules/${encodeURIComponent(r.category)}`, {
            method: 'PUT',
            body: { rule },
          });
          toast('Rule saved');
        });
        return form;
      }),
    );
  };

  const renderSettings = async () => {
    const rows = items(await api('/admin/settings'));
    replaceKids(
      settings,
      h('h2', {}, 'Business settings'),
      ...rows.map((s) => {
        const id = `set-${s.key}`;
        const form = h(
          'form',
          { class: 'actions' },
          field(
            s.key,
            { id, name: 'value', value: String(s.value ?? ''), required: true },
            s.description ?? null,
          ),
          h('button', { type: 'submit', class: 'btn quiet' }, 'Save'),
        );
        submitter(form, async (data) => {
          await api(`/admin/settings/${encodeURIComponent(s.key)}`, {
            method: 'PUT',
            body: { value: data.get('value') },
          });
          toast(`${s.key} saved`);
        });
        return form;
      }),
    );
  };

  const dayForm = h(
    'form',
    { class: 'actions' },
    field('Day', {
      name: 'day',
      type: 'date',
      value: new Date().toISOString().slice(0, 10),
      required: true,
    }),
    h('button', { type: 'submit', class: 'btn quiet' }, 'Show totals'),
  );
  const totalsTable = h('div', { class: 'table-wrap' });
  submitter(dayForm, async (data) => {
    const report = await api(
      `/admin/reports/daily-totals?day=${encodeURIComponent(data.get('day'))}`,
    );
    const rows = items(report.rows ?? report.totals ?? report);
    if (!rows.length) {
      replaceKids(totalsTable, h('p', { class: 'empty' }, 'No payments on this day.'));
      return;
    }
    const cols = Object.keys(rows[0]);
    const cell = (v) => (v && typeof v === 'object' ? (v.amount ?? JSON.stringify(v)) : v);
    replaceKids(
      totalsTable,
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            cols.map((c) => h('th', {}, c)),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map((r) =>
            h(
              'tr',
              {},
              cols.map((c) =>
                h(
                  'td',
                  { class: /amount|fee|commission|total|count/i.test(c) ? 'num' : null },
                  cell(r[c]),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  });
  totals.append(dayForm, totalsTable);

  await Promise.all([renderBillers(), renderFees(), renderSettings()]);
}

route();
