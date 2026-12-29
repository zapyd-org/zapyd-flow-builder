// Turns a source, a destination and a few options into the chain of Zapyd API
// calls, as canvas groups (what the user sees chained) and numbered code steps.
import raw from './data/markets.json'

export interface Rail {
  method: string
  payment_method?: string
  identifiers: string[] | Record<string, string>
  // Identifiers that may be left out.
  optional?: string[]
  // beneficiary_identifiers for a PAYOUT customer (the sender of its own
  // payout) and for a REMITTANCE_PAYOUT customer (only the receiver: the
  // remitter is the sender).
  beneficiary?: string[]
  remittance?: string[]
}
export interface Market {
  fiat: string
  currency: string
  country: string
  flag: string
  alpha3: string
  guide: string
  // kyc/add-data address fields for PAYOUT and REMITTANCE_PAYOUT.
  address: string[]
  remittance_address?: string[]
  payin: null | {
    methods: string[]
    reference: 'required' | 'optional'
    kyc: Kyc[]
    customer: Record<string, string>
  }
  onboarding?: 'standard' | 'payout-only'
  // Takes no standard payout: an INR quotation outside remittance is refused.
  remittance_only?: boolean
  sample?: {
    name: string
    // Extra customer/create fields the market needs: email and phone outside India.
    customer?: Record<string, string>
    address: Record<string, string>
    beneficiary: Record<string, string>
    ids: Record<string, string>
  }
  // A sample kyc/remitter/create body for a remittance payout into this
  // market, with the remitter fields the market needs.
  remitter?: Record<string, string>
  // Empty for a payin-only market.
  rails: Rail[]
}
export interface Coin {
  code: string
  name: string
  networks: string[]
}

export const MARKETS = raw.markets as unknown as Market[]
export const COINS = raw.stablecoins as Coin[]
export const market = (fiat: string) => MARKETS.find((m) => m.fiat === fiat)
export const coin = (code: string) => COINS.find((c) => c.code === code)

export type Kyc = 'sharing' | 'sdk'
export interface Opts {
  src: string
  dst: string
  network: string
  payinMethod: string
  rail: string
  funding: 'jit' | 'prefunded'
  purpose: 'payout' | 'remittance'
  kyc: Kyc
  bridge: string
  // Prefunded only: Zapyd converts a shortfall when you initiate, or you convert ahead of time.
  convert: 'auto' | 'ahead'
}

export const DEFAULTS: Opts = {
  src: 'USDC',
  dst: 'INR',
  network: 'polygon',
  payinMethod: '',
  rail: '',
  funding: 'jit',
  purpose: 'payout',
  kyc: 'sharing',
  bridge: 'USDC',
  convert: 'auto',
}

export const NETWORKS: Record<string, string> = {
  tron: 'Tron',
  ethereum: 'Ethereum',
  polygon: 'Polygon',
  arbitrum: 'Arbitrum',
  solana: 'Solana',
  bsc: 'BNB Chain',
}

const SYMBOL: Record<string, string> = { INR: '₹', USD: '$' }
const PAYIN_AMOUNT: Record<string, string> = { INR: '10000', USD: '1000' }

export const isFiat = (code: string) => !!market(code)
// A market Zapyd pays out in (the USA runs payins only).
const payoutMarket = (code: string) => (market(code)?.rails.length ? market(code) : undefined)

// What each side can offer, and which options apply, for the current choice.
export interface Choices {
  networks: string[]
  payinMethods: string[]
  rails: { method: string; disabled?: string }[]
  kyc: Kyc[]
  funding: boolean
  // A standard payout or a remittance payout, from any source. Off where only
  // one applies: India takes remittance payouts only.
  payoutApi: boolean
  convert: boolean
  bridge: boolean
}

// Zapyd can't verify a per-order transfer on Tron.
const noTron = (payout: boolean, o: Pick<Opts, 'funding'>) => payout && o.funding === 'jit'

export function choices(o: Opts): Choices {
  const s = market(o.src)
  const d = payoutMarket(o.dst)
  const asset = s ? (d ? o.bridge : o.dst) : o.src
  const kyc: Kyc[] = []
  if (s?.payin) kyc.push(...s.payin.kyc)
  return {
    networks: (coin(asset)?.networks ?? []).filter((n) => !noTron(!!d, o) || n !== 'tron'),
    payinMethods: s?.payin?.methods ?? [],
    rails: (d?.rails ?? []).map((r) => ({ method: r.method })),
    kyc: [...new Set(kyc)],
    funding: !!d,
    payoutApi: !!d && s?.fiat !== d.fiat && !d.remittance_only,
    convert: !!d && o.funding === 'prefunded',
    bridge: !!(s && d),
  }
}

// The two payout APIs, offered in every payout market except India (remittance only).
export const PAYOUT_API: { value: Opts['purpose']; label: string; sub: string }[] = [
  { value: 'payout', label: 'Standard', sub: 'Standard payout to a PAYOUT beneficiary' },
  { value: 'remittance', label: 'Remittance', sub: 'Remittance payout to a REMITTANCE_PAYOUT beneficiary, on behalf of a sender' },
]

// Snap options that don't fit the current source and destination.
export function normalize(o: Opts): Opts {
  const n = { ...o }
  // USD payins settle in USDC only.
  if (n.src === 'USD' && coin(n.dst)) n.dst = 'USDC'
  if (n.funding !== 'prefunded') n.funding = 'jit'
  if (n.purpose !== 'remittance') n.purpose = 'payout'
  if (n.convert !== 'ahead') n.convert = 'auto'
  const c = choices(n)
  if (!c.payinMethods.includes(n.payinMethod)) n.payinMethod = c.payinMethods[0] ?? ''
  if (payoutMarket(n.dst)?.remittance_only) n.purpose = 'remittance'
  else if (!c.payoutApi) n.purpose = 'payout'
  if (!c.convert) n.convert = 'auto'
  const c2 = choices(n)
  if (!c2.networks.includes(n.network)) n.network = c2.networks[0] ?? ''
  const ok = c2.rails.filter((r) => !r.disabled).map((r) => r.method)
  if (!ok.includes(n.rail)) n.rail = ok[0] ?? ''
  // KYC sharing is the default wherever it's offered; the USA offers only the SDK.
  if (c2.kyc.length && !c2.kyc.includes(n.kyc)) n.kyc = c2.kyc.includes('sharing') ? 'sharing' : c2.kyc[0]
  if (!coin(n.bridge) || !OFFERED_COINS.includes(n.bridge)) n.bridge = 'USDC'
  return n
}

