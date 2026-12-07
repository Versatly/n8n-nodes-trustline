import { createHmac, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IWebhookFunctions,
} from 'n8n-workflow';

export const CREDENTIAL = 'trustlineApi';

type Ctx = IExecuteFunctions | IHookFunctions | IWebhookFunctions;

export type SignerInput = { name?: string; email?: string; order?: number };
export type SendInput = {
	title: string;
	text?: string;
	pdfBase64?: string;
	signers: SignerInput[];
	message?: string;
	expiresInDays?: number;
	send: boolean;
};

export async function apiBase(ctx: Ctx): Promise<string> {
	const creds = await ctx.getCredentials(CREDENTIAL);
	const base = String(creds.baseUrl || 'https://trustline.app').replace(/\/$/, '');
	return `${base}/api/v1`;
}

export async function trustlineRequest(
	ctx: Ctx,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<unknown> {
	const url = `${await apiBase(ctx)}${path}`;
	return ctx.helpers.httpRequestWithAuthentication.call(ctx, CREDENTIAL, {
		method,
		url,
		json: true,
		...(body ? { body } : {}),
		...(qs ? { qs } : {}),
		headers: { 'User-Agent': 'n8n-nodes-trustline' },
	});
}

export function buildCreateBody(input: SendInput): IDataObject {
	const signers = input.signers
		.filter((s) => s.name || s.email)
		.map((s) => {
			if (!s.name || !s.email) throw new Error('Each signer needs a name and an email');
			return s.order ? { name: s.name, email: s.email, order: s.order } : { name: s.name, email: s.email };
		});
	if (signers.length === 0) throw new Error('Add at least one signer');
	const hasText = Boolean(input.text && input.text.trim());
	if (hasText === Boolean(input.pdfBase64)) throw new Error('Provide either document text or a PDF, not both');
	const body: IDataObject = { title: input.title, signers, send: input.send };
	if (hasText) body.text = input.text;
	if (input.pdfBase64) body.pdf = input.pdfBase64;
	if (input.message) body.message = input.message;
	if (input.expiresInDays) body.expiresInDays = input.expiresInDays;
	return body;
}

export function verifySignature(
	secret: string,
	header: string | undefined,
	body: string,
	nowSec: number,
	toleranceSec = 172800,
): boolean {
	if (!header) return false;
	const parts: Record<string, string> = {};
	for (const p of header.split(',')) {
		const i = p.indexOf('=');
		if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
	}
	const t = parts.t;
	const v1 = parts.v1;
	if (!t || !v1 || !/^\d+$/.test(t) || !/^[0-9a-f]{64}$/.test(v1)) return false;
	if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
	const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest();
	return timingSafeEqual(expected, Buffer.from(v1, 'hex'));
}
