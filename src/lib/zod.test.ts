import { describe, expect, it } from 'vitest';
import { z } from './zod';

const schema = z.object({
	name: z.string().min(1, 'Name ist erforderlich').optional(),
	status_id: z.number().int(),
	type: z.enum(['ticket', 'epic']).optional(),
	point: z.tuple([z.number(), z.number()]).optional(),
	attachment_id: z.number().positive().optional(),
	slug: z.string().min(1).optional(),
	position: z.number().min(0).optional(),
	link: z.object({ kind: z.enum(['blocks']) }).optional()
});

function firstMessage(input: unknown) {
	return schema.safeParse(input).error?.issues[0].message;
}

describe('validation messages sent to API clients', () => {
	it.each([
		[null, 'Expected object, received null'],
		[{}, 'Required'],
		[{ status_id: '1' }, 'Expected number, received string'],
		[{ status_id: 1.5 }, 'Expected integer, received float'],
		[{ status_id: 1, name: '' }, 'Name ist erforderlich'],
		[{ status_id: 1, type: 'x' }, "Invalid enum value. Expected 'ticket' | 'epic', received 'x'"],
		[{ status_id: 1, type: 1 }, "Expected 'ticket' | 'epic', received number"],
		[{ status_id: 1, point: [1] }, 'Array must contain at least 2 element(s)'],
		[{ status_id: 1, point: [1, 2, 3] }, 'Array must contain at most 2 element(s)'],
		[{ status_id: 1, attachment_id: 0 }, 'Number must be greater than 0'],
		[[], 'Expected object, received array'],
		[{ status_id: 1, slug: '' }, 'String must contain at least 1 character(s)'],
		[{ status_id: 1, position: -1 }, 'Number must be greater than or equal to 0'],
		[{ status_id: 1, point: 1 }, 'Expected array, received number'],
		[{ status_id: 1, link: {} }, 'Required']
	])('keeps the zod 3 wording for %j', (input, message) => {
		expect(firstMessage(input)).toBe(message);
	});
});