// ---------------------------------------------------------------- pickers

// Sources: stablecoins and the fiats that run payins. Destinations: stablecoins
// and every payout fiat. The pair decides the flow.
// USDT is not offered: USDC is the only stablecoin on either side and the bridge.
export const OFFERED_COINS = ['USDC']
export const SOURCES = [...OFFERED_COINS, ...MARKETS.filter((m) => m.payin).map((m) => m.fiat)]
export const DESTINATIONS = [...OFFERED_COINS, ...MARKETS.filter((m) => m.rails.length).map((m) => m.fiat)]

export type FlowKind = 'onramp' | 'offramp' | 'remittance' | 'unsupported'
export function kindOf(o: Pick<Opts, 'src' | 'dst'>): FlowKind {
  const s = isFiat(o.src)
  const d = isFiat(o.dst)
  if (d && !payoutMarket(o.dst)) return 'unsupported'
  if (s && d) return o.src === o.dst ? 'unsupported' : 'remittance'
  if (s) return 'onramp'
  if (d) return 'offramp'
  return 'unsupported'
}

const RAIL_NAMES: Record<string, string> = {
  ACCOUNT_DETAILS: 'Bank account',
  'BANK-TRANSFER': 'Bank transfer',
  MOBILE_WALLET: 'Mobile wallet',
  ACH: 'ACH',
  WIRE: 'Wire',
  FEDNOW: 'FedNow',
  PESONET: 'PESONet',
  INSTAPAY: 'InstaPay',
}
export const railName = (r: string) => RAIL_NAMES[r] ?? r

// What a currency moves over, for the picker: payin methods for a source,
// payout rails for a destination, networks for a stablecoin.
export function subtitle(code: string, side: 'src' | 'dst') {
  const k = coin(code)
  if (k) return k.networks.map((n) => NETWORKS[n] ?? n).join(', ')
  const m = market(code)!
  const list = side === 'src' ? m.payin!.methods : m.rails.map((r) => r.method)
  return [...new Set(list.map(railName))].join(', ')
}

export type Side = 'src' | 'dst'

// The pair after picking `code` on one side. Picking a stablecoin on both
// sides, or the same currency twice, flips the other side instead of
// dead-ending. Leaving India drops the remittance API it forced.
export function pairFor(o: Opts, side: Side, code: string): Pick<Opts, 'src' | 'dst' | 'purpose'> {
  const pair = flip(o, side, code)
  return { ...pair, purpose: market(o.dst)?.remittance_only && pair.dst !== o.dst ? 'payout' : o.purpose }
}
function flip(o: Opts, side: Side, code: string): Pick<Opts, 'src' | 'dst'> {
  if (side === 'src') {
    // The USA takes no payouts, so USD can't become the destination.
    if (code === o.dst) return { src: code, dst: coin(o.src) || payoutMarket(o.src) ? o.src : coin(code) ? DEFAULTS.dst : 'USDC' }
    if (coin(code) && coin(o.dst)) return { src: code, dst: payoutMarket(o.src) ? o.src : DEFAULTS.dst }
    return { src: code, dst: o.dst }
  }
  if (code === o.src) return { src: SOURCES.includes(o.dst) && o.dst !== code ? o.dst : coin(code) ? 'USD' : 'USDC', dst: code }
  if (coin(code) && coin(o.src)) return { src: market(o.dst)?.payin ? o.dst : 'USD', dst: code }
  return { src: o.src, dst: code }
}

const STANDARD: Record<string, string> = {
  tron: 'TRC-20',
  ethereum: 'ERC-20',
  polygon: 'Polygon PoS',
  arbitrum: 'Arbitrum One',
  solana: 'SPL token',
  bsc: 'BEP-20',
}
const PAYIN_NOTE: Record<string, string> = {
  IMPS: 'Instant bank transfer, sent with a UTR',
  UPI: 'Any UPI app, or scan a QR code',
  ACH: 'Bank transfer to deposit instructions. Can take days',
  WIRE: 'Domestic wire to deposit instructions',
  FEDNOW: 'Instant bank transfer to deposit instructions',
}
const FIELD: Record<string, string> = {
  account_number: 'account number',
  ifsc: 'IFSC',
  swift_code: 'SWIFT',
  bank_code: 'bank code',
  bank_name: 'bank name',
  account_holder_name: 'holder name',
  account_type: 'account type',
}

export interface StepItem {
  value: string
  label: string
  sub: string
  disabled?: string
}

// Second picker step: what to lock together with the chosen code.
export function stepFor(o: Opts, side: Side, code: string): { title: string; key: 'network' | 'payinMethod' | 'rail'; items: StepItem[] } {
  const k = coin(code)
  if (k) {
    // A stablecoin source always pays out; as a destination it is an onramp.
    const tron = noTron(side === 'src', o)
    return {
      title: 'Choose a network',
      key: 'network',
      items: k.networks.map((n) => ({
        value: n,
        label: NETWORKS[n] ?? n,
        sub: `${k.code} as ${STANDARD[n] ?? n}`,
        ...(n === 'tron' && tron ? { disabled: 'Not available for per-order payouts' } : {}),
      })),
    }
  }
  const m = market(code)!
  if (side === 'src')
    return {
      title: 'Choose a payin method',
      key: 'payinMethod',
      items: m.payin!.methods.map((x) => ({ value: x, label: railName(x), sub: PAYIN_NOTE[x] ?? x })),
    }
  const c = choices(normalize({ ...o, ...pairFor(o, 'dst', code) }))
  return {
    title: 'Choose a payout rail',
    key: 'rail',
    items: m.rails.map((r) => {
      const ids = Array.isArray(r.identifiers) ? r.identifiers : Object.keys(r.identifiers)
      return {
        value: r.method,
        label: railName(r.method) === r.method ? r.method : `${railName(r.method)}`,
        sub: `Needs ${ids.map((f) => (FIELD[f] ?? f.replace(/_/g, ' ')) + (r.optional?.includes(f) ? ' (optional)' : '')).join(', ')}`,
        disabled: c.rails.find((x) => x.method === r.method)?.disabled,
      }
    }),
  }
}

