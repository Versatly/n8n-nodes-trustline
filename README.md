# n8n-nodes-trustline

n8n community nodes for [Trustline](https://trustline.app) e-signatures.

Trustline sends documents for e-signature. Create a document from text or a PDF, and Trustline emails each signer a signing link, in a set order if you want one. When everyone has signed you get a tamper-evident signed PDF with a separate audit certificate and a hash-chained audit trail. Trustline is built to meet ESIGN Act and UETA requirements.

Plans: Solo $9/month (1 sender), Team $19/month (5 senders), Operator $49/month (25 senders). Every plan starts with a 14-day trial (card required). Pricing: https://trustline.app/pricing

## Nodes

**Trustline** (action node, also usable as an AI agent tool)

| Operation | API call |
| --- | --- |
| Send for Signature | `POST /api/v1/envelopes` from text or a PDF binary field, with signers, optional signing order, message and expiry. Emails the signers now, or saves a draft. |
| Get Status | `GET /api/v1/envelopes/{id}`: the document and each signer's status |
| Get Many | `GET /api/v1/envelopes?status=&limit=` |
| Get Download Links | `GET /api/v1/envelopes/{id}/download`: 1-hour links to the signed PDF and audit certificate (or the original before completion) |

**Trustline Trigger** (webhook)

Registers a Trustline webhook for the events you pick (Document Completed by default, plus Document Sent, Declined, Voided, Signer Viewed and Signer Signed) when the workflow is activated, and deletes it when the workflow is deactivated. Every delivery's `trustline-signature` HMAC is checked against the secret Trustline returned at registration; a delivery that fails the check gets a 401 and starts nothing. On Document Completed it can add the signed PDF and audit certificate download links.

The API paths say `envelopes`; each one is a document. API reference: https://trustline.app/docs/api

## Credentials

Create an API key in Trustline under Agents and API keys (https://trustline.app/app/agents). Keys start with `tlk_`. In n8n, add a **Trustline API** credential and paste the key. Leave Base URL as `https://trustline.app`. The credential test calls `GET /api/v1/account`.

Sending needs an active plan or trial. Without one the API answers 402 `plan_required` with a checkout link, which the node shows as the error.

## Install

In n8n: Settings, Community Nodes, Install, then enter `n8n-nodes-trustline`.

## Compatibility

Built with @n8n/node-cli 1.4 against n8n-workflow 3.4 (n8nNodesApiVersion 1). No runtime dependencies.

## Develop

```sh
npm ci
npm run check        # typecheck, n8n lint, unit tests (recorded real API responses), build
TRUSTLINE_API_KEY=tlk_... npm run test:live    # against https://trustline.app, or set TRUSTLINE_BASE_URL
```

The live suite checks the credential, registers the trigger's webhook and verifies a signed test delivery, sends a document, reads its status and deletes the webhook. With `TRUSTLINE_E2E_SIGN_CMD` set to a command that signs the invite sent to `$SIGN_EMAIL`, it also waits for the real `envelope.completed` webhook and runs the trigger on it. Against production, set `TRUSTLINE_TEST_HOOK_URL` to a public https endpoint and `TRUSTLINE_TEST_SIGNER_EMAIL` to an inbox you own.

Releases are published to npm with provenance by `.github/workflows/publish.yml` on a version tag.

## Licence

MIT, Versatly Holdings, LLC. Support: pedro@trustline.app
