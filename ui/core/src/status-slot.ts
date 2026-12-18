// The status.card slot (docs/extensions.md): a card on the Overview, up to
// 4 of the page's own blocks that show (text, values, table, chart, tile, bars) under
// a heading. A card has nothing to choose or press: a source's { "input" }
// takes that input's default (a typed one leaves the card out), and an
// input, button or form block leaves the card out (a later client may give cards one, with no new format).
//
// Its built-in stands for the Overview's own cards, which stay code (one
// batched request, parsed by code: overview.ts) and count as order 50 as
// one: what the slot's order sorts is where the packages' go around them.

import { type AccessCheck } from './client.ts';
import { DefError, FILE_NAME, int, isObj, keys, list, name, own, text, unknown } from './ext-check.ts';
import { type Block, block, callChecks, concreteCall, type InputValues, pageUses, type Source, takesFormValues } from './plugin-page.ts';
import type { Slot, SlotContext } from './slots.ts';
import { BUILT_IN_CARDS } from './views/ext-recheck.ts';
import { t } from './i18n.ts';

const MAX = { blocks: 4, title: 48 };
// (the definition schema's too: ui/tools/ext-schema.ts)
export { MAX as CARD_MAX };
const CARD_KEYS = ['slot', 'when', 'id', 'title', 'order', 'blocks'];
const NOT_ON_A_CARD = ['input', 'actions', 'form', 'tabs', 'log', 'download', 'qr', 'file', 'flow', 'upload'];
export const BUILT_IN_ORDER = 50;
// a card's table without a limit of its own: the Overview is a summary
const TABLE_ROWS = 10;

export type CardBlock = Extract<Block, { type: 'text' | 'values' | 'table' | 'chart' | 'tile' | 'bars' }>;

export interface StatusCard {
	id: string;
	title: string;
	order: number;
	blocks: CardBlock[];
	sources: Map<string, Source>; // those it uses, and those they name in `then`
	inputs: InputValues;          // the inputs it takes, each its default
}

function checkCard(raw: Record<string, unknown>, at: string, d: SlotContext): StatusCard {
	const o = keys(raw, at, CARD_KEYS, ['slot', 'id', 'title', 'blocks']);
	const blocks = list(o.blocks, `${at}.blocks`, MAX.blocks, (b, a) => {
		if (isObj(b) && NOT_ON_A_CARD.includes(b.type as string)) {
			unknown(a, t('sewr.core.status-slot.card_no_block', 'a card has no {type} block', { type: String(b.type) }));
			return undefined;
		}
		// (no first user: a card's polls would make a call a row each time)
		if (isObj(b) && b.type === 'table' && (own(b, 'rowValues') || own(b, 'rowActions'))) {
			unknown(a, t('sewr.core.status-slot.card_table_no_row_parts', 'a card\'s table has no values or buttons per row'));
			return undefined;
		}
		// (a card has nothing to choose)
		// (false is as left out)
		if (isObj(b) && b.type === 'table' && (['filter', 'sort'].some(k => own(b, k) && b[k] !== false) || own(b, 'least'))) {
			unknown(a, t('sewr.core.status-slot.card_table_no_filter', 'a card\'s table has no filter or sort'));
			return undefined;
		}
		// (totals per group are a choice too)
		if (isObj(b) && b.type === 'table' && own(b, 'groupBy')) {
			unknown(a, t('sewr.core.status-slot.card_table_no_group_totals', 'a card\'s table has no totals per group'));
			return undefined;
		}
		// (no first user: a rate needs the poll before kept, per card)
		if (isObj(b) && b.type === 'table' && (own(b, 'rateBy') || (Array.isArray(b.columns) && b.columns.some(c => isObj(c) && own(c, 'rate'))))) {
			unknown(a, t('sewr.core.status-slot.card_table_no_rates', 'a card\'s table has no rates'));
			return undefined;
		}
		const x = block(b, a, d.shared, false) as CardBlock | undefined;
		return x?.type === 'table' && isObj(b) && !own(b, 'limit') ? { ...x, limit: TABLE_ROWS } : x;
	}, 1).flatMap(b => (b ? [b] : []));
	const used = pageUses({ blocks }, d.shared);
	for (const id of used.sources) if (takesFormValues(d.shared.sources.get(id))) throw new DefError(t('sewr.core.check.source_takes_form_value', '{at}: source {id} takes a form\'s value: only a computed field uses it', { at, id }));
	// (a card has nothing to type in)
	for (const id of used.inputs) if (d.shared.inputs.get(id)?.text) unknown(at, t('sewr.core.status-slot.card_source_typed_input', 'a card\'s source with a typed input ({input})', { input: id }));
	return {
		id: name(o.id, `${at}.id`, FILE_NAME),
		title: text(o.title, `${at}.title`, MAX.title),
		order: own(o, 'order') ? int(o.order, `${at}.order`, 0, 99) : BUILT_IN_ORDER,
		blocks,
		sources: new Map([...d.shared.sources].filter(([k]) => used.sources.has(k))),
		inputs: Object.fromEntries([...d.shared.inputs].filter(([k]) => used.inputs.has(k)).map(([k, i]) => [k, i.default])),
	};
}

const cardChecks = (c: StatusCard): AccessCheck[] => [...c.sources.values()].flatMap(s => callChecks(concreteCall(s, c.inputs)).flat());

// `status.card`: keyed by the file and the card's id; guards optional; by
// order, equals as the index has them (the built-in first)
export const statusSlot: Slot<StatusCard> = {
	key: (file, raw) => (typeof raw.id === 'string' && FILE_NAME.test(raw.id) ? `${file}/${raw.id}` : undefined),
	check: checkCard,
	uses: c => ({ inputs: new Set(Object.keys(c.inputs)), sources: new Set(c.sources.keys()), actions: new Set() }),
	checks: cardChecks,
	builtIns: BUILT_IN_CARDS,
	compare: (a, b) => a.order - b.order,
};
