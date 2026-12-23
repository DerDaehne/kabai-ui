import { z } from 'zod';

// API clients see the first validation message, so the zod 3 wording is kept.
function typeName(value: unknown): string {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	return typeof value;
}

function typeMessage(expected: string, input: unknown): string | undefined {
	if (input === undefined) return 'Required';
	if (expected === 'int') return 'Expected integer, received float';
	if (typeof input === 'number' && !Number.isFinite(input) && expected === 'number') return;
	return `Expected ${expected === 'tuple' ? 'array' : expected}, received ${typeName(input)}`;
}

function enumMessage(values: unknown[], input: unknown): string {
	if (input === undefined) return 'Required';
	const options = values.map((value) => `'${value}'`).join(' | ');
	if (typeof input !== 'string') return `Expected ${options}, received ${typeName(input)}`;
	return `Invalid enum value. Expected ${options}, received '${input}'`;
}

function sizeMessage(origin: string, bound: string, limit: unknown, inclusive?: boolean) {
	if (origin === 'string') return `String must contain ${bound} ${limit} character(s)`;
	if (origin === 'array') return `Array must contain ${bound} ${limit} element(s)`;
	if (origin !== 'number' || bound !== 'at least') return;
	return `Number must be greater than ${inclusive ? 'or equal to ' : ''}${limit}`;
}

export const v3Message: z.core.$ZodErrorMap = (issue) => {
	switch (issue.code) {
		case 'invalid_type':
			return typeMessage(issue.expected, issue.input);
		case 'invalid_value':
			return enumMessage(issue.values, issue.input);
		case 'too_small':
			return sizeMessage(issue.origin, 'at least', issue.minimum, issue.inclusive);
		case 'too_big':
			return sizeMessage(issue.origin, 'at most', issue.maximum, issue.inclusive);
	}
};

z.config({ customError: v3Message });

export { z };
