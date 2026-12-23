import { describe, expect, it } from 'vitest';
import { POST } from './+server';

async function login(body: unknown) {
	const request = new Request('http://localhost/api/auth/login', {
		method: 'POST',
		body: JSON.stringify(body)
	});
	const response = await POST({ request } as Parameters<typeof POST>[0]);
	return { status: response.status, body: await response.json() };
}

describe('login request validation', () => {
	it.each([
		[{ username: '', password: 'pw' }, 'Username ist erforderlich'],
		[{ username: 'alice' }, 'Required']
	])('answers 400 with the first message for %j', async (body, error) => {
		expect(await login(body)).toEqual({ status: 400, body: { ok: false, error } });
	});
});
