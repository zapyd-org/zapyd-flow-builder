// Builds every source, destination and option combination and checks the
// flow is well formed. Run with `npm run check`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { COINS, DEFAULTS, DESTINATIONS, MARKETS, SOURCES, build, choices, market, normalize, pairFor, responseKey, stepFor, type Flow, type Opts, type Step } from '../src/flow'
import RESPONSES from '../src/data/responses.json'
import { prompt, route } from '../src/prompt'

const codes = [...COINS.map((c) => c.code), ...MARKETS.map((m) => m.fiat)]
let flows = 0

for (const src of codes)
  for (const dst of codes)
    for (const funding of ['jit', 'prefunded'] as const)
      for (const purpose of ['payout', 'remittance'] as const)
        for (const [kyc, convert] of [['sdk', 'auto'], ['sharing', 'auto'], ['sharing', 'ahead']] as const) {
          const o: Opts = normalize({ ...DEFAULTS, src, dst, funding, purpose, kyc, convert })
          if (o.convert !== convert) continue
          const c = choices(o)
          const rails = c.rails.filter((r) => !r.disabled).map((r) => r.method)
          for (const rail of rails.length ? rails : [''])
            for (const network of c.networks.length ? c.networks : ['']) {
              const f = build(normalize({ ...o, rail, network }))
              if ('unsupported' in f) continue
              flows++
              const at = `${src}->${dst} ${funding} ${purpose} ${kyc} ${convert} ${rail} ${network}`
              assert.deepEqual(f.steps.map((s) => s.n), f.steps.map((_, i) => i + 1), at)
              const rows = new Set(f.groups.flatMap((g) => g.rows.map((r) => r.id)))
              const groups = new Set(f.groups.map((g) => g.id))
              for (const e of f.edges) {
                assert(rows.has(e.from), `${at}: edge from ${e.from}`)
                assert(groups.has(e.to), `${at}: edge to ${e.to}`)
              }
              for (const s of f.steps) {
                if (s.method === 'POST' || s.method === 'PATCH') assert(s.body, `${at}: ${s.id} has no body`)
                assert(!JSON.stringify(s.body ?? {}).includes('""'), `${at}: ${s.id} has an empty value`)
                // One set of onboarding calls for every flow: no payout-only routes, no purpose on the bank account.
                assert(!/\/(customer|bank|kyc)\/payout\/|add-kyc-data|remittance-beneficiary-kyc|bank\/generate-link/.test(s.path ?? ''), `${at}: ${s.id} uses a removed route`)
                assert(!JSON.stringify(s.body ?? {}).includes('transfer_purpose'), `${at}: ${s.id} sends transfer_purpose`)
              }
              // The UI Preview answers every call from data/responses.json. It never converts ahead.
              if (convert === 'auto') for (const s of f.steps) if (s.path) assert(responseKey(s.path, src) in RESPONSES, `${at}: no response for ${s.path}`)
              assert(f.groups.some((g) => g.id === 'g-dest'), `${at}: no destination`)
              // A fourth card in a row opens behind the code panel on a laptop.
              for (const { col } of f.groups) assert(f.groups.filter((g) => g.col === col && !g.under).length <= 3, `${at}: more than three cards side by side`)
              // The agent prompt names every call and shows IDs as placeholders, not sample UUIDs.
              const p = prompt(f)
              for (const s of f.steps) if (s.path) assert(p.includes(route(s.path)), `${at}: prompt misses ${s.path}`)
              assert(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(p.split('Steps, in order')[1]), `${at}: sample UUID in prompt`)
            }
        }

// Spot checks on the rules the docs set.
// India takes remittance payouts only, from any source and whatever was asked for.
const india = market('INR')!
assert(india.remittance_only && MARKETS.filter((m) => m.remittance_only).length === 1)
for (const src of ['USDC', 'USD'])
  for (const purpose of ['payout', 'remittance'] as const) {
    const o = normalize({ ...DEFAULTS, src, dst: 'INR', purpose, rail: 'UPI' })
    assert(o.purpose === 'remittance' && o.rail === 'ACCOUNT_DETAILS' && !choices(o).payoutApi)
    const f = build(o)
    assert('steps' in f && f.steps.some((s) => s.path === '/pos/api/v1/remittance-payout/initiate') && !f.steps.some((s) => s.path?.startsWith('/pos/api/v1/payout/initiate')))
  }
