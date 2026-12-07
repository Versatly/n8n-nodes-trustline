import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class TrustlineApi implements ICredentialType {
	name = 'trustlineApi';

	displayName = 'Trustline API';

	icon: Icon = { light: 'file:trustline.svg', dark: 'file:trustline.dark.svg' };

	documentationUrl = 'https://github.com/Versatly/n8n-nodes-trustline#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'A Trustline API key (starts with tlk_). Create one in Trustline under Agents and API keys.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://trustline.app',
			description: 'Leave as https://trustline.app unless you run your own Trustline instance',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/$/, "")}}/api/v1',
			url: '/account',
			method: 'GET',
		},
	};
}
