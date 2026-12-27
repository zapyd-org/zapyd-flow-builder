// The "AI agent" tab: one prompt that tells a coding agent everything it needs
// to build the selected flow. It mirrors the API reference prompts in the docs
// repo (scripts/gen-endpoint-prompts.py): keep the signing and webhook rules in step.
import { ID, docsUrl, type Flow, type Step } from './flow'

const PROD = 'https://api.zapyd.com'
const SANDBOX = 'https://api-sandbox.zapyd.com'

// Sample IDs in the step bodies, shown to the agent as the value it must wire in.
const PLACEHOLDERS: Record<string, string> = {
  '075986f3-282b-4555-bfcd-fad973e32596': '<customer_id from "Create the customer">',
  '84737c7d-7b62-4204-80d6-80f6ecb3ceb4': '<beneficiary customer_id>',
  '638d9a52-9427-460e-99ba-948d46ce349c': '<beneficiary customer_id>',
  'cab47575-bbcb-4294-81a3-30774104f3b6': '<bank_id>',
  'e14fa86f-2a5e-437a-a031-949c68ade933': '<remitter_id>',
  'da43453c-f854-42ac-9a1e-619b37060bbc': '<payin quotation id>',
  '59bf60c3-e9af-40a7-9d5c-2a1aa191e769': '<payout quotation id>',
  '0x9f2c3b1a...': '<hash of your on-chain transfer>',
  '412345678901': "<UTR from the user's bank>",
}

// Paths carry the parameter's name, not the sample ID.
export const route = (path: string) =>
  path
    .replace(ID.payin, '{payin_id}')
    .replace(new RegExp([ID.payer, ID.beneficiary, ID.rdaBeneficiary].join('|')), '{customer_id}')

const body = (b: unknown) => JSON.stringify(b, (_, v) => (typeof v === 'string' && PLACEHOLDERS[v]) || v)

const plain = (text: string) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')

// What to do in sandbox instead of waiting for the real world.
function sandbox(st: Step, flow: Flow): string | undefined {
  const has = (id: string) => flow.steps.some((s) => s.id === id)
  const us = has('payer-agreements')
  switch (st.id) {
    case 'payer-verified':
      return us
        ? 'set it with `PATCH /cms/api/v1/kyc/mock-kyc-status` `{"customer_id": "...", "kyc_status": "VERIFIED"}`, the only value for US customers. The agreements call is still needed. The result isn\'t always immediate: poll the KYC details until `account_setup.ready` is `true`.'
        : 'the customer needs KYC data first: send `POST /cms/api/v1/kyc/add-data` with any well-formed values, including `additional_info`, or finish the hosted flow. Then set the result with `PATCH /cms/api/v1/kyc/mock-kyc-status` `{"customer_id": "...", "kyc_status": "VERIFIED"}`. It sends the same `CUSTOMER` webhook. Test `DOCUMENT_VERIFICATION_FAILED` too.'
    case 'ben-create':
      return (st.body as { capabilities?: string[] } | undefined)?.capabilities?.includes('PAYIN') === false
        ? 'payouts to the country must be enabled for your organization in sandbox too. Ask support if this returns an error.'
        : undefined
    case 'bank-verified':
      return 'a new account is `VERIFIED` at once. To test `FAILED` or `MANUAL_REVIEW`, set it with `POST /cms/api/v1/bank/mock-bank-verification` `{"customer_id": "...", "bank_id": "...", "bank_status": "FAILED", "failure_reason": "NAME_MISMATCH"}`. The mock sends no webhook: read the account with `GET /cms/api/v1/bank/{customer_id}/{bank_id}`.'
    case 'payin-pay':
      return us ? 'no real transfer is needed, and there is no mock for an incoming deposit. Set the payin status instead.' : 'no real transfer. Any 12-digit `transaction_reference_id` works.'
    case 'payin-success':
      return 'set it with `PATCH /pis/api/v1/payin/mock-payin-status` `{"payin_id": "...", "payin_status": "SUCCESS"}`. Test `FAILED`, `ON_HOLD` and `REFUNDED` too.'
    case 'payout-quote':
      return has('payout-balance') ? undefined : 'quote on `network: "sepolia"` to get a testnet `wallet_address`.'
    case 'convert-done':
      return 'a conversion finishes by itself in a few seconds, at any hour. There is no mock endpoint for it.'
    case 'payout-send':
      return 'send `deposit_amount` in testnet USDT or USDC on Sepolia (get Sepolia ETH for gas from a faucet). Never send real funds to a sandbox address.'
    case 'payout-success':
      return 'set it with `PATCH /pos/api/v1/payout/mock-payout-status` `{"payout_id": "...", "payout_status": "SUCCESS"}` while the payout is `PROCESSING`. Test `FAILED` and `REFUNDED` too.'
  }
}