// Leaving India goes back to a standard payout; another market keeps the choice.
assert.equal(pairFor(normalize({ ...DEFAULTS, dst: 'INR' }), 'dst', 'PHP').purpose, 'payout')
assert.equal(pairFor(normalize({ ...DEFAULTS, dst: 'VND', purpose: 'remittance' }), 'dst', 'PHP').purpose, 'remittance')
const pre = build(normalize({ ...DEFAULTS, src: 'USDT', dst: 'PHP', funding: 'prefunded' }))
assert('steps' in pre && !pre.steps.some((s) => (s.body as Record<string, unknown>)?.transaction_hash))
assert('steps' in pre && !pre.steps.some((s) => s.path?.includes('/prefunded/')))
assert('unsupported' in build(normalize({ ...DEFAULTS, src: 'USDT', dst: 'USDC' })))
assert.equal(normalize({ ...DEFAULTS, src: 'INR', dst: 'USDC' }).kyc, 'sharing')
assert.equal(normalize({ ...DEFAULTS, src: 'USD', dst: 'USDC' }).kyc, 'sdk')
// India: the beneficiary verifies with only customer_id. Bodies hold required fields only.
const rem = build(normalize({ ...DEFAULTS, src: 'USDC', dst: 'INR' }))
assert('steps' in rem)
// India checks the account with the bank before adding it.
assert(rem.steps.findIndex((s) => s.id === 'bank-validate') === rem.steps.findIndex((s) => s.id === 'bank-create') - 1)
assert(rem.steps.some((s) => JSON.stringify(s.body ?? {}).includes('"capabilities":["REMITTANCE_PAYOUT"]')))
assert(rem.steps.some((s) => s.path?.endsWith('/kyc/add-data') && JSON.stringify(s.body) === JSON.stringify({ customer_id: (s.body as Record<string, unknown>).customer_id })))
assert(!rem.steps.some((s) => (s.body as Record<string, unknown>)?.client_reference_id && s.id !== 'ben-create'))

// Zapyd pays out in exactly six markets. The USA runs payins only.
const PAYOUT_MARKETS = ['BDT', 'CNY', 'IDR', 'INR', 'PHP', 'VND']
assert.deepEqual(DESTINATIONS.filter((c) => market(c)).sort(), PAYOUT_MARKETS)
assert(SOURCES.includes('USD') && !DESTINATIONS.includes('USD') && market('USD')?.payin && !market('USD')?.rails.length)
assert('unsupported' in build(normalize({ ...DEFAULTS, src: 'USDC', dst: 'USD' })))
assert('unsupported' in build(normalize({ ...DEFAULTS, src: 'INR', dst: 'USD' })))
// Every market but India takes a standard payout and a remittance payout, from any source.
// The remittance sender is always a remitter from kyc/remitter/create.
type Body = Record<string, unknown>
const bodyOf = (f: { steps: Step[] }, id: string) => f.steps.find((s) => s.id === id)?.body as Body | undefined
for (const dst of PAYOUT_MARKETS)
  for (const src of ['USDC', 'USD', 'INR'].filter((x) => x !== dst)) {
    const at = `${src}->${dst}`
    const pay = build(normalize({ ...DEFAULTS, src, dst, purpose: 'payout' }))
    if (dst !== 'INR') assert('steps' in pay && pay.steps.some((s) => s.path === '/pos/api/v1/payout/initiate') && !pay.steps.some((s) => s.id === 'remitter-create'), at)
    assert.equal(normalize({ ...DEFAULTS, src, dst, purpose: 'remittance' }).purpose, 'remittance', at)
    const f = build(normalize({ ...DEFAULTS, src, dst, purpose: 'remittance' }))
    assert('steps' in f && f.steps.some((s) => s.path === '/pos/api/v1/remittance-payout/initiate'), at)
    assert(f.steps.some((s) => JSON.stringify(s.body ?? {}).includes('"capabilities":["REMITTANCE_PAYOUT"]')), at)
    const remitter = f.steps.find((s) => s.id === 'remitter-create')
    assert(remitter?.path === '/cms/api/v1/kyc/remitter/create', `${at}: no remitter`)
    for (const id of ['payout-quote', 'payout-initiate']) assert.equal(bodyOf(f, id)?.remitter_id, remitter.returns, `${at}: ${id} remitter_id`)
    // payment_method per fiat, the same for both payout APIs: the rail itself, and IMPS in India.
    const method = { INR: 'IMPS', BDT: 'MOBILE_WALLET', CNY: 'WIRE', PHP: 'PESONET', IDR: 'ACCOUNT_DETAILS', VND: 'ACCOUNT_DETAILS' }[dst]
    assert.equal(bodyOf(f, 'payout-quote')?.payment_method, method, at)
    assert('steps' in pay && bodyOf(pay, 'payout-quote')?.payment_method === method, at)
  }
