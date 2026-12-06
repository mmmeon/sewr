// A routing table as netifd reads it (strtoul, base 0): kept apart from
// routes.ts so that the preflight check can take it without that page's code.

export const U32 = 0xffffffff;

export interface RouteTable { id: number; name: string }

// the kernel's own tables, which netifd knows by name without rt_tables
export const RESERVED_TABLES: RouteTable[] = [{ id: 254, name: 'main' }, { id: 255, name: 'local' }, { id: 253, name: 'default' }];

// a whole text as strtoul reads it, base 0: 0x for hexadecimal, a leading 0
// for octal, else decimal; undefined for anything else or past 32 bits
export function tableId(s: string): number | undefined {
	const n = /^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^0[0-7]*$/.test(s) ? parseInt(s, 8) : /^[1-9]\d*$/.test(s) ? Number(s) : undefined;
	return n !== undefined && n <= U32 ? n : undefined;
}