// ---------------------------------------------------------------- flow model

export type Tone = 'gray' | 'blue' | 'orange' | 'green'
export type RowKind = 'api' | 'action' | 'event' | 'endpoint' | 'info'
export interface Row {
  id: string
  icon: string
  label: string
  sub?: string
  kind: RowKind
  step?: number
}
export interface Group {
  id: string
  col: number
  // The group in the same row this one is drawn below.
  under?: string
  title: string
  tag?: { label: string; tone: Tone; warn?: boolean }
  dashed?: boolean
  rows: Row[]
}
export interface Edge {
  from: string // row id
  to: string // group id
  tone: Tone
}
export interface Step {
  n: number
  id: string
  kind: RowKind
  title: string
  text: string
  method?: 'GET' | 'POST' | 'PATCH'
  path?: string
  body?: unknown
  docs?: string
  // The `data.id` the response returns, which later steps send back.
  returns?: string
}
export interface Flow {
  title: string
  summary: string
  groups: Group[]
  edges: Edge[]
  steps: Step[]
}

export const HOST = 'https://api-sandbox.zapyd.com'
const DOCS = 'https://docs.zapyd.com'
export const ID = {
  payer: '075986f3-282b-4555-bfcd-fad973e32596',
  beneficiary: '84737c7d-7b62-4204-80d6-80f6ecb3ceb4',
  rdaBeneficiary: '638d9a52-9427-460e-99ba-948d46ce349c',
  bank: 'cab47575-bbcb-4294-81a3-30774104f3b6',
  remitter: 'e14fa86f-2a5e-437a-a031-949c68ade933',
  payinQuote: 'da43453c-f854-42ac-9a1e-619b37060bbc',
  payin: '8d1f1f8e-52f0-4c8e-a2c5-3b7a6c1f9d20',
  conversion: '6f1d0c9e-2b7a-4d53-9a0e-1c2f3b4a5d6e',
  payoutQuote: '59bf60c3-e9af-40a7-9d5c-2a1aa191e769',
}
const AT_ONCE = 'Read `status` in the response: a customer that is `VERIFIED` at once gets no webhook.'