// InstaPay is its own payment method.
const insta = build(normalize({ ...DEFAULTS, src: 'USDC', dst: 'PHP', rail: 'INSTAPAY' }))
assert('steps' in insta && bodyOf(insta, 'payout-quote')?.payment_method === 'INSTAPAY')
// India: IMPS to a bank account. No UPI payout.
assert.deepEqual(market('INR')!.rails.map((r) => r.method), ['ACCOUNT_DETAILS'])
// The remitter carries the fields its market needs, in the formats it checks.
const EXTRA: Record<string, string[]> = {}
for (const fiat of ['VND', 'IDR', 'PHP', 'BDT']) EXTRA[fiat] = ['email', 'gender', 'occupation', 'state', 'postal_code', 'id_issued_country']
for (const fiat of PAYOUT_MARKETS) {
  const r = market(fiat)!.remitter!
  for (const k of ['first_name', 'last_name', 'nationality', 'city', 'source_of_funds', 'id_type', 'id_number', 'dob', 'phone', 'address_line', 'residence_country', ...(EXTRA[fiat] ?? [])])
    assert(r[k], `${fiat} remitter: no ${k}`)
  assert(r.residence_country !== 'IND' && /^\+\d{8,15}$/.test(r.phone), `${fiat} remitter`)
  if (r.gender) assert(['male', 'female', 'other'].includes(r.gender), `${fiat} remitter gender`)
}
assert.match(market('VND')!.remitter!.postal_code, /^\d{5}$/)
assert.match(market('PHP')!.remitter!.postal_code, /^\d{4}$/)
assert.equal(market('IDR')!.remitter!.id_type, 'PASSPORT')
// Samples pass the formats the docs list.
const sample = (fiat: string) => market(fiat)!.sample!
assert.match(sample('BDT').ids.account_number, /^01\d{9}$/)
assert(['BKASH', 'NAGAD', 'ROCKET'].includes(sample('BDT').ids.wallet_provider))
assert.match(sample('VND').ids.bank_code, /^\d{6}$/)
assert.match(sample('IDR').ids.bank_code, /^\d{3}$/)
for (const fiat of ['IDR', 'PHP']) assert.match(sample(fiat).ids.account_number, /^\d{10,16}$/)
for (const fiat of ['IDR', 'PHP']) assert.match(sample(fiat).ids.account_holder_name, /^[A-Za-z .]+$/)
for (const [fiat, n] of [['PHP', 4], ['VND', 5], ['IDR', 5]] as const) assert.match(sample(fiat).address.postal_code, new RegExp(`^\\d{${n}}$`))
for (const k of ['beneficiary_native_first_name', 'beneficiary_native_last_name']) assert.match(sample('CNY').beneficiary[k], /^\p{Script=Han}+$/u)
// A remittance customer sends fewer fields: the remitter is the sender.
const bdRem = build(normalize({ ...DEFAULTS, src: 'USDC', dst: 'BDT', purpose: 'remittance' }))
assert('steps' in bdRem && JSON.stringify(bodyOf(bdRem, 'ben-address')?.beneficiary_identifiers) === '{"beneficiary_nationality":"BGD"}')
assert(!('postal_code' in bodyOf(bdRem, 'ben-address')!))
// China and a Philippines remittance customer send no address.
for (const [dst, purpose] of [['CNY', 'payout'], ['CNY', 'remittance'], ['PHP', 'remittance']] as const) {
  const f = build(normalize({ ...DEFAULTS, src: 'USDC', dst, purpose }))
  assert('steps' in f && !('street' in bodyOf(f, 'ben-address')!), `${dst} ${purpose}: address`)
}
assert.deepEqual(market('CNY')!.rails[0].identifiers, ['account_holder_name', 'account_number'])
const bdPay = build(normalize({ ...DEFAULTS, src: 'USDC', dst: 'BDT' }))
assert('steps' in bdPay && (bodyOf(bdPay, 'ben-address')?.beneficiary_identifiers as Body)?.beneficiary_gender)
// Outside India bank/create answers VERIFIED at once and sends no BANK webhook. India's follows bank/create.
assert('steps' in pre && 'steps' in bdPay)
for (const f of [pre, bdPay, bdRem]) assert(!f.steps.some((s) => s.id === 'bank-verified') && !prompt(f).includes('`BANK`'))
assert.equal(rem.steps.findIndex((s) => s.id === 'bank-verified'), rem.steps.findIndex((s) => s.id === 'bank-create') + 1)

