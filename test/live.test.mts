import { execSync } from 'node:child_process';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IDataObject } from 'n8n-workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Trustline } from '../nodes/Trustline/Trustline.node.ts';
import { TrustlineTrigger } from '../nodes/Trustline/TrustlineTrigger.node.ts';
import { fetchTransport, makeContext } from './harness.mts';

const KEY = process.env.TRUSTLINE_API_KEY;
const BASE = (process.env.TRUSTLINE_BASE_URL || 'https://trustline.app').replace(/\/$/, '');
const creds = { apiKey: KEY ?? '', baseUrl: BASE };
const node = new Trustline();
const trigger = new TrustlineTrigger();
type Exec = ThisParameterType<Trustline['execute']>;
type Hook = ThisParameterType<(typeof trigger.webhookMethods.default)['create']>;
type Web = ThisParameterType<TrustlineTrigger['webhook']>;

type Delivery = { headers: IncomingHttpHeaders; body: string };
const deliveries: Delivery[] = [];
const server = createServer((req, res) => {
	let body = '';
	req.on('data', (c) => (body += c));
	req.on('end', () => {
		deliveries.push({ headers: req.headers, body });
		res.writeHead(200).end('{}');
	});
});
async function waitFor(pred: (d: Delivery) => boolean, ms = 90_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const hit = deliveries.find(pred);
		if (hit) return hit;
		await new Promise((r) => setTimeout(r, 500));
	}
	throw new Error('no matching webhook delivery');
}

describe.skipIf(!KEY)(`live against ${BASE}`, () => {
	let hookUrl = process.env.TRUSTLINE_TEST_HOOK_URL ?? '';
	const staticData: IDataObject = {};
	const signer = process.env.TRUSTLINE_TEST_SIGNER_EMAIL ?? `n8n-live-${Date.now()}@integrations.example`;
	let docId = '';
	const hookCtx = () =>
		makeContext({ creds, params: { events: ['envelope.completed'], includeDownloads: true }, transport: fetchTransport, staticData, webhookUrl: hookUrl });
	const runWebhook = (d: Delivery) =>
		trigger.webhook.call(
			makeContext({
				creds,
				params: { events: ['envelope.completed'], includeDownloads: true },
				transport: fetchTransport,
				staticData,
				request: { rawBody: Buffer.from(d.body), body: JSON.parse(d.body), headers: d.headers as IDataObject },
			}) as unknown as Web,
		);

	beforeAll(async () => {
		if (!hookUrl) {
			await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
			hookUrl = `http://localhost:${(server.address() as AddressInfo).port}/n8n`;
		}
	});
	afterAll(() => server.close());

	it('the credential test request succeeds with the key and fails without it', async () => {
		const ok = await fetch(`${BASE}/api/v1/account`, { headers: { Authorization: `Bearer ${KEY}` } });
		expect(ok.status).toBe(200);
		const bad = await fetch(`${BASE}/api/v1/account`, { headers: { Authorization: 'Bearer tlk_wrong' } });
		expect(bad.status).toBe(401);
	});

	it('trigger registers its webhook and verifies a signed test delivery', async () => {
		const m = trigger.webhookMethods.default;
		expect(await m.checkExists.call(hookCtx() as unknown as Hook)).toBe(false);
		expect(await m.create.call(hookCtx() as unknown as Hook)).toBe(true);
		expect(await m.checkExists.call(hookCtx() as unknown as Hook)).toBe(true);
		const ping = await fetch(`${BASE}/api/v1/webhooks/${staticData.webhookId}/test`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` } });
		expect(ping.status).toBe(200);
		if (hookUrl.includes('localhost')) {
			const res = await runWebhook(await waitFor((d) => d.body.includes('"ping"')));
			expect(res).toEqual({ webhookResponse: 'ignored' });
		}
	});

	it('sends a document for signature and reads its status', async () => {
		const [sent] = await node.execute.call(
			makeContext({
				creds,
				params: {
					operation: 'send',
					source: 'text',
					title: 'n8n live test',
					text: 'This document tests the Trustline n8n node.',
					signers: { signer: [{ name: 'Live Signer', email: signer, order: 0 }] },
					options: {},
				},
				transport: fetchTransport,
			}) as unknown as Exec,
		);
		docId = String(sent[0]?.json.id);
		expect(docId).toMatch(/^env_/);
		expect(sent[0]?.json.status).toBe('sent');
		const [status] = await node.execute.call(makeContext({ creds, params: { operation: 'get', documentId: docId }, transport: fetchTransport }) as unknown as Exec);
		expect(status[0]?.json.status).toBe('sent');
	});

	it.skipIf(!process.env.TRUSTLINE_E2E_SIGN_CMD)('emits Document Completed from the real webhook after the signer signs', { timeout: 240_000 }, async () => {
		execSync(process.env.TRUSTLINE_E2E_SIGN_CMD!, { env: { ...process.env, SIGN_EMAIL: signer, SIGN_NAME: 'Live Signer' }, stdio: 'ignore' });
		const d = await waitFor((x) => x.body.includes('envelope.completed') && x.body.includes(docId), 120_000);
		const res = await runWebhook(d);
		const json = res.workflowData?.[0]?.[0]?.json as IDataObject & { downloads: { pdf: string } };
		expect(json).toMatchObject({ type: 'envelope.completed', envelope: { id: docId, status: 'completed' } });
		expect(json.downloads.pdf).toContain('/signed');
		const [list] = await node.execute.call(
			makeContext({ creds, params: { operation: 'getAll', status: 'completed', limit: 20 }, transport: fetchTransport }) as unknown as Exec,
		);
		expect(list.map((r) => r.json.id)).toContain(docId);
	});

	it('trigger deletes its webhook on deactivation', async () => {
		const id = staticData.webhookId;
		expect(await trigger.webhookMethods.default.delete.call(hookCtx() as unknown as Hook)).toBe(true);
		const hooks = (await (await fetch(`${BASE}/api/v1/webhooks`, { headers: { Authorization: `Bearer ${KEY}` } })).json()) as { id: string }[];
		expect(hooks.map((h) => h.id)).not.toContain(id);
	});
});
