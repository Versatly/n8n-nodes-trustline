import { createHmac } from 'node:crypto';
import type { IHttpRequestOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { TrustlineApi } from '../credentials/TrustlineApi.credentials.ts';
import { buildCreateBody, verifySignature } from '../nodes/Trustline/shared.ts';
import { Trustline } from '../nodes/Trustline/Trustline.node.ts';
import { TrustlineTrigger } from '../nodes/Trustline/TrustlineTrigger.node.ts';
import fx from './fixtures/trustline-api.json' with { type: 'json' };
import { HttpError, makeContext, type Transport } from './harness.mts';

const creds = { apiKey: 'tlk_unit', baseUrl: 'https://trustline.app' };
const API = 'https://trustline.app/api/v1';
const DOC = fx.create.id;

function router(routes: Record<string, unknown>): Transport {
	return async (o: IHttpRequestOptions) => {
		const key = `${o.method ?? 'GET'} ${o.url}`;
		if (!(key in routes)) throw new Error(`unexpected request ${key}`);
		const r = routes[key];
		if (r instanceof HttpError) throw r;
		return r;
	};
}
const node = new Trustline();
const trigger = new TrustlineTrigger();
type Exec = ThisParameterType<Trustline['execute']>;

describe('credential', () => {
	it('sends a Bearer header and tests GET /api/v1/account', () => {
		const c = new TrustlineApi();
		expect(c.authenticate.properties.headers).toEqual({ Authorization: '=Bearer {{$credentials.apiKey}}' });
		expect(c.test.request.url).toBe('/account');
		expect(c.properties.find((p) => p.name === 'apiKey')?.typeOptions?.password).toBe(true);
	});
});

describe('Trustline node', () => {
	it('sends a text document for signature', async () => {
		const ctx = makeContext({
			creds,
			params: {
				operation: 'send',
				source: 'text',
				title: 'Integration test agreement',
				text: 'Hello',
				signers: { signer: [{ name: 'Ada Signer', email: 'ada@integrations.example', order: 0 }] },
				options: {},
			},
			transport: router({ [`POST ${API}/envelopes`]: fx.create }),
		});
		const [out] = await node.execute.call(ctx as unknown as Exec);
		expect(out[0]?.json).toEqual(fx.create);
		expect(ctx.calls[0]?.body).toEqual({
			title: 'Integration test agreement',
			signers: [{ name: 'Ada Signer', email: 'ada@integrations.example' }],
			send: true,
			text: 'Hello',
		});
		expect(ctx.calls[0]?.auth).toBe('Bearer tlk_unit');
	});

	it('sends a PDF from a binary field as base64, as a draft when asked', async () => {
		const pdf = Buffer.from('%PDF-1.4 test');
		const ctx = makeContext({
			creds,
			params: {
				operation: 'send',
				source: 'pdf',
				binaryPropertyName: 'data',
				title: 'T',
				signers: { signer: [{ name: 'A', email: 'a@example.com', order: 2 }] },
				options: { draft: true, message: 'Please sign', expiresInDays: 7 },
			},
			binary: { data: pdf },
			transport: router({ [`POST ${API}/envelopes`]: { ...fx.create, status: 'draft' } }),
		});
		await node.execute.call(ctx as unknown as Exec);
		expect(ctx.calls[0]?.body).toEqual({
			title: 'T',
			signers: [{ name: 'A', email: 'a@example.com', order: 2 }],
			send: false,
			pdf: pdf.toString('base64'),
			message: 'Please sign',
			expiresInDays: 7,
		});
	});

	it('gets the status, the download links and lists documents', async () => {
		const routes = {
			[`GET ${API}/envelopes/${DOC}`]: fx.status_completed,
			[`GET ${API}/envelopes/${DOC}/download`]: fx.download_completed,
			[`GET ${API}/envelopes`]: fx.list_completed,
		};
		const get = makeContext({ creds, params: { operation: 'get', documentId: ` ${DOC} ` }, transport: router(routes) });
		expect((await node.execute.call(get as unknown as Exec))[0][0]?.json).toEqual(fx.status_completed);
		const dl = makeContext({ creds, params: { operation: 'download', documentId: DOC }, transport: router(routes) });
		expect((await node.execute.call(dl as unknown as Exec))[0][0]?.json).toEqual(fx.download_completed);
		const list = makeContext({ creds, params: { operation: 'getAll', status: 'completed', limit: 5 }, transport: router(routes) });
		const rows = (await node.execute.call(list as unknown as Exec))[0];
		expect(rows.map((r) => r.json)).toEqual(fx.list_completed);
		expect(list.calls[0]?.qs).toEqual({ status: 'completed', limit: 5 });
	});

	it('wraps API errors in a NodeApiError carrying the Trustline message', async () => {
		const ctx = makeContext({
			creds,
			params: { operation: 'get', documentId: 'env_doesnotexist' },
			transport: router({ [`GET ${API}/envelopes/env_doesnotexist`]: new HttpError(404, fx.not_found) }),
		});
		await expect(node.execute.call(ctx as unknown as Exec)).rejects.toMatchObject({ name: 'NodeApiError' });
	});

	it('validates input before calling the API', () => {
		expect(() => buildCreateBody({ title: 't', signers: [{ name: 'a', email: 'b' }], send: true })).toThrow(/either document text or a PDF/);
		expect(() => buildCreateBody({ title: 't', text: 'x', signers: [], send: true })).toThrow(/at least one signer/);
		expect(() => buildCreateBody({ title: 't', text: 'x', signers: [{ name: 'a' }], send: true })).toThrow(/name and an email/);
	});
});

describe('Trustline Trigger', () => {
	const hookUrl = 'https://n8n.example.com/webhook/abc/webhook';
	type Hook = ThisParameterType<(typeof trigger.webhookMethods.default)['create']>;
	type Web = ThisParameterType<TrustlineTrigger['webhook']>;

	it('registers, finds and deletes the Trustline webhook', async () => {
		const staticData = {};
		const routes = {
			[`POST ${API}/webhooks`]: fx.hook_add,
			[`GET ${API}/webhooks`]: [{ id: fx.hook_add.id, url: hookUrl, events: ['envelope.completed'] }],
			[`DELETE ${API}/webhooks/${fx.hook_add.id}`]: { ok: true },
		};
		const ctx = makeContext({ creds, params: { events: ['envelope.completed'] }, transport: router(routes), staticData, webhookUrl: hookUrl });
		const m = trigger.webhookMethods.default;
		expect(await m.checkExists.call(ctx as unknown as Hook)).toBe(false);
		expect(await m.create.call(ctx as unknown as Hook)).toBe(true);
		expect(ctx.calls.at(-1)?.body).toEqual({ url: hookUrl, events: ['envelope.completed'] });
		expect(staticData).toEqual({ webhookId: fx.hook_add.id, secret: fx.hook_add.secret });
		expect(await m.checkExists.call(ctx as unknown as Hook)).toBe(true);
		expect(await m.delete.call(ctx as unknown as Hook)).toBe(true);
		expect(staticData).toEqual({});
	});

	it('emits a verified envelope.completed delivery captured from the real API, with download links', async () => {
		const d = fx.delivery_completed;
		const t = Number(/t=(\d+)/.exec(d.headers['trustline-signature'])![1]);
		const realNow = Date.now;
		Date.now = () => t * 1000;
		try {
			const ctx = makeContext({
				creds,
				params: { events: ['envelope.completed'], includeDownloads: true },
				transport: router({ [`GET ${API}/envelopes/${DOC}/download`]: fx.download_completed }),
				staticData: { webhookId: fx.hook_add.id, secret: fx.hook_add.secret },
				request: { rawBody: Buffer.from(d.body), body: JSON.parse(d.body), headers: d.headers },
			});
			const res = await trigger.webhook.call(ctx as unknown as Web);
			expect(res.workflowData?.[0]?.[0]?.json).toMatchObject({ type: 'envelope.completed', envelope: { id: DOC, status: 'completed' }, downloads: fx.download_completed });
		} finally {
			Date.now = realNow;
		}
	});

	it('answers 401 and starts nothing for a forged signature', async () => {
		const d = fx.delivery_completed;
		const ctx = makeContext({
			creds,
			params: { events: ['envelope.completed'] },
			transport: router({}),
			staticData: { secret: fx.hook_add.secret },
			request: { rawBody: Buffer.from(d.body), body: JSON.parse(d.body), headers: { 'trustline-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` } },
		});
		const res = await trigger.webhook.call(ctx as unknown as Web);
		expect(res).toEqual({ noWebhookResponse: true });
		expect(ctx.response.code).toBe(401);
	});

	it('verifySignature follows hex HMAC-SHA256(secret, t.body)', () => {
		const v1 = createHmac('sha256', 'whsec_x').update('100.{}').digest('hex');
		expect(verifySignature('whsec_x', `t=100,v1=${v1}`, '{}', 100)).toBe(true);
		expect(verifySignature('whsec_x', `t=100,v1=${v1}`, '{"a":1}', 100)).toBe(false);
	});
});