const order = (f: { steps: Step[] }) => f.steps.map((s) => s.id)
// US payins: ACH, wire and FedNow, no bank account to link, the agreements before VERIFIED,
// and initiate before the user pays. The final amount comes from the payin itself.
assert.deepEqual(market('USD')!.payin!.methods, ['ACH', 'WIRE', 'FEDNOW'])
for (const payinMethod of ['ACH', 'WIRE', 'FEDNOW']) {
  const f = build(normalize({ ...DEFAULTS, src: 'USD', dst: 'USDC', payinMethod }))
  assert('steps' in f)
  assert.deepEqual(order(f), ['payer-create', 'payer-kyc', 'payer-details', 'payer-agreements', 'payer-verified', 'payin-quote', 'payin-initiate', 'payin-pay', 'payin-success', 'payin-fetch'])
  assert.deepEqual(bodyOf(f, 'payer-create')?.capabilities, ['PAYIN'])
  assert(bodyOf(f, 'payer-create')?.email && !bodyOf(f, 'payer-create')?.dob)
  assert.deepEqual(bodyOf(f, 'payer-agreements')?.additional_info, { agreements_accepted: true })
  assert(bodyOf(f, 'payin-quote')?.payment_method === payinMethod && !('bank_id' in bodyOf(f, 'payin-quote')!))
  assert(!('transaction_reference_id' in bodyOf(f, 'payin-initiate')!))
}
// India: the user pays first, then initiate carries the UTR.
const inr = build(normalize({ ...DEFAULTS, src: 'INR', dst: 'USDC' }))
assert('steps' in inr && order(inr).indexOf('payin-pay') < order(inr).indexOf('payin-initiate') && bodyOf(inr, 'payin-initiate')?.transaction_reference_id)

// Prefunded: payout/balance has the wallet and the balances, and is read before the quotation.
assert(!order(pre).includes('convert-create'))
assert.deepEqual(order(pre).slice(-4), ['payout-balance', 'payout-quote', 'payout-initiate', 'payout-success'])
// Convert: prefunded only, preview then convert then the CONVERSION webhook, before the quotation.
for (const dst of PAYOUT_MARKETS) {
  const f = build(normalize({ ...DEFAULTS, src: 'USDC', dst, funding: 'prefunded', convert: 'ahead' }))
  assert('steps' in f)
  assert.deepEqual(order(f).slice(-7), ['payout-balance', 'convert-preview', 'convert-create', 'convert-done', 'payout-quote', 'payout-initiate', 'payout-success'])
  const b = bodyOf(f, 'convert-create')!
  assert(b.target_currency === dst && b.client_reference_id && 'source_amount' in b !== 'target_amount' in b)
}
assert.equal(normalize({ ...DEFAULTS, dst: 'PHP', convert: 'ahead' }).convert, 'auto')

// A per-order payout can't use Tron. An onramp and a prefunded payout can.
const tron = { ...DEFAULTS, src: 'USDT', dst: 'PHP', network: 'tron' }
assert(normalize(tron).network !== 'tron' && stepFor(normalize(tron), 'src', 'USDT').items.find((x) => x.value === 'tron')?.disabled)
assert.equal(normalize({ ...tron, funding: 'prefunded' }).network, 'tron')
assert(normalize({ ...tron, src: 'INR', dst: 'USDT' }).network === 'tron' && !stepFor(normalize(tron), 'dst', 'USDT').items.some((x) => x.disabled))