export function build(o: Opts): Flow | { unsupported: string } {
  const s = market(o.src)
  const d = market(o.dst)
  if (!s && !d) return { unsupported: 'Zapyd converts between fiat and stablecoins. Pick a fiat currency on one side.' }
  if (s && !s.payin)
    return { unsupported: `${s.country} runs payouts only, so ${s.fiat} can't be a source. Pick ${MARKETS.filter((m) => m.payin).map((m) => m.fiat).join(' or ')} as the fiat source.` }
  if (d && !d.rails.length)
    return { unsupported: `${d.country} runs payins only, so ${d.fiat} can't be a destination. Pick a stablecoin or ${DESTINATIONS.filter((c) => payoutMarket(c)).join(', ')}.` }
  if (s && d && s.fiat === d.fiat)
    return { unsupported: `Sending ${s.fiat} to ${d.fiat} doesn't need a conversion. Pick a different destination currency.` }

  const groups: Group[] = []
  const edges: Edge[] = []
  const steps: Step[] = []

  // Adds a code step and returns the canvas row that points at it.
  const step = (icon: string, st: Omit<Step, 'n'>, label = st.title, sub?: string): Row => {
    const n = steps.length + 1
    steps.push({ ...st, n })
    const short = st.path?.replace(/^\/\w+\/api\/v1/, '')
    return { id: st.id, icon, label, sub: sub ?? (st.method ? `${st.method} ${short}` : undefined), kind: st.kind, step: n }
  }
  const group = (g: Group) => (groups.push(g), g)
  // KYC sharing reads the customer's KYC requirements before add-data.
  const kycConfig = (id: string, customerId: string) =>
    step('search', {
      id,
      kind: 'api',
      title: 'Get the KYC requirements',
      text: 'Read `requirements.PAYIN.kyc`: the allowed `document_type` values, the `additional_info` keys and whether `tax_number` is required. Build the KYC form from them.',
      method: 'GET',
      path: `/cms/api/v1/kyc/configuration/${customerId}`,
      docs: '/api-reference-exchange/endpoint/kyc/configuration-{customer_id}',
    }, 'Get KYC requirements', 'GET /kyc/configuration/{customer_id}')
  const bankVerified = () =>
    step(
      'bell',
      {
        id: 'bank-verified',
        kind: 'event',
        title: 'Wait for VERIFIED',
        text: 'Read `bank_account_status` in the response first. When it\'s `PROCESSING`, the `BANK` webhook reports `VERIFIED`, `FAILED` with a `failure_reason`, or `MANUAL_REVIEW` (wait for the next one). Quote only against a `VERIFIED` account.',
        docs: '/guides/development-and-testing/webhooks',
      },
      'BANK webhook',
      'status VERIFIED',
    )
  const link = (from: Group | Row, to: Group, tone: Tone = 'gray') =>
    edges.push({ from: 'rows' in from ? from.rows[from.rows.length - 1].id : from.id, to: to.id, tone })

  const asset = s ? (d ? o.bridge : o.dst) : o.src
  const net = NETWORKS[o.network] ?? o.network
  const prefunded = !!d && o.funding === 'prefunded'
  // A remittance payout: in every market the sender is a remitter from
  // kyc/remitter/create. India takes nothing else, and settles it through RDA.
  const remit = !!d && (o.purpose === 'remittance' || !!d.remittance_only)
  const rda = remit && d?.fiat === 'INR'

  // ---- source
  let col = 0
  const source = group({
    id: 'g-source',
    col,
    title: 'Source',
    tag: { label: s ? 'Fiat' : 'Stablecoin', tone: 'blue' },
    dashed: true,
    rows: s
      ? [
          { id: 'r-src', icon: `flag:${s.fiat}`, label: `${s.currency}`, sub: `${s.country} bank account`, kind: 'endpoint' },
          { id: 'r-src-method', icon: 'landmark', label: `Pays via ${railName(o.payinMethod)}`, sub: 'Transfer to Zapyd', kind: 'info' },
        ]
      : prefunded
        ? [
            { id: 'r-src', icon: `coin:${asset}`, label: `${asset} balance`, sub: 'Your prefunded wallet', kind: 'endpoint' },
            { id: 'r-src-method', icon: 'vault', label: 'Top up once', sub: 'Each payout debits it', kind: 'info' },
          ]
        : [
            { id: 'r-src', icon: `coin:${asset}`, label: `${asset} on ${net}`, sub: 'Your wallet', kind: 'endpoint' },
            { id: 'r-src-method', icon: 'send', label: 'One transfer per order', sub: 'Sent to the quoted address', kind: 'info' },
          ],
  })

  // ---- payin leg
  let payin: Group | undefined
  let payer: Group | undefined
  if (s?.payin) {
    const p = s.payin
    // US: the customer accepts the account agreements, and you initiate before they pay.
    const us = s.fiat === 'USD'
    payer = group({
      id: 'g-payer',
      col,
      title: d ? 'Sender' : 'Customer',
      tag: { label: 'Once per user', tone: 'gray' },
      rows: [
        step('user-plus', {
          id: 'payer-create',
          returns: ID.payer,
          kind: 'api',
          title: 'Create the customer',
          text: `Register the ${s.country} user who pays. Save the returned \`id\` as \`customer_id\`.${us ? ' `email` is required for US customers.' : ''}`,
          method: 'POST',
          path: '/cms/api/v1/customer/create',
          body: p.customer,
          docs: '/api-reference-exchange/endpoint/customer/create',
        }),
        ...(o.kyc === 'sharing' ? [kycConfig('payer-config', ID.payer)] : []),
        o.kyc === 'sharing'
          ? step('id-card', {
              id: 'payer-kyc',
              kind: 'api',
              title: 'Share verified KYC',
              text: 'Send identity data you already verified. The customer moves to `PROCESSING`.',
              method: 'POST',
              path: '/cms/api/v1/kyc/add-data',
              body: {
                customer_id: ID.payer,
                full_name: p.customer.full_name,
                phone: '9911002211',
                full_address: '12 MG Road, Bengaluru, Karnataka 560001',
                dob: '15-08-1992',
                registered_date: '01-01-2025',
                tax_number: 'ABCDE1234F',
                document_type: 'AADHAAR',
                document_details: { document_number: '123412341234' },
                document_front_image_url: 'https://files.example.com/kyc/aadhaar-front.jpg',
                document_back_image_url: 'https://files.example.com/kyc/aadhaar-back.jpg',
                selfie_url: 'https://files.example.com/kyc/selfie.jpg',
                additional_info: { income_range: '10L-15L', profession: 'Private Sector Employee' },
              },
              docs: '/guides/customers/kyc-sharing',
            })
          : step('id-card', {
              id: 'payer-kyc',
              kind: 'api',
              title: 'Generate a KYC link',
              text: `Redirect the user to the returned \`url\`. They verify on the hosted KYC flow.${us ? ' They need a passport, driving licence or residence permit, their Social Security number and a proof of address.' : ''}`,
              method: 'POST',
              path: '/cms/api/v1/kyc/generate-link',
              body: { customer_id: ID.payer, redirect_url: 'https://yourapp.com/kyc/return' },
              docs: '/guides/customers/kyc-sdk',
            }),
        ...(us
          ? [
              step('search', {
                id: 'payer-details',
                kind: 'api',
                title: 'Get the agreements',
                text: 'Show the customer every entry of `account_setup.documents` (`title` and `url`).',
                method: 'GET',
                path: `/cms/api/v1/kyc/details/${ID.payer}`,
                docs: '/api-reference-exchange/endpoint/kyc/details',
              }, undefined, 'GET /kyc/details/{customer_id}'),
              step('check', {
                id: 'payer-agreements',
                kind: 'api',
                title: 'Record the acceptance',
                text: 'Send it only after the customer accepts, with their own `ip_address`. Without this call a US customer never becomes `VERIFIED`. It can run before or after the identity check.',
                method: 'PATCH',
                path: '/cms/api/v1/kyc/update-kyc-additional-info',
                body: { customer_id: ID.payer, additional_info: { agreements_accepted: true }, ip_address: '203.0.113.10' },
                docs: '/api-reference-exchange/endpoint/kyc/accept-agreements',
              }),
            ]
          : []),
        step(
          'bell',
          {
            id: 'payer-verified',
            kind: 'event',
            title: 'Wait for VERIFIED',
            text: us
              ? 'The `CUSTOMER` webhook reports `VERIFIED`, and `account_setup.ready` in the KYC details is `true`. On `MANUAL_REVIEW`, read `account_setup`: when `action_required` is `true`, send the customer to `action_url`.'
              : 'The `CUSTOMER` webhook reports `VERIFIED`. Only then can the customer transact.',
            docs: '/guides/development-and-testing/webhooks',
          },
          'CUSTOMER webhook',
          'status VERIFIED',
        ),
      ],
    })
    col++
    const amount = PAYIN_AMOUNT[s.fiat]
    const quote = step('file-invoice', {
      id: 'payin-quote',
      returns: ID.payinQuote,
      kind: 'api',
      title: 'Create a payin quotation',
      text: `Locks the rate and returns \`deposit_instructions\` and \`expiry_time\`.${o.payinMethod === 'UPI' ? ' For UPI they hold a `deep_link` you can show as a QR code.' : ''}${us ? ' There is no bank account to link: leave `bank_id` out. The same customer, asset and network always get the same account.' : ''}`,
      method: 'POST',
      path: '/pis/api/v1/payin/quotation',
      body: {
        customer_id: ID.payer,
        asset,
        fiat: s.fiat,
        network: o.network,
        payment_method: o.payinMethod,
        sending_amount: amount,
        risk_parameters: {},
      },
      docs: '/api-reference-exchange/endpoint/payin/quotation/quotation',
    }, 'Create quotation')
    const pay = () =>
      step(
        'banknote',
        {
          id: 'payin-pay',
          kind: 'action',
          title: `User pays ${SYMBOL[s.fiat]}${Number(amount).toLocaleString('en-US')}`,
          text: us
            ? `Show \`deposit_instructions\` and the \`reference\`${o.payinMethod === 'WIRE' ? ', with `wire_routing_number` as the routing number' : ''}. The user sends the exact \`sending_amount\` via ${railName(o.payinMethod)}, from a bank account in their own name, in one transfer. They can pay after \`expiry_time\`: the deposit is matched to the order for 5 days from the quotation.`
            : `The user sends the exact \`sending_amount\` via ${railName(o.payinMethod)}, from a bank account in their own name, in one transfer, before \`expiry_time\`. Their bank gives them a UTR.`,
          docs: '/guides/payments/payins',
        },
        undefined,
        `${railName(o.payinMethod)} to deposit instructions`,
      )
    const initiate = () =>
      step('arrow-down', {
        id: 'payin-initiate',
        returns: ID.payin,
        kind: 'api',
        title: 'Initiate the payin',
        text: us
          ? 'Call it right after the quotation, before `expiry_time` and before the user pays. The payin starts as `PROCESSING` and waits for the deposit.'
          : 'Call it before `expiry_time`, once the user has paid. Send the UTR as `transaction_reference_id`. It is required.',
        method: 'POST',
        path: '/pis/api/v1/payin/initiate',
        body: {
          quotation_id: ID.payinQuote,
          customer_id: ID.payer,
          ...(p.reference === 'required' ? { transaction_reference_id: '412345678901' } : {}),
        },
        docs: '/api-reference-exchange/endpoint/payin/order/initiate',
      })
    payin = group({
      id: 'g-payin',
      col,
      title: 'Payin',
      tag: { label: `${s.fiat} to ${asset}`, tone: 'gray' },
      rows: [
        quote,
        ...(us ? [initiate(), pay()] : [pay(), initiate()]),
        step(
          'bell',
          {
            id: 'payin-success',
            kind: 'event',
            title: 'Wait for SUCCESS',
            text: `The \`PAYIN\` webhook moves to \`SUCCESS\`${us ? '. `transaction_hash` can be `null` at first: a second `SUCCESS` then brings it, so credit once per payin `id`' : ' with the `transaction_hash`'}. ${asset} lands in your delivery wallet on ${net}. On \`ON_HOLD\`, act on \`hold_reason\`.`,
            docs: '/guides/payments/payins',
          },
          'PAYIN webhook',
          `SUCCESS · ${asset} delivered`,
        ),
        ...(us
          ? [
              step('search', {
                id: 'payin-fetch',
                kind: 'api',
                title: 'Read the final amount',
                text: 'The order is priced again when the deposit arrives, so credit the `receiving_amount` of this response, not of the quotation.',
                method: 'GET',
                path: `/pis/api/v1/payin/${ID.payin}`,
                docs: '/api-reference-exchange/endpoint/payin/order/{payin_id}',
              }, undefined, 'GET /payin/{payin_id}'),
            ]
          : []),
      ],
    })
    link(source, payin, 'blue')
    link(payer, payin)
  }

  // ---- onramp ends at the delivery wallet
  if (!d) {
    col++
    const dest = group({
      id: 'g-dest',
      col,
      title: 'Destination',
      tag: { label: 'Stablecoin', tone: 'blue' },
      dashed: true,
      rows: [
        { id: 'r-dst', icon: `coin:${asset}`, label: `${asset} on ${net}`, sub: 'Your delivery wallet', kind: 'endpoint' },
        { id: 'r-dst-ledger', icon: 'wallet', label: 'Credit the user', sub: 'In your own ledger', kind: 'info' },
      ],
    })
    link(payin!, dest, 'green')
    return {
      title: `${s!.fiat} to ${asset}`,
      summary: `Onramp. Collect ${s!.fiat} from ${/^[AEIO]/.test(s!.country) ? 'an' : 'a'} ${s!.country} bank account and receive ${asset} on ${net}.`,
      groups,
      edges,
      steps,
    }
  }

  // ---- payout leg: onboard the beneficiary
  const rail = d.rails.find((r) => r.method === o.rail) ?? d.rails[0]
  const capability = remit ? 'REMITTANCE_PAYOUT' : 'PAYOUT'
  const account = rail.method === 'MOBILE_WALLET' ? 'mobile wallet' : 'bank account'
  const beneficiaryId = rda ? ID.rdaBeneficiary : ID.beneficiary
  const onboardCol = s || prefunded ? col + 1 : col
  const onboard: Group[] = []

  if (d.onboarding === 'standard') {
    // India: a REMITTANCE_PAYOUT beneficiary needs nothing beyond the customer
    // and the account.
    onboard.push(
      group({
        id: 'g-beneficiary',
        col: onboardCol,
        title: 'Beneficiary',
        tag: { label: remit ? 'Remittance' : 'Payout', tone: 'gray' },
        rows: [
          step('user-plus', {
            id: 'ben-create',
            returns: beneficiaryId,
            kind: 'api',
            title: 'Create the beneficiary',
            text: `The person in India who receives the INR. Without \`PAYIN\` the customer needs no KYC journey, only the fields for \`${capability}\`. Save the returned \`id\` as \`customer_id\`.`,
            method: 'POST',
            path: '/cms/api/v1/customer/create',
            body: { capabilities: [capability], client_reference_id: 'beneficiary-001', full_name: 'Priya Sharma', alpha_3_country_code: 'IND' },
            docs: '/api-reference-exchange/endpoint/customer/create',
          }),
          step('id-card', {
            id: 'ben-kyc',
            kind: 'api',
            title: 'Verify the beneficiary',
            text: `This call verifies the customer: it stays \`UNVERIFIED\` until then. ${AT_ONCE} A remittance beneficiary needs no other field, and \`tax_number\` (PAN) is optional.`,
            method: 'POST',
            path: '/cms/api/v1/kyc/add-data',
            body: { customer_id: beneficiaryId },
            docs: '/guides/customers/payout-requirements#india',
          }),
        ],
      }),
    )
    onboard.push(
      group({
        id: 'g-bank',
        col: onboardCol,
        title: 'Bank account',
        tag: { label: d.fiat, tone: 'gray' },
        rows: [
          step('shield', {
            id: 'bank-validate',
            kind: 'api',
            title: 'Check the account',
            text: 'Optional. Asks the bank whether the account can receive money, before anything is stored. `VALID` returns the name the bank holds for the user to confirm; ask for another account when it\'s `INVALID` or `country_details.is_non_resident_account` is `true`. Each call runs a penny drop, so call it once on submit.',
            method: 'POST',
            path: '/cms/api/v1/bank/validate',
            body: { country: 'IND', bank_account_type: rail.method, identifiers: rail.identifiers },
            docs: '/api-reference-exchange/endpoint/bank/validate',
          }),
          step('landmark', {
            id: 'bank-create',
            returns: ID.bank,
            kind: 'api',
            title: 'Add the bank account',
            text: 'Account number and IFSC. Zapyd verifies the account with the bank. Save the returned `id` as `bank_id`.',
            method: 'POST',
            path: '/cms/api/v1/bank/create',
            body: { customer_id: beneficiaryId, bank_account_type: rail.method, identifiers: rail.identifiers },
            docs: '/api-reference-exchange/endpoint/bank/create',
          }),
          bankVerified(),
        ],
      }),
    )
  } else {
    // Every other market: the country's address and bank fields. A remittance
    // customer only receives, so it sends fewer: the remitter is the sender.
    const sm = d.sample!
    const ids = Object.fromEntries((rail.identifiers as string[]).map((k) => [k, sm.ids[k] ?? '']))
    const ben = Object.fromEntries(((remit ? rail.remittance : rail.beneficiary) ?? []).map((k) => [k, sm.beneficiary[k] ?? '']))
    const address = (remit ? d.remittance_address : d.address) ?? []
    onboard.push(
      group({
        id: 'g-beneficiary',
        col: onboardCol,
        title: 'Beneficiary',
        tag: { label: 'Enable first', tone: 'orange', warn: true },
        rows: [
          step('user-plus', {
            id: 'ben-create',
            returns: beneficiaryId,
            kind: 'api',
            title: 'Create the beneficiary',
            text: `Without \`PAYIN\` the customer needs no KYC journey, only the fields for \`${capability}\`.${sm.customer ? ` ${d.country} also needs ${Object.keys(sm.customer).map((k) => `\`${k}\``).join(' and ')}.` : ''} Payouts to ${d.country} must be enabled for your organization. Save the returned \`id\` as \`customer_id\`.`,
            method: 'POST',
            path: '/cms/api/v1/customer/create',
            body: { capabilities: [capability], client_reference_id: 'beneficiary-001', full_name: sm.name, alpha_3_country_code: d.alpha3, ...sm.customer },
            docs: '/guides/customers/payout-requirements',
          }),
          step('search', {
            id: 'ben-kyc',
            kind: 'api',
            title: 'Read the requirements',
            text: 'Returns the contact and address fields, and each payout method\'s `identifiers` and `beneficiary_identifiers`. `readiness.missing_fields` lists what the customer still has to give.',
            method: 'GET',
            path: `/cms/api/v1/kyc/configuration/${beneficiaryId}`,
            docs: '/api-reference-exchange/endpoint/kyc/configuration-{customer_id}',
          }),
          step('map-pin', {
            id: 'ben-address',
            kind: 'api',
            title: address.length ? 'Add the address' : Object.keys(ben).length ? 'Add the beneficiary details' : 'Verify the beneficiary',
            text: `This call verifies the customer: it stays \`UNVERIFIED\` until then. ${AT_ONCE} ${address.length ? `A \`${capability}\` customer in ${d.country} needs ${address.map((a) => `\`${a}\``).join(', ')}` : `A \`${capability}\` customer in ${d.country} needs no address`}${Object.keys(ben).length ? `, and the \`beneficiary_identifiers\` for ${remit ? 'a receiver' : 'a sender of its own payout'}` : address.length ? '' : ', so send only `customer_id`'}. Quote when \`readiness.${capability}.status\` in the response is \`READY\`.`,
            method: 'POST',
            path: '/cms/api/v1/kyc/add-data',
            body: {
              customer_id: beneficiaryId,
              ...Object.fromEntries(address.map((a) => [a, sm.address[a] ?? ''])),
              ...(Object.keys(ben).length ? { beneficiary_identifiers: ben } : {}),
            },
            docs: '/api-reference-exchange/endpoint/kyc/add-data',
          }, address.length || !Object.keys(ben).length ? undefined : 'Add beneficiary details'),
        ],
      }),
    )
    onboard.push(
      group({
        id: 'g-bank',
        col: onboardCol,
        title: account[0].toUpperCase() + account.slice(1),
        tag: { label: rail.method, tone: 'gray' },
        rows: [
          step('landmark', {
            id: 'bank-create',
            returns: ID.bank,
            kind: 'api',
            title: 'Add the bank account',
            text: 'The response says `VERIFIED` at once, and no webhook follows. Save the returned `id` as `bank_id`.',
            method: 'POST',
            path: '/cms/api/v1/bank/create',
            body: { customer_id: beneficiaryId, bank_account_type: rail.method, identifiers: ids },
            docs: '/api-reference-exchange/endpoint/bank/create',
          }),
        ],
      }),
    )
  }

  if (remit) {
    const r = d.remitter!
    // Fields beyond the ones every remitter sends, which this market needs.
    const BASE = ['first_name', 'last_name', 'dob', 'nationality', 'residence_country', 'city', 'address_line', 'phone', 'source_of_funds', 'id_type', 'id_number']
    const more = Object.keys(r).filter((k) => !BASE.includes(k))
    onboard.push(
      group({
        id: 'g-remitter',
        col: onboardCol,
        title: 'Remitter',
        tag: { label: rda ? 'RDA' : 'Sender', tone: 'gray' },
        rows: [
          step('user-round', {
            id: 'remitter-create',
            returns: ID.remitter,
            kind: 'api',
            title: 'Create the remitter',
            text: `The sender, who lives outside India. ${more.length ? `A remittance to ${d.country} also needs the remitter's ${more.map((k) => `\`${k}\``).join(', ')}${d.fiat === 'IDR' ? ', and `id_type` `PASSPORT`' : ''}. ` : ''}Idempotent on \`id_type\` and \`id_number\`. Save the returned \`id\` as \`remitter_id\`.`,
            method: 'POST',
            path: '/cms/api/v1/kyc/remitter/create',
            body: r,
            docs: '/api-reference-exchange/endpoint/kyc/remitter/create',
          }),
        ],
      }),
    )
  }

  // ---- what funds the payout: the payin's crypto, or the prefunded balance
  col = onboardCol
  if (prefunded) {
    const ahead = o.convert === 'ahead'
    const funding = group({
      id: 'g-funding',
      col,
      title: 'Prefunded balance',
      tag: { label: ahead ? `To ${d.fiat}` : 'Top up once', tone: 'blue' },
      rows: [
        step('vault', {
          id: 'payout-balance',
          kind: 'api',
          title: 'Check your balance',
          text: `Top up by sending a stablecoin listed in \`balances\` to \`wallet_address\` on \`network\`${payin ? ', from your delivery wallet' : ''}. \`balances\` has what you hold in each currency, as \`available\` and \`held\`.${ahead ? '' : ` Zapyd pays from your ${d.fiat} balance first and converts the rest from ${asset} when you initiate.`}`,
          method: 'GET',
          path: '/pos/api/v1/payout/balance',
          docs: '/api-reference-exchange/endpoint/payout/config/balance',
        }),
        ...(ahead
          ? [
              step('search', {
                id: 'convert-preview',
                kind: 'api',
                title: 'Preview the conversion',
                text: 'Shows the rate, the fee, the `minimum` and the conversion hours (`window`). It holds nothing and doesn\'t lock the rate.',
                method: 'GET',
                path: `/pos/api/v1/payout/convert/preview?source_asset=${asset}&target_currency=${d.fiat}&source_amount=100`,
                docs: '/api-reference-exchange/endpoint/payout/convert/preview',
              }, undefined, 'GET /payout/convert/preview'),
              step('swap', {
                id: 'convert-create',
                returns: ID.conversion,
                kind: 'api',
                title: `Convert ${asset} to ${d.fiat}`,
                text: `Send exactly one amount: \`source_amount\` or \`target_amount\`. \`client_reference_id\` makes a retry safe. A converted balance only pays out in ${d.fiat}: you can't convert it back.`,
                method: 'POST',
                path: '/pos/api/v1/payout/convert',
                body: { source_asset: asset, target_currency: d.fiat, source_amount: '100', client_reference_id: 'conv-001' },
                docs: '/api-reference-exchange/endpoint/payout/convert/create',
              }),
              step(
                'bell',
                {
                  id: 'convert-done',
                  kind: 'event',
                  title: 'Wait for COMPLETED',
                  text: `The \`CONVERSION\` webhook reports \`COMPLETED\`, and the ${d.fiat} is in your balance. On \`FAILED\` nothing was converted and the ${asset} is released.`,
                  docs: '/guides/payments/convert',
                },
                'CONVERSION webhook',
                'status COMPLETED',
              ),
            ]
          : []),
      ],
    })
    link(payin ?? source, funding, payin ? 'green' : 'blue')
    onboard.push(funding)
  } else if (payin) {
    const bridge: Group = {
      id: 'g-bridge',
      col,
      title: 'Delivery wallet',
      tag: { label: `${asset} on ${net}`, tone: 'blue' },
      dashed: true,
      rows: [{ id: 'r-bridge', icon: `coin:${asset}`, label: `${asset} ready to send`, sub: 'Funds the payout below', kind: 'info' }],
    }
    groups.splice(groups.indexOf(onboard[0]), 0, bridge) // bridge sits on top of the column
    link(payin, bridge, 'green')
    onboard.unshift(bridge)
  }

  // ---- quote, fund, initiate
  col++
  const fiatLower = d.fiat.toLowerCase()
  const paymentMethod = rail.payment_method ?? rail.method
  const quoteBody = remit
    ? {
        customer_id: beneficiaryId,
        bank_id: ID.bank,
        remitter_id: ID.remitter,
        asset,
        fiat: d.fiat,
        network: o.network,
        payment_method: paymentMethod,
        ...(rda ? { receiving_amount: '5100' } : { sending_amount: '60' }),
        is_self_transfer: false,
        risk_parameters: {},
      }
    : {
        customer_id: beneficiaryId,
        bank_id: ID.bank,
        asset: asset.toLowerCase(),
        fiat: fiatLower,
        network: o.network,
        payment_method: paymentMethod,
        sending_amount: '60',
        risk_parameters: {},
      }
  const quotePath = remit ? '/pos/api/v1/remittance-payout/quotation' : '/pos/api/v1/payout/quotation'
  const rows: Row[] = []
  rows.push(
    step('file-invoice', {
      id: 'payout-quote',
      returns: ID.payoutQuote,
      kind: 'api',
      title: remit ? 'Create a remittance quotation' : 'Create a payout quotation',
      text: [
        remit ? `Send exactly one amount: \`receiving_amount\` fixes the ${d.fiat} the beneficiary gets, \`sending_amount\` fixes the crypto.` : '',
        remit ? '`remitter_id` is the sender: the remitter\'s `id` from `kyc/remitter/create`.' : '',
        `\`payment_method\` for ${d.fiat} is \`${paymentMethod}\`.`,
        d.fiat === 'INR'
          ? ''
          : `[\`GET /pos/api/v1/payout/configuration\`](${DOCS}/api-reference-exchange/endpoint/payout/config/configuration) lists the methods and limits for ${d.fiat}.`,
        d.fiat === 'PHP' || d.fiat === 'IDR' ? `${d.fiat} is paid in whole units.` : '',
        prefunded
          ? '`network` must be the `network` from the balance response. If your balances can\'t cover the payout, the call returns `INSUFFICIENT_PREFUNDED_BALANCE`.'
          : 'The response has the `deposit_amount` to send, the `wallet_address` and `expiry_time`.',
      ]
        .filter(Boolean)
        .join(' '),
      method: 'POST',
      path: quotePath,
      body: quoteBody,
      docs: remit ? '/api-reference-exchange/endpoint/remittance-payout/quotation' : '/api-reference-exchange/endpoint/payout/quotation/quotation',
    }, 'Create quotation'),
  )
  if (!prefunded)
    rows.push(
      step(
        'send',
        {
          id: 'payout-send',
          kind: 'action',
          title: `Send ${asset} on ${net}`,
          text: `Send exactly the quotation's \`deposit_amount\` of ${asset}${payin ? ' from your delivery wallet' : ''}, on ${net}, to its \`wallet_address\`, before \`expiry_time\`. It can be slightly more than \`sending_amount\`, because it identifies your deposit. Keep the transaction hash.`,
          docs: '/guides/payments/payouts',
        },
        undefined,
        'To the quoted wallet_address',
      ),
    )
  const initBody = remit
    ? {
        quotation_id: ID.payoutQuote,
        customer_id: beneficiaryId,
        remitter_id: ID.remitter,
        ...(prefunded ? {} : { transaction_hash: '0x9f2c3b1a...' }),
      }
    : {
        quotation_id: ID.payoutQuote,
        customer_id: beneficiaryId,
        ...(prefunded ? {} : { transaction_hash: '0x9f2c3b1a...' }),
      }
  rows.push(
      step('arrow-up', {
        id: 'payout-initiate',
        kind: 'api',
        title: remit ? 'Initiate the remittance payout' : 'Initiate the payout',
        text: prefunded
          ? 'Initiate without a `transaction_hash`. Zapyd reserves the amount from your balance. The payout starts as `PROCESSING`.'
          : 'Send the `transaction_hash` of your transfer. The payout starts as `PROCESSING`.',
        method: 'POST',
        path: remit ? '/pos/api/v1/remittance-payout/initiate' : '/pos/api/v1/payout/initiate',
        body: initBody,
        docs: remit ? '/api-reference-exchange/endpoint/remittance-payout/initiate' : '/api-reference-exchange/endpoint/payout/order/initiate',
      }, 'Initiate the payout'),
      step(
        'bell',
        {
          id: 'payout-success',
          kind: 'event',
          title: 'Wait for SUCCESS',
          text: 'The `PAYOUT` webhook moves to `SUCCESS` with `utr`, the bank\'s transfer reference. Show it to the user as proof of payment.',
          docs: '/guides/payments/payouts',
        },
        'PAYOUT webhook',
        'SUCCESS · utr',
      ),
  )
  const payout = group({
    id: 'g-payout',
    col,
    title: remit ? 'Remittance payout' : 'Payout',
    tag: prefunded ? { label: 'Prefunded', tone: 'blue' } : { label: `${asset} to ${d.fiat}`, tone: 'gray' },
    rows,
  })
  // Four cards don't fit side by side next to the panels, so the bank account goes below its owner.
  const beneficiary = onboard.find((g) => g.id === 'g-beneficiary')!
  const bank = onboard.find((g) => g.id === 'g-bank')!
  const stacked = groups.filter((g) => g.col === onboardCol).length > 3
  if (stacked) {
    bank.under = beneficiary.id
    // The tall stack opens the row, so no curve from a neighbour passes behind it.
    groups.splice(groups.indexOf(beneficiary), 1)
    groups.splice(groups.findIndex((g) => g.col === onboardCol), 0, beneficiary)
    link(beneficiary, bank)
  }
  onboard.filter((g) => !stacked || g !== beneficiary).forEach((g) => link(g, payout, g.id === 'g-bridge' || g.id === 'g-funding' ? 'green' : 'gray'))
  if (!payin && !prefunded) link(source, payout, 'blue')

  col++
  const dest = group({
    id: 'g-dest',
    col,
    title: 'Destination',
    tag: { label: s ? 'Cross-border' : 'Fiat', tone: 'blue' },
    dashed: true,
    rows: [
      { id: 'r-dst', icon: `flag:${d.fiat}`, label: d.currency, sub: `${d.country} ${account}`, kind: 'endpoint' },
      { id: 'r-dst-rail', icon: 'landmark', label: `Paid via ${railName(rail.method)}`, sub: rda ? 'Remittance payout through RDA' : remit ? 'Remittance payout' : s ? 'Cross-border payout' : 'Payout', kind: 'info' },
    ],
  })
  link(payout, dest, 'green')

  const remitLabel = rda ? 'remittance payout through RDA' : 'remittance payout'
  const kindLabel = remit ? (s ? `Cross-border transfer, ${remitLabel}` : remitLabel[0].toUpperCase() + remitLabel.slice(1)) : s ? 'Cross-border transfer' : 'Offramp'
  const to = `${d.fiat} to ${/^[AEIO]/.test(d.country) ? 'an' : 'a'} ${d.country} ${account} via ${railName(rail.method)}`
  return {
    title: s ? `${s.fiat} to ${d.fiat}` : `${asset} to ${d.fiat}`,
    summary: `${kindLabel}. ${
      s
        ? `Collect ${s.fiat} as ${asset} on ${net}, ${prefunded ? 'top up your prefunded balance, ' : ''}then pay out ${to}.`
        : prefunded
          ? `Pay out ${to}, from ${o.convert === 'ahead' ? `the ${d.fiat} balance you converted from ${asset}` : `your prefunded ${asset} balance`}.`
          : `Send ${asset} on ${net} and pay out ${to}.`
    }`,
    groups,
    edges,
    steps,
  }
}

export const docsUrl = (path?: string) => (path ? (path.startsWith('http') ? path : DOCS + path) : undefined)

// The key of a call's example in data/responses.json: its path without IDs.
export const responseKey = (path: string, src: string) => {
  const p = path
    .replace(/^\/\w+\/api\/v1/, '')
    .replace(ID.payin, 'order')
    .replace(/^(\/kyc\/(?:configuration|details))\/.*/, '$1')
  return p === '/payin/quotation' && src === 'USD' ? `${p}:USD` : p
}