export function prompt(flow: Flow) {
  const has = (id: string) => flow.steps.some((s) => s.id === id)
  const path = (id: string) => flow.steps.find((s) => s.id === id)?.path ?? ''
  const payin = has('payin-quote')
  const prefunded = has('payout-balance')
  const payout = has('payout-quote')
  const remit = path('payout-quote').includes('/remittance-payout/')
  const convert = has('convert-create')
  const us = has('payer-agreements')
  const types = [
    // A customer without PAYIN is verified in the add-data response, with no webhook.
    ...(payin ? ['CUSTOMER'] : []),
    ...(has('bank-verified') ? ['BANK'] : []),
    ...(payin ? ['PAYIN'] : []),
    ...(us ? ['PAYIN_RFI', 'MICRO_DEPOSIT'] : []),
    ...(convert ? ['CONVERSION'] : []),
    ...(payout ? ['PAYOUT'] : []),
  ]

  const out = [
    `Build this Zapyd flow in my backend: ${flow.title}. ${flow.summary}`,
    '',
    'Setup:',
    `- Base URL: \`${SANDBOX}\` (sandbox) or \`${PROD}\` (production). Paths are the same; credentials are separate per environment.`,
    '- Config from `ZAPYD_API_KEY`, `ZAPYD_API_SECRET` and `ZAPYD_BASE_URL`. Every Zapyd call runs on the server. The secret never reaches a browser or app.',
    '- Every response is `{status, message, data, err_code, errors}`. When `status` is false, raise an error with the HTTP status, `err_code` and `errors`. Retry only 429 and 5xx, with exponential backoff from 1 s (capped at 30 s, at most 5 attempts). 401 `AUTH_*` means a signing, timestamp or key bug: fix it, don\'t retry.',
    '- Amounts are strings. Assets, networks and payment methods come from the quotation and configuration responses, never hardcoded.',
    '',
    'Signing (every request):',
    '- Headers `X-API-KEY`, `X-TIMESTAMP` (Unix seconds, within 300 s of server time, new per request) and `X-SIGNATURE` = Base64(HMAC-SHA256(key = API secret, message = apiKey + "|" + timestamp + "|" + canonicalBody)).',
    '- canonicalBody: the JSON body with keys sorted at every nesting level, no whitespace, non-ASCII escaped as lowercase `\\uXXXX` (Python `json.dumps(body, sort_keys=True, separators=(",", ":"))`). GET requests sign `{}`; query parameters aren\'t signed. Send the exact string you signed as the body.',
    '- Test vector: key `3f1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d`, secret `test-secret-do-not-use`, timestamp `1735689600`. Signing `{}` gives `6sCtVSRQjU9+2/af8gdwUAvY1l6Ii6ENcbRfanPkhY0=`. Body `{"customer_id":"78c99d71-f28f-47a9-8302-93b286efbe0e","amount":100.5,"currency":"INR","meta":{"note":"Café","b":2,"a":1}}` gives `l+DvQrzlKbsOSxSYOdWoWHEehcFRZfDJPKlLDkm2cSI=`.',
    '',
    'Webhooks (set up before the first order):',
    '- Register one public HTTPS URL once per environment: `POST /org/api/v1/organizations/api-webhooks` `{"webhook_url": "https://yourapp.com/webhooks/zapyd"}`. It receives every event type.',
    '- Each event is `{type, id, event, timestamp, metadata}`, where `id` is the object\'s Zapyd ID; `PAYIN`, `PAYIN_RFI` and `MICRO_DEPOSIT` events also have an `event_id`. Verify it before reading: `X-TIMESTAMP` within 300 s, and `X-SIGNATURE` computed like a request signature over the canonical JSON of the body, with your own key and secret. Compare in constant time; reject with 401.',
    `- Return 2xx within 5 seconds and process asynchronously. Deduplicate on \`event_id\` when present, otherwise on \`type\` + \`id\` + \`event\` (for \`CUSTOMER\`, add \`timestamp\`).${us ? ' Don\'t skip a second `PAYIN` `SUCCESS` with a new `event_id`: it brings the `transaction_hash`.' : ''}`,
    `- This flow uses ${types.map((t) => `\`${t}\``).join(', ')} events. Drive every "Wait for" step below from them. Each event is sent once and never retried, so poll the object (at most once a minute) when one doesn't arrive.`,
    '',
    'Steps, in order. Values in <angle brackets> are IDs saved from earlier steps; other values are samples to replace with real data.',
  ]

  for (const st of flow.steps) {
    const head = st.method ? `\`${st.method} ${route(st.path!)}\`` : st.kind === 'event' ? 'webhook' : 'user or wallet action'
    out.push(`${st.n}. ${st.title} (${head}): ${plain(st.text)}`)
    if (st.body) out.push(`   Body: ${body(st.body)}`)
    const sb = sandbox(st, flow)
    if (sb) out.push(`   Sandbox: ${sb}`)
    if (st.docs && st.method) out.push(`   Reference: ${docsUrl(st.docs)}.md`)
  }

  out.push('', 'Before each order:')
  if (payin)
    out.push('- Read `GET /pis/api/v1/payin/configuration` (cache daily) and call `GET /ren/api/v1/payin/limits/{customer_id}`. If `available_limit` doesn\'t cover the amount, collect EDD (`POST /ren/api/v1/payin/edd/save`) when `is_edd_required` or `is_limit_increase_available` is true, otherwise block until `full_limit_reset_timestamp`.')
  if (payout)
    out.push(
      remit
        ? '- Read `GET /pos/api/v1/payout/configuration` (cache daily) for the payment methods, limits and `required_risk_parameters`.'
        : '- Read `GET /pos/api/v1/payout/configuration` (cache daily) and call `GET /ren/api/v1/payout/limits/{customer_id}` for the beneficiary. If `available_limit` doesn\'t cover the payout, block it: there is no EDD call for payouts, so contact Zapyd for a higher limit.',
    )
  out.push(
    '- `risk_parameters`: send every key the configuration lists in `required_risk_parameters`, with the end user\'s real `ip_address` and `device_id`.',
    `- Quotations expire at \`expiry_time\`. If one expires before you initiate, create a new one; never reuse it.`,
  )

  out.push('', 'Failure handling:')
  if (payin)
    out.push(
      `- \`CUSTOMER\` \`FAILED\`: branch on \`failure_reason\` from \`GET /cms/api/v1/customer/{customer_id}\`, not on the webhook metadata, and let the user fix that part (each customer has 3 KYC attempts). \`KYC_FAILED\` is final. ${
        us
          ? 'On `MANUAL_REVIEW`, or when `metadata.onboarding_rfi` is `REQUESTED`, read `account_setup` in the KYC details: if `action_required` is `true`, send the customer to `action_url` (read it fresh, never store it). Otherwise wait.'
          : '`MANUAL_REVIEW` (for example a face mismatch) is a wait, not a failure.'
      }`,
    )
  if (has('bank-verified')) out.push('- `BANK` `FAILED` (`NAME_MISMATCH`, `PENNY_DROP_FAILED`, `ACCOUNT_TYPE_NRE` …): ask for another account in the beneficiary\'s own name. `BANK` `MANUAL_REVIEW` is a wait: the next `BANK` webhook says `VERIFIED` or `FAILED`.')
  if (payin) out.push('- `PAYIN`: credit only on `SUCCESS`. On `FAILED` (`INCORRECT_UTR`, `PAYMENT_NOT_RECEIVED`), `REFUND_INITIATED` or `REFUNDED`, tell the user and stop the flow. On `ON_HOLD`, don\'t credit, and act on `metadata.hold_reason`: `RFI_REQUIRED` (read `GET /pis/api/v1/payin/{payin_id}/rfi` and answer it), `KYC_ACTION_REQUIRED` (send the customer to finish verification), `RFI_UNDER_REVIEW` or `UNDER_REVIEW` (wait).')
  if (us)
    out.push(
      '- A USD deposit that matches no open order becomes its own payin with an empty `client_reference_id`: read it with `GET /pis/api/v1/payin/{payin_id}`. A deposit held on arrival may send no webhook, so also poll open payins. An order unpaid 5 days after the quotation becomes `EXPIRED`, with no webhook.',
      '- `PAYIN_RFI` `REQUESTED` can also arrive after `SUCCESS`: answer every one. `MICRO_DEPOSIT` is not a payin: show the amount to the customer, and never credit it.',
    )
  if (convert) out.push('- Convert: `CONVERSION_WINDOW_CLOSED` means retry at `window.next_open`. `CONVERSION_AMOUNT_BELOW_MIN` means read `minimum` in the preview. After a timeout, retry with the same `client_reference_id`: the same request returns the existing conversion.')
  if (prefunded) out.push('- A payout that needs a conversion can return `CONVERSION_WINDOW_CLOSED` from the quotation or the initiate call: retry in conversion hours, or convert ahead of time. `PAYOUT_QUOTATION_EXPIRED` also means your balance or the rate changed: create a new quotation. `INSUFFICIENT_PREFUNDED_BALANCE`: top up, then create a new quotation. A payout that ends `FAILED` or `REFUNDED` releases its amount to your balance.')
  if (payout)
    out.push(
      '- `PAYOUT` `IN_REVIEW`: send the user to `metadata.rfi_link` when present, otherwise wait. `FAILED` and `REFUNDED` are final; the reason is always the generic `Payout failed`. No webhook is sent for `PROCESSING`.',
      `- On a timeout or 5xx from the payout initiate call, look the payout up in \`GET /pos/api/v1/payout/history\` before retrying${prefunded ? '' : ': a hash that already funded a payout is rejected'}.`,
    )

  out.push(
    '',
    'Deliver:',
    '1. A small typed Zapyd client: the signer (unit-tested against the test vector), one function per call above, and typed errors.',
    '2. The webhook endpoint: signature check, deduplication, and a handler per event type.',
    `3. The flow as an idempotent state machine, persisted per order: store every ID above, plus a unique \`client_reference_id\` per customer and order${payout ? ' and the payout `utr` on success' : ''}. Each step advances on its webhook, so a restart or a repeated event never repeats a money movement.`,
    '4. An end-to-end test against sandbox that drives each step with the mock endpoints, including at least one failure path.',
    '',
    'Docs for agents: `https://docs.zapyd.com/llms.txt`. Add `.md` to any docs URL for Markdown.',
  )
  return out.join('\n')
}