// USD payins settle in USDC only, and every pick or swap from a valid route lands on a valid route.
assert.equal(normalize({ ...DEFAULTS, src: 'USD', dst: 'USDT', network: 'tron' }).dst, 'USDC')
const PICKS = [...new Set([...SOURCES, ...DESTINATIONS, 'USDT'])]
for (const src of PICKS) for (const dst of PICKS) {
  const o = normalize({ ...DEFAULTS, src, dst })
  if ('unsupported' in build(o)) continue
  for (const side of ['src', 'dst'] as const) for (const code of PICKS) {
    if (code === 'USD' && side === 'dst') continue
    if (side === 'src' && market(code) && !market(code)!.payin) continue
    const n = normalize({ ...o, ...pairFor(o, side, code) })
    assert('steps' in build(n) && n[side] === (code === 'USDT' && n.src === 'USD' ? 'USDC' : code), `${src}->${dst}: picking ${code} as ${side} gives ${n.src}->${n.dst}`)
  }
}
// Values that an edited link can hold fall back to a real option.
const bogus = normalize({ ...DEFAULTS, dst: 'PHP', funding: 'x', purpose: 'x', convert: 'x' } as unknown as Opts)
assert.deepEqual([bogus.funding, bogus.purpose, bogus.convert], ['jit', 'payout', 'auto'])
// The prompt covers the conversion errors of every prefunded payout, and KYC data before India's KYC mock.
const autoPrompt = prompt(pre)
assert(autoPrompt.includes('CONVERSION_WINDOW_CLOSED') && autoPrompt.includes('PAYOUT_QUOTATION_EXPIRED'))
for (const kyc of ['sdk', 'sharing'] as const) assert(prompt(build(normalize({ ...DEFAULTS, src: 'INR', dst: 'USDC', kyc })) as Flow).includes('needs KYC data first'))

// Outside India the flow reads what the beneficiary still has to give, and quotes only once it is ready.
for (const f of ['BDT', 'CNY', 'IDR', 'PHP', 'VND']) {
  const flow = build(normalize({ ...DEFAULTS, src: 'USDC', dst: f }))
  assert('steps' in flow)
  assert(flow.steps.find((s) => s.id === 'ben-kyc')?.text.includes('readiness.missing_fields'), f)
  assert.match(flow.steps.find((s) => s.id === 'ben-address')?.text ?? '', /`readiness\.(REMITTANCE_)?PAYOUT\.status`/, f)
}
// The UI Preview offers only supported phone countries, and its examples hold no retired shapes.
const demo = readFileSync(new URL('../src/Demo.tsx', import.meta.url), 'utf8')
assert.deepEqual([...demo.matchAll(/iso2: '[a-z]{2}'.*?fiat: '([A-Z]{3})'/g)].map((m) => m[1]).sort(), MARKETS.map((m) => m.fiat).sort(), 'UI Preview countries differ from src/data/markets.json')
assert(!/\btron\b|ACH_PULL|narrative|available_balance/i.test(JSON.stringify(RESPONSES)))

// The Rates page lights exactly the supported markets: its market list carries the same currencies as markets.json.
const ratesSrc = readFileSync(new URL('../public/rates/core.js', import.meta.url), 'utf8')
const ratesFiats = [...ratesSrc.matchAll(/^\s*M\('[A-Z]{2}', '[^']*', '([A-Z]{3})'/gm)].map((m) => m[1]).sort()
assert.deepEqual(ratesFiats, MARKETS.map((m) => m.fiat).sort(), 'public/rates/core.js markets differ from src/data/markets.json')
assert.match(ratesSrc, /M\('US', [^\n]*\{ payin: true, payout: false \}\)/, 'the Rates page shows the USA as payin only')

// The page and its backend refuse the same personal and throwaway email domains.
const words = (src: string, name: string) => src.match(new RegExp(`const ${name} = (?:new Set\\()?\\(((?:'[^']*'(?: \\+\\s*)?)+)\\)`))?.[1].replace(/'\s*\+\s*'|'/g, '')
const page = readFileSync(new URL('../public/rates/index.html', import.meta.url), 'utf8'), api = readFileSync(new URL('../api/rates.ts', import.meta.url), 'utf8')
for (const name of ['FREE_MAIL', 'DISPOSABLE']) {
  assert((words(page, name)?.split(' ').length ?? 0) > 20, `${name} not found in public/rates/index.html`)
  assert.equal(words(page, name), words(api, name), `${name} differs between public/rates/index.html and api/rates.ts`)
}

console.log(`ok: ${flows} flows`)
